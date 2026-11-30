// SPDX-License-Identifier: AGPL-3.0-or-later
// Interlinear for Obsidian — 实时预览（Live Preview）单文档翻译会话与视口优先调度器

import type { EditorView } from "@codemirror/view";
import { MarkdownView, Notice } from "obsidian";
import { CancellationToken } from "../cancellationToken";
import { DISPLAY_MODES, type DisplayMode } from "../displayMode";
import { delay } from "../platform/http";
import { GoogleThrottleError } from "../providers/google";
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
  getDisplayShortcut,
  getDisplayShortcutEnabled,
  getMaxConsecutiveErrors,
  getRequestGapMs,
  getScopeBody,
  getScopeListItems,
  getScopeNotes,
  getScopeTitles,
  getShortcutEnabled,
  getShortcutSpec,
  getSkipReferences,
  getTargetLanguage,
  getToggleShortcut,
  getToggleShortcutEnabled,
  setDisplayMode,
} from "../settings";
import { matchesShortcut, parseShortcut } from "../shortcut";
import { getCachedTranslation, hasAnyCachedForDocument } from "../translationCache";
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
import { applyDynamicStyles, type SessionSnapshot } from "./documentSession";
import {
  dispatchLivePreview,
  getLivePreviewEntries,
  type LivePreviewBlockState,
  type LivePreviewTranslationEntry,
} from "./livePreviewExtension";
import {
  findBlockAtOffset,
  parseMarkdownBlocks,
  type MarkdownBlock,
} from "./markdownBlocks";

const MAX_THROTTLE_RETRIES = 3;
const MAX_COOLDOWN_MS = 60_000;
const MAX_SELECTION_CHARS = 8000;

export function getCmEditorView(view: MarkdownView): EditorView | null {
  const cm = (view.editor as any)?.cm;
  return cm && typeof cm.dispatch === "function" && cm.state ? (cm as EditorView) : null;
}

export interface LivePreviewSessionHost {
  docKey: string;
  title: string;
  markdownView: MarkdownView;
  onStateChange?: (snapshot: SessionSnapshot) => void;
  onMirrorDirty?: () => void;
}

export class LivePreviewSession {
  readonly host: LivePreviewSessionHost;
  private toggleState: ToggleState = "empty";
  private displayMode: DisplayMode = getDisplayMode();
  private preSplitDisplayMode: DisplayMode | null = null;
  private splitActive = false;
  private hidden = false;
  private activeToken: CancellationToken | null = null;
  private doneCount = 0;
  private totalCount = 0;
  private inflightByRef = new Map<string, Promise<string>>();
  private popupEl: HTMLElement | null = null;
  private selectionTimer: ReturnType<typeof setTimeout> | null = null;
  private cleanupDomListeners: (() => void) | null = null;

  constructor(host: LivePreviewSessionHost) {
    this.host = host;
    applyDynamicStyles(host.markdownView.containerEl.ownerDocument);
    this.attachEditorInteractions();
  }

