// SPDX-License-Identifier: AGPL-3.0-or-later
// Interlinear for Obsidian — 单文档翻译会话与视口优先并发调度引擎

import { Notice } from "obsidian";
import { buildTranslationCSS } from "../appearance";
import { CancellationToken } from "../cancellationToken";
import {
  buildDisplayModeCSS,
  DISPLAY_MODES,
  type DisplayMode,
} from "../displayMode";
import { delay } from "../platform/http";
import { GoogleThrottleError } from "../providers/google";
import { SOURCE_CLASS, TRANSLATION_CLASS } from "../readerHighlight";
import {
  transition as transitionToggleState,
  type ToggleEffect,
  type ToggleEvent,
  type ToggleState,
} from "../readerToggle";
import {
  getAppearance,
  getAutoTranslateOnOpen,
  getCacheEngineTag,
  getDisplayMode,
  getMaxConsecutiveErrors,
  getRequestGapMs,
  getScopeBody,
  getScopeCaptions,
  getScopeListItems,
  getScopeNotes,
  getScopeTitles,
  getSkipLastPages,
  getSkipReferences,
  getTargetLanguage,
  setDisplayMode,
} from "../settings";
import { getCachedTranslation, hasAnyCachedForDocument } from "../translationCache";
import { fnv1aHash } from "../translationCacheKey";
import { renderTranslationFragment } from "../translationFormat";
import {
  getEffectiveConcurrency,
  isCancellationError,
  packParagraphsForTranslation,
  translateParagraphBatch,
  translateParagraphText,
} from "../translationService";
import { getString } from "../utils/locale";
import { logError, redactForDisplay } from "../utils/log";
import { attachReaderInteractions, type ReaderInteractionHandle } from "./readerInteractions";

export const STYLE_ELEMENT_ID = "interlinear-dynamic-styles";
const MAX_THROTTLE_RETRIES = 3;
const MAX_COOLDOWN_MS = 60_000;
const REFERENCE_HEADING_RE = /^(?:references|bibliography|works cited|文献|参考文献|引用文献)$/iu;

export interface ParagraphItem {
  element: HTMLElement;
  refPath: string;
  text: string;
  pageIndex?: number;
}

export interface SessionSnapshot {
  toggleState: ToggleState;
  displayMode: DisplayMode;
  done: number;
  total: number;
  running: boolean;
  splitActive: boolean;
}

export interface DocumentSessionHost {
  docKey: string;
  title: string;
  contentRoot: HTMLElement;
  scroller: HTMLElement;
  isPdfMode?: boolean;
  totalPages?: number;
  getExtraRoots?: () => HTMLElement[];
  getExtraScrollers?: () => HTMLElement[];
  onStateChange?: (snapshot: SessionSnapshot) => void;
  onMirrorDirty?: () => void;
}

/** 注入或刷新全局/文档动态外观与布局样式 */
export function applyDynamicStyles(doc: Document): void {
  const appearance = getAppearance();
  const targetLang = getTargetLanguage();
  const css = [
    buildTranslationCSS(TRANSLATION_CLASS, appearance, "reader", {
      targetLanguage: targetLang,
      sourceClassName: SOURCE_CLASS,
    }),
    buildDisplayModeCSS(TRANSLATION_CLASS, SOURCE_CLASS, appearance.paragraphSpacing),
  ].join("\n");

  let styleEl = doc.getElementById(STYLE_ELEMENT_ID) as HTMLStyleElement | null;
  if (!styleEl) {
    styleEl = doc.createElement("style");
    styleEl.id = STYLE_ELEMENT_ID;
    doc.head.appendChild(styleEl);
  }
  if (styleEl.textContent !== css) {
    styleEl.textContent = css;
  }
}

function normalizeParagraphText(el: HTMLElement): string {
  if (typeof el.dataset.sourceText === "string" && el.dataset.sourceText.trim()) {
    return el.dataset.sourceText.replace(/\s+/gu, " ").trim();
  }
  const clone = el.cloneNode(true) as HTMLElement;
  // 剔除行内译文残留和折叠图标等非正文元素
  for (const garbage of Array.from(
    clone.querySelectorAll(`.${TRANSLATION_CLASS}, .heading-collapse-indicator, .list-collapse-indicator, .copy-code-button`),
  )) {
    garbage.remove();
  }
  return (clone.textContent || "").replace(/\s+/gu, " ").trim();
}

