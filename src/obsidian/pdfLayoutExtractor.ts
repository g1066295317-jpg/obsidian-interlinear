// SPDX-License-Identifier: AGPL-3.0-or-later
// Interlinear for Obsidian — PDF 智能版面分析器（双栏检测、行内上下标融合、公式/算法/插图包围盒识别）

export interface PdfRawTextItem {
  str: string;
  /** 左上角坐标系下的边界（单位：PDF pt，未缩放） */
  x: number;
  y: number;
  width: number;
  height: number;
  fontSize: number;
  fontName: string;
}

export interface PdfBBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

export type PdfLayoutBlock =
  | {
      kind: "heading" | "paragraph" | "caption";
      text: string;
      bbox: PdfBBox;
    }
  | {
      kind: "crop";
      cropType: "formula" | "algorithm" | "figure" | "table";
      bbox: PdfBBox;
      alt: string;
    };

interface TextLine {
  x: number;
  y: number;
  right: number;
  bottom: number;
  fontSize: number;
  text: string;
  items: PdfRawTextItem[];
  mathScore: number;
  isMathLine: boolean;
  column: "full" | "left" | "right";
}

// 强数学公式符号（不包含正文常见的尺寸乘号 ×、中点 ·、±）
const STRONG_MATH_SYMBOLS_RE =
  /[∑∏∫∂∇√∞≈≠≤≥÷∈∉⊂⊃⊆⊇∪∩∀∃←→↔⇒⇔∝∼≃≅≡⊥∥∠∧∨¬αβγδεζηθικλμνξπρστυφχψωΓΔΘΛΞΠΣΥΦΨΩ˜ˆ¯⃗]/gu;
const WEAK_MATH_SYMBOLS_RE = /[×·±]/gu;
const PRIVATE_USE_RE = /[\uE000-\uF8FF\uFFFD□▯■]/gu;
const EQUATION_NUM_RE = /\(\s*\d+(?:\.\d+)?[a-z]?\s*\)\s*$/u;
const CAPTION_RE = /^(?:fig(?:ure)?\.?\s*\d+|table\s*\d+|algorithm\s*\d+|图\s*\d+|表\s*\d+|算法\s*\d+)\b/iu;
const SUBFIGURE_CAPTION_RE = /^\([a-z]\)\s+\S/u;
const ALGORITHM_START_RE = /^algorithm\s+\d+\b/iu;
const PSEUDOCODE_KW_RE =
  /\b(?:while|end\s+while|for\s+all|end\s+for|initialize|initialization|converged|return|input:|output:|repeat|until|if\s+.+\s+then)\b/iu;
const MATH_FONT_RE = /(?:cmmi|cmsy|cmex|msam|msbm|eufm|eusb|math|symbol|stix|cambria\s*math)/iu;

function unionBox(a: PdfBBox, b: PdfBBox): PdfBBox {
  const x1 = Math.min(a.x, b.x);
  const y1 = Math.min(a.y, b.y);
  const x2 = Math.max(a.x + a.width, b.x + b.width);
  const y2 = Math.max(a.y + a.height, b.y + b.height);
  return { x: x1, y: y1, width: Math.max(0, x2 - x1), height: Math.max(0, y2 - y1) };
}

function boxesOverlapOrNear(a: PdfBBox, b: PdfBBox, marginX: number, marginY: number): boolean {
  return !(
    a.x + a.width + marginX < b.x ||
    b.x + b.width + marginX < a.x ||
    a.y + a.height + marginY < b.y ||
    b.y + b.height + marginY < a.y
  );
}