  getEditorView(): EditorView | null {
    return getCmEditorView(this.host.markdownView);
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

  private currentBlocks(): MarkdownBlock[] {
    const cm = this.getEditorView();
    if (!cm) return [];
    return parseMarkdownBlocks(cm.state.doc.toString(), {
      body: getScopeBody(),
      titles: getScopeTitles(),
      listItems: getScopeListItems(),
      notes: getScopeNotes(),
      skipReferences: getSkipReferences(),
    });
  }

  private upsertBlock(
    block: MarkdownBlock,
    text: string,
    state: LivePreviewBlockState,
  ): void {
    const cm = this.getEditorView();
    if (!cm) return;
    dispatchLivePreview(cm, {
      type: "upsert",
      entry: {
        refPath: block.refPath,
        pos: block.toOffset,
        sourceText: block.text,
        text,
        state,
      },
    });
    this.host.onMirrorDirty?.();
  }

  private attachEditorInteractions(): void {
    const editorRoot = this.host.markdownView.containerEl.querySelector(
      ".markdown-source-view",
    ) as HTMLElement | null;
    if (!editorRoot) return;
    const doc = editorRoot.ownerDocument;

    const hidePopup = () => {
      if (this.popupEl) {
        this.popupEl.remove();
        this.popupEl = null;
      }
    };

    const showSelectionPopup = (selectedText: string, rect: DOMRect) => {
      hidePopup();
      const appearance = getAppearance();
      const popup = doc.createElement("div");
      popup.className = "interlinear-selection-popup";
      popup.style.maxWidth = `${appearance.popupMaxWidth}px`;
      if (appearance.uiFollowAppearance) {
        if (appearance.fontFamily) popup.style.fontFamily = appearance.fontFamily;
        popup.style.fontSize =
          appearance.fontSizeMode === "em"
            ? `${appearance.fontSizeEm}em`
            : `${appearance.fontSize}px`;
      }

      const header = doc.createElement("div");
      header.className = "interlinear-selection-header";
      const btn = doc.createElement("button");
      btn.type = "button";
      btn.className = "interlinear-selection-btn mod-cta";
      btn.textContent = getString("selection-translate-button");
      const closeBtn = doc.createElement("button");
      closeBtn.type = "button";
      closeBtn.className = "interlinear-selection-close";
      closeBtn.textContent = "×";
      closeBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        hidePopup();
      });
      header.append(btn, closeBtn);

      const body = doc.createElement("div");
      body.className = "interlinear-selection-result";
      body.style.display = "none";
      popup.append(header, body);
      doc.body.appendChild(popup);
      this.popupEl = popup;

      const vw = doc.defaultView?.innerWidth || 1200;
      const vh = doc.defaultView?.innerHeight || 800;
      popup.style.left = `${Math.max(12, Math.min(vw - appearance.popupMaxWidth - 16, rect.left))}px`;
      popup.style.top = `${Math.min(vh - 120, Math.max(12, rect.bottom + 8))}px`;

      btn.addEventListener("click", async (e) => {
        e.stopPropagation();
        btn.disabled = true;
        body.style.display = "block";
        body.classList.remove("is-error");
        body.textContent = getString("selection-translating");
        try {
          const translated = await translateParagraphText(
            selectedText.slice(0, MAX_SELECTION_CHARS),
            { docKey: this.host.docKey },
          );
          if (!popup.isConnected) return;
          body.textContent = "";
          body.append(renderTranslationFragment(doc, translated));
        } catch (err) {
          if (!popup.isConnected) return;
          body.classList.add("is-error");
          body.textContent = getString("selection-error", {
            args: { detail: redactForDisplay(err) },
          });
        } finally {
          btn.disabled = false;
        }
      });
    };

    // Alt + Click 任意段落触发单段翻译/收起
    const onMouseDown = (event: MouseEvent) => {
      if (this.popupEl && event.target instanceof Node && !this.popupEl.contains(event.target)) {
        hidePopup();
      }
      if (!event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || event.button !== 0) {
        return;
      }
      if (
        event.target instanceof HTMLElement &&
        event.target.closest(".interlinear-cm-widget")
      ) {
        return;
      }
      const cm = this.getEditorView();
      if (!cm) return;
      const pos = cm.posAtCoords({ x: event.clientX, y: event.clientY });
      if (pos === null) return;
      const block = findBlockAtOffset(this.currentBlocks(), pos);
      if (!block) return;

      event.preventDefault();
      event.stopPropagation();
      if (this.hidden) {
        this.setVisible(true);
        return;
      }
      void this.translateBlock(block, { toggle: true });
    };

    // 划词弹出翻译浮窗
    const onMouseUp = () => {
      if (this.host.markdownView.getMode() !== "source") return;
      if (this.selectionTimer) clearTimeout(this.selectionTimer);
      this.selectionTimer = setTimeout(() => {
        this.selectionTimer = null;
        const cm = this.getEditorView();
        if (!cm) return;
        const main = cm.state.selection.main;
        if (main.empty) return;
        const selected = cm.state.sliceDoc(main.from, main.to).trim();
        if (selected.length < 2) return;
        const coords = cm.coordsAtPos(main.to);
        if (!coords) return;
        showSelectionPopup(selected, {
          left: coords.left,
          top: coords.top,
          right: coords.right,
          bottom: coords.bottom,
          width: coords.right - coords.left,
          height: coords.bottom - coords.top,
          x: coords.left,
          y: coords.top,
          toJSON: () => ({}),
        });
      }, 90);
    };