function buildScopeSelector(): string {
  const parts: string[] = [];
  if (getScopeBody()) parts.push("p");
  if (getScopeTitles()) parts.push("h1", "h2", "h3", "h4", "h5", "h6");
  if (getScopeCaptions()) parts.push("figcaption");
  if (getScopeListItems()) parts.push("li");
  if (getScopeNotes()) parts.push("blockquote", "aside.sdt-note");
  return parts.join(", ");
}

function isHiddenElement(el: HTMLElement): boolean {
  if (el.hidden) return true;
  if (el.getAttribute("aria-hidden") === "true") return true;
  if (el.closest(".frontmatter, .metadata-container, .mod-header, pre, .interlinear-skip")) {
    return true;
  }
  return false;
}

export class DocumentSession {
  readonly host: DocumentSessionHost;
  private toggleState: ToggleState = "empty";
  private displayMode: DisplayMode = getDisplayMode();
  private preSplitDisplayMode: DisplayMode | null = null;
  private splitActive = false;
  private activeToken: CancellationToken | null = null;
  private doneCount = 0;
  private totalCount = 0;
  private interactions: ReaderInteractionHandle | null = null;
  private mutationObserver: MutationObserver | null = null;
  private scrollResortTimer: ReturnType<typeof setTimeout> | null = null;
  private mirrorTimer: ReturnType<typeof setTimeout> | null = null;
  private disposed = false;

  /** 同段落防重入 Promise 缓存 */
  private inflightByRef = new Map<string, Promise<string>>();
  /** 内存级当前文档已翻译结果（用于 Obsidian 虚拟滚动重渲染时即时回填） */
  private renderedTranslations = new Map<string, string>();
  private toastEl: HTMLElement | null = null;
  private toastTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(host: DocumentSessionHost) {
    this.host = host;
    this.initRoot();
  }

  private initRoot(): void {
    const root = this.host.contentRoot;
    root.classList.add("interlinear-root");
    root.setAttribute("data-interlinear-display", this.displayMode);
    applyDynamicStyles(root.ownerDocument);

    this.interactions = attachReaderInteractions(root, {
      getRoots: () => this.getAllRoots(),
      isHidden: () => this.toggleState === "hidden" || this.toggleState === "hidden-paused",
      onShowTranslations: () => this.showTranslations(),
      onTranslateParagraph: (el, opts) => this.translateSingleParagraph(el, opts),
      onTranslateSelection: (text) =>
        translateParagraphText(text, { docKey: this.host.docKey }),
      onToggleRun: () => this.handleToggleClick(),
      onCycleDisplayMode: () => this.cycleDisplayMode(),
    });

    // 监听 Obsidian 视图重渲染（如滚动懒加载区块）并自动标记与回填已有译文
    this.mutationObserver = new MutationObserver(() => {
      if (this.disposed) return;
      this.tagSourceParagraphs();
      if (
        this.toggleState === "shown" ||
        this.toggleState === "shown-paused" ||
        this.toggleState === "running"
      ) {
        this.restoreRenderedBlocks();
      }
      this.scheduleMirrorSync();
    });
    this.mutationObserver.observe(root, { childList: true, subtree: true });

    this.tagSourceParagraphs();
  }

  private getAllRoots(): HTMLElement[] {
    const extras = this.host.getExtraRoots ? this.host.getExtraRoots() : [];
    return [this.host.contentRoot, ...extras].filter((el) => !!el?.isConnected);
  }

  getSnapshot(): SessionSnapshot {
    return {
      toggleState: this.toggleState,
      displayMode: this.displayMode,
      done: this.doneCount,
      total: this.totalCount,
      running: this.toggleState === "running",
      splitActive: this.splitActive,
    };
  }

  private emitState(): void {
    this.host.onStateChange?.(this.getSnapshot());
  }

  /** 通知分屏镜像视图同步（例如 SDT 公式/图表异步裁剪加载完成时调用） */
  notifyMirrorDirty(): void {
    this.scheduleMirrorSync();
  }