/** 评估一行的数学/符号密度（0 ~ 1+，>= 0.55 视为独立公式/符号行；绝不误伤正常自然语言正文） */
export function scoreMathLine(text: string, items: readonly PdfRawTextItem[]): number {
  const cleaned = text.trim();
  if (!cleaned) return 0;
  // 正常图注、子图标题不是公式行
  if (CAPTION_RE.test(cleaned) || SUBFIGURE_CAPTION_RE.test(cleaned)) return 0;

  const strongMath: string[] = cleaned.match(STRONG_MATH_SYMBOLS_RE) || [];
  const weakMath: string[] = cleaned.match(WEAK_MATH_SYMBOLS_RE) || [];
  const privateMatches: string[] = cleaned.match(PRIVATE_USE_RE) || [];
  const operators: string[] = cleaned.match(/[=<>+\-*/^_{}\[\]|()]/g) || [];
  const words: string[] = cleaned.match(/[A-Za-z]{3,}|[\u4e00-\u9fff]{2,}/gu) || [];
  const wordChars = words.reduce((acc, w) => acc + w.length, 0);
  const nonSpaceLen = cleaned.replace(/\s+/gu, "").length || 1;
  const wordRatio = wordChars / nonSpaceLen;

  // 保护正常自然语言句子：含 >= 5 个英文/中文正常词且文字占比 >= 50%，除非带行末公式编号且含核心算子，绝不当作独立公式裁剪！
  const hasCoreFormulaOp =
    /[=←→↔⇒⇔∑∏∫∂∇]/u.test(cleaned) || EQUATION_NUM_RE.test(cleaned);
  if (words.length >= 5 && wordRatio >= 0.5 && !EQUATION_NUM_RE.test(cleaned)) {
    // 仅有 ×（如 1×1, 3×3 and 5×5 convolutions）或少量行内希腊变量的正文行必须保留为正常正文
    if (!PSEUDOCODE_KW_RE.test(cleaned) || !cleaned.includes("←")) {
      return 0;
    }
  }

  let mathFontChars = 0;
  let totalItemChars = 0;
  for (const it of items) {
    const len = it.str.trim().length;
    totalItemChars += len;
    if (MATH_FONT_RE.test(it.fontName)) mathFontChars += len;
  }
  const mathFontRatio = totalItemChars > 0 ? mathFontChars / totalItemChars : 0;

  let score = 0;
  if (strongMath.length >= 2 && wordRatio < 0.52) score += 0.5;
  else if (strongMath.length === 1 && wordRatio < 0.35 && nonSpaceLen < 40) score += 0.3;

  if (privateMatches.length >= 1 && wordRatio < 0.55) score += 0.4;
  if (EQUATION_NUM_RE.test(cleaned) && wordRatio < 0.55 && (hasCoreFormulaOp || strongMath.length > 0)) {
    score += 0.55;
  }
  if (mathFontRatio >= 0.45 && wordRatio < 0.55) score += 0.5;
  if (operators.length / nonSpaceLen >= 0.25 && wordRatio < 0.45 && hasCoreFormulaOp) {
    score += 0.4;
  }
  if (
    wordRatio < 0.32 &&
    nonSpaceLen <= 72 &&
    (strongMath.length > 0 || (weakMath.length > 0 && hasCoreFormulaOp) || operators.length >= 3)
  ) {
    score += 0.45;
  }
  if (
    PSEUDOCODE_KW_RE.test(cleaned) &&
    (cleaned.includes("←") || strongMath.length > 0 || privateMatches.length > 0)
  ) {
    score += 0.6;
  }
  // 极短的孤立数学上下限/变量碎片（如 "i<j", "m=1", "i=1"）
  if (nonSpaceLen <= 12 && wordRatio < 0.2 && (strongMath.length > 0 || /[=<>←]/u.test(cleaned))) {
    score += 0.55;
  }
  return score;
}

/** 估算一组文本项是否呈现双栏布局 */
function detectTwoColumn(items: readonly PdfRawTextItem[], pageWidth: number): boolean {
  if (pageWidth <= 0 || items.length < 20) return false;
  const midLeft = pageWidth * 0.47;
  const midRight = pageWidth * 0.53;
  let leftOnly = 0;
  let rightOnly = 0;
  let crossing = 0;

  for (const it of items) {
    if (it.str.trim().length < 2) continue;
    const right = it.x + it.width;
    if (right <= midRight) leftOnly++;
    else if (it.x >= midLeft) rightOnly++;
    else crossing++;
  }

  const total = leftOnly + rightOnly + crossing;
  if (total < 15) return false;
  return leftOnly / total >= 0.3 && rightOnly / total >= 0.3 && crossing / total <= 0.18;
}