    // 编辑区快捷键监听（必须含修饰键，避免拦截正常打字）
    const onKeyDown = (event: KeyboardEvent) => {
      if (this.host.markdownView.getMode() !== "source") return;
      if (event.key === "Escape") {
        hidePopup();
        return;
      }
      const hasMod = event.altKey || event.ctrlKey || event.metaKey;
      if (!hasMod) return;

      if (getToggleShortcutEnabled()) {
        const spec = parseShortcut(getToggleShortcut());
        if (spec && matchesShortcut(event, spec)) {
          event.preventDefault();
          event.stopPropagation();
          void this.handleToggleClick();
          return;
        }
      }
      if (getDisplayShortcutEnabled()) {
        const spec = parseShortcut(getDisplayShortcut());
        if (spec && matchesShortcut(event, spec)) {
          event.preventDefault();
          event.stopPropagation();
          this.cycleDisplayMode();
          return;
        }
      }
      if (getShortcutEnabled()) {
        const spec = getShortcutSpec();
        // 编辑模式下仅当单段快捷键带修饰键时拦截，防止单字母键影响输入法打字
        if (spec && (spec.alt || spec.ctrl || spec.meta) && matchesShortcut(event, spec)) {
          event.preventDefault();
          event.stopPropagation();
          void this.translateCursorParagraph(true);
        }
      }
    };

    editorRoot.addEventListener("mousedown", onMouseDown, true);
    editorRoot.addEventListener("mouseup", onMouseUp, true);
    editorRoot.addEventListener("keydown", onKeyDown, true);