  private scheduleMirrorSync(): void {
    if (!this.splitActive || !this.host.onMirrorDirty) return;
    if (this.mirrorTimer) clearTimeout(this.mirrorTimer);
    this.mirrorTimer = setTimeout(() => {
      this.mirrorTimer = null;
      this.host.onMirrorDirty?.();
    }, 150);
  }

  /** 为文档中的所有合法源段落分配稳定的 data-ref-path 标识 */
  tagSourceParagraphs(): ParagraphItem[] {
    const root = this.host.contentRoot;
    const selector = buildScopeSelector();
    if (!selector) return [];

    const candidates = Array.from(root.querySelectorAll(selector)) as HTMLElement[];
    const seenHashCounts = new Map<string, number>();
    const items: ParagraphItem[] = [];
    const skipRefs = getSkipReferences();
    const skipLastPages = this.host.isPdfMode ? getSkipLastPages() : 0;
    const totalPages = this.host.totalPages || 0;
    let inReferencesSection = false;

    for (const el of candidates) {
      if (el.classList.contains(TRANSLATION_CLASS)) continue;
      if (el.closest(`.${TRANSLATION_CLASS}`)) continue;
      if (isHiddenElement(el)) continue;

      const tag = el.tagName.toLowerCase();
      // 跳过包含子 <p> 的 <li>，防止父子重复翻译
      if (tag === "li" && el.querySelector("p")) continue;
      // 跳过包含子 <p> 的 <blockquote>，避免双重翻译
      if (tag === "blockquote" && el.querySelector("p")) continue;

      // 跳过 Zotero SDT 原生标记的参考文献条目
      if (skipRefs && (el.classList.contains("sdt-reference") || el.closest(".sdt-reference"))) {
        continue;
      }

      const text = normalizeParagraphText(el);
      if (text.length < 2) continue;

      // 参考文献章节检测
      if (skipRefs && /^h[1-6]$/.test(tag)) {
        if (REFERENCE_HEADING_RE.test(text)) {
          inReferencesSection = true;
          continue;
        } else if (inReferencesSection && (tag === "h1" || tag === "h2")) {
          inReferencesSection = false;
        }
      }
      if (skipRefs && inReferencesSection) continue;

      // PDF 末尾页跳过
      let pageIndex: number | undefined;
      if (this.host.isPdfMode) {
        const rawPage = el.dataset.page || (el.closest("[data-page-index]") as HTMLElement | null)?.dataset.pageIndex;
        if (rawPage) {
          pageIndex = Number(rawPage);
          if (
            skipLastPages > 0 &&
            totalPages > skipLastPages &&
            Number.isFinite(pageIndex) &&
            pageIndex > totalPages - skipLastPages
          ) {
            continue;
          }
        }
      }

      // 如果节点已携带 Zotero SDT 官方 data-ref-path（如 "0", "1", "15.2"），直接复用以保持 SDT 锚点一致
      let refPath = el.dataset.refPath;
      if (!refPath || refPath.includes("#")) {
        const fp = `${tag}:${fnv1aHash(text)}`;
        const occ = seenHashCounts.get(fp) || 0;
        seenHashCounts.set(fp, occ + 1);
        refPath = `${fp}#${occ}`;
        el.dataset.refPath = refPath;
      }

      el.classList.add(SOURCE_CLASS);
      items.push({ element: el, refPath, text, pageIndex });
    }
    return items;
  }

  /** 应用自动翻译策略（打开文档时调用） */
  async runAutoTranslateIfConfigured(): Promise<void> {
    const mode = getAutoTranslateOnOpen();
    if (mode === "off") return;

    const items = this.tagSourceParagraphs();
    if (!items.length) return;

    const engineTag = getCacheEngineTag();
    const targetLang = getTargetLanguage();

    if (mode === "cached") {
      const hasAny = hasAnyCachedForDocument(
        engineTag,
        this.host.docKey,
        items.map((i) => i.text),
        targetLang,
      );
      if (!hasAny) return;
      let filled = 0;
      for (const item of items) {
        const cached = getCachedTranslation(engineTag, this.host.docKey, item.text, targetLang);
        if (cached) {
          this.renderBlockForSource(item.element, item.refPath, cached, "done");
          this.renderedTranslations.set(item.refPath, cached);
          filled++;
        }
      }
      if (filled > 0) {
        this.doneCount = filled;
        this.totalCount = items.length;
        this.toggleState = filled >= items.length ? "shown" : "shown-paused";
        this.emitState();
      }
      return;
    }

    if (mode === "always") {
      await this.startFullTranslation(false);
    }
  }