/** 把同一栏内属于同一视觉行的 TextItem（含上下标）聚合成 TextLine */
function buildLinesForColumn(
  items: readonly PdfRawTextItem[],
  column: "full" | "left" | "right",
  medianFontSize: number,
): TextLine[] {
  if (!items.length) return [];

  // 先按纵坐标从上到下排序
  const sorted = [...items].sort((a, b) => a.y - b.y || a.x - b.x);
  const clusters: PdfRawTextItem[][] = [];

  for (const item of sorted) {
    let placed = false;
    // 只和最近几行比较，处理上下标偏移（如 x_i 略低、x^2 略高）
    for (let k = clusters.length - 1; k >= Math.max(0, clusters.length - 4); k--) {
      const row = clusters[k];
      const baseY = row[0].y;
      const baseH = Math.max(row[0].fontSize, item.fontSize, medianFontSize * 0.8);
      const itemCenter = item.y + item.height * 0.5;
      const rowTop = Math.min(...row.map((r) => r.y));
      const rowBottom = Math.max(...row.map((r) => r.y + r.height));
      const overlapsY = itemCenter >= rowTop - baseH * 0.25 && itemCenter <= rowBottom + baseH * 0.3;
      const closeBaseline = Math.abs(item.y - baseY) <= baseH * 0.55;
      if (overlapsY || closeBaseline) {
        row.push(item);
        placed = true;
        break;
      }
    }
    if (!placed) clusters.push([item]);
  }

  const lines: TextLine[] = [];
  for (const row of clusters) {
    row.sort((a, b) => a.x - b.x);
    let text = "";
    let prev: PdfRawTextItem | null = null;
    let x1 = Infinity;
    let y1 = Infinity;
    let x2 = -Infinity;
    let y2 = -Infinity;
    let maxFont = 0;

    for (const it of row) {
      x1 = Math.min(x1, it.x);
      y1 = Math.min(y1, it.y);
      x2 = Math.max(x2, it.x + it.width);
      y2 = Math.max(y2, it.y + it.height);
      maxFont = Math.max(maxFont, it.fontSize);

      const piece = it.str;
      if (!prev) {
        text = piece.trimStart();
      } else {
        const gap = it.x - (prev.x + prev.width);
        const isSubOrSup =
          it.fontSize < prev.fontSize * 0.85 || prev.fontSize < it.fontSize * 0.85;
        const spaceThreshold = isSubOrSup
          ? Math.max(2.2, maxFont * 0.28)
          : Math.max(1.0, Math.min(prev.fontSize, it.fontSize) * 0.18);

        if (text.endsWith("-") && /^[a-z]/u.test(piece.trimStart())) {
          text = text.slice(0, -1) + piece.trimStart();
        } else if (
          gap > spaceThreshold &&
          !text.endsWith(" ") &&
          !piece.startsWith(" ") &&
          !/^[,.;:!?)\]}]/u.test(piece) &&
          !/[(\[{]$/u.test(text)
        ) {
          text += " " + piece.trimStart();
        } else {
          text += piece;
        }
      }
      prev = it;
    }

    const cleaned = text.replace(/\s+/gu, " ").trim();
    if (!cleaned) continue;
    const mathScore = scoreMathLine(cleaned, row);
    lines.push({
      x: x1,
      y: y1,
      right: x2,
      bottom: y2,
      fontSize: maxFont,
      text: cleaned,
      items: row,
      mathScore,
      isMathLine: mathScore >= 0.55,
      column,
    });
  }

  lines.sort((a, b) => a.y - b.y);
  return lines;
}

