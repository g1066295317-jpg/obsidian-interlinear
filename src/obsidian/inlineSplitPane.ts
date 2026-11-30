// SPDX-License-Identifier: AGPL-3.0-or-later
// Interlinear for Obsidian — 原窗口内嵌双栏对照视图（不新开标签页、不拆分 Obsidian 窗口）
//
// 在当前文档视图容器内部直接以左右 50% / 50% 双滚动窗格呈现：
// - 左侧为原文区（自动锁 source-only），右侧为紧邻内嵌的译文镜像窗格（自动锁 target-only）；
// - 采用基于 key 的增量 DOM Patch 更新机制（绝不整棵清空重建 DOM），
//   彻底消除右侧滑动时因左侧懒加载或译文更新导致右侧滚动条被浏览器重置或抢占的问题；
// - 支持阅读视图（Markdown Reading View）、PDF 阅读模式（Zotero SDT）以及实时预览（Live Preview）。

import { SOURCE_CLASS, TRANSLATION_CLASS } from "../readerHighlight";
import { createScrollSync, type ScrollSyncHandle } from "../readerScrollSync";
import { renderTranslationFragment } from "../translationFormat";
import { getString } from "../utils/locale";
import { applyDynamicStyles, type DocumentSession } from "./documentSession";
import type { LivePreviewSession } from "./livePreviewSession";

function getMirrorBlockKey(el: HTMLElement, idx: number): string {
  if (el.classList.contains(TRANSLATION_CLASS)) {
    return `tr:${el.dataset.sourceRefPath || idx}`;
  }
  if (el.dataset.refPath) {
    return `src:${el.dataset.refPath}`;
  }
  if (el.id) {
    return `id:${el.id}`;
  }
  return `idx:${idx}`;
}

function getMirrorBlockSignature(el: HTMLElement): string {
  if (el.classList.contains(TRANSLATION_CLASS)) {
    const state = el.classList.contains("is-done")
      ? "done"
      : el.classList.contains("is-error")
        ? "err"
        : el.classList.contains("is-paused")
          ? "paused"
          : "load";
    return `${state}:${el.dataset.translationText || el.textContent || ""}`;
  }
  if (el.classList.contains("sdt-source-crop")) {
    const cropState = el.dataset.sourceCropState || "";
    const firstImg = el.querySelector("img");
    const srcLen = firstImg?.getAttribute("src")?.length || 0;
    return `sdt-crop:${cropState}:${srcLen}`;
  }
  if (el.classList.contains("interlinear-pdf-crop")) {
    const firstImg = el.querySelector("img");
    const srcLen = firstImg?.getAttribute("src")?.length || 0;
    return `pdf-crop:${el.classList.contains("is-pending") ? "p" : "r"}:${srcLen}`;
  }
  return `node:${(el.textContent || "").length}`;
}

export class InlineSplitPane {
  private hostContainerEl: HTMLElement;
  private paneEl: HTMLElement;
  private scrollerEl: HTMLElement;
  private mirrorRootEl: HTMLElement;
  private sourceSession: DocumentSession | null = null;
  private liveSession: LivePreviewSession | null = null;
  private scrollSync: ScrollSyncHandle | null = null;
  private liveScrollCleanup: (() => void) | null = null;
  private resizeCleanup: (() => void) | null = null;
  private nodeByKey = new Map<string, { el: HTMLElement; sig: string }>();