  /** 刷新外观点样式 */
  refreshAppearance(): void {
    applyDynamicStyles(this.host.contentRoot.ownerDocument);
    this.scheduleMirrorSync();
  }

  getDisplayMode(): DisplayMode {
    return this.displayMode;
  }

  setMode(mode: DisplayMode, persist = true): void {
    this.displayMode = mode;
    if (persist && !this.splitActive) {
      setDisplayMode(mode);
    }
    if (!this.splitActive) {
      this.host.contentRoot.setAttribute("data-interlinear-display", mode);
    }
    this.emitState();
  }

  cycleDisplayMode(): void {
    const idx = DISPLAY_MODES.indexOf(this.displayMode);
    const next = DISPLAY_MODES[(idx + 1) % DISPLAY_MODES.length];
    this.setMode(next, true);
  }

  /** 左右分屏状态控制（左侧锁 source-only，右侧镜像锁 target-only） */
  setSplitActive(active: boolean): void {
    if (this.splitActive === active) return;
    this.splitActive = active;
    if (active) {
      this.preSplitDisplayMode = this.displayMode;
      this.host.contentRoot.setAttribute("data-interlinear-display", "source-only");
    } else {
      const restore = this.preSplitDisplayMode ?? getDisplayMode();
      this.preSplitDisplayMode = null;
      this.displayMode = restore;
      this.host.contentRoot.setAttribute("data-interlinear-display", restore);
    }
    this.emitState();
  }

  /** 状态机驱动的主工具栏开关点击 */
  async handleToggleClick(): Promise<void> {
    const next = transitionToggleState(this.toggleState, "toggle");
    this.toggleState = next.state;
    this.emitState();
    await this.executeToggleEffects(next.effects);
  }

  private dispatchToggleEvent(event: ToggleEvent): void {
    const next = transitionToggleState(this.toggleState, event);
    this.toggleState = next.state;
    this.emitState();
  }

  private async executeToggleEffects(effects: ToggleEffect[]): Promise<void> {
    for (const effect of effects) {
      if (effect === "clear-translations") {
        this.clearAllBlocks();
      } else if (effect === "pause-run") {
        this.cancelActiveRun();
      } else if (effect === "hide") {
        this.setBlocksVisible(false);
      } else if (effect === "show") {
        this.setBlocksVisible(true);
      } else if (effect === "start-run" || effect === "resume-run") {
        await this.startFullTranslation(false);
      }
    }
  }

  showTranslations(): void {
    if (this.toggleState === "hidden" || this.toggleState === "hidden-paused") {
      void this.handleToggleClick();
    } else {
      this.setBlocksVisible(true);
    }
  }

  private setBlocksVisible(visible: boolean): void {
    const root = this.host.contentRoot;
    if (visible) {
      root.classList.remove("interlinear-hidden");
      this.restoreRenderedBlocks();
    } else {
      root.classList.add("interlinear-hidden");
    }
    this.scheduleMirrorSync();
  }

  /** 仅进入单段翻译模式（不触发全文请求） */
  enterParagraphMode(): void {
    this.tagSourceParagraphs();
    this.host.contentRoot.classList.remove("interlinear-hidden");
    new Notice(getString("interaction-help"), 4500);
  }

  /** 强制重新翻译全文（取消旧任务、清除旧译文/错误块，可选择是否忽略缓存） */
  async retranslateAll(force = false): Promise<void> {
    this.cancelActiveRun();
    this.clearAllBlocks();
    this.renderedTranslations.clear();
    this.dispatchToggleEvent("reset");
    await this.startFullTranslation(force);
  }

