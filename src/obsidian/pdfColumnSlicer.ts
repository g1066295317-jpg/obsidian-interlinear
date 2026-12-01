// SPDX-License-Identifier: AGPL-3.0-or-later
// Interlinear for Obsidian — 双列 PDF 智能版面识别与单列视觉切割重排引擎
//
// 核心原理：
// 1. 先对原 PDF 页面进行版面识别（单列 vs 双列 + 通栏区段检测 + 最优中缝 gutterX 搜索）。
// 2. 若为双列排版，将其按「通栏区 → 左列从上到下 → 右列从上到下」切割并重排为统一的单列视觉切片流。
// 3. 每个单列切片（PdfSingleColumnSlice）保留原 PDF 精确裁剪框 bbox（由 PDF.js 2.2× 高清原版渲染，
//    公式/伪代码/矢量图/表格 100% 零失真），同时区分：
//    - "translatable": 自然语言段落/标题/图注（携带干净的 sourceText 与右侧译文卡片 1:1 对照）
//    - "visual-only": 独立公式块/算法伪代码块/位图与矢量架构图（仅展示高清原版切片，绝不乱译）

import {
  mergeImageBoxes,
  scoreMathLine,
  type PdfBBox,
  type PdfRawTextItem,
} from "./pdfLayoutExtractor";

export type PdfSliceKind = "translatable" | "visual-only";
export type PdfSliceRole =
  | "paragraph"
  | "heading"
  | "caption"
  | "formula"
  | "algorithm"
  | "figure";

export interface PdfSingleColumnSlice {
  sliceKind: PdfSliceKind;
  role: PdfSliceRole;
  /** 原 PDF 页面上的裁剪框（同列切片水平宽度对齐，重排为单列后视觉整齐划一） */
  bbox: PdfBBox;
  /** 供翻译的规范化文本（仅 sliceKind === "translatable" 时非空） */
  text: string;
  /** 来自于单列/左列/右列标记 */
  columnTag: "full" | "left" | "right";
}

interface InternalLine {
  x: number;
  y: number;
  right: number;
  bottom: number;
  fontSize: number;
  text: string;
  items: PdfRawTextItem[];
  mathScore: number;
  isMathLine: boolean;
}

const PRIVATE_USE_RE = /[\uE000-\uF8FF\uFFFD□▯■]/gu;
const EQUATION_NUM_RE = /\(\s*\d+(?:\.\d+)?[a-z]?\s*\)\s*$/u;
const CAPTION_RE = /^(?:fig(?:ure)?\.?\s*\d+|table\s*\d+|algorithm\s*\d+|图\s*\d+|表\s*\d+|算法\s*\d+)\b/iu;
const SUBFIGURE_CAPTION_RE = /^\([a-z]\)\s+[A-Za-z\u4e00-\u9fff]/u;
const ALGORITHM_START_RE = /^algorithm\s+\d+\b/iu;
const PSEUDOCODE_KW_RE =
  /\b(?:while|end\s+while|for\s+all|end\s+for|initialize|initialization|converged|return|input:|output:|repeat|until|if\s+.+\s+then)\b/iu;

function unionBox(a: PdfBBox, b: PdfBBox): PdfBBox {
  const x1 = Math.min(a.x, b.x);
  const y1 = Math.min(a.y, b.y);
  const x2 = Math.max(a.x + a.width, b.x + b.width);
  const y2 = Math.max(a.y + a.height, b.y + b.height);
  return { x: x1, y: y1, width: Math.max(0, x2 - x1), height: Math.max(0, y2 - y1) };
}

function lineToBox(l: InternalLine): PdfBBox {
  return {
    x: l.x,
    y: l.y,
    width: Math.max(4, l.right - l.x),
    height: Math.max(4, l.bottom - l.y),
  };
}