/** 将同一栏的 TextLine 序列转换为文本段落块 + 公式/算法裁剪块 */
function groupColumnLinesToBlocks(
  lines: readonly TextLine[],
  medianFontSize: number,
  colLeft: number,
  colRight: number,
): PdfLayoutBlock[] {
  const result: PdfLayoutBlock[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];

    // 1. 算法标题行（Algorithm N ...）：保留标题文字可翻译，紧随其后的伪代码行整块裁剪为高清原图！
    if (ALGORITHM_START_RE.test(line.text)) {
      const capLines: TextLine[] = [line];
      let j = i + 1;
      while (
        j < lines.length &&
        !lines[j].isMathLine &&
        !PSEUDOCODE_KW_RE.test(lines[j].text) &&
        lines[j].y - lines[j - 1].bottom <= medianFontSize * 1.4 &&
        capLines.length < 4
      ) {
        capLines.push(lines[j]);
        j++;
      }
      const capBox = capLines.reduce(
        (acc, l) => unionBox(acc, { x: l.x, y: l.y, width: l.right - l.x, height: l.bottom - l.y }),
        { x: line.x, y: line.y, width: line.right - line.x, height: line.bottom - line.y },
      );
      result.push({
        kind: "caption",
        text: capLines.map((l) => l.text).join(" "),
        bbox: capBox,
      });

      // 收集紧接在算法标题后的伪代码主体行
      const bodyStart = j;
      let bodyEnd = j;
      while (bodyEnd < lines.length) {
        const cur = lines[bodyEnd];
        const prev = lines[bodyEnd - 1];
        const vGap = cur.y - prev.bottom;
        const looksPseudo =
          cur.isMathLine ||
          cur.mathScore >= 0.25 ||
          PSEUDOCODE_KW_RE.test(cur.text) ||
          PRIVATE_USE_RE.test(cur.text) ||
          cur.text.includes("←");
        if (looksPseudo && vGap <= medianFontSize * 3.5) {
          bodyEnd++;
          continue;
        }
        // 算法结尾常见的 "end while" / "end for" / "Normalizing"
        if (bodyEnd > bodyStart && vGap <= medianFontSize * 2.2 && cur.text.length < 45 && !/[.!?]$/.test(cur.text)) {
          bodyEnd++;
          continue;
        }
        break;
      }

      if (bodyEnd > bodyStart) {
        let algoBox: PdfBBox = {
          x: lines[bodyStart].x,
          y: lines[bodyStart].y,
          width: lines[bodyStart].right - lines[bodyStart].x,
          height: lines[bodyStart].bottom - lines[bodyStart].y,
        };
        for (let k = bodyStart + 1; k < bodyEnd; k++) {
          const l = lines[k];
          algoBox = unionBox(algoBox, { x: l.x, y: l.y, width: l.right - l.x, height: l.bottom - l.y });
        }
        result.push({
          kind: "crop",
          cropType: "algorithm",
          bbox: {
            x: Math.min(algoBox.x, colLeft),
            y: algoBox.y,
            width: Math.max(algoBox.width, colRight - Math.min(algoBox.x, colLeft)),
            height: algoBox.height,
          },
          alt: capLines[0].text,
        });
      }
      i = bodyEnd;
      continue;
    }

    // 2. 独立公式块（合并相邻公式行、分式分子分母、求和上下限、公式编号）
    if (line.isMathLine) {
      let box: PdfBBox = {
        x: line.x,
        y: line.y,
        width: line.right - line.x,
        height: line.bottom - line.y,
      };
      let j = i + 1;
      while (j < lines.length) {
        const next = lines[j];
        const vGap = next.y - (box.y + box.height);
        if (vGap > medianFontSize * 2.4) break;
        if (next.isMathLine || next.mathScore >= 0.3 || EQUATION_NUM_RE.test(next.text)) {
          box = unionBox(box, {
            x: next.x,
            y: next.y,
            width: next.right - next.x,
            height: next.bottom - next.y,
          });
          j++;
          continue;
        }
        break;
      }
      result.push({
        kind: "crop",
        cropType: "formula",
        bbox: box,
        alt: "Formula",
      });
      i = j;
      continue;
    }

    // 3. 图注/表注（Figure N / Fig. N / Table N）
    if (CAPTION_RE.test(line.text)) {
      const capLines: TextLine[] = [line];
      let j = i + 1;
      while (j < lines.length) {
        const next = lines[j];
        const prev = lines[j - 1];
        if (next.isMathLine || CAPTION_RE.test(next.text)) break;
        if (next.y - prev.bottom > medianFontSize * 1.15) break;
        if (next.fontSize > line.fontSize * 1.12) break;
        capLines.push(next);
        j++;
      }
      const box = capLines.reduce(
        (acc, l) => unionBox(acc, { x: l.x, y: l.y, width: l.right - l.x, height: l.bottom - l.y }),
        { x: line.x, y: line.y, width: line.right - line.x, height: line.bottom - line.y },
      );
      result.push({
        kind: "caption",
        text: joinParagraphLines(capLines),
        bbox: box,
      });
      i = j;
      continue;
    }

    // 4. 章节标题（字号明显大于正文中位数且非长段落）
    const isHeading =
      line.fontSize >= medianFontSize * 1.15 &&
      line.text.length <= 160 &&
      !line.text.endsWith(".");
    if (isHeading) {
      const hLines: TextLine[] = [line];
      let j = i + 1;
      while (
        j < lines.length &&
        !lines[j].isMathLine &&
        lines[j].fontSize >= medianFontSize * 1.12 &&
        lines[j].y - lines[j - 1].bottom <= line.fontSize * 1.2 &&
        hLines.length < 3
      ) {
        hLines.push(lines[j]);
        j++;
      }
      const box = hLines.reduce(
        (acc, l) => unionBox(acc, { x: l.x, y: l.y, width: l.right - l.x, height: l.bottom - l.y }),
        { x: line.x, y: line.y, width: line.right - line.x, height: line.bottom - line.y },
      );
      result.push({
        kind: "heading",
        text: joinParagraphLines(hLines),
        bbox: box,
      });
      i = j;
      continue;
    }

    // 5. 普通正文段落合并
    const pLines: TextLine[] = [line];
    let j = i + 1;
    while (j < lines.length) {
      const next = lines[j];
      const prev = lines[j - 1];
      if (next.isMathLine || CAPTION_RE.test(next.text) || ALGORITHM_START_RE.test(next.text)) {
        break;
      }
      const isNextHeading = next.fontSize >= medianFontSize * 1.15 && next.text.length <= 160 && !next.text.endsWith(".");
      if (isNextHeading) break;

      const vGap = next.y - prev.bottom;
      if (vGap > medianFontSize * 1.15) break;

      // 段首明显缩进且上一行以句号结尾 → 新段落
      const prevShort = prev.right < colRight - (colRight - colLeft) * 0.16;
      const nextIndented = next.x - colLeft > medianFontSize * 1.1;
      if (/[.!?。！？]$/u.test(prev.text) && (prevShort || nextIndented) && vGap > medianFontSize * 0.25) {
        break;
      }

      pLines.push(next);
      j++;
    }

    const box = pLines.reduce(
      (acc, l) => unionBox(acc, { x: l.x, y: l.y, width: l.right - l.x, height: l.bottom - l.y }),
      { x: line.x, y: line.y, width: line.right - line.x, height: line.bottom - line.y },
    );
    const joined = joinParagraphLines(pLines);
    if (joined.length >= 2) {
      result.push({
        kind: "paragraph",
        text: joined,
        bbox: box,
      });
    }
    i = j;
  }

  return result;
}

