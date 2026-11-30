// SPDX-License-Identifier: AGPL-3.0-or-later
// Interlinear for Obsidian — 多窗格双向滚动同步（主控端由用户输入决定 + 锚点分段线性插值）
//
// 设计要点：
// 1. 主控端（master）只由真实用户输入决定：鼠标悬停 / 滚轮 / 按下（含拖动滚动条）/ 触摸 / 键盘。
//    非主控窗格产生的 scroll 事件（即我们程序写入引起的回声）一律忽略，
//    不再依赖“写入后 N 毫秒内抑制”的计时方案——那种方案在 PDF 截图渲染卡住主线程时会失效，导致两侧互相拉扯。
// 2. 位置映射：收集两侧共有锚点（原文 data-ref-path ↔ 译文 data-source-ref-path / 图表 data-ref-path）
//    在滚动内容中的绝对位置，按分段线性插值计算对端 scrollTop。
//    任何一侧缺失某些锚点（未翻译、被过滤）都只会让插值区间变宽，不会卡住或跳变。
// 3. 对端内容高度变化（译文到达、图片加载）时调用 invalidate()，按当前主控端重新对齐。

const TRANSLATION_CLASS = "interlinear-translation";

const ANCHOR_SELECTOR = [
  "p[data-ref-path]",
  "h1[data-ref-path]",
  "h2[data-ref-path]",
  "h3[data-ref-path]",
  "h4[data-ref-path]",
  "h5[data-ref-path]",
  "h6[data-ref-path]",
  "li[data-ref-path]",
  "figcaption[data-ref-path]",
  "blockquote[data-ref-path]",
  "aside.sdt-note[data-ref-path]",
  "figure[data-ref-path]",
  "table[data-ref-path]",
  "pre[data-ref-path]",
  `.${TRANSLATION_CLASS}[data-source-ref-path]`,
].join(",");

export interface ScrollPaneTarget {
  scroller: HTMLElement;
  content: HTMLElement;
}

export interface ScrollSyncAnchor {
  refPath: string;
  top: number;
  height: number;
}

export interface ScrollAnchorPick {
  refPath: string;
  progress: number;
}

export interface ScrollSyncHandle {
  start(): void;
  stop(): void;
  dispose(): void;
  resync(from?: HTMLElement): void;
  invalidate(): void;
}

export interface ScrollSyncOptions {
  suppressionMs?: number;
}

/** 拾取穿过视口顶部的第一个可见锚点及块内进度（保留供单元测试与外部使用） */
export function pickScrollAnchor(
  anchors: readonly ScrollSyncAnchor[],
): ScrollAnchorPick | null {
  for (const anchor of anchors) {
    if (anchor.height <= 0) continue;
    if (anchor.top + anchor.height <= 0) continue;
    const progress = Math.min(1, Math.max(0, -anchor.top / anchor.height));
    return { refPath: anchor.refPath, progress };
  }
  return null;
}

/** 根据目标块相对位置与块内进度计算 scrollTop（保留供单元测试与外部使用） */
export function targetScrollTop(
  scrollTop: number,
  target: { top: number; height: number },
  progress: number,
): number {
  if (target.height <= 0) return Math.max(0, scrollTop);
  return Math.max(0, scrollTop + target.top + progress * target.height);
}

/**
 * 分段线性插值：给定源端单调递增的 (src, peer) 对照点，把源端位置 s 映射到对端位置。
 */
export function interpolatePosition(
  pairs: readonly { src: number; peer: number }[],
  s: number,
): number {
  if (!pairs.length) return 0;
  if (s <= pairs[0].src) return pairs[0].peer;
  for (let i = 1; i < pairs.length; i++) {
    const a = pairs[i - 1];
    const b = pairs[i];
    if (s <= b.src) {
      const span = b.src - a.src;
      const t = span > 0 ? (s - a.src) / span : 0;
      return a.peer + t * (b.peer - a.peer);
    }
  }
  return pairs[pairs.length - 1].peer;
}

/** 键：原文用 data-ref-path，译文块用 data-source-ref-path，二者在两侧天然对应 */
function anchorKey(el: HTMLElement): string | null {
  if (el.classList.contains(TRANSLATION_CLASS)) {
    return el.dataset.sourceRefPath || null;
  }
  return el.dataset.refPath || null;
}

/** 收集某窗格中每个锚点键在滚动内容里的绝对位置（取可见元素中最靠上的那个） */
function collectPositions(pane: ScrollPaneTarget): Map<string, number> {
  const result = new Map<string, number>();
  const scrollerTop = pane.scroller.getBoundingClientRect().top;
  const scrollTop = pane.scroller.scrollTop;
  for (const node of Array.from(pane.content.querySelectorAll(ANCHOR_SELECTOR))) {
    const el = node as HTMLElement;
    const key = anchorKey(el);
    if (!key) continue;
    const rect = el.getBoundingClientRect();
    if (rect.height <= 0 || rect.width <= 0) continue; // display:none 的隐藏块不参与
    const abs = rect.top - scrollerTop + scrollTop;
    const prev = result.get(key);
    if (prev === undefined || abs < prev) result.set(key, abs);
  }
  return result;
}