/** 修复 PDF 常见拆散的连字与分音符（如 "na¨ıve" / "na¯ıve" -> "naïve"） */
function cleanPdfLigatures(raw: string): string {
  return raw
    .replace(/na\s*[¨¯˜]\s*[ıi]ve/giu, "naïve")
    .replace(/\bfi\s+lter/giu, "filter")
    .replace(/\bfl\s+ow/giu, "flow")
    .replace(PRIVATE_USE_RE, "")
    .replace(/\s+/gu, " ")
    .trim();
}

/**
 * 扫描页面中间 [0.42W, 0.58W] 区域，判断是否为双列排版并找出最佳垂直切割线 gutterX。
 */
export function detectTwoColumnGutter(
  items: readonly PdfRawTextItem[],
  pageWidth: number,
): { isTwoColumn: boolean; gutterX: number } {
  if (pageWidth <= 0 || items.length < 16) {
    return { isTwoColumn: false, gutterX: pageWidth * 0.5 };
  }

  // 在 [0.44W, 0.56W] 之间按 1% 步长采样候选分割线，选出被跨越最少且左右最均衡的位置
  const candidates: number[] = [];
  for (let r = 0.44; r <= 0.5601; r += 0.01) {
    candidates.push(pageWidth * r);
  }

  let bestGutter = pageWidth * 0.5;
  let bestCross = Infinity;
  let bestLeft = 0;
  let bestRight = 0;

  const meaningful = items.filter((it) => it.str.trim().length >= 2 && it.width > 3);
  if (meaningful.length < 14) {
    return { isTwoColumn: false, gutterX: pageWidth * 0.5 };
  }

  for (const gx of candidates) {
    let left = 0;
    let right = 0;
    let cross = 0;
    for (const it of meaningful) {
      const x1 = it.x + 1.5;
      const x2 = it.x + it.width - 1.5;
      if (x2 <= gx) left++;
      else if (x1 >= gx) right++;
      else cross++;
    }
    const centerBias = Math.abs(gx - pageWidth * 0.5) * 0.01;
    if (cross + centerBias < bestCross) {
      bestCross = cross + centerBias;
      bestGutter = gx;
      bestLeft = left;
      bestRight = right;
    }
  }

  const total = meaningful.length;
  const crossCount = Math.round(bestCross);
  const isTwoColumn =
    bestLeft / total >= 0.26 &&
    bestRight / total >= 0.26 &&
    crossCount / total <= 0.22;

  if (isTwoColumn) {
    // 用左右两列实际最内侧边缘的中点精修 gutterX，最大化两侧安全间距
    let leftInnerMax = -Infinity;
    let rightInnerMin = Infinity;
    for (const it of meaningful) {
      const x1 = it.x;
      const x2 = it.x + it.width;
      if (x2 <= bestGutter + 1) {
        if (x2 > leftInnerMax) leftInnerMax = x2;
      } else if (x1 >= bestGutter - 1) {
        if (x1 < rightInnerMin) rightInnerMin = x1;
      }
    }
    if (
      Number.isFinite(leftInnerMax) &&
      Number.isFinite(rightInnerMin) &&
      rightInnerMin > leftInnerMax + 2
    ) {
      bestGutter = (leftInnerMax + rightInnerMin) * 0.5;
    }
  }

  return { isTwoColumn, gutterX: bestGutter };
}

/** 将同一列内的 TextItem 聚合成视觉行（融合上下标，不拆碎行内变量） */
function assembleColumnLines(
  items: readonly PdfRawTextItem[],
  medianFontSize: number,
): InternalLine[] {
  if (!items.length) return [];
  const sorted = [...items].sort((a, b) => a.y - b.y || a.x - b.x);
  const clusters: PdfRawTextItem[][] = [];

  for (const item of sorted) {
    let placed = false;
    for (let k = clusters.length - 1; k >= Math.max(0, clusters.length - 4); k--) {
      const row = clusters[k];
      const baseY = row[0].y;
      const baseH = Math.max(row[0].fontSize, item.fontSize, medianFontSize * 0.8);
      const itemCenter = item.y + item.height * 0.5;
      const rowTop = Math.min(...row.map((r) => r.y));
      const rowBottom = Math.max(...row.map((r) => r.y + r.height));
      const overlapsY =
        itemCenter >= rowTop - baseH * 0.25 && itemCenter <= rowBottom + baseH * 0.3;
      const closeBaseline = Math.abs(item.y - baseY) <= baseH * 0.55;
      if (overlapsY || closeBaseline) {
        row.push(item);
        placed = true;
        break;
      }
    }
    if (!placed) clusters.push([item]);
  }

  const lines: InternalLine[] = [];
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

    const cleaned = cleanPdfLigatures(text);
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
    });
  }

  lines.sort((a, b) => a.y - b.y);
  return lines;
}