function joinParagraphLines(lines: readonly TextLine[]): string {
  let out = "";
  for (const line of lines) {
    // 清理 PDF 私有区占位乱码字符
    const t = line.text.replace(PRIVATE_USE_RE, "").replace(/\s+/gu, " ").trim();
    if (!t) continue;
    if (!out) {
      out = t;
    } else if (out.endsWith("-") && /^[a-z]/u.test(t)) {
      out = out.slice(0, -1) + t;
    } else {
      out += " " + t;
    }
  }
  return out.trim();
}

/** 合并重叠/紧邻的图片区域，并过滤掉极小装饰图或整页水印背景 */
export function mergeImageBoxes(
  rawImages: readonly PdfBBox[],
  pageWidth: number,
  pageHeight: number,
): PdfBBox[] {
  const valid = rawImages.filter(
    (b) =>
      b.width >= 28 &&
      b.height >= 24 &&
      b.width <= pageWidth * 0.98 &&
      b.height <= pageHeight * 0.88 &&
      b.x + b.width > 0 &&
      b.y + b.height > 0,
  );
  const merged: PdfBBox[] = [];
  for (const box of valid) {
    let absorbed = false;
    for (let i = 0; i < merged.length; i++) {
      if (boxesOverlapOrNear(merged[i], box, 24, 24)) {
        merged[i] = unionBox(merged[i], box);
        absorbed = true;
        break;
      }
    }
    if (!absorbed) merged.push({ ...box });
  }
  // 第二遍收敛（处理链式相邻子图，如 Fig 1a + Fig 1b）
  let changed = true;
  while (changed) {
    changed = false;
    for (let i = 0; i < merged.length; i++) {
      for (let j = i + 1; j < merged.length; j++) {
        if (boxesOverlapOrNear(merged[i], merged[j], 28, 32)) {
          merged[i] = unionBox(merged[i], merged[j]);
          merged.splice(j, 1);
          changed = true;
          break;
        }
      }
      if (changed) break;
    }
  }
  return merged;
}