  cancelActiveRun(): void {
    if (this.activeToken) {
      this.activeToken.cancel();
      this.activeToken = null;
    }
    if (this.scrollResortTimer) {
      clearTimeout(this.scrollResortTimer);
      this.scrollResortTimer = null;
    }
  }

  cancelByUser(): void {
    this.cancelActiveRun();
    // 将仍在加载中的块标记为暂停可重试
    for (const block of Array.from(
      this.host.contentRoot.querySelectorAll(`.${TRANSLATION_CLASS}.is-loading`),
    ) as HTMLElement[]) {
      block.classList.remove("is-loading");
      block.classList.add("is-paused");
      block.setAttribute("role", "button");
      block.setAttribute("tabindex", "0");
      block.title = getString("paragraph-retry-title");
      block.textContent = getString("paragraph-paused");
    }
    this.dispatchToggleEvent("run-cancelled");
    this.scheduleMirrorSync();
  }

  private clearAllBlocks(): void {
    for (const block of Array.from(
      this.host.contentRoot.querySelectorAll(`.${TRANSLATION_CLASS}`),
    )) {
      block.remove();
    }
    this.scheduleMirrorSync();
  }

  private findBlockForSource(sourceEl: HTMLElement, refPath: string): HTMLElement | null {
    const next = sourceEl.nextElementSibling as HTMLElement | null;
    if (
      next &&
      next.classList.contains(TRANSLATION_CLASS) &&
      next.dataset.sourceRefPath === refPath
    ) {
      return next;
    }
    const escaped = refPath.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
    return this.host.contentRoot.querySelector(
      `.${TRANSLATION_CLASS}[data-source-ref-path="${escaped}"]`,
    ) as HTMLElement | null;
  }

  private ensureBlock(sourceEl: HTMLElement, refPath: string): HTMLElement {
    let block = this.findBlockForSource(sourceEl, refPath);
    if (!block) {
      const doc = sourceEl.ownerDocument;
      block = doc.createElement("div");
      block.className = TRANSLATION_CLASS;
      block.dataset.sourceRefPath = refPath;
      // 放在源段落之后作为兄弟节点，严禁包裹源段落
      if (sourceEl.tagName.toLowerCase() === "li") {
        sourceEl.appendChild(block);
      } else {
        sourceEl.insertAdjacentElement("afterend", block);
      }
    }
    return block;
  }

  private renderBlockForSource(
    sourceEl: HTMLElement,
    refPath: string,
    text: string,
    state: "loading" | "done" | "error" | "paused",
  ): HTMLElement {
    const block = this.ensureBlock(sourceEl, refPath);
    block.classList.remove("is-loading", "is-done", "is-error", "is-paused");
    block.classList.add(`is-${state}`);
    block.removeAttribute("role");
    block.removeAttribute("tabindex");
    block.removeAttribute("title");

    if (state === "done") {
      block.dataset.translationText = text;
      block.textContent = "";
      block.append(renderTranslationFragment(sourceEl.ownerDocument, text));
    } else if (state === "error" || state === "paused") {
      delete block.dataset.translationText;
      block.setAttribute("role", "button");
      block.setAttribute("tabindex", "0");
      block.title = getString("paragraph-retry-title");
      block.textContent = text;
    } else {
      delete block.dataset.translationText;
      block.textContent = text;
    }

    this.scheduleMirrorSync();
    return block;
  }

  private restoreRenderedBlocks(): void {
    if (!this.renderedTranslations.size) return;
    const sources = Array.from(
      this.host.contentRoot.querySelectorAll(`[data-ref-path]:not(.${TRANSLATION_CLASS})`),
    ) as HTMLElement[];
    for (const sourceEl of sources) {
      const refPath = sourceEl.dataset.refPath;
      if (!refPath) continue;
      const text = this.renderedTranslations.get(refPath);
      if (!text) continue;
      const existing = this.findBlockForSource(sourceEl, refPath);
      if (!existing || !existing.classList.contains("is-done")) {
        this.renderBlockForSource(sourceEl, refPath, text, "done");
      }
    }
  }