/**
 * 判断一行是否为矢量图内部的短标签（如流程图方框里的 "Filter concatenation"、"Previous layer"、"1x1 convolutions"）
 */
function isDiagramShortLabelLine(line: InternalLine, colWidth: number): boolean {
  const t = line.text.trim();
  if (!t) return false;
  if (CAPTION_RE.test(t) || SUBFIGURE_CAPTION_RE.test(t)) return false;
  // 真正的自然语言正文通常以句号结尾或铺满栏宽
  const lineW = line.right - line.x;
  const words = t.split(/\s+/u);
  const endsWithSentencePunct = /[.!?;:]$/u.test(t);
  if (endsWithSentencePunct && words.length >= 6) return false;
  if (lineW >= colWidth * 0.85 && words.length >= 8 && !/\d\s*[×x]\s*\d/iu.test(t)) {
    return false;
  }
  // 图内标签典型特征：短词组（<= 5 词），或同一水平行并排几个框标签（如 "1x1 convolutions 3x3 convolutions..."），无句号
  if (
    !endsWithSentencePunct &&
    (words.length <= 5 ||
      /\b(?:layers?|concatenation|pooling|convolutions?|inputs?|outputs?|filters?|softmax|relu|bn|conv|stride|padding|fc|dense)\b/iu.test(
        t,
      ))
  ) {
    return true;
  }
  return false;
}

/**
 * 将单列内的行序列切割为一组对齐的单列切片（统一水平边界 [colLeft, colRight]，保证重排成单列后边缘整齐）
 */