/**
 * 综合页面文本项与嵌入图片包围盒，输出按正确阅读顺序排列的段落与高清裁剪块。
 */
export function analyzePdfPageLayout(
  rawItems: readonly PdfRawTextItem[],
  imageBoxes: readonly PdfBBox[],
  pageWidth: number,
  pageHeight: number,
): PdfLayoutBlock[] {
  // 1. 过滤页眉页脚短文本（顶部 4.5% 与底部 5.5%）
  const filtered = rawItems.filter((it) => {
    const t = it.str.trim();
    if (!t) return false;
    if (it.y < pageHeight * 0.045 && t.length < 60) return false;
    if (it.y + it.height > pageHeight * 0.945 && t.length < 60) return false;
    return true;
  });

  const mergedImages = mergeImageBoxes(imageBoxes, pageWidth, pageHeight);

  // 剔除完全落在插图内部的小图内标注文字（图本身会被整块高清裁剪，避免把图里的标签拆出来乱翻译）
  const bodyItems = filtered.filter((it) => {
    const cx = it.x + it.width * 0.5;
    const cy = it.y + it.height * 0.5;
    return !mergedImages.some(
      (img) =>
        cx >= img.x - 4 &&
        cx <= img.x + img.width + 4 &&
        cy >= img.y - 4 &&
        cy <= img.y + img.height + 4,
    );
  });

  if (!bodyItems.length && !mergedImages.length) return [];

  const sizes = bodyItems.map((it) => it.fontSize).sort((a, b) => a - b);
  const medianFontSize = sizes[Math.floor(sizes.length / 2)] || 10;

  const isTwoCol = detectTwoColumn(bodyItems, pageWidth);
  const midX = pageWidth * 0.5;

  let textBlocks: PdfLayoutBlock[] = [];

  if (!isTwoCol) {
    const lines = buildLinesForColumn(bodyItems, "full", medianFontSize);
    const colLeft = lines.length ? Math.min(...lines.map((l) => l.x)) : pageWidth * 0.08;
    const colRight = lines.length ? Math.max(...lines.map((l) => l.right)) : pageWidth * 0.92;
    textBlocks = groupColumnLinesToBlocks(lines, medianFontSize, colLeft, colRight);
  } else {
    // 双栏页：先区分跨栏通栏元素与左/右栏元素
    const fullItems: PdfRawTextItem[] = [];
    const leftItems: PdfRawTextItem[] = [];
    const rightItems: PdfRawTextItem[] = [];

    for (const it of bodyItems) {
      const right = it.x + it.width;
      if (it.x < pageWidth * 0.45 && right > pageWidth * 0.55) {
        fullItems.push(it);
      } else if (it.x + it.width * 0.5 < midX) {
        leftItems.push(it);
      } else {
        rightItems.push(it);
      }
    }

    const fullLines = buildLinesForColumn(fullItems, "full", medianFontSize);
    const leftLines = buildLinesForColumn(leftItems, "left", medianFontSize);
    const rightLines = buildLinesForColumn(rightItems, "right", medianFontSize);

    // 找出将页面纵向分段的通栏分界（如论文标题/摘要在顶部，或通栏大图/跨栏公式）
    const topBandY =
      fullLines.length && fullLines[0].y < pageHeight * 0.35
        ? Math.max(...fullLines.filter((l) => l.y < pageHeight * 0.35).map((l) => l.bottom))
        : 0;

    const topFull = fullLines.filter((l) => l.y <= topBandY);
    const restFull = fullLines.filter((l) => l.y > topBandY);
    const leftTop = leftLines.filter((l) => l.y < topBandY && topBandY > 0);
    const leftMain = leftLines.filter((l) => l.y >= topBandY || topBandY === 0);
    const rightMain = rightLines.filter((l) => l.y >= topBandY || topBandY === 0);

    const leftColMin = leftMain.length ? Math.min(...leftMain.map((l) => l.x)) : pageWidth * 0.06;
    const leftColMax = leftMain.length ? Math.max(...leftMain.map((l) => l.right)) : pageWidth * 0.48;
    const rightColMin = rightMain.length ? Math.min(...rightMain.map((l) => l.x)) : pageWidth * 0.52;
    const rightColMax = rightMain.length ? Math.max(...rightMain.map((l) => l.right)) : pageWidth * 0.94;

    if (topFull.length || leftTop.length) {
      const mergedTop = [...topFull, ...leftTop].sort((a, b) => a.y - b.y);
      textBlocks.push(
        ...groupColumnLinesToBlocks(mergedTop, medianFontSize, pageWidth * 0.08, pageWidth * 0.92),
      );
    }
    textBlocks.push(...groupColumnLinesToBlocks(leftMain, medianFontSize, leftColMin, leftColMax));
    textBlocks.push(...groupColumnLinesToBlocks(rightMain, medianFontSize, rightColMin, rightColMax));
    if (restFull.length) {
      textBlocks.push(
        ...groupColumnLinesToBlocks(restFull, medianFontSize, pageWidth * 0.08, pageWidth * 0.92),
      );
    }
  }

  // 2. 将检测到的插图包围盒插入到最合适的阅读位置（通常在对应 Figure 图注正上方）
  const figureBlocks: PdfLayoutBlock[] = mergedImages.map((bbox, idx) => ({
    kind: "crop",
    cropType: "figure",
    bbox,
    alt: `Figure ${idx + 1}`,
  }));

  if (!figureBlocks.length) return textBlocks;

  const combined = [...textBlocks];
  for (const fig of figureBlocks) {
    // 查找在图下方最近的同栏 caption 或块，把图插在它前面
    let insertIdx = combined.length;
    let bestDist = Infinity;
    const figCenterX = fig.bbox.x + fig.bbox.width * 0.5;
    const figBottom = fig.bbox.y + fig.bbox.height;

    for (let idx = 0; idx < combined.length; idx++) {
      const b = combined[idx];
      const bCenterX = b.bbox.x + b.bbox.width * 0.5;
      const sameCol =
        !isTwoCol ||
        fig.bbox.width > pageWidth * 0.52 ||
        (figCenterX < midX) === (bCenterX < midX);
      if (!sameCol) continue;
      const dist = b.bbox.y - figBottom;
      if (dist >= -15 && dist < bestDist) {
        bestDist = dist;
        insertIdx = idx;
      }
    }
    combined.splice(insertIdx, 0, fig);
  }

  return combined;
}
