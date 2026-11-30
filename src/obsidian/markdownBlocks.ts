// SPDX-License-Identifier: AGPL-3.0-or-later
// Interlinear for Obsidian — Markdown 源码结构化段落解析器（供 Live Preview 实时预览行间译文使用）

import { fnv1aHash } from "../translationCacheKey";

export type MarkdownBlockKind = "paragraph" | "heading" | "list-item" | "quote";

export interface MarkdownBlock {
  refPath: string;
  kind: MarkdownBlockKind;
  /** 1-based 起始行号 */
  fromLine: number;
  /** 1-based 结束行号 */
  toLine: number;
  /** 文档字符起始偏移 */
  fromOffset: number;
  /** 文档字符结束偏移（行尾，用于放置 block: true 译文小部件） */
  toOffset: number;
  /** 供翻译与缓存的规范化文本 */
  text: string;
}

export interface MarkdownParseScope {
  body: boolean;
  titles: boolean;
  listItems: boolean;
  notes: boolean;
  skipReferences: boolean;
}

const REFERENCE_HEADING_RE = /^(?:references|bibliography|works cited|文献|参考文献|引用文献)$/iu;
const FENCE_RE = /^\s{0,3}(`{3,}|~{3,})/;
const HEADING_RE = /^\s{0,3}(#{1,6})\s+(.+?)\s*#*\s*$/;
const LIST_ITEM_RE = /^\s*(?:[-*+]|\d+[.)])\s+(?:\[[ xX]\]\s+)?(.+)$/;
const QUOTE_RE = /^\s*>\s?(.*)$/;
const HR_RE = /^\s{0,3}(?:[-*_]\s*){3,}$/;
const TABLE_LINE_RE = /^\s*\|.*\|\s*$/;
const CALLOUT_HEADER_RE = /^\[![a-zA-Z0-9_-]+\][+-]?\s*/;

/** 温和清洗 Markdown 装饰语法，同时保留 LaTeX 公式、行内代码与 URL */
export function cleanMarkdownInline(raw: string): string {
  return raw
    // 保留链接显示文本 [label](url) -> label，但避免误伤纯图片 ![[...]]
    .replace(/!\[\[[^\]]+\]\]/g, "")
    .replace(/!\[([^\]]*)\]\([^)]+\)/g, "$1")
    .replace(/\[\[([^\]|]+)\|([^\]]+)\]\]/g, "$2")
    .replace(/\[\[([^\]]+)\]\]/g, "$1")
    .replace(/\[([^\]]+)\]\(([^)]+)\)/g, "$1")
    // 去掉外层高亮 ==text== 与删除线 ~~text~~
    .replace(/==([^=\n]+)==/g, "$1")
    .replace(/~~([^~\n]+)~~/g, "$1")
    .replace(/\s+/gu, " ")
    .trim();
}

export function parseMarkdownBlocks(
  docText: string,
  scope: MarkdownParseScope,
): MarkdownBlock[] {
  const rawLines = docText.split("\n");
  const lineOffsets: number[] = [];
  let offset = 0;
  for (let i = 0; i < rawLines.length; i++) {
    lineOffsets.push(offset);
    offset += rawLines[i].length + 1; // +1 for '\n'
  }

  const lineEndOffset = (idx: number): number =>
    lineOffsets[idx] + rawLines[idx].length;

  const blocks: MarkdownBlock[] = [];
  const seenHashCounts = new Map<string, number>();

  const pushBlock = (
    kind: MarkdownBlockKind,
    fromIdx: number,
    toIdx: number,
    rawText: string,
    headingLevel = 0,
  ) => {
    const text = cleanMarkdownInline(rawText);
    if (text.length < 2) return;

    if (kind === "paragraph" && !scope.body) return;
    if (kind === "heading" && !scope.titles) return;
    if (kind === "list-item" && !scope.listItems) return;
    if (kind === "quote" && !scope.notes) return;

    const tag =
      kind === "heading"
        ? `h${headingLevel || 2}`
        : kind === "list-item"
          ? "li"
          : kind === "quote"
            ? "blockquote"
            : "p";
    const fp = `${tag}:${fnv1aHash(text)}`;
    const occ = seenHashCounts.get(fp) || 0;
    seenHashCounts.set(fp, occ + 1);

    blocks.push({
      refPath: `${fp}#${occ}`,
      kind,
      fromLine: fromIdx + 1,
      toLine: toIdx + 1,
      fromOffset: lineOffsets[fromIdx],
      toOffset: lineEndOffset(toIdx),
      text,
    });
  };

  let i = 0;
  const n = rawLines.length;

  // 1. 跳过 YAML frontmatter
  if (n > 0 && rawLines[0].trim() === "---") {
    let endFm = -1;
    for (let j = 1; j < n; j++) {
      const t = rawLines[j].trim();
      if (t === "---" || t === "...") {
        endFm = j;
        break;
      }
    }
    if (endFm !== -1) i = endFm + 1;
  }

  let inFence = "";
  let inMathBlock = false;
  let inReferences = false;

  while (i < n) {
    const line = rawLines[i];
    const trimmed = line.trim();

    // 围栏代码块跳过
    const fenceMatch = FENCE_RE.exec(line);
    if (fenceMatch) {
      const marker = fenceMatch[1][0];
      if (!inFence) {
        inFence = marker;
      } else if (marker === inFence) {
        inFence = "";
      }
      i++;
      continue;
    }
    if (inFence) {
      i++;
      continue;
    }

    // 独立数学块 $$ ... $$ 跳过
    if (trimmed === "$$" || (trimmed.startsWith("$$") && !trimmed.slice(2).includes("$$"))) {
      inMathBlock = !inMathBlock;
      i++;
      continue;
    }
    if (inMathBlock) {
      i++;
      continue;
    }

    if (!trimmed || HR_RE.test(line) || TABLE_LINE_RE.test(line)) {
      i++;
      continue;
    }

    // 跳过纯 HTML 注释行
    if (trimmed.startsWith("<!--") && trimmed.endsWith("-->")) {
      i++;
      continue;
    }

    // 标题行
    const hMatch = HEADING_RE.exec(line);
    if (hMatch) {
      const level = hMatch[1].length;
      const headingText = cleanMarkdownInline(hMatch[2]);
      if (scope.skipReferences) {
        if (REFERENCE_HEADING_RE.test(headingText)) {
          inReferences = true;
          i++;
          continue;
        }
        if (inReferences && level <= 2) {
          inReferences = false;
        }
      }
      if (!inReferences) {
        pushBlock("heading", i, i, hMatch[2], level);
      }
      i++;
      continue;
    }

    if (scope.skipReferences && inReferences) {
      i++;
      continue;
    }

    // 列表项（单行或其缩进续行）
    const liMatch = LIST_ITEM_RE.exec(line);
    if (liMatch) {
      const start = i;
      const parts = [liMatch[1]];
      i++;
      while (i < n) {
        const next = rawLines[i];
        const nextTrim = next.trim();
        if (
          !nextTrim ||
          FENCE_RE.test(next) ||
          HEADING_RE.test(next) ||
          LIST_ITEM_RE.test(next) ||
          QUOTE_RE.test(next) ||
          HR_RE.test(next) ||
          TABLE_LINE_RE.test(next)
        ) {
          break;
        }
        if (/^\s{2,}/.test(next)) {
          parts.push(nextTrim);
          i++;
        } else {
          break;
        }
      }
      pushBlock("list-item", start, i - 1, parts.join(" "));
      continue;
    }

    // 引用块 / Callout
    const qMatch = QUOTE_RE.exec(line);
    if (qMatch) {
      const start = i;
      const parts: string[] = [];
      while (i < n) {
        const m = QUOTE_RE.exec(rawLines[i]);
        if (!m) break;
        const inner = m[1].trim();
        if (inner && !CALLOUT_HEADER_RE.test(inner)) {
          parts.push(inner);
        } else if (CALLOUT_HEADER_RE.test(inner)) {
          const titleRest = inner.replace(CALLOUT_HEADER_RE, "").trim();
          if (titleRest) parts.push(titleRest);
        }
        i++;
      }
      if (parts.length) {
        pushBlock("quote", start, i - 1, parts.join(" "));
      }
      continue;
    }

    // 普通正文段落（连续非空行合并为一个块）
    const start = i;
    const parts: string[] = [trimmed];
    i++;
    while (i < n) {
      const next = rawLines[i];
      const nextTrim = next.trim();
      if (
        !nextTrim ||
        FENCE_RE.test(next) ||
        HEADING_RE.test(next) ||
        LIST_ITEM_RE.test(next) ||
        QUOTE_RE.test(next) ||
        HR_RE.test(next) ||
        TABLE_LINE_RE.test(next) ||
        nextTrim.startsWith("$$")
      ) {
        break;
      }
      parts.push(nextTrim);
      i++;
    }
    pushBlock("paragraph", start, i - 1, parts.join(" "));
  }

  return blocks;
}

/** 查找包含指定字符偏移的 Markdown 段落块 */
export function findBlockAtOffset(
  blocks: readonly MarkdownBlock[],
  offset: number,
): MarkdownBlock | null {
  for (const b of blocks) {
    if (offset >= b.fromOffset && offset <= b.toOffset) return b;
  }
  return null;
}