function sliceColumnIntoBlocks(
  lines: readonly InternalLine[],
  medianFontSize: number,
  colLeft: number,
  colRight: number,
  columnTag: "full" | "left" | "right",
  gutterX?: number,
): PdfSingleColumnSlice[] {
  if (!lines.length) return [];
  const colWidth = Math.max(60, colRight - colLeft);
  const slices: PdfSingleColumnSlice[] = [];

  // 严格限制水平安全边界，防止切片越过双栏中缝串入邻列文字
  const safeMinX =
    columnTag === "right" && gutterX !== undefined
      ? Math.max(gutterX + 1, colLeft - 1.5)
      : Math.max(0, colLeft - 2);
  const safeMaxX =
    columnTag === "left" && gutterX !== undefined
      ? Math.min(gutterX - 1, colRight + 1.5)
      : colRight + 2;

  /** 将垂直区间标准化为与当前列同宽、且绝不越过中缝的规整单列裁剪框 */
  const normalizeColumnBox = (raw: PdfBBox): PdfBBox => {
    const x1 = Math.max(safeMinX, Math.min(raw.x, colLeft) - 1.5);
    const x2 = Math.min(safeMaxX, Math.max(raw.x + raw.width, colRight) + 1.5);
    return {
      x: x1,
      y: Math.max(0, raw.y - 1),
      width: Math.max(8, x2 - x1),
      height: Math.max(8, raw.height + 2),
    };
  };

  // 预处理：如果遇到 Figure N / (a) ... 图注，向上回溯吸收紧邻该图注上方的矢量图短标签行！
  const absorbedByDiagram = new Set<number>();
  const diagramRangeBeforeCaption = new Map<number, PdfBBox>();

  for (let idx = 0; idx < lines.length; idx++) {
    const l = lines[idx];
    const isFigCap =
      /^(?:fig(?:ure)?\.?\s*\d+|图\s*\d+)\b/iu.test(l.text) ||
      SUBFIGURE_CAPTION_RE.test(l.text);
    if (!isFigCap) continue;

    let k = idx - 1;
    let diagramBox: PdfBBox | null = null;
    let prevTop = l.y;
    while (k >= 0) {
      const candidate = lines[k];
      const vGap = prevTop - candidate.bottom;
      if (
        (isDiagramShortLabelLine(candidate, colWidth) && vGap <= 160) ||
        (diagramBox !== null && isDiagramShortLabelLine(candidate, colWidth) && vGap <= 180)
      ) {
        absorbedByDiagram.add(k);
        const cBox = lineToBox(candidate);
        diagramBox = diagramBox ? unionBox(diagramBox, cBox) : cBox;
        prevTop = candidate.y;
        k--;
      } else {
        // 如果 candidate 和图注（或已吸收的图内标签顶部）之间有明显空白（>= 38pt），把这段空白也并入矢量图盒
        if (vGap >= 38 && vGap <= 260) {
          const gapTop = candidate.bottom + 4;
          const gapBox: PdfBBox = {
            x: colLeft,
            y: gapTop,
            width: colWidth,
            height: Math.max(20, l.y - gapTop - 2),
          };
          diagramBox = diagramBox ? unionBox(diagramBox, gapBox) : gapBox;
        }
        break;
      }
    }

    // 若图注在栏顶且上方有大段空白
    if (k < 0 && prevTop >= 45) {
      const topGapBox: PdfBBox = {
        x: colLeft,
        y: Math.max(18, prevTop - 160),
        width: colWidth,
        height: Math.min(156, prevTop - 18),
      };
      diagramBox = diagramBox ? unionBox(diagramBox, topGapBox) : topGapBox;
    }

    if (diagramBox && diagramBox.height >= 28) {
      diagramRangeBeforeCaption.set(idx, normalizeColumnBox(diagramBox));
    }
  }

  let i = 0;
  while (i < lines.length) {
    if (absorbedByDiagram.has(i)) {
      i++;
      continue;
    }

    // 如果当前图注行上方检出了矢量架构图区域，先插入该架构图切片（visual-only）
    const preDiagram = diagramRangeBeforeCaption.get(i);
    if (preDiagram) {
      slices.push({
        sliceKind: "visual-only",
        role: "figure",
        bbox: preDiagram,
        text: "",
        columnTag,
      });
    }

    const line = lines[i];

    // 1. Algorithm N 标题 + 伪代码主体
    if (ALGORITHM_START_RE.test(line.text)) {
      const capLines: InternalLine[] = [line];
      let j = i + 1;
      while (
        j < lines.length &&
        !absorbedByDiagram.has(j) &&
        !lines[j].isMathLine &&
        !PSEUDOCODE_KW_RE.test(lines[j].text) &&
        lines[j].y - lines[j - 1].bottom <= medianFontSize * 1.4 &&
        capLines.length < 4
      ) {
        capLines.push(lines[j]);
        j++;
      }
      const capBox = capLines.reduce((acc, l) => unionBox(acc, lineToBox(l)), lineToBox(line));
      slices.push({
        sliceKind: "translatable",
        role: "caption",
        bbox: normalizeColumnBox(capBox),
        text: joinLinesText(capLines),
        columnTag,
      });

      const bodyStart = j;
      let bodyEnd = j;
      while (bodyEnd < lines.length && !absorbedByDiagram.has(bodyEnd)) {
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
        if (
          bodyEnd > bodyStart &&
          vGap <= medianFontSize * 2.2 &&
          cur.text.length < 45 &&
          !/[.!?]$/u.test(cur.text)
        ) {
          bodyEnd++;
          continue;
        }
        break;
      }

      if (bodyEnd > bodyStart) {
        let algoBox = lineToBox(lines[bodyStart]);
        for (let k = bodyStart + 1; k < bodyEnd; k++) {
          algoBox = unionBox(algoBox, lineToBox(lines[k]));
        }
        slices.push({
          sliceKind: "visual-only",
          role: "algorithm",
          bbox: normalizeColumnBox(algoBox),
          text: "",
          columnTag,
        });
      }
      i = bodyEnd;
      continue;
    }

    // 2. 独立数学公式块（visual-only，原版 PDF 切片展示，不翻译）
    if (line.isMathLine) {
      let box = lineToBox(line);
      let j = i + 1;
      while (j < lines.length && !absorbedByDiagram.has(j)) {
        const next = lines[j];
        const vGap = next.y - (box.y + box.height);
        if (vGap > medianFontSize * 2.4) break;
        if (next.isMathLine || next.mathScore >= 0.35 || EQUATION_NUM_RE.test(next.text)) {
          box = unionBox(box, lineToBox(next));
          j++;
          continue;
        }
        break;
      }
      slices.push({
        sliceKind: "visual-only",
        role: "formula",
        bbox: normalizeColumnBox(box),
        text: "",
        columnTag,
      });
      i = j;
      continue;
    }

    // 3. 图注 / 子图图注（Figure N / Table N / (a) ...）
    if (CAPTION_RE.test(line.text) || SUBFIGURE_CAPTION_RE.test(line.text)) {
      const capLines: InternalLine[] = [line];
      let j = i + 1;
      while (j < lines.length && !absorbedByDiagram.has(j)) {
        const next = lines[j];
        const prev = lines[j - 1];
        if (next.isMathLine || CAPTION_RE.test(next.text) || SUBFIGURE_CAPTION_RE.test(next.text)) {
          break;
        }
        if (next.y - prev.bottom > medianFontSize * 1.2) break;
        if (next.fontSize > line.fontSize * 1.12) break;
        capLines.push(next);
        j++;
      }
      const box = capLines.reduce((acc, l) => unionBox(acc, lineToBox(l)), lineToBox(line));
      slices.push({
        sliceKind: "translatable",
        role: "caption",
        bbox: normalizeColumnBox(box),
        text: joinLinesText(capLines),
        columnTag,
      });
      i = j;
      continue;
    }

    // 4. 章节标题
    const isHeading =
      line.fontSize >= medianFontSize * 1.15 &&
      line.text.length <= 160 &&
      !line.text.endsWith(".");
    if (isHeading) {
      const hLines: InternalLine[] = [line];
      let j = i + 1;
      while (
        j < lines.length &&
        !absorbedByDiagram.has(j) &&
        !lines[j].isMathLine &&
        lines[j].fontSize >= medianFontSize * 1.12 &&
        lines[j].y - lines[j - 1].bottom <= line.fontSize * 1.25 &&
        hLines.length < 3
      ) {
        hLines.push(lines[j]);
        j++;
      }
      const box = hLines.reduce((acc, l) => unionBox(acc, lineToBox(l)), lineToBox(line));
      slices.push({
        sliceKind: "translatable",
        role: "heading",
        bbox: normalizeColumnBox(box),
        text: joinLinesText(hLines),
        columnTag,
      });
      i = j;
      continue;
    }

    // 5. 普通正文段落
    const pLines: InternalLine[] = [line];
    let j = i + 1;
    while (j < lines.length && !absorbedByDiagram.has(j)) {
      const next = lines[j];
      const prev = lines[j - 1];
      if (
        next.isMathLine ||
        CAPTION_RE.test(next.text) ||
        SUBFIGURE_CAPTION_RE.test(next.text) ||
        ALGORITHM_START_RE.test(next.text)
      ) {
        break;
      }
      const isNextHeading =
        next.fontSize >= medianFontSize * 1.15 &&
        next.text.length <= 160 &&
        !next.text.endsWith(".");
      if (isNextHeading) break;

      const vGap = next.y - prev.bottom;
      if (vGap > medianFontSize * 1.18) break;

      // 段落换段判断：上一行以句末标点结尾且明显未满行，或者下一行首行明显缩进
      const prevShort = prev.right < colRight - colWidth * 0.14;
      const nextIndented = next.x - colLeft > medianFontSize * 0.95;
      if (
        /[.!?。！？]$/u.test(prev.text) &&
        (prevShort || nextIndented) &&
        vGap > medianFontSize * 0.18
      ) {
        break;
      }

      pLines.push(next);
      j++;
    }

    const box = pLines.reduce((acc, l) => unionBox(acc, lineToBox(l)), lineToBox(line));
    const joined = joinLinesText(pLines);
    if (joined.length >= 2) {
      slices.push({
        sliceKind: "translatable",
        role: "paragraph",
        bbox: normalizeColumnBox(box),
        text: joined,
        columnTag,
      });
    }
    i = j;
  }

  // 垂直边界中点钳位：确保相邻切片的裁剪框绝不互相侵入上一行/下一行
  slices.sort((a, b) => a.bbox.y - b.bbox.y);
  for (let idx = 1; idx < slices.length; idx++) {
    const prev = slices[idx - 1];
    const curr = slices[idx];
    const prevBottom = prev.bbox.y + prev.bbox.height;
    if (prevBottom > curr.bbox.y) {
      const midY = (prevBottom + curr.bbox.y) * 0.5;
      prev.bbox.height = Math.max(6, midY - prev.bbox.y);
      const currBottom = curr.bbox.y + curr.bbox.height;
      curr.bbox.y = midY;
      curr.bbox.height = Math.max(6, currBottom - midY);
    }
  }

  return slices;
}