  /** 单段翻译 / 收起切换 / 强制重译 */
  async translateSingleParagraph(
    sourceEl: HTMLElement,
    options: { force?: boolean; toggle?: boolean } = {},
  ): Promise<void> {
    this.host.contentRoot.classList.remove("interlinear-hidden");
    const refPath = sourceEl.dataset.refPath;
    if (!refPath) return;

    const existing = this.findBlockForSource(sourceEl, refPath);
    if (options.toggle && !options.force && existing && existing.classList.contains("is-done")) {
      existing.remove();
      this.renderedTranslations.delete(refPath);
      this.scheduleMirrorSync();
      return;
    }

    const text = normalizeParagraphText(sourceEl);
    if (text.length < 2) return;

    // 复用进行中的同段请求，不重复发包
    const inflight = this.inflightByRef.get(refPath);
    if (inflight && !options.force) {
      this.renderBlockForSource(sourceEl, refPath, getString("paragraph-translating"), "loading");
      try {
        const result = await inflight;
        this.renderedTranslations.set(refPath, result);
        this.renderBlockForSource(sourceEl, refPath, result, "done");
      } catch (err) {
        this.renderBlockForSource(
          sourceEl,
          refPath,
          getString("paragraph-translate-failed", { args: { detail: redactForDisplay(err) } }),
          "error",
        );
      }
      return;
    }

    this.renderBlockForSource(sourceEl, refPath, getString("paragraph-translating"), "loading");
    const promise = translateParagraphText(text, {
      docKey: this.host.docKey,
      force: options.force,
    });
    this.inflightByRef.set(refPath, promise);

    try {
      const translated = await promise;
      this.renderedTranslations.set(refPath, translated);
      this.renderBlockForSource(sourceEl, refPath, translated, "done");
      if (this.toggleState === "empty") {
        this.toggleState = "shown-paused";
        this.emitState();
      }
    } catch (err) {
      logError(err);
      const msg = getString("paragraph-translate-failed", {
        args: { detail: redactForDisplay(err) },
      });
      this.renderBlockForSource(sourceEl, refPath, msg, "error");
      this.showErrorToast(msg);
    } finally {
      if (this.inflightByRef.get(refPath) === promise) {
        this.inflightByRef.delete(refPath);
      }
    }
  }

  /** 计算段落距离当前视口顶部的绝对距离（视口内优先） */
  private viewportDistance(el: HTMLElement): number {
    const scrollerRect = this.host.scroller.getBoundingClientRect();
    const rect = el.getBoundingClientRect();
    if (rect.bottom >= scrollerRect.top && rect.top <= scrollerRect.bottom) {
      // 视口内段落按自上而下顺序优先
      return Math.max(0, rect.top - scrollerRect.top);
    }
    if (rect.top > scrollerRect.bottom) {
      return 10_000 + (rect.top - scrollerRect.bottom);
    }
    return 50_000 + (scrollerRect.top - rect.bottom);
  }

