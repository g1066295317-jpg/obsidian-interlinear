// SPDX-License-Identifier: AGPL-3.0-or-later
// Interlinear for Obsidian — 阅读区交互（悬停/划词高亮、Alt+Click、快捷键、划词浮窗、右键/双击菜单、失败重试）

import { Menu, Notice } from "obsidian";
import {
  clearSyncHighlight,
  highlightHoverCounterparts,
  highlightSelectionCounterparts,
  SOURCE_CLASS,
  TRANSLATION_CLASS,
} from "../readerHighlight";
import {
  getAppearance,
  getDisplayShortcut,
  getDisplayShortcutEnabled,
  getHoverHighlightEnabled,
  getSelectionHighlightEnabled,
  getShortcutEnabled,
  getShortcutSpec,
  getToggleShortcut,
  getToggleShortcutEnabled,
} from "../settings";
import { matchesShortcut, parseShortcut } from "../shortcut";
import { renderTranslationFragment } from "../translationFormat";
import { getString } from "../utils/locale";
import { redactForDisplay } from "../utils/log";

const POPUP_CLASS = "interlinear-selection-popup";
const ALT_HOVER_CLASS = "interlinear-alt-hover";
const MAX_SELECTION_CHARS = 8000;

export interface ReaderInteractionCallbacks {
  getRoots(): HTMLElement[];
  isHidden(): boolean;
  onShowTranslations(): void;
  onTranslateParagraph(sourceEl: HTMLElement, options?: { force?: boolean; toggle?: boolean }): Promise<void>;
  onTranslateSelection(text: string): Promise<string>;
  onToggleRun(): Promise<void>;
  onCycleDisplayMode(): void;
}

export interface ReaderInteractionHandle {
  dispose(): void;
  hidePopup(): void;
  clearHighlights(): void;
}

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName.toLowerCase();
  if (tag === "input" || tag === "textarea" || tag === "select") return true;
  if (target.isContentEditable) return true;
  return !!target.closest('[contenteditable="true"], .cm-editor');
}

function findSourceOrBlock(target: EventTarget | null): {
  element: HTMLElement;
  role: "source" | "translation";
  refPath: string;
} | null {
  if (!(target instanceof Node)) return null;
  const el = target instanceof HTMLElement ? target : target.parentElement;
  if (!el) return null;

  const block = el.closest(`.${TRANSLATION_CLASS}[data-source-ref-path]`) as HTMLElement | null;
  if (block && block.dataset.sourceRefPath) {
    return { element: block, role: "translation", refPath: block.dataset.sourceRefPath };
  }

  const source = el.closest(`[data-ref-path]:not(.${TRANSLATION_CLASS})`) as HTMLElement | null;
  if (source && source.dataset.refPath) {
    return { element: source, role: "source", refPath: source.dataset.refPath };
  }
  return null;
}

function findSourceForBlock(roots: readonly HTMLElement[], refPath: string): HTMLElement | null {
  const escaped = refPath.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
  for (const root of roots) {
    const found = root.querySelector(`[data-ref-path="${escaped}"]:not(.${TRANSLATION_CLASS})`) as HTMLElement | null;
    if (found) return found;
  }
  return null;
}

async function copyTextWithFeedback(text: string): Promise<void> {
  try {
    if (navigator?.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
    } else {
      const ta = document.createElement("textarea");
      ta.value = text;
      ta.style.position = "fixed";
      ta.style.opacity = "0";
      document.body.appendChild(ta);
      ta.select();
      document.execCommand("copy");
      ta.remove();
    }
    new Notice(getString("block-menu-copied"), 2000);
  } catch {
    new Notice(getString("block-menu-copy-failed"), 2500);
  }
}