function joinLinesText(lines: readonly InternalLine[]): string {
  let out = "";
  for (const line of lines) {
    const t = cleanPdfLigatures(line.text);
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

/**
 * 主入口：分析一页 PDF，若为双列则自动切割重排为单列切片序列，并融合内嵌位图插图。
 */
export function slicePdfPageToSingleColumn(
  rawItems: readonly PdfRawTextItem[],
  imageBoxes: readonly PdfBBox[],
  pageWidth: number,
  pageHeight: number,
): { isTwoColumn: boolean; gutterX: number; slices: PdfSingleColumnSlice[] } {
  // 1. 过滤页眉页脚短文本
  const filtered = rawItems.filter((it) => {
    const t = it.str.trim();
    if (!t) return false;
    if (it.y < pageHeight * 0.042 && t.length < 65) return false;
    if (it.y + it.height > pageHeight * 0.945 && t.length < 65) return false;
    return true;
  });

  const mergedImages = mergeImageBoxes(imageBoxes, pageWidth, pageHeight);

  // 过滤完全处于位图插图内部的零散标签文字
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

  const { isTwoColumn, gutterX } = detectTwoColumnGutter(bodyItems, pageWidth);
  const sizes = bodyItems.map((it) => it.fontSize).sort((a, b) => a - b);
  const medianFontSize = sizes[Math.floor(sizes.length / 2)] || 10;

  let textSlices: PdfSingleColumnSlice[] = [];

  if (!isTwoColumn) {
    const lines = assembleColumnLines(bodyItems, medianFontSize);
    const colLeft = lines.length ? Math.min(...lines.map((l) => l.x)) : pageWidth * 0.08;
    const colRight = lines.length ? Math.max(...lines.map((l) => l.right)) : pageWidth * 0.92;
    textSlices = sliceColumnIntoBlocks(lines, medianFontSize, colLeft, colRight, "full");
  } else {
    // 双列排版：切分为 通栏元素 vs 左列元素 vs 右列元素
    const fullItems: PdfRawTextItem[] = [];
    const leftItems: PdfRawTextItem[] = [];
    const rightItems: PdfRawTextItem[] = [];

    for (const it of bodyItems) {
      const x1 = it.x;
      const x2 = it.x + it.width;
      if (x1 < gutterX - 18 && x2 > gutterX + 18) {
        fullItems.push(it);
      } else if (x1 + it.width * 0.5 <= gutterX) {
        leftItems.push(it);
      } else {
        rightItems.push(it);
      }
    }

    const fullLines = assembleColumnLines(fullItems, medianFontSize);
    const leftLines = assembleColumnLines(leftItems, medianFontSize);
    const rightLines = assembleColumnLines(rightItems, medianFontSize);

    const leftColMin = leftLines.length ? Math.min(...leftLines.map((l) => l.x)) : pageWidth * 0.06;
    const leftColMax = leftLines.length
      ? Math.min(gutterX - 2, Math.max(...leftLines.map((l) => l.right)))
      : gutterX - 6;
    const rightColMin = rightLines.length
      ? Math.max(gutterX + 2, Math.min(...rightLines.map((l) => l.x)))
      : gutterX + 6;
    const rightColMax = rightLines.length ? Math.max(...rightLines.map((l) => l.right)) : pageWidth * 0.94;
    const fullColMin = Math.min(leftColMin, pageWidth * 0.08);
    const fullColMax = Math.max(rightColMax, pageWidth * 0.92);

    // 找出页面顶部通栏区（例如第一页的标题+作者+摘要）的分界 Y 坐标
    const firstDualY = Math.min(
      leftLines[0]?.y ?? Infinity,
      rightLines[0]?.y ?? Infinity,
    );
    const topFullLines = fullLines.filter(
      (l) => l.y < pageHeight * 0.42 && (l.bottom <= firstDualY + 12 || l.y < pageHeight * 0.25),
    );
    const topBoundaryY = topFullLines.length
      ? Math.max(...topFullLines.map((l) => l.bottom))
      : 0;
    const bottomFullLines = fullLines.filter((l) => l.y > topBoundaryY);

    if (topFullLines.length) {
      textSlices.push(
        ...sliceColumnIntoBlocks(topFullLines, medianFontSize, fullColMin, fullColMax, "full"),
      );
    }

    // 左列从上到下切割为单列切片
    const mainLeft = leftLines.filter((l) => l.y >= topBoundaryY);
    textSlices.push(
      ...sliceColumnIntoBlocks(mainLeft, medianFontSize, leftColMin, leftColMax, "left", gutterX),
    );

    // 右列从上到下切割为单列切片
    const mainRight = rightLines.filter((l) => l.y >= topBoundaryY);
    textSlices.push(
      ...sliceColumnIntoBlocks(mainRight, medianFontSize, rightColMin, rightColMax, "right", gutterX),
    );

    if (bottomFullLines.length) {
      textSlices.push(
        ...sliceColumnIntoBlocks(bottomFullLines, medianFontSize, fullColMin, fullColMax, "full"),
      );
    }
  }

  // 插入内嵌位图插图切片（visual-only）
  if (!mergedImages.length) {
    return { isTwoColumn, gutterX, slices: textSlices };
  }

  const combined = [...textSlices];
  for (const imgBox of mergedImages) {
    const imgCenterX = imgBox.x + imgBox.width * 0.5;
    const imgTag: "full" | "left" | "right" =
      !isTwoColumn || imgBox.width > pageWidth * 0.52
        ? "full"
        : imgCenterX <= gutterX
          ? "left"
          : "right";

    const figSlice: PdfSingleColumnSlice = {
      sliceKind: "visual-only",
      role: "figure",
      bbox: imgBox,
      text: "",
      columnTag: imgTag,
    };

    let insertIdx = combined.length;
    let bestDist = Infinity;
    const imgBottom = imgBox.y + imgBox.height;

    for (let idx = 0; idx < combined.length; idx++) {
      const s = combined[idx];
      const sameCol =
        imgTag === "full" || s.columnTag === "full" || s.columnTag === imgTag;
      if (!sameCol) continue;
      const dist = s.bbox.y - imgBottom;
      if (dist >= -18 && dist < bestDist) {
        bestDist = dist;
        insertIdx = idx;
      }
    }
    combined.splice(insertIdx, 0, figSlice);
  }

  return { isTwoColumn, gutterX, slices: combined };
}