  /** 全文视口优先并发调度执行 */
  async startFullTranslation(force = false): Promise<void> {
    this.cancelActiveRun();
    this.host.contentRoot.classList.remove("interlinear-hidden");

    const allItems = this.tagSourceParagraphs();
    if (!allItems.length) {
      this.showErrorToast(getString("error-no-paragraphs"));
      this.dispatchToggleEvent("run-paused");
      return;
    }

    const token = new CancellationToken();
    this.activeToken = token;
    this.toggleState = "running";
    this.totalCount = allItems.length;
    this.doneCount = 0;

    const engineTag = getCacheEngineTag();
    const targetLang = getTargetLanguage();
    const pending: ParagraphItem[] = [];

    // 第一遍：直接瞬时命中缓存的段落
    for (const item of allItems) {
      if (!force) {
        const cached = getCachedTranslation(engineTag, this.host.docKey, item.text, targetLang);
        if (cached) {
          this.renderedTranslations.set(item.refPath, cached);
          this.renderBlockForSource(item.element, item.refPath, cached, "done");
          this.doneCount++;
          continue;
        }
      }
      this.renderBlockForSource(item.element, item.refPath, getString("paragraph-waiting"), "loading");
      pending.push(item);
    }

    this.emitState();

    if (!pending.length) {
      this.activeToken = null;
      this.dispatchToggleEvent("run-finished");
      return;
    }

    // 滚动时动态按视口重新排序未开始队列（>120 段时 400ms 节流）
    const sortPending = (): void => {
      pending.sort((a, b) => this.viewportDistance(a.element) - this.viewportDistance(b.element));
    };
    sortPending();

    const onScrollResort = (): void => {
      if (token.cancelled) return;
      if (pending.length <= 120) {
        sortPending();
        return;
      }
      if (this.scrollResortTimer) return;
      this.scrollResortTimer = setTimeout(() => {
        this.scrollResortTimer = null;
        if (!token.cancelled) sortPending();
      }, 400);
    };
    const extraScrollers = this.host.getExtraScrollers ? this.host.getExtraScrollers() : [];
    const allScrollers = [this.host.scroller, ...extraScrollers].filter((el) => !!el?.isConnected);
    for (const sc of allScrollers) {
      sc.addEventListener("scroll", onScrollResort, { passive: true });
    }

    const concurrency = getEffectiveConcurrency();
    const maxErrors = getMaxConsecutiveErrors();
    let consecutiveErrors = 0;
    let throttleRetries = 0;
    let pausedByErrors = false;
    let lastRequestStart = 0;

    const takeNextBatch = (): ParagraphItem[] | null => {
      if (!pending.length || pausedByErrors || token.cancelled) return null;
      // 每次从视口最近的剩余段落开始打包一批
      const packed = packParagraphsForTranslation(pending);
      if (!packed.length) return null;
      const batch = packed[0];
      const batchSet = new Set(batch);
      for (let i = pending.length - 1; i >= 0; i--) {
        if (batchSet.has(pending[i])) pending.splice(i, 1);
      }
      return batch;
    };

    const waitGap = async (): Promise<void> => {
      const gap = getRequestGapMs();
      if (gap <= 0) return;
      const now = Date.now();
      const wait = Math.max(0, lastRequestStart + gap - now);
      lastRequestStart = now + wait;
      if (wait > 0) await delay(wait);
    };

    const worker = async (): Promise<void> => {
      while (!token.cancelled && !pausedByErrors) {
        const batch = takeNextBatch();
        if (!batch || !batch.length) break;

        for (const item of batch) {
          this.renderBlockForSource(
            item.element,
            item.refPath,
            getString("paragraph-translating-progress", {
              args: { done: String(this.doneCount), total: String(this.totalCount) },
            }),
            "loading",
          );
        }

        await waitGap();
        if (token.cancelled || pausedByErrors) break;

        try {
          const sources = batch.map((b) => b.text);
          const batchPromise = translateParagraphBatch(sources, {
            docKey: this.host.docKey,
            force,
            token,
          });
          batch.forEach((item, idx) => {
            this.inflightByRef.set(
              item.refPath,
              batchPromise.then((arr) => arr[idx]),
            );
          });

          const results = await batchPromise;
          consecutiveErrors = 0;

          for (let i = 0; i < batch.length; i++) {
            const item = batch[i];
            this.inflightByRef.delete(item.refPath);
            this.renderedTranslations.set(item.refPath, results[i]);
            this.renderBlockForSource(item.element, item.refPath, results[i], "done");
            this.doneCount++;
          }
          this.emitState();
        } catch (err) {
          for (const item of batch) this.inflightByRef.delete(item.refPath);
          if (isCancellationError(err) || token.cancelled) break;

          // 429 免费服务全池限流冷却与倒计时自动续传
          if (err instanceof GoogleThrottleError && throttleRetries < MAX_THROTTLE_RETRIES) {
            throttleRetries++;
            const waitMs = Math.min(MAX_COOLDOWN_MS, Math.max(15_000, err.cooldownMs || 20_000));
            const seconds = Math.ceil(waitMs / 1000);
            const cooldownText = getString("paragraph-throttle-cooldown", {
              args: { seconds: String(seconds) },
            });
            for (const item of batch) {
              this.renderBlockForSource(item.element, item.refPath, cooldownText, "loading");
            }
            // 将本批放回队列头部，冷却后继续
            pending.unshift(...batch);
            await delay(waitMs);
            continue;
          }

          logError(err);
          consecutiveErrors++;
          const detail = redactForDisplay(err);
          const failMsg =
            err instanceof GoogleThrottleError
              ? getString("paragraph-throttle-stopped", { args: { detail } })
              : getString("paragraph-translate-failed", { args: { detail } });

          for (const item of batch) {
            this.renderBlockForSource(item.element, item.refPath, failMsg, "error");
          }
          this.showErrorToast(failMsg);

          if (consecutiveErrors >= maxErrors) {
            pausedByErrors = true;
            const pauseMsg =
              err instanceof GoogleThrottleError
                ? getString("paragraph-throttle-paused")
                : getString("paragraph-paused");
            for (const rest of pending) {
              this.renderBlockForSource(rest.element, rest.refPath, pauseMsg, "paused");
            }
            break;
          }
        }
      }
    };

    try {
      const workers = Array.from({ length: Math.max(1, concurrency) }, () => worker());
      await Promise.all(workers);
    } finally {
      for (const sc of allScrollers) {
        sc.removeEventListener("scroll", onScrollResort);
      }
      if (this.scrollResortTimer) {
        clearTimeout(this.scrollResortTimer);
        this.scrollResortTimer = null;
      }
      if (this.activeToken === token) {
        this.activeToken = null;
      }
    }

    if (token.cancelled) return;

    if (!pausedByErrors && this.doneCount >= this.totalCount) {
      this.dispatchToggleEvent("run-finished");
    } else {
      this.dispatchToggleEvent("run-paused");
    }
  }