function maxScroll(el: HTMLElement): number {
  return Math.max(0, el.scrollHeight - el.clientHeight);
}

/** 构建源端 → 对端的单调对照点表（首尾补齐 0 与最大滚动位置） */
function buildPairs(
  source: ScrollPaneTarget,
  peer: ScrollPaneTarget,
): { src: number; peer: number }[] {
  const srcPos = collectPositions(source);
  const peerPos = collectPositions(peer);
  const srcMax = maxScroll(source.scroller);
  const peerMax = maxScroll(peer.scroller);

  const raw: { src: number; peer: number }[] = [];
  for (const [key, s] of srcPos) {
    const p = peerPos.get(key);
    if (p === undefined) continue;
    raw.push({ src: s, peer: p });
  }
  raw.sort((a, b) => a.src - b.src);

  const pairs: { src: number; peer: number }[] = [{ src: 0, peer: 0 }];
  for (const pt of raw) {
    const last = pairs[pairs.length - 1];
    // 只保留双方都严格递增、且落在可滚动范围内的点，保证映射单调无跳变
    if (pt.src <= last.src || pt.peer < last.peer) continue;
    if (pt.src >= srcMax || pt.peer > peerMax) continue;
    pairs.push({ src: pt.src, peer: pt.peer });
  }
  const last = pairs[pairs.length - 1];
  if (srcMax > last.src) {
    pairs.push({ src: srcMax, peer: Math.max(last.peer, peerMax) });
  }
  return pairs;
}

interface PaneState {
  target: ScrollPaneTarget;
  listeners: Array<[string, EventListener]>;
  frame: number;
}

const USER_INPUT_EVENTS = [
  "mouseenter",
  "wheel",
  "pointerdown",
  "touchstart",
  "keydown",
] as const;

export function createScrollSync(
  panes: ScrollPaneTarget[],
  _options: ScrollSyncOptions = {},
): ScrollSyncHandle {
  const states: PaneState[] = panes.map((target) => ({ target, listeners: [], frame: 0 }));
  let master: PaneState | null = states[0] ?? null;
  let started = false;
  let invalidateFrame = 0;

  const syncFrom = (source: PaneState): void => {
    const src = source.target;
    if (!src.scroller.isConnected || !src.content.isConnected) return;
    for (const peerState of states) {
      if (peerState === source) continue;
      const peer = peerState.target;
      if (!peer.scroller.isConnected || !peer.content.isConnected) continue;
      const peerMax = maxScroll(peer.scroller);
      if (peerMax <= 0) continue;
      const pairs = buildPairs(src, peer);
      const target = Math.round(
        Math.min(peerMax, Math.max(0, interpolatePosition(pairs, src.scroller.scrollTop))),
      );
      if (Math.abs(peer.scroller.scrollTop - target) > 1) {
        peer.scroller.scrollTop = target;
      }
    }
  };

  const schedule = (state: PaneState): void => {
    const win = state.target.scroller.ownerDocument.defaultView;
    if (typeof win?.requestAnimationFrame !== "function") {
      syncFrom(state);
      return;
    }
    if (state.frame) return;
    state.frame = win.requestAnimationFrame(() => {
      state.frame = 0;
      syncFrom(state);
    });
  };

  const attach = (state: PaneState): void => {
    if (state.listeners.length) return;
    const scroller = state.target.scroller;

    const becomeMaster: EventListener = () => {
      master = state;
    };
    for (const type of USER_INPUT_EVENTS) {
      scroller.addEventListener(type, becomeMaster, { passive: true });
      state.listeners.push([type, becomeMaster]);
    }

    const onScroll: EventListener = () => {
      // 只有主控端的滚动才向外同步；对端被程序写入产生的 scroll 回声直接忽略
      if (master !== state) return;
      schedule(state);
    };
    scroller.addEventListener("scroll", onScroll, { passive: true });
    state.listeners.push(["scroll", onScroll]);
  };

  const detach = (state: PaneState): void => {
    for (const [type, fn] of state.listeners) {
      state.target.scroller.removeEventListener(type, fn);
    }
    state.listeners = [];
    if (state.frame) {
      state.target.scroller.ownerDocument.defaultView?.cancelAnimationFrame?.(state.frame);
      state.frame = 0;
    }
  };

  return {
    start() {
      if (started) return;
      started = true;
      for (const state of states) attach(state);
      if (master) syncFrom(master);
    },
    stop() {
      started = false;
      for (const state of states) detach(state);
      if (invalidateFrame) {
        cancelAnimationFrame(invalidateFrame);
        invalidateFrame = 0;
      }
    },
    dispose() {
      this.stop();
      states.length = 0;
      master = null;
    },
    invalidate() {
      // 内容高度变化后按当前主控端重新对齐（合并到下一帧，避免频繁更新时重复计算）
      if (!started || !master || invalidateFrame) return;
      invalidateFrame = requestAnimationFrame(() => {
        invalidateFrame = 0;
        if (started && master) syncFrom(master);
      });
    },
    resync(from?: HTMLElement) {
      const source =
        (from &&
          states.find((s) => s.target.scroller === from || s.target.content === from)) ||
        master ||
        states[0];
      if (source) syncFrom(source);
    },
  };
}