  constructor(viewContentEl: HTMLElement) {
    this.hostContainerEl = viewContentEl;
    const doc = viewContentEl.ownerDocument;

    this.hostContainerEl.classList.add("interlinear-inline-split-host");

    // 可拖拽分隔条（支持微调左右比例）
    const divider = doc.createElement("div");
    divider.className = "interlinear-inline-split-divider";
    divider.title = "拖动调整左右比例";

    this.paneEl = doc.createElement("div");
    this.paneEl.className = "interlinear-inline-split-pane";

    this.scrollerEl = doc.createElement("div");
    this.scrollerEl.className = "interlinear-mirror-scroller";

    this.mirrorRootEl = doc.createElement("div");
    this.mirrorRootEl.className =
      "interlinear-root interlinear-mirror-root markdown-preview-section";
    this.mirrorRootEl.setAttribute("data-interlinear-display", "target-only");

    this.scrollerEl.appendChild(this.mirrorRootEl);
    this.paneEl.appendChild(divider);
    this.paneEl.appendChild(this.scrollerEl);
    this.hostContainerEl.appendChild(this.paneEl);

    // 绑定拖拽宽度调整
    const onPointerDown = (e: PointerEvent) => {
      e.preventDefault();
      divider.setPointerCapture?.(e.pointerId);
      const startX = e.clientX;
      const hostWidth = Math.max(300, this.hostContainerEl.clientWidth);
      const startPaneWidth = this.paneEl.getBoundingClientRect().width;

      const onMove = (ev: PointerEvent) => {
        const delta = startX - ev.clientX;
        const nextPct = Math.min(72, Math.max(28, ((startPaneWidth + delta) / hostWidth) * 100));
        this.paneEl.style.flex = `0 0 ${nextPct.toFixed(2)}%`;
      };
      const onUp = () => {
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", onUp);
      };
      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", onUp);
    };
    divider.addEventListener("pointerdown", onPointerDown);
    this.resizeCleanup = () => {
      divider.removeEventListener("pointerdown", onPointerDown);
    };

    applyDynamicStyles(doc);
    this.renderEmptyHint();
  }

  getMirrorRoot(): HTMLElement {
    return this.mirrorRootEl;
  }

  getScroller(): HTMLElement {
    return this.scrollerEl;
  }

  bindSession(session: DocumentSession): void {
    this.detachBindings();
    this.sourceSession = session;
    this.syncFromSource();

    this.scrollSync = createScrollSync([
      { scroller: session.host.scroller, content: session.host.contentRoot },
      { scroller: this.scrollerEl, content: this.mirrorRootEl },
    ]);
    this.scrollSync.start();
  }

  bindLiveSession(session: LivePreviewSession): void {
    this.detachBindings();
    this.liveSession = session;
    this.syncFromSource();

    const cmScroller = session.host.markdownView.containerEl.querySelector(
      ".cm-scroller",
    ) as HTMLElement | null;
    if (cmScroller) {
      let suppressUntil = 0;
      const syncRatio = (from: HTMLElement, to: HTMLElement) => {
        if (Date.now() < suppressUntil) return;
        const maxFrom = Math.max(1, from.scrollHeight - from.clientHeight);
        const maxTo = Math.max(0, to.scrollHeight - to.clientHeight);
        const ratio = Math.min(1, Math.max(0, from.scrollTop / maxFrom));
        suppressUntil = Date.now() + 80;
        to.scrollTop = Math.round(ratio * maxTo);
      };
      const mirrorScroller = this.scrollerEl;
      const onLeft = () => syncRatio(cmScroller, mirrorScroller);
      const onRight = () => syncRatio(mirrorScroller, cmScroller);
      cmScroller.addEventListener("scroll", onLeft, { passive: true });
      mirrorScroller.addEventListener("scroll", onRight, { passive: true });
      this.liveScrollCleanup = () => {
        cmScroller.removeEventListener("scroll", onLeft);
        mirrorScroller.removeEventListener("scroll", onRight);
      };
    }
  }

  private detachBindings(): void {
    this.scrollSync?.dispose();
    this.scrollSync = null;
    this.liveScrollCleanup?.();
    this.liveScrollCleanup = null;
    this.sourceSession = null;
    this.liveSession = null;
    this.nodeByKey.clear();
  }

  private renderEmptyHint(): void {
    this.nodeByKey.clear();
    this.mirrorRootEl.textContent = "";
    const empty = this.mirrorRootEl.ownerDocument.createElement("div");
    empty.className = "interlinear-mirror-empty";
    empty.textContent = getString("obsidian-mirror-waiting");
    this.mirrorRootEl.appendChild(empty);
  }