export function attachReaderInteractions(
  primaryRoot: HTMLElement,
  callbacks: ReaderInteractionCallbacks,
): ReaderInteractionHandle {
  const doc = primaryRoot.ownerDocument;
  let hoveredEl: HTMLElement | null = null;
  let hoveredRefPath = "";
  let altHoverEl: HTMLElement | null = null;
  let popupEl: HTMLElement | null = null;
  let selectionTimer: ReturnType<typeof setTimeout> | null = null;

  const setAltHover = (el: HTMLElement | null): void => {
    if (altHoverEl === el) return;
    altHoverEl?.classList.remove(ALT_HOVER_CLASS);
    altHoverEl = el;
    altHoverEl?.classList.add(ALT_HOVER_CLASS);
  };

  const hidePopup = (): void => {
    if (popupEl) {
      popupEl.remove();
      popupEl = null;
    }
  };

  const clearHighlights = (): void => {
    clearSyncHighlight(callbacks.getRoots());
  };

  const selectionTouchesPair = (refPath: string): boolean => {
    const sel = doc.getSelection();
    if (!sel || sel.isCollapsed || sel.rangeCount === 0) return false;
    const hit = findSourceOrBlock(sel.anchorNode) || findSourceOrBlock(sel.focusNode);
    return hit?.refPath === refPath;
  };

  const showSelectionPopup = (selectedText: string, rect: DOMRect): void => {
    hidePopup();
    const appearance = getAppearance();
    const popup = doc.createElement("div");
    popup.className = POPUP_CLASS;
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

    const translateBtn = doc.createElement("button");
    translateBtn.type = "button";
    translateBtn.className = "interlinear-selection-btn mod-cta";
    translateBtn.textContent = getString("selection-translate-button");

    const closeBtn = doc.createElement("button");
    closeBtn.type = "button";
    closeBtn.className = "interlinear-selection-close";
    closeBtn.title = getString("selection-close-title");
    closeBtn.textContent = "×";
    closeBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      hidePopup();
    });

    header.append(translateBtn, closeBtn);
    const body = doc.createElement("div");
    body.className = "interlinear-selection-result";
    body.style.display = "none";

    popup.append(header, body);
    doc.body.appendChild(popup);
    popupEl = popup;

    // 定位在选区下方，防止超出视口边界
    const vw = doc.defaultView?.innerWidth || 1200;
    const vh = doc.defaultView?.innerHeight || 800;
    const left = Math.max(12, Math.min(vw - appearance.popupMaxWidth - 16, rect.left));
    const top = Math.min(vh - 120, Math.max(12, rect.bottom + 8));
    popup.style.left = `${left}px`;
    popup.style.top = `${top}px`;

    translateBtn.addEventListener("click", async (e) => {
      e.stopPropagation();
      translateBtn.disabled = true;
      body.style.display = "block";
      body.classList.remove("is-error");
      body.textContent = getString("selection-translating");
      try {
        const clipped = selectedText.slice(0, MAX_SELECTION_CHARS);
        const translated = await callbacks.onTranslateSelection(clipped);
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
        translateBtn.disabled = false;
      }
    });
  };

  const openBlockContextMenu = (block: HTMLElement, event: MouseEvent): void => {
    const refPath = block.dataset.sourceRefPath;
    if (!refPath) return;
    const sourceEl = findSourceForBlock(callbacks.getRoots(), refPath);
    const translationText = (block.dataset.translationText || block.textContent || "").trim();
    const sourceText = (
      sourceEl?.dataset.sourceText ||
      sourceEl?.textContent ||
      ""
    )
      .replace(/\s+/gu, " ")
      .trim();

    event.preventDefault();
    event.stopPropagation();

    const menu = new Menu();
    const selText = (doc.getSelection()?.toString() || "").trim();
    if (selText) {
      menu.addItem((item) =>
        item
          .setTitle("复制选中文本")
          .setIcon("copy")
          .onClick(() => {
            void copyTextWithFeedback(selText);
          }),
      );
      menu.addSeparator();
    }
    if (sourceEl) {
      menu.addItem((item) =>
        item
          .setTitle(getString("block-menu-retranslate"))
          .setIcon("refresh-cw")
          .onClick(() => {
            void callbacks.onTranslateParagraph(sourceEl, { force: true, toggle: false });
          }),
      );
    }
    if (translationText) {
      menu.addItem((item) =>
        item
          .setTitle(getString("block-menu-copy-translation"))
          .setIcon("copy")
          .onClick(() => {
            void copyTextWithFeedback(translationText);
          }),
      );
    }
    if (sourceText) {
      menu.addItem((item) =>
        item
          .setTitle(getString("block-menu-copy-source"))
          .setIcon("file-text")
          .onClick(() => {
            void copyTextWithFeedback(sourceText);
          }),
      );
    }
    menu.showAtMouseEvent(event);
  };

  const onMouseMove = (event: MouseEvent): void => {
    const hit = findSourceOrBlock(event.target);
    if (!hit) {
      hoveredEl = null;
      hoveredRefPath = "";
      setAltHover(null);
      if (getHoverHighlightEnabled()) {
        const sel = doc.getSelection();
        if (!sel || sel.isCollapsed) clearHighlights();
      }
      return;
    }

    hoveredEl = hit.element;
    hoveredRefPath = hit.refPath;

    if (event.altKey && hit.role === "source") {
      setAltHover(hit.element);
    } else {
      setAltHover(null);
    }

    if (getHoverHighlightEnabled() && !selectionTouchesPair(hit.refPath)) {
      const targetRole = hit.role === "source" ? "translation" : "source";
      highlightHoverCounterparts(callbacks.getRoots(), hit.refPath, targetRole);
    }
  };

  const onMouseLeave = (): void => {
    hoveredEl = null;
    hoveredRefPath = "";
    setAltHover(null);
    const sel = doc.getSelection();
    if (!sel || sel.isCollapsed) clearHighlights();
  };

  const onClick = (event: MouseEvent): void => {
    // 点击浮窗外关闭划词浮窗
    if (popupEl && event.target instanceof Node && !popupEl.contains(event.target)) {
      hidePopup();
    }

    const hit = findSourceOrBlock(event.target);
    if (!hit) return;

    // 1. Alt + Click：单段翻译 / 收起切换
    if (event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey) {
      event.preventDefault();
      event.stopPropagation();
      const sourceEl =
        hit.role === "source"
          ? hit.element
          : findSourceForBlock(callbacks.getRoots(), hit.refPath);
      if (!sourceEl) return;
      if (callbacks.isHidden()) {
        callbacks.onShowTranslations();
        return;
      }
      void callbacks.onTranslateParagraph(sourceEl, { toggle: true });
      return;
    }

    // 2. 失败或暂停译文块左键点击重试（排除划词复制报错文字的情况）
    if (
      hit.role === "translation" &&
      (hit.element.classList.contains("is-error") || hit.element.classList.contains("is-paused"))
    ) {
      const sel = doc.getSelection();
      if (sel && !sel.isCollapsed) return;
      const sourceEl = findSourceForBlock(callbacks.getRoots(), hit.refPath);
      if (sourceEl) {
        event.preventDefault();
        void callbacks.onTranslateParagraph(sourceEl, { force: true, toggle: false });
      }
    }
  };

  const onContextMenu = (event: MouseEvent): void => {
    const hit = findSourceOrBlock(event.target);
    if (hit?.role === "translation") {
      openBlockContextMenu(hit.element, event);
    }
  };

  // 不再在双击译文块时强行拦截弹窗，保留浏览器原生的「双击选中词语」复制体验
  const onDblClick = (_event: MouseEvent): void => {};

  const onMouseUp = (): void => {
    if (selectionTimer) clearTimeout(selectionTimer);
    selectionTimer = setTimeout(() => {
      selectionTimer = null;
      const sel = doc.getSelection();
      if (!sel || sel.isCollapsed || sel.rangeCount === 0) {
        return;
      }
      const range = sel.getRangeAt(0);
      const ancestor = range.commonAncestorContainer;
      if (!callbacks.getRoots().some((r) => r.contains(ancestor))) return;

      const hit = findSourceOrBlock(ancestor) || findSourceOrBlock(sel.anchorNode);

      // 划词联动高亮另一侧句段
      if (hit && getSelectionHighlightEnabled()) {
        const targetRole = hit.role === "source" ? "translation" : "source";
        highlightSelectionCounterparts(
          callbacks.getRoots(),
          hit.refPath,
          hit.element,
          sel,
          targetRole,
        );
      }

      // 仅在原文区划选 >= 2 字符时弹出划词翻译浮窗
      const text = sel.toString().trim();
      if (text.length >= 2 && (!hit || hit.role === "source")) {
        const rect = range.getBoundingClientRect();
        if (rect.width > 0 || rect.height > 0) {
          showSelectionPopup(text, rect);
        }
      }
    }, 60);
  };

  const onKeyDown = (event: KeyboardEvent): void => {
    if (event.key === "Escape") {
      hidePopup();
      setAltHover(null);
      clearHighlights();
      return;
    }

    // 聚焦在错误/暂停译文块上按 Enter 或 Space 重试
    if (
      (event.key === "Enter" || event.key === " ") &&
      event.target instanceof HTMLElement &&
      event.target.classList.contains(TRANSLATION_CLASS) &&
      (event.target.classList.contains("is-error") || event.target.classList.contains("is-paused"))
    ) {
      const refPath = event.target.dataset.sourceRefPath;
      const sourceEl = refPath ? findSourceForBlock(callbacks.getRoots(), refPath) : null;
      if (sourceEl) {
        event.preventDefault();
        void callbacks.onTranslateParagraph(sourceEl, { force: true, toggle: false });
        return;
      }
    }

    if (isEditableTarget(event.target)) return;

    // 1. 全文开关快捷键
    if (getToggleShortcutEnabled()) {
      const spec = parseShortcut(getToggleShortcut());
      if (spec && matchesShortcut(event, spec)) {
        event.preventDefault();
        event.stopPropagation();
        void callbacks.onToggleRun();
        return;
      }
    }

    // 2. 循环显示模式快捷键
    if (getDisplayShortcutEnabled()) {
      const spec = parseShortcut(getDisplayShortcut());
      if (spec && matchesShortcut(event, spec)) {
        event.preventDefault();
        event.stopPropagation();
        callbacks.onCycleDisplayMode();
        return;
      }
    }

    // 3. 单段翻译快捷键（支持单键，仅在鼠标悬停或选区命中段落时生效）
    if (getShortcutEnabled()) {
      const spec = getShortcutSpec();
      if (spec && matchesShortcut(event, spec)) {
        let sourceEl: HTMLElement | null = null;
        if (hoveredRefPath) {
          sourceEl =
            hoveredEl && hoveredEl.classList.contains(SOURCE_CLASS)
              ? hoveredEl
              : findSourceForBlock(callbacks.getRoots(), hoveredRefPath);
        }
        if (!sourceEl) {
          const sel = doc.getSelection();
          if (sel && sel.anchorNode) {
            const hit = findSourceOrBlock(sel.anchorNode);
            if (hit) {
              sourceEl =
                hit.role === "source"
                  ? hit.element
                  : findSourceForBlock(callbacks.getRoots(), hit.refPath);
            }
          }
        }
        if (sourceEl) {
          event.preventDefault();
          event.stopPropagation();
          if (callbacks.isHidden()) {
            callbacks.onShowTranslations();
            return;
          }
          void callbacks.onTranslateParagraph(sourceEl, { toggle: true });
        }
      }
    }
  };

  const onKeyUp = (event: KeyboardEvent): void => {
    if (event.key === "Alt") {
      setAltHover(null);
    }
  };

  primaryRoot.addEventListener("mousemove", onMouseMove, true);
  primaryRoot.addEventListener("mouseleave", onMouseLeave);
  primaryRoot.addEventListener("click", onClick, true);
  primaryRoot.addEventListener("contextmenu", onContextMenu, true);
  primaryRoot.addEventListener("dblclick", onDblClick, true);
  primaryRoot.addEventListener("mouseup", onMouseUp, true);
  doc.addEventListener("keydown", onKeyDown, true);
  doc.addEventListener("keyup", onKeyUp, true);

  return {
    dispose() {
      if (selectionTimer) clearTimeout(selectionTimer);
      hidePopup();
      setAltHover(null);
      clearHighlights();
      primaryRoot.removeEventListener("mousemove", onMouseMove, true);
      primaryRoot.removeEventListener("mouseleave", onMouseLeave);
      primaryRoot.removeEventListener("click", onClick, true);
      primaryRoot.removeEventListener("contextmenu", onContextMenu, true);
      primaryRoot.removeEventListener("dblclick", onDblClick, true);
      primaryRoot.removeEventListener("mouseup", onMouseUp, true);
      doc.removeEventListener("keydown", onKeyDown, true);
      doc.removeEventListener("keyup", onKeyUp, true);
    },
    hidePopup,
    clearHighlights,
  };
}
