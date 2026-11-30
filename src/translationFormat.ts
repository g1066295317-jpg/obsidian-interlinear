// SPDX-License-Identifier: AGPL-3.0-or-later
// Interlinear for Obsidian — 公式/代码/URL 占位保护、模型输出清洗与安全 DOM 渲染

const PROTECTED =
  /(\$\$[\s\S]+?\$\$|\$[^$\n]+?\$|\\\[[\s\S]+?\\\]|\\\([\s\S]+?\\\)|`[^`\n]+`|https?:\/\/[^\s<>"'）)\]]+|[αβγδεζηθικλμνξπρστυφχψωΓΔΘΛΞΠΣΥΦΨΩ](?:[_^]?[A-Za-z0-9]+)?\s*\([^()\n]{1,32}\))/g;

const TOKEN =
  /⟦\s*IL\s*(\d+)\s*⟧|\[\[\s*IL\s*(\d+)\s*\]\]|【\s*IL\s*(\d+)\s*】/gi;

const INLINE =
  /(`[^`\n]+`|\*\*[^*\n]+\*\*|\*[^*\n]+\*|\$\$[\s\S]+?\$\$|\$[^$\n]+?\$|\\\([\s\S]+?\\\)|\\\[[\s\S]+?\\\])/g;

export interface ProtectedSpans {
  text: string;
  tokens: string[];
}

export type TranslationTokenType = "text" | "strong" | "em" | "code" | "math";

export interface TranslationToken {
  type: TranslationTokenType;
  value: string;
  display?: boolean;
}

export type MathRenderer = (source: string, display: boolean) => HTMLElement | null;

let mathRenderer: MathRenderer | null = null;

/** 注入 Obsidian renderMath 渲染器（测试环境可留空） */
export function setMathRenderer(renderer: MathRenderer | null): void {
  mathRenderer = renderer;
}

export function maskProtectedSpans(text: string): ProtectedSpans {
  const tokens: string[] = [];
  const masked = text.replace(PROTECTED, (match) => {
    const token = `⟦IL${tokens.length}⟧`;
    tokens.push(match);
    return token;
  });
  return { text: masked, tokens };
}

function tokenIndex(match: string): number {
  return Number(
    match
      .replace(/^[[【⟦\s]+/u, "")
      .replace(/[\]】⟧\s]+$/u, "")
      .replace(/^IL/iu, ""),
  );
}

export function restoreProtectedSpans(text: string, tokens: string[]): string {
  return text.replace(TOKEN, (match) => {
    const index = tokenIndex(match);
    return tokens[index] ?? "";
  });
}

function stripMathDelimiters(raw: string): { value: string; display: boolean } {
  if (raw.startsWith("$$")) return { value: raw.slice(2, -2), display: true };
  if (raw.startsWith("\\[")) return { value: raw.slice(2, -2), display: true };
  if (raw.startsWith("\\(")) return { value: raw.slice(2, -2), display: false };
  if (raw.startsWith("$")) return { value: raw.slice(1, -1), display: false };
  return { value: raw, display: false };
}

export function tokenizeTranslation(text: string): TranslationToken[] {
  const tokens: TranslationToken[] = [];
  let last = 0;
  INLINE.lastIndex = 0;
  for (let match = INLINE.exec(text); match; match = INLINE.exec(text)) {
    if (match.index > last) {
      tokens.push({ type: "text", value: text.slice(last, match.index) });
    }
    const raw = match[0];
    if (raw.startsWith("`")) {
      tokens.push({ type: "code", value: raw.slice(1, -1) });
    } else if (raw.startsWith("**")) {
      tokens.push({ type: "strong", value: raw.slice(2, -2) });
    } else if (raw.startsWith("*")) {
      tokens.push({ type: "em", value: raw.slice(1, -1) });
    } else {
      const parsed = stripMathDelimiters(raw);
      tokens.push({ type: "math", value: parsed.value, display: parsed.display });
    }
    last = match.index + raw.length;
  }
  if (last < text.length) {
    tokens.push({ type: "text", value: text.slice(last) });
  }
  return tokens;
}

/**
 * 纯 DOM 节点构造译文，严禁使用 innerHTML，防止模型输出字面 HTML 造成 XSS。
 * 如已注入 Obsidian MathJax 渲染器，则对 math token 直接渲染为原生公式节点。
 */
export function renderTranslationFragment(
  doc: Document,
  text: string,
): DocumentFragment {
  const fragment = doc.createDocumentFragment();
  for (const token of tokenizeTranslation(text)) {
    if (token.type === "text") {
      fragment.append(doc.createTextNode(token.value));
      continue;
    }
    if (token.type === "math" && mathRenderer) {
      try {
        const rendered = mathRenderer(token.value, !!token.display);
        if (rendered) {
          rendered.classList.add("interlinear-math");
          fragment.append(rendered);
          continue;
        }
      } catch {
        // 降级为纯文本 span
      }
    }
    const tag =
      token.type === "strong"
        ? "strong"
        : token.type === "em"
          ? "em"
          : token.type === "code"
            ? "code"
            : "span";
    const element = doc.createElement(tag);
    if (token.type === "math") element.className = "interlinear-math";
    element.textContent = token.value;
    fragment.append(element);
  }
  return fragment;
}

const LEADING_LABEL = /^(?:译文|翻译|中文译文|参考译文|Translation|Translated text)\s*[：:]\s*/iu;
const ANSWER_TAG = /<\/?answer\b[^>]*>/giu;
const FENCE = /^```[\w+-]*\s*\n([\s\S]*?)\n?```$/u;
const QUOTE_PAIRS: Array<[string, string]> = [['"', '"']];

export function sanitizeModelOutput(raw: string): string {
  let text = String(raw ?? "").trim();
  if (!text) return "";

  const fenced = FENCE.exec(text);
  if (fenced) text = fenced[1].trim();

  text = text.replace(ANSWER_TAG, "").trim();
  const outer = /^<([a-z][\w-]*)\b[^>]*>([\s\S]*)<\/\1>$/iu.exec(text);
  if (outer && !/<[a-z!]/iu.test(outer[2])) text = outer[2].trim();

  text = text.replace(LEADING_LABEL, "").trim();

  for (const [open, close] of QUOTE_PAIRS) {
    if (
      text.length > 2 &&
      text.startsWith(open) &&
      text.endsWith(close) &&
      !text.slice(1, -1).includes(close)
    ) {
      text = text.slice(1, -1).trim();
      break;
    }
  }

  return text.replace(/\n{3,}/gu, "\n\n").trim();
}
