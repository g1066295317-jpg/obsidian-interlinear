// SPDX-License-Identifier: AGPL-3.0-or-later
// Interlinear for Obsidian — 阅读助手上下文采集（选中文本 / 当前可视区 / 全文）

export type ChatScope = "selection" | "page" | "document";
export type ChatContextScope = ChatScope;

export const CHAT_CONTEXT_MAX_CHARS = 12000;

export interface CollectedChatContext {
  text: string;
  truncated: boolean;
  totalChars: number;
}

const CONTEXT_PARAGRAPH_SELECTOR =
  "p, h1, h2, h3, h4, h5, h6, li, blockquote, figcaption, aside.sdt-note";

export function truncateChatContext(
  raw: string,
  maxChars = CHAT_CONTEXT_MAX_CHARS,
): CollectedChatContext {
  const cleaned = raw.trim();
  const totalChars = cleaned.length;
  if (totalChars <= maxChars) {
    return { text: cleaned, truncated: false, totalChars };
  }
  const sliced = cleaned.slice(0, maxChars);
  const boundary = sliced.lastIndexOf("\n\n");
  const cut = boundary > Math.floor(maxChars * 0.6) ? sliced.slice(0, boundary).trimEnd() : sliced;
  return {
    text: cut,
    truncated: true,
    totalChars,
  };
}

function cleanElementText(el: HTMLElement): string {
  if (typeof el.dataset.sourceText === "string" && el.dataset.sourceText.trim()) {
    return el.dataset.sourceText.replace(/\s+/gu, " ").trim();
  }
  return (el.textContent || "").replace(/\s+/gu, " ").trim();
}

function isNestedInsideList(el: HTMLElement): boolean {
  if (el.tagName.toLowerCase() === "li") {
    return !!el.querySelector("p");
  }
  return false;
}

export function collectChatContextFromRoot(
  root: HTMLElement | null,
  scroller: HTMLElement | null,
  scope: ChatContextScope,
  fallbackDocumentText?: string,
  explicitSelection?: string,
): CollectedChatContext {
  if (scope === "selection") {
    const selected =
      (explicitSelection || "").trim() ||
      (root?.ownerDocument.getSelection?.()?.toString() || "").trim();
    return truncateChatContext(selected);
  }

  if (scope === "document" && fallbackDocumentText && fallbackDocumentText.trim()) {
    return truncateChatContext(fallbackDocumentText);
  }

  if (!root) {
    return truncateChatContext(fallbackDocumentText || "");
  }

  const parts: string[] = [];
  const scrollerRect = scroller?.getBoundingClientRect();
  const nodes = Array.from(root.querySelectorAll(CONTEXT_PARAGRAPH_SELECTOR)) as HTMLElement[];

  for (const el of nodes) {
    if (el.classList.contains("interlinear-translation")) continue;
    if (el.closest(".interlinear-translation, pre, code, .frontmatter")) continue;
    if (isNestedInsideList(el)) continue;

    if (scope === "page" && scrollerRect) {
      const rect = el.getBoundingClientRect();
      if (rect.height <= 0) continue;
      if (rect.bottom < scrollerRect.top || rect.top > scrollerRect.bottom) continue;
    }

    const text = cleanElementText(el);
    if (text.length >= 2) parts.push(text);
  }

  if (!parts.length && fallbackDocumentText) {
    return truncateChatContext(fallbackDocumentText);
  }

  return truncateChatContext(parts.join("\n\n"));
}
