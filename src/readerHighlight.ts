// SPDX-License-Identifier: AGPL-3.0-or-later
// Interlinear for Obsidian — 悬停与划词双向联动高亮（CSS Custom Highlight API + 块级降级）

import { mapSelectionToTranslation } from "./highlightText";

export const SYNC_HIGHLIGHT_NAME = "interlinear-sync";
export const SYNC_ATTR = "data-interlinear-sync";
export const TRANSLATION_CLASS = "interlinear-translation";
export const SOURCE_CLASS = "interlinear-source";

function escapeAttrValue(value: string): string {
  return value.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
}

function getHighlightRegistry(doc: Document): any | null {
  try {
    const win = doc.defaultView as any;
    const css = win?.CSS ?? (globalThis as any).CSS;
    const HighlightCtor = win?.Highlight ?? (globalThis as any).Highlight;
    if (css?.highlights && typeof HighlightCtor === "function") {
      return { highlights: css.highlights, HighlightCtor };
    }
  } catch {
    // 忽略不支持环境
  }
  return null;
}

function collectTextNodes(root: HTMLElement): { text: string; nodes: Array<{ node: Text; start: number; end: number }> } {
  const doc = root.ownerDocument;
  const walker = doc.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const nodes: Array<{ node: Text; start: number; end: number }> = [];
  let text = "";
  let current = walker.nextNode();
  while (current) {
    const node = current as Text;
    const val = node.nodeValue || "";
    if (val.length > 0) {
      const start = text.length;
      text += val;
      nodes.push({ node, start, end: text.length });
    }
    current = walker.nextNode();
  }
  return { text, nodes };
}

function buildRangeForOffsets(
  root: HTMLElement,
  startOffset: number,
  endOffset: number,
): Range | null {
  const { text, nodes } = collectTextNodes(root);
  if (!text.length || !nodes.length) return null;
  const clampedStart = Math.max(0, Math.min(text.length, startOffset));
  const clampedEnd = Math.max(clampedStart, Math.min(text.length, endOffset));
  if (clampedEnd <= clampedStart) return null;

  let startEntry = nodes[0];
  let endEntry = nodes[nodes.length - 1];
  for (const entry of nodes) {
    if (clampedStart >= entry.start && clampedStart <= entry.end) {
      startEntry = entry;
      break;
    }
  }
  for (const entry of nodes) {
    if (clampedEnd >= entry.start && clampedEnd <= entry.end) {
      endEntry = entry;
      break;
    }
  }

  try {
    const range = root.ownerDocument.createRange();
    range.setStart(startEntry.node, Math.max(0, Math.min(startEntry.node.length, clampedStart - startEntry.start)));
    range.setEnd(endEntry.node, Math.max(0, Math.min(endEntry.node.length, clampedEnd - endEntry.start)));
    return range;
  } catch {
    return null;
  }
}

export function selectionOffsetsInElement(el: HTMLElement, sel: Selection): { start: number; end: number; text: string } | null {
  if (!sel || sel.rangeCount === 0 || sel.isCollapsed) return null;
  const range = sel.getRangeAt(0);
  if (!el.contains(range.commonAncestorContainer)) return null;

  const { text, nodes } = collectTextNodes(el);
  if (!text.length || !nodes.length) return null;

  try {
    const pre = el.ownerDocument.createRange();
    pre.selectNodeContents(el);
    pre.setEnd(range.startContainer, range.startOffset);
    const start = pre.toString().length;

    const full = el.ownerDocument.createRange();
    full.selectNodeContents(el);
    full.setEnd(range.endContainer, range.endOffset);
    const end = full.toString().length;

    if (end <= start) return null;
    return { start, end, text };
  } catch {
    return null;
  }
}

export function clearSyncHighlight(roots: readonly HTMLElement[]): void {
  const docs = new Set<Document>();
  for (const root of roots) {
    if (!root?.isConnected) continue;
    docs.add(root.ownerDocument);
    for (const el of Array.from(root.querySelectorAll(`[${SYNC_ATTR}]`))) {
      el.removeAttribute(SYNC_ATTR);
    }
  }
  for (const doc of docs) {
    const reg = getHighlightRegistry(doc);
    try {
      reg?.highlights?.delete?.(SYNC_HIGHLIGHT_NAME);
    } catch {
      // 忽略清理异常
    }
  }
}

export function findCounterparts(
  roots: readonly HTMLElement[],
  refPath: string,
  targetRole: "source" | "translation",
): HTMLElement[] {
  const escaped = escapeAttrValue(refPath);
  const selector =
    targetRole === "translation"
      ? `.${TRANSLATION_CLASS}[data-source-ref-path="${escaped}"]`
      : `[data-ref-path="${escaped}"]:not(.${TRANSLATION_CLASS})`;
  const found: HTMLElement[] = [];
  for (const root of roots) {
    if (!root?.isConnected) continue;
    for (const el of Array.from(root.querySelectorAll(selector))) {
      found.push(el as HTMLElement);
    }
  }
  return found;
}

/** 悬停段落：对另一侧的整块施加联动高亮 */
export function highlightHoverCounterparts(
  roots: readonly HTMLElement[],
  refPath: string,
  targetRole: "source" | "translation",
): void {
  clearSyncHighlight(roots);
  const targets = findCounterparts(roots, refPath, targetRole);
  for (const target of targets) {
    target.setAttribute(SYNC_ATTR, "true");
  }
}

/** 划词选区：启发式定位对应句段并用 CSS Custom Highlight API 精准着色，降级时回退到整块着色 */
export function highlightSelectionCounterparts(
  roots: readonly HTMLElement[],
  refPath: string,
  sourceElement: HTMLElement,
  selection: Selection,
  targetRole: "source" | "translation",
): void {
  clearSyncHighlight(roots);
  const offsets = selectionOffsetsInElement(sourceElement, selection);
  const targets = findCounterparts(roots, refPath, targetRole);
  if (!targets.length) return;

  if (!offsets) {
    for (const target of targets) target.setAttribute(SYNC_ATTR, "true");
    return;
  }

  const byDoc = new Map<Document, Range[]>();
  const fallbackTargets: HTMLElement[] = [];

  for (const target of targets) {
    const targetText = collectTextNodes(target).text;
    const mapped = mapSelectionToTranslation(offsets.start, offsets.end, offsets.text, targetText);
    if (!mapped) {
      fallbackTargets.push(target);
      continue;
    }
    const range = buildRangeForOffsets(target, mapped.start, mapped.end);
    if (!range) {
      fallbackTargets.push(target);
      continue;
    }
    const doc = target.ownerDocument;
    if (getHighlightRegistry(doc)) {
      const list = byDoc.get(doc) || [];
      list.push(range);
      byDoc.set(doc, list);
    } else {
      fallbackTargets.push(target);
    }
  }

  for (const [doc, ranges] of byDoc.entries()) {
    const reg = getHighlightRegistry(doc);
    if (!reg) continue;
    try {
      const hl = new reg.HighlightCtor(...ranges);
      reg.highlights.set(SYNC_HIGHLIGHT_NAME, hl);
    } catch {
      for (const target of targets) target.setAttribute(SYNC_ATTR, "true");
    }
  }

  for (const target of fallbackTargets) {
    target.setAttribute(SYNC_ATTR, "true");
  }
}