  /**
   * 增量原位 Patch 右侧镜像 DOM：
   * 只更新文本或图片发生变化的那一个节点，绝不销毁未变节点，从而让右侧滚动容器的惯性滚动与用户拖拽 100% 稳定。
   */
  syncFromSource(): void {
    const doc = this.mirrorRootEl.ownerDocument;
    applyDynamicStyles(doc);

    if (this.liveSession) {
      const pairs = this.liveSession.collectPairsForExport();
      const translated = pairs.filter((p) => !!p.translation);
      if (!translated.length) {
        this.renderEmptyHint();
        return;
      }
      this.mirrorRootEl.querySelector(".interlinear-mirror-empty")?.remove();
      const seenKeys = new Set<string>();
      for (const pair of translated) {
        const key = `live:${pair.refPath}`;
        const sig = pair.translation;
        seenKeys.add(key);
        const existing = this.nodeByKey.get(key);
        if (existing && existing.sig === sig && existing.el.isConnected) {
          continue;
        }
        const block = existing?.el ?? doc.createElement("div");
        block.className = `${TRANSLATION_CLASS} is-done`;
        block.dataset.sourceRefPath = pair.refPath;
        block.dataset.translationText = pair.translation;
        block.textContent = "";
        block.append(renderTranslationFragment(doc, pair.translation));
        if (!block.isConnected) {
          this.mirrorRootEl.appendChild(block);
        }
        this.nodeByKey.set(key, { el: block, sig });
      }
      for (const [k, entry] of Array.from(this.nodeByKey.entries())) {
        if (!seenKeys.has(k)) {
          entry.el.remove();
          this.nodeByKey.delete(k);
        }
      }
      return;
    }

    if (!this.sourceSession) return;
    const srcRoot = this.sourceSession.host.contentRoot;
    const rawBlocks = Array.from(
      srcRoot.querySelectorAll(
        `.${TRANSLATION_CLASS}, .${SOURCE_CLASS}, figure.sdt-source-crop, .interlinear-pdf-crop`,
      ),
    ) as HTMLElement[];

    const targetBlocks: HTMLElement[] = [];
    for (const el of rawBlocks) {
      if (el.classList.contains(TRANSLATION_CLASS)) {
        targetBlocks.push(el);
      } else if (
        el.classList.contains("sdt-source-crop") ||
        el.classList.contains("interlinear-pdf-crop")
      ) {
        targetBlocks.push(el);
      } else if (
        el.classList.contains(SOURCE_CLASS) &&
        !el.classList.contains("interlinear-pdf-slice") &&
        el.querySelector("figure, table, img, svg, canvas, video, .math-block")
      ) {
        targetBlocks.push(el);
      }
    }

    if (!targetBlocks.length) {
      this.renderEmptyHint();
      return;
    }

    this.mirrorRootEl.querySelector(".interlinear-mirror-empty")?.remove();

    const nextKeys = new Set<string>();
    let cursor: ChildNode | null = this.mirrorRootEl.firstChild;

    for (let i = 0; i < targetBlocks.length; i++) {
      const srcEl = targetBlocks[i];
      const key = getMirrorBlockKey(srcEl, i);
      const sig = getMirrorBlockSignature(srcEl);
      nextKeys.add(key);

      const cached = this.nodeByKey.get(key);
      if (cached && cached.el.isConnected) {
        if (cached.sig !== sig) {
          const freshClone = doc.importNode(srcEl, true) as HTMLElement;
          freshClone.dataset.mirrorKey = key;
          this.mirrorRootEl.replaceChild(freshClone, cached.el);
          this.nodeByKey.set(key, { el: freshClone, sig });
          cursor = freshClone.nextSibling;
        } else {
          if (cached.el !== cursor) {
            this.mirrorRootEl.insertBefore(cached.el, cursor);
          }
          cursor = cached.el.nextSibling;
        }
      } else {
        const cloned = doc.importNode(srcEl, true) as HTMLElement;
        cloned.dataset.mirrorKey = key;
        this.mirrorRootEl.insertBefore(cloned, cursor);
        this.nodeByKey.set(key, { el: cloned, sig });
      }
    }

    for (const [key, entry] of Array.from(this.nodeByKey.entries())) {
      if (!nextKeys.has(key)) {
        entry.el.remove();
        this.nodeByKey.delete(key);
      }
    }

    // 仅通知滚动同步器锚点缓存失效，不要在后台刷新时主动强行跳转滚动条
    this.scrollSync?.invalidate();
  }

  dispose(): void {
    this.detachBindings();
    this.resizeCleanup?.();
    this.resizeCleanup = null;
    this.paneEl.remove();
    this.hostContainerEl.classList.remove("interlinear-inline-split-host");
  }
}