  /** 非阻塞可复制错误浮层（12 秒自动消失） */
  showErrorToast(message: string): void {
    const doc = this.host.contentRoot.ownerDocument;
    if (this.toastTimer) {
      clearTimeout(this.toastTimer);
      this.toastTimer = null;
    }
    this.toastEl?.remove();

    const toast = doc.createElement("div");
    toast.className = "interlinear-error-toast";
    const textSpan = doc.createElement("span");
    textSpan.className = "interlinear-error-toast-text";
    textSpan.textContent = message;

    const closeBtn = doc.createElement("button");
    closeBtn.type = "button";
    closeBtn.className = "interlinear-error-toast-close";
    closeBtn.title = getString("error-notice-close");
    closeBtn.textContent = "×";
    closeBtn.addEventListener("click", () => {
      toast.remove();
      this.toastEl = null;
    });

    toast.append(textSpan, closeBtn);
    doc.body.appendChild(toast);
    this.toastEl = toast;

    this.toastTimer = setTimeout(() => {
      toast.remove();
      if (this.toastEl === toast) this.toastEl = null;
      this.toastTimer = null;
    }, 12_000);
  }

  /** 统计当前已完成的译文段数与未完成段数（供导出校验） */
  getExportCounts(): { done: number; unfinished: number } {
    const sources = this.tagSourceParagraphs();
    let done = 0;
    for (const s of sources) {
      const block = this.findBlockForSource(s.element, s.refPath);
      if (block && block.classList.contains("is-done")) done++;
    }
    return { done, unfinished: Math.max(0, sources.length - done) };
  }

  /** 获取成对的原文与译文数据（供双语 Markdown 导出） */
  collectPairsForExport(): Array<{ tag: string; source: string; translation: string }> {
    const sources = this.tagSourceParagraphs();
    const pairs: Array<{ tag: string; source: string; translation: string }> = [];
    for (const item of sources) {
      const block = this.findBlockForSource(item.element, item.refPath);
      const translation =
        block && block.classList.contains("is-done")
          ? (block.dataset.translationText || block.textContent || "").trim()
          : "";
      pairs.push({
        tag: item.element.tagName.toLowerCase(),
        source: item.text,
        translation,
      });
    }
    return pairs;
  }

  dispose(): void {
    this.disposed = true;
    this.cancelActiveRun();
    if (this.mirrorTimer) clearTimeout(this.mirrorTimer);
    if (this.toastTimer) clearTimeout(this.toastTimer);
    this.toastEl?.remove();
    this.mutationObserver?.disconnect();
    this.interactions?.dispose();
    this.clearAllBlocks();
    this.host.contentRoot.classList.remove("interlinear-root", "interlinear-hidden");
    this.host.contentRoot.removeAttribute("data-interlinear-display");
  }
}