    this.cleanupDomListeners = () => {
      if (this.selectionTimer) clearTimeout(this.selectionTimer);
      hidePopup();
      editorRoot.removeEventListener("mousedown", onMouseDown, true);
      editorRoot.removeEventListener("mouseup", onMouseUp, true);
      editorRoot.removeEventListener("keydown", onKeyDown, true);
    };
  }

  getDisplayMode(): DisplayMode {
    return this.displayMode;
  }

  setMode(mode: DisplayMode, persist = true): void {
    this.displayMode = mode;
    if (persist && !this.splitActive) {
      setDisplayMode(mode);
    }
    const cm = this.getEditorView();
    if (cm && !this.splitActive) {
      dispatchLivePreview(cm, { type: "display-mode", mode });
    }
    this.emitState();
  }

  cycleDisplayMode(): void {
    const idx = DISPLAY_MODES.indexOf(this.displayMode);
    const next = DISPLAY_MODES[(idx + 1) % DISPLAY_MODES.length];
    this.setMode(next, true);
  }

  setSplitActive(active: boolean): void {
    if (this.splitActive === active) return;
    this.splitActive = active;
    const cm = this.getEditorView();
    if (active) {
      this.preSplitDisplayMode = this.displayMode;
      if (cm) dispatchLivePreview(cm, { type: "display-mode", mode: "source-only" });
    } else {
      const restore = this.preSplitDisplayMode ?? getDisplayMode();
      this.preSplitDisplayMode = null;
      this.displayMode = restore;
      if (cm) dispatchLivePreview(cm, { type: "display-mode", mode: restore });
    }
    this.emitState();
  }

  setVisible(visible: boolean): void {
    this.hidden = !visible;
    const cm = this.getEditorView();
    if (cm) {
      dispatchLivePreview(cm, { type: "visibility", hidden: this.hidden });
    }
    this.host.onMirrorDirty?.();
  }

  async handleToggleClick(): Promise<void> {
    const next = transitionToggleState(this.toggleState, "toggle");
    this.toggleState = next.state;
    this.emitState();
    await this.executeEffects(next.effects);
  }

  private dispatchToggleEvent(event: ToggleEvent): void {
    const next = transitionToggleState(this.toggleState, event);
    this.toggleState = next.state;
    this.emitState();
  }

  private async executeEffects(effects: ToggleEffect[]): Promise<void> {
    for (const effect of effects) {
      if (effect === "clear-translations") {
        this.clearAll();
      } else if (effect === "pause-run") {
        this.cancelActiveRun();
      } else if (effect === "hide") {
        this.setVisible(false);
      } else if (effect === "show") {
        this.setVisible(true);
      } else if (effect === "start-run" || effect === "resume-run") {
        await this.startFullTranslation(false);
      }
    }
  }

  clearAll(): void {
    const cm = this.getEditorView();
    if (cm) dispatchLivePreview(cm, { type: "clear" });
    this.host.onMirrorDirty?.();
  }

  cancelActiveRun(): void {
    if (this.activeToken) {
      this.activeToken.cancel();
      this.activeToken = null;
    }
  }

  cancelByUser(): void {
    this.cancelActiveRun();
    const cm = this.getEditorView();
    if (cm) {
      const entries = getLivePreviewEntries(cm).map((e) =>
        e.state === "loading"
          ? { ...e, state: "paused" as const, text: getString("paragraph-paused") }
          : e,
      );
      dispatchLivePreview(cm, {
        type: "set-all",
        entries,
        hidden: this.hidden,
        mode: this.splitActive ? "source-only" : this.displayMode,
      });
    }
    this.dispatchToggleEvent("run-cancelled");
    this.host.onMirrorDirty?.();
  }

  async retranslateAll(force = false): Promise<void> {
    this.cancelActiveRun();
    this.clearAll();
    this.dispatchToggleEvent("reset");
    await this.startFullTranslation(force);
  }

  enterParagraphMode(): void {
    this.setVisible(true);
    new Notice(getString("interaction-help"), 4500);
  }

  async runAutoTranslateIfConfigured(): Promise<void> {
    const mode = getAutoTranslateOnOpen();
    if (mode === "off") return;
    const blocks = this.currentBlocks();
    if (!blocks.length) return;
    const engineTag = getCacheEngineTag();
    const targetLang = getTargetLanguage();

    if (mode === "cached") {
      if (
        !hasAnyCachedForDocument(
          engineTag,
          this.host.docKey,
          blocks.map((b) => b.text),
          targetLang,
        )
      ) {
        return;
      }
      const entries: LivePreviewTranslationEntry[] = [];
      for (const b of blocks) {
        const cached = getCachedTranslation(engineTag, this.host.docKey, b.text, targetLang);
        if (cached) {
          entries.push({
            refPath: b.refPath,
            pos: b.toOffset,
            sourceText: b.text,
            text: cached,
            state: "done",
          });
        }
      }
      if (entries.length) {
        const cm = this.getEditorView();
        if (cm) {
          dispatchLivePreview(cm, {
            type: "set-all",
            entries,
            hidden: false,
            mode: this.displayMode,
          });
        }
        this.doneCount = entries.length;
        this.totalCount = blocks.length;
        this.toggleState = entries.length >= blocks.length ? "shown" : "shown-paused";
        this.emitState();
      }
      return;
    }

    if (mode === "always") {
      await this.startFullTranslation(false);
    }
  }

  /** 翻译当前光标所在段落 */
  async translateCursorParagraph(toggle = true): Promise<void> {
    const cm = this.getEditorView();
    if (!cm) return;
    const head = cm.state.selection.main.head;
    const block = findBlockAtOffset(this.currentBlocks(), head);
    if (!block) {
      new Notice(getString("error-no-paragraphs"), 2500);
      return;
    }
    if (this.hidden) {
      this.setVisible(true);
      return;
    }
    await this.translateBlock(block, { toggle });
  }

  /** 通过 refPath 重试/重译/收起单个译文块（供 CM6 Widget 按钮回调） */
  async handleWidgetAction(
    refPath: string,
    action: "retry" | "retranslate" | "remove",
  ): Promise<void> {
    const cm = this.getEditorView();
    if (!cm) return;
    if (action === "remove") {
      dispatchLivePreview(cm, { type: "remove", refPath });
      this.host.onMirrorDirty?.();
      return;
    }
    const block = this.currentBlocks().find((b) => b.refPath === refPath);
    if (!block) return;
    await this.translateBlock(block, { force: true, toggle: false });
  }

  async translateBlock(
    block: MarkdownBlock,
    options: { force?: boolean; toggle?: boolean } = {},
  ): Promise<void> {
    const cm = this.getEditorView();
    if (!cm) return;
    this.setVisible(true);

    const existing = getLivePreviewEntries(cm).find((e) => e.refPath === block.refPath);
    if (options.toggle && !options.force && existing && existing.state === "done") {
      dispatchLivePreview(cm, { type: "remove", refPath: block.refPath });
      this.host.onMirrorDirty?.();
      return;
    }

    const inflight = this.inflightByRef.get(block.refPath);
    if (inflight && !options.force) {
      this.upsertBlock(block, getString("paragraph-translating"), "loading");
      try {
        const res = await inflight;
        this.upsertBlock(block, res, "done");
      } catch (err) {
        this.upsertBlock(
          block,
          getString("paragraph-translate-failed", { args: { detail: redactForDisplay(err) } }),
          "error",
        );
      }
      return;
    }

    this.upsertBlock(block, getString("paragraph-translating"), "loading");
    const promise = translateParagraphText(block.text, {
      docKey: this.host.docKey,
      force: options.force,
    });
    this.inflightByRef.set(block.refPath, promise);

    try {
      const translated = await promise;
      this.upsertBlock(block, translated, "done");
      if (this.toggleState === "empty") {
        this.toggleState = "shown-paused";
        this.emitState();
      }
    } catch (err) {
      logError(err);
      this.upsertBlock(
        block,
        getString("paragraph-translate-failed", { args: { detail: redactForDisplay(err) } }),
        "error",
      );
    } finally {
      if (this.inflightByRef.get(block.refPath) === promise) {
        this.inflightByRef.delete(block.refPath);
      }
    }
  }

  private viewportDistance(cm: EditorView, block: MarkdownBlock): number {
    const range = cm.viewport;
    if (block.toOffset >= range.from && block.fromOffset <= range.to) {
      return Math.max(0, block.fromOffset - range.from);
    }
    if (block.fromOffset > range.to) {
      return 100_000 + (block.fromOffset - range.to);
    }
    return 500_000 + (range.from - block.toOffset);
  }

  /** 实时预览模式下的视口优先并发全文翻译 */
  async startFullTranslation(force = false): Promise<void> {
    this.cancelActiveRun();
    this.setVisible(true);

    const cm = this.getEditorView();
    if (!cm) return;

    const allBlocks = this.currentBlocks();
    if (!allBlocks.length) {
      new Notice(getString("error-no-paragraphs"), 3500);
      this.dispatchToggleEvent("run-paused");
      return;
    }

    const token = new CancellationToken();
    this.activeToken = token;
    this.toggleState = "running";
    this.totalCount = allBlocks.length;
    this.doneCount = 0;

    const engineTag = getCacheEngineTag();
    const targetLang = getTargetLanguage();
    const initialEntries: LivePreviewTranslationEntry[] = [];
    const pending: MarkdownBlock[] = [];

    for (const block of allBlocks) {
      if (!force) {
        const cached = getCachedTranslation(engineTag, this.host.docKey, block.text, targetLang);
        if (cached) {
          initialEntries.push({
            refPath: block.refPath,
            pos: block.toOffset,
            sourceText: block.text,
            text: cached,
            state: "done",
          });
          this.doneCount++;
          continue;
        }
      }
      initialEntries.push({
        refPath: block.refPath,
        pos: block.toOffset,
        sourceText: block.text,
        text: getString("paragraph-waiting"),
        state: "loading",
      });
      pending.push(block);
    }

    dispatchLivePreview(cm, {
      type: "set-all",
      entries: initialEntries,
      hidden: false,
      mode: this.splitActive ? "source-only" : this.displayMode,
    });
    this.host.onMirrorDirty?.();
    this.emitState();

    if (!pending.length) {
      this.activeToken = null;
      this.dispatchToggleEvent("run-finished");
      return;
    }

    pending.sort((a, b) => this.viewportDistance(cm, a) - this.viewportDistance(cm, b));

    const concurrency = getEffectiveConcurrency();
    const maxErrors = getMaxConsecutiveErrors();
    let consecutiveErrors = 0;
    let throttleRetries = 0;
    let pausedByErrors = false;
    let lastRequestStart = 0;

    const takeNextBatch = (): MarkdownBlock[] | null => {
      if (!pending.length || pausedByErrors || token.cancelled) return null;
      // 每次发包前按当前视口动态重排
      const curCm = this.getEditorView();
      if (curCm) {
        pending.sort((a, b) => this.viewportDistance(curCm, a) - this.viewportDistance(curCm, b));
      }
      const packed = packParagraphsForTranslation(pending);
      if (!packed.length) return null;
      const batch = packed[0];
      const batchSet = new Set(batch);
      for (let i = pending.length - 1; i >= 0; i--) {
        if (batchSet.has(pending[i])) pending.splice(i, 1);
      }
      return batch;
    };

    const waitGap = async () => {
      const gap = getRequestGapMs();
      if (gap <= 0) return;
      const now = Date.now();
      const wait = Math.max(0, lastRequestStart + gap - now);
      lastRequestStart = now + wait;
      if (wait > 0) await delay(wait);
    };

    const worker = async () => {
      while (!token.cancelled && !pausedByErrors) {
        const batch = takeNextBatch();
        if (!batch?.length) break;

        for (const b of batch) {
          this.upsertBlock(
            b,
            getString("paragraph-translating-progress", {
              args: { done: String(this.doneCount), total: String(this.totalCount) },
            }),
            "loading",
          );
        }

        await waitGap();
        if (token.cancelled || pausedByErrors) break;

        try {
          const batchPromise = translateParagraphBatch(
            batch.map((b) => b.text),
            { docKey: this.host.docKey, force, token },
          );
          batch.forEach((b, idx) => {
            this.inflightByRef.set(b.refPath, batchPromise.then((arr) => arr[idx]));
          });

          const results = await batchPromise;
          consecutiveErrors = 0;
          for (let i = 0; i < batch.length; i++) {
            this.inflightByRef.delete(batch[i].refPath);
            this.upsertBlock(batch[i], results[i], "done");
            this.doneCount++;
          }
          this.emitState();
        } catch (err) {
          for (const b of batch) this.inflightByRef.delete(b.refPath);
          if (isCancellationError(err) || token.cancelled) break;

          if (err instanceof GoogleThrottleError && throttleRetries < MAX_THROTTLE_RETRIES) {
            throttleRetries++;
            const waitMs = Math.min(MAX_COOLDOWN_MS, Math.max(15_000, err.cooldownMs || 20_000));
            const cooldownText = getString("paragraph-throttle-cooldown", {
              args: { seconds: String(Math.ceil(waitMs / 1000)) },
            });
            for (const b of batch) this.upsertBlock(b, cooldownText, "loading");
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
          for (const b of batch) this.upsertBlock(b, failMsg, "error");

          if (consecutiveErrors >= maxErrors) {
            pausedByErrors = true;
            const pauseMsg =
              err instanceof GoogleThrottleError
                ? getString("paragraph-throttle-paused")
                : getString("paragraph-paused");
            for (const rest of pending) this.upsertBlock(rest, pauseMsg, "paused");
            break;
          }
        }
      }
    };

    try {
      await Promise.all(Array.from({ length: Math.max(1, concurrency) }, () => worker()));
    } finally {
      if (this.activeToken === token) this.activeToken = null;
    }

    if (token.cancelled) return;
    if (!pausedByErrors && this.doneCount >= this.totalCount) {
      this.dispatchToggleEvent("run-finished");
    } else {
      this.dispatchToggleEvent("run-paused");
    }
  }

  /** 返回导出统计（供 Live Preview 直接导出双语文档） */
  getExportCounts(): { done: number; unfinished: number } {
    const blocks = this.currentBlocks();
    const cm = this.getEditorView();
    const entries = cm ? getLivePreviewEntries(cm) : [];
    const doneRefs = new Set(entries.filter((e) => e.state === "done").map((e) => e.refPath));
    let done = 0;
    for (const b of blocks) {
      if (doneRefs.has(b.refPath)) done++;
    }
    return { done, unfinished: Math.max(0, blocks.length - done) };
  }

  /** 返回结构化原文/译文对（供镜像分屏与双语导出使用） */
  collectPairsForExport(): Array<{ tag: string; source: string; translation: string; refPath: string }> {
    const blocks = this.currentBlocks();
    const cm = this.getEditorView();
    const entries = cm ? getLivePreviewEntries(cm) : [];
    const map = new Map(entries.filter((e) => e.state === "done").map((e) => [e.refPath, e.text]));
    return blocks.map((b) => ({
      refPath: b.refPath,
      tag: b.kind === "heading" ? "h2" : b.kind === "list-item" ? "li" : b.kind === "quote" ? "blockquote" : "p",
      source: b.text,
      translation: map.get(b.refPath) || "",
    }));
  }

  dispose(): void {
    this.cancelActiveRun();
    this.cleanupDomListeners?.();
    this.cleanupDomListeners = null;
    this.clearAll();
  }
}
