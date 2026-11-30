/**
 * Zotero 10 官方 SDT 渲染器 (renderSDT) 与 PDF 区域高清截图器 (renderRegionCrops) 1:1 移植版
 * 完整还原 Zotero 阅读模式的跨列/跨页段落拼接、连字符消除、公式/图表/表格精确裁剪与懒加载
 * 许可证：AGPL-3.0-or-later
 */

import {
  SDTBlockNode,
  SDTOutlineItem,
  SDTStructure,
  SDTTextNode,
  getContentRangeBlockSpan,
  getNodeByRef,
  getPartBoundarySeparator,
  getPartChain,
  refKey,
  shouldDropHardHyphenAtPartBoundary,
} from "./zoteroSdtEngine";

const CSS_UNITS = 96 / 72;
const PDF_READING_MODE_CROP_DISPLAY_SCALE = 1.25;
const RENDER_SCALE = 3.5; // 高清渲染倍率（Zotero 默认为 4，3.5 兼顾 Retina 清晰度与速度）
const MAX_CANVAS_PIXELS = 16777216; // 4096 x 4096 上限

export interface SDTCropDescriptor {
  pageIndex: number;
  rect: [number, number, number, number];
  displayWidth: number;
  displayHeight: number;
  render: () => Promise<string>;
}

function isTextNodeArray(content: unknown[]): content is SDTTextNode[] {
  return Array.isArray(content) && content.length > 0 && typeof (content[0] as any)?.text === "string";
}

function refPathToString(ref: number[]): string {
  return ref.join(".");
}

function buildHeadingLevels(
  items: SDTOutlineItem[] = [],
  level = 2,
  headingLevels = new Map<string, number>()
): Map<string, number> {
  for (const item of items) {
    if (item.ref) {
      const key = refPathToString(item.ref);
      const existingLevel = headingLevels.get(key);
      if (existingLevel === undefined || level < existingLevel) {
        headingLevels.set(key, level);
      }
    }
    buildHeadingLevels(item.children ?? [], Math.min(level + 1, 6), headingLevels);
  }
  return headingLevels;
}

/**
 * 构建每个顶层 block 对应的 PDF 页码映射表（用于 skipLastPages 等按页过滤逻辑）
 */
export function buildBlockPageMap(structure: SDTStructure): Map<number, number> {
  const map = new Map<number, number>();
  const totalBlocks = structure.content.length;
  const pages = structure.catalog?.pages ?? [];

  for (let pageIdx = 0; pageIdx < pages.length; pageIdx++) {
    const page = pages[pageIdx];
    const span = getContentRangeBlockSpan(page?.contentRange, totalBlocks);
    if (span) {
      for (let b = span.startIndex; b < span.endIndexExclusive; b++) {
        if (!map.has(b)) {
          map.set(b, pageIdx + 1);
        }
      }
    }
  }

  // 对未在 contentRange 覆盖但自身带有 anchor.pageRects 的 block 补充页码
  for (let i = 0; i < totalBlocks; i++) {
    if (map.has(i)) continue;
    const block = structure.content[i];
    const firstRect = block?.anchor?.pageRects?.[0];
    if (Array.isArray(firstRect) && Number.isInteger(firstRect[0])) {
      map.set(i, firstRect[0] + 1);
    }
  }
  return map;
}

function shouldRenderSourceCrop(block: SDTBlockNode, renderSourceCrops: boolean): boolean {
  return (
    renderSourceCrops &&
    (block.type === "image" ||
      block.type === "math" ||
      (block.type === "table" && isTextNodeArray(block.content)))
  );
}

function getMergeableChain(
  structure: SDTStructure,
  index: number,
  renderSourceCrops: boolean
): { ref: number[]; block: SDTBlockNode }[] | null {
  const block = structure.content[index];
  if (!block.previousPart && !block.nextPart) {
    return null;
  }
  const chain = getPartChain(structure, [index], {
    include: (ref) => ref.length === 1 && structure.content[ref[0]]?.flowClass !== "excluded",
  });
  if (
    chain.length < 2 ||
    chain[0].ref[0] !== index ||
    !chain.every(
      (part) =>
        !shouldRenderSourceCrop(part.block, renderSourceCrops) &&
        isTextNodeArray(part.block.content)
    )
  ) {
    return null;
  }
  return chain;
}

function dropTrailingHyphen(el: HTMLElement): void {
  const doc = el.ownerDocument;
  const walker = doc.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  let lastText: Text | null = null;
  while (walker.nextNode()) {
    lastText = walker.currentNode as Text;
  }
  if (lastText?.data.endsWith("-")) {
    lastText.data = lastText.data.slice(0, -1);
  }
}

function appendChainPart(
  doc: Document,
  el: HTMLElement,
  prevBlock: SDTBlockNode,
  block: SDTBlockNode,
  ref: number[]
): void {
  if (shouldDropHardHyphenAtPartBoundary(prevBlock, block)) {
    dropTrailingHyphen(el);
  }
  const separator = getPartBoundarySeparator(prevBlock, block);
  if (separator) {
    el.append(doc.createTextNode(separator));
  }
  const refPath = ref.join(".");
  const span = doc.createElement("span");
  span.dataset.refPath = refPath;
  span.id = "sdt-" + refPath;
  span.append(renderTextNodes(doc, block.content as SDTTextNode[]));
  el.append(span);
}

function renderSourceCrop(doc: Document, content: (SDTTextNode | SDTBlockNode)[]): HTMLElement {
  const figure = doc.createElement("figure");
  figure.className = "sdt-source-crop";
  const pages = doc.createElement("div");
  pages.className = "sdt-source-crop-pages";
  figure.append(pages);

  // 保留隐藏的 SDT 文本节点用于无障碍标签，不暴露原始乱码公式文本
  if (isTextNodeArray(content)) {
    const text = doc.createElement("div");
    text.hidden = true;
    text.style.display = "none";
    text.append(renderTextNodes(doc, content));
    figure.append(text);
    const label = text.textContent?.trim();
    if (label) {
      figure.setAttribute("role", "img");
      figure.setAttribute("aria-label", label);
    }
  }
  return figure;
}

function renderTextNode(doc: Document, textNode: SDTTextNode, index: number): HTMLElement {
  function wrapIn(node: Node, tagName: string): HTMLElement {
    const wrapper = doc.createElement(tagName);
    wrapper.append(node);
    return wrapper;
  }

  let node: Node = doc.createTextNode(textNode.text ?? "");
  const style = textNode.style;
  if (style) {
    if (style.monospace) node = wrapIn(node, "code");
    if (style.sub) node = wrapIn(node, "sub");
    if (style.sup) node = wrapIn(node, "sup");
    if (style.italic) node = wrapIn(node, "em");
    if (style.bold) node = wrapIn(node, "strong");
  }

  if (textNode.target?.url) {
    const a = doc.createElement("a");
    a.href = textNode.target.url;
    a.target = "_blank";
    a.rel = "noopener noreferrer";
    a.append(node);
    node = a;
  } else if (textNode.refs?.length) {
    const a = doc.createElement("a");
    a.href = "#sdt-" + refPathToString(textNode.refs[0]);
    a.className = "sdt-ref";
    if (textNode.refs.length > 1) {
      a.dataset.refs = textNode.refs.map(refPathToString).join(" ");
    }
    a.append(node);
    node = a;
  }

  const span = doc.createElement("span");
  span.dataset.textIndex = String(index);
  if (textNode.backRefs?.length) {
    span.dataset.backRefs = textNode.backRefs.map(refPathToString).join(" ");
  }
  span.append(node);
  return span;
}

function renderTextNodes(doc: Document, textNodes: SDTTextNode[]): DocumentFragment {
  const frag = doc.createDocumentFragment();
  if (!Array.isArray(textNodes)) return frag;
  for (let i = 0; i < textNodes.length; i++) {
    frag.append(renderTextNode(doc, textNodes[i], i));
  }
  return frag;
}

interface RenderContext {
  renderSourceCrops: boolean;
  headingLevels: Map<string, number>;
  blockPageMap: Map<number, number>;
}

function renderBlockquote(
  doc: Document,
  block: SDTBlockNode,
  refPath: string,
  context: RenderContext
): HTMLElement {
  const el = doc.createElement("blockquote");
  for (let i = 0; i < block.content.length; i++) {
    const childEl = renderBlock(doc, block.content[i] as SDTBlockNode, `${refPath}.${i}`, context);
    if (childEl) el.append(childEl);
  }
  return el;
}

function renderListItem(
  doc: Document,
  item: SDTBlockNode,
  refPath: string,
  context: RenderContext
): HTMLElement {
  const li = doc.createElement("li");
  li.dataset.refPath = refPath;
  li.id = "sdt-" + refPath;
  if (item.reference) {
    li.classList.add("sdt-reference");
  }
  if (item.backRefs?.length) {
    li.dataset.backRefs = item.backRefs.map(refPathToString).join(" ");
  }
  const content = item.content ?? [];
  if (!content.length) return li;
  if (isTextNodeArray(content)) {
    li.append(renderTextNodes(doc, content));
  } else {
    for (let i = 0; i < content.length; i++) {
      const childEl = renderBlock(doc, content[i] as SDTBlockNode, `${refPath}.${i}`, context);
      if (childEl) li.append(childEl);
    }
  }
  return li;
}

function renderList(
  doc: Document,
  block: SDTBlockNode,
  refPath: string,
  context: RenderContext
): HTMLElement {
  const el = doc.createElement(block.ordered ? "ol" : "ul");
  if (block.ordered && block.startIndex && block.startIndex !== 1) {
    (el as HTMLOListElement).start = block.startIndex;
  }
  for (let i = 0; i < block.content.length; i++) {
    el.append(renderListItem(doc, block.content[i] as SDTBlockNode, `${refPath}.${i}`, context));
  }
  return el;
}

function renderTable(
  doc: Document,
  block: SDTBlockNode,
  refPath: string,
  context: RenderContext
): HTMLElement {
  const table = doc.createElement("table");
  const content = block.content ?? [];
  if (!content.length) return table;
  const tbody = doc.createElement("tbody");
  if (isTextNodeArray(content)) {
    const td = doc.createElement("td");
    td.append(renderTextNodes(doc, content));
    const tr = doc.createElement("tr");
    tr.append(td);
    tbody.append(tr);
  } else {
    for (let i = 0; i < content.length; i++) {
      const row = content[i] as SDTBlockNode;
      const tr = doc.createElement("tr");
      tr.dataset.refPath = `${refPath}.${i}`;
      const cells = row.content ?? [];
      for (let j = 0; j < cells.length; j++) {
        const cell = cells[j] as SDTBlockNode;
        const td = doc.createElement(cell.header ? "th" : "td");
        td.dataset.refPath = `${refPath}.${i}.${j}`;
        if (cell.colspan && cell.colspan > 1) td.colSpan = cell.colspan;
        if (cell.rowspan && cell.rowspan > 1) td.rowSpan = cell.rowspan;
        const cellChildren = cell.content ?? [];
        for (let k = 0; k < cellChildren.length; k++) {
          const childEl = renderBlock(
            doc,
            cellChildren[k] as SDTBlockNode,
            `${refPath}.${i}.${j}.${k}`,
            context
          );
          if (childEl) td.append(childEl);
        }
        tr.append(td);
      }
      tbody.append(tr);
    }
  }
  table.append(tbody);
  return table;
}

function renderBlock(
  doc: Document,
  block: SDTBlockNode,
  refPath: string,
  context: RenderContext
): HTMLElement | null {
  let el: HTMLElement | null = null;
  switch (block.type) {
    case "paragraph":
      el = doc.createElement("p");
      el.append(renderTextNodes(doc, block.content as SDTTextNode[]));
      break;
    case "heading": {
      const level = context.headingLevels.get(refPath) ?? 2;
      el = doc.createElement(`h${level}`);
      el.append(renderTextNodes(doc, block.content as SDTTextNode[]));
      break;
    }
    case "math":
      if (context.renderSourceCrops) {
        el = renderSourceCrop(doc, block.content);
        el.classList.add("sdt-math");
      } else {
        el = doc.createElement("div");
        el.className = "sdt-math";
        el.append(renderTextNodes(doc, block.content as SDTTextNode[]));
      }
      break;
    case "image":
      if (context.renderSourceCrops) {
        el = renderSourceCrop(doc, block.content);
      } else {
        el = doc.createElement("figure");
        el.className = "sdt-image";
        const img = doc.createElement("img");
        const altText = (block.content as SDTTextNode[])
          .map((node) => node.text ?? "")
          .join("")
          .trim();
        if (altText) img.alt = altText;
        el.append(img);
      }
      break;
    case "caption":
      el = doc.createElement("figcaption");
      el.append(renderTextNodes(doc, block.content as SDTTextNode[]));
      break;
    case "note":
      el = doc.createElement("aside");
      el.className = "sdt-note";
      el.append(renderTextNodes(doc, block.content as SDTTextNode[]));
      break;
    case "preformatted":
      el = doc.createElement("pre");
      el.append(renderTextNodes(doc, block.content as SDTTextNode[]));
      break;
    case "blockquote":
      el = renderBlockquote(doc, block, refPath, context);
      break;
    case "list":
      el = renderList(doc, block, refPath, context);
      break;
    case "table":
      el = shouldRenderSourceCrop(block, context.renderSourceCrops)
        ? renderSourceCrop(doc, block.content)
        : renderTable(doc, block, refPath, context);
      break;
    default:
      return null;
  }

  el.dataset.refPath = refPath;
  el.id = "sdt-" + refPath;
  const topIndex = Number.parseInt(refPath.split(".")[0], 10);
  const pageNum = context.blockPageMap.get(topIndex);
  if (pageNum !== undefined) {
    el.dataset.page = String(pageNum);
  }
  if ("reference" in block && block.reference) {
    el.classList.add("sdt-reference");
  }
  if (block.backRefs?.length) {
    el.dataset.backRefs = block.backRefs.map(refPathToString).join(" ");
  }
  return el;
}

/**
 * 1:1 复刻 Zotero 官方 renderSDT(structure, doc, { renderSourceCrops: true })
 */
export function renderSDT(
  structure: SDTStructure,
  doc: Document,
  options: { renderSourceCrops?: boolean } = {}
): HTMLElement {
  const renderSourceCrops = options.renderSourceCrops ?? true;
  const container = doc.createElement("article");
  container.id = "sdt-content";
  if (structure.metadata?.processor?.type === "pdf") {
    container.classList.add("sdt-pdf");
  }
  const context: RenderContext = {
    renderSourceCrops,
    headingLevels: buildHeadingLevels(structure.catalog?.outline),
    blockPageMap: buildBlockPageMap(structure),
  };

  const renderedAsPart = new Set<string>();
  for (let i = 0; i < structure.content.length; i++) {
    const block = structure.content[i];
    if (block.flowClass === "excluded" || renderedAsPart.has(refKey([i]))) {
      continue;
    }
    const el = renderBlock(doc, block, String(i), context);
    if (!el) continue;

    const chain = getMergeableChain(structure, i, renderSourceCrops);
    if (chain) {
      for (let j = 1; j < chain.length; j++) {
        appendChainPart(doc, el, chain[j - 1].block, chain[j].block, chain[j].ref);
        renderedAsPart.add(refKey(chain[j].ref));
      }
    }
    container.append(el);
  }

  return container;
}

// ============================================================================
// 第二部分：Zotero 官方 _getSDTBlockCropGeometry 与 renderRegionCrops 1:1 移植
// ============================================================================

function fitRectIntoRect(
  rect: [number, number, number, number],
  containingRect: [number, number, number, number]
): [number, number, number, number] {
  return [
    Math.max(rect[0], containingRect[0]),
    Math.max(rect[1], containingRect[1]),
    Math.min(rect[2], containingRect[2]),
    Math.min(rect[3], containingRect[3]),
  ];
}

function getBoundingRect(
  rects: [number, number, number, number][]
): [number, number, number, number] {
  return [
    Math.min(...rects.map((x) => x[0])),
    Math.min(...rects.map((x) => x[1])),
    Math.max(...rects.map((x) => x[2])),
    Math.max(...rects.map((x) => x[3])),
  ];
}

function pdfRectToViewportRect(
  rect: [number, number, number, number],
  viewport: any
): [number, number, number, number] {
  const [x1, y2] = viewport.convertToViewportPoint(rect[0], rect[1]);
  const [x2, y1] = viewport.convertToViewportPoint(rect[2], rect[3]);
  return [Math.min(x1, x2), Math.min(y1, y2), Math.max(x1, x2), Math.max(y1, y2)];
}

/**
 * 计算单个 SDT block 的裁剪几何属性（无需加载 PDF 页面即可提前占位）
 */
export function getSDTBlockCropGeometry(
  structure: SDTStructure,
  blockRef: number[]
): {
  pageIndex: number;
  rect: [number, number, number, number];
  displayWidth: number;
  displayHeight: number;
}[] {
  const block = getNodeByRef(structure, blockRef);
  const byPage = new Map<number, [number, number, number, number]>();

  for (const rect of block?.anchor?.pageRects ?? []) {
    if (!Array.isArray(rect) || rect.length !== 5 || !rect.every(Number.isFinite)) {
      return [];
    }
    const [pageIndex, x1, y1, x2, y2] = rect;
    const region = byPage.get(pageIndex);
    if (region) {
      region[0] = Math.min(region[0], x1);
      region[1] = Math.min(region[1], y1);
      region[2] = Math.max(region[2], x2);
      region[3] = Math.max(region[3], y2);
    } else {
      byPage.set(pageIndex, [x1, y1, x2, y2]);
    }
  }

  const crops: {
    pageIndex: number;
    rect: [number, number, number, number];
    displayWidth: number;
    displayHeight: number;
  }[] = [];

  for (const [pageIndex, sourceRect] of [...byPage.entries()].sort((a, b) => a[0] - b[0])) {
    const page = structure.catalog?.pages?.[pageIndex];
    const viewRect = page?.viewRect;
    if (!Array.isArray(viewRect) || viewRect.length !== 4 || !viewRect.every(Number.isFinite)) {
      return [];
    }
    const rect = fitRectIntoRect(sourceRect, viewRect);
    let width = rect[2] - rect[0];
    let height = rect[3] - rect[1];
    const rotation = page?.rotation ?? 0;
    const userUnit = page?.userUnit ?? 1;
    if (
      !(width > 0) ||
      !(height > 0) ||
      ![0, 90, 180, 270].includes(rotation) ||
      !Number.isFinite(userUnit) ||
      !(userUnit > 0)
    ) {
      return [];
    }
    if (rotation === 90 || rotation === 270) {
      [width, height] = [height, width];
    }
    const displayScale = CSS_UNITS * PDF_READING_MODE_CROP_DISPLAY_SCALE * userUnit;
    crops.push({
      pageIndex,
      rect,
      displayWidth: width * displayScale,
      displayHeight: height * displayScale,
    });
  }

  return crops;
}

/**
 * 从 PDF.js 文档单页一次性渲染所有裁剪区域的最小包围盒，再切片为各个高清 PNG DataURL
 */
export async function renderPageRegionCrops(
  pdfDoc: any,
  doc: Document,
  pageIndex: number,
  rects: [number, number, number, number][]
): Promise<string[]> {
  if (!rects.length) return [];
  const page = await pdfDoc.getPage(pageIndex + 1);
  const pageView = page.view as [number, number, number, number];
  const fittedRects = rects.map((r) => fitRectIntoRect(r, pageView));
  if (fittedRects.some((r) => !(r[2] > r[0]) || !(r[3] > r[1]))) {
    return fittedRects.map(() => "");
  }

  const unionRect = getBoundingRect(fittedRects);
  let scale = RENDER_SCALE;
  let vUnion = pdfRectToViewportRect(unionRect, page.getViewport({ scale }));
  const canvasPixels = (vUnion[2] - vUnion[0]) * (vUnion[3] - vUnion[1]);
  if (canvasPixels > MAX_CANVAS_PIXELS) {
    scale *= Math.sqrt(MAX_CANVAS_PIXELS / canvasPixels);
    vUnion = pdfRectToViewportRect(unionRect, page.getViewport({ scale }));
  }

  const viewport = page.getViewport({
    scale,
    offsetX: -vUnion[0],
    offsetY: -vUnion[1],
  });

  const canvasWidth = Math.max(1, Math.round(vUnion[2] - vUnion[0]));
  const canvasHeight = Math.max(1, Math.round(vUnion[3] - vUnion[1]));
  const canvas = doc.createElement("canvas");
  canvas.width = canvasWidth;
  canvas.height = canvasHeight;
  const ctx = canvas.getContext("2d", { alpha: false });
  if (!ctx) return fittedRects.map(() => "");

  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, canvasWidth, canvasHeight);

  try {
    await page.render({
      canvasContext: ctx,
      viewport,
    }).promise;

    if (fittedRects.length === 1) {
      return [canvas.toDataURL("image/png", 1)];
    }

    const images: string[] = [];
    for (const rect of fittedRects) {
      let vRect = pdfRectToViewportRect(rect, viewport);
      vRect = fitRectIntoRect(vRect, [0, 0, canvas.width, canvas.height]);
      const w = Math.round(vRect[2] - vRect[0]);
      const h = Math.round(vRect[3] - vRect[1]);
      if (!(w > 0) || !(h > 0)) {
        images.push("");
        continue;
      }
      const cropCanvas = doc.createElement("canvas");
      cropCanvas.width = w;
      cropCanvas.height = h;
      const cropCtx = cropCanvas.getContext("2d", { alpha: false });
      if (!cropCtx) {
        images.push("");
        continue;
      }
      cropCtx.fillStyle = "#ffffff";
      cropCtx.fillRect(0, 0, w, h);
      cropCtx.drawImage(canvas, vRect[0], vRect[1], w, h, 0, 0, w, h);
      images.push(cropCanvas.toDataURL("image/png", 1));
      cropCanvas.width = 0;
      cropCanvas.height = 0;
    }
    return images;
  } finally {
    canvas.width = 0;
    canvas.height = 0;
  }
}

/**
 * 创建同页合并批处理的 SDT 区块裁剪提供器（复刻 Zotero createSDTBlockCropProvider）
 */
export function createSDTBlockCropProvider(
  structure: SDTStructure,
  pdfDoc: any,
  doc: Document
): (blockRef: number[]) => SDTCropDescriptor[] {
  const batches = new Map<
    number,
    {
      rects: [number, number, number, number][];
      promise: Promise<string[]> | null;
    }
  >();

  return (blockRef: number[]): SDTCropDescriptor[] =>
    getSDTBlockCropGeometry(structure, blockRef).map((crop) => {
      let batch = batches.get(crop.pageIndex);
      if (!batch) {
        batch = {
          rects: [],
          promise: null,
        };
        batches.set(crop.pageIndex, batch);
      }
      const index = batch.rects.push(crop.rect) - 1;
      return {
        pageIndex: crop.pageIndex,
        rect: crop.rect,
        displayWidth: crop.displayWidth,
        displayHeight: crop.displayHeight,
        render: () => {
          if (!batch!.promise) {
            batch!.promise = renderPageRegionCrops(
              pdfDoc,
              doc,
              crop.pageIndex,
              batch!.rects.slice()
            );
          }
          return batch!.promise.then((images) => images[index] ?? "");
        },
      };
    });
}

/**
 * 为 renderSDT 生成的所有 figure.sdt-source-crop 注入占位尺寸并绑定懒加载渲染
 */
export function hydrateSDTSourceCrops(
  container: HTMLElement,
  structure: SDTStructure,
  pdfDoc: any,
  onCropLoaded?: (figure: HTMLElement) => void,
  scrollerRoot?: HTMLElement | null,
): () => void {
  const doc = container.ownerDocument;
  const getBlockCrops = createSDTBlockCropProvider(structure, pdfDoc, doc);
  const figures = Array.from(
    container.querySelectorAll<HTMLElement>("figure.sdt-source-crop[data-ref-path]")
  );
  const cropMap = new Map<HTMLElement, SDTCropDescriptor[]>();

  for (const figure of figures) {
    const refPath = figure.dataset.refPath;
    if (!refPath) continue;
    const ref = refPath.split(".").map(Number);
    let crops: SDTCropDescriptor[] = [];
    try {
      crops = getBlockCrops(ref);
    } catch (e) {
      console.warn("[Interlinear ZoteroSDT] Failed to prepare SDT crop:", ref, e);
    }
    if (!crops.length) {
      figure.dataset.sourceCropState = "unavailable";
      continue;
    }
    const pages = figure.querySelector<HTMLElement>(".sdt-source-crop-pages");
    if (!pages) {
      figure.dataset.sourceCropState = "unavailable";
      continue;
    }
    const pageElements = crops.map(({ displayWidth, displayHeight }) => {
      const pageEl = doc.createElement("div");
      pageEl.className = "sdt-source-crop-page";
      pageEl.style.width = `${displayWidth}px`;
      pageEl.style.aspectRatio = `${displayWidth} / ${displayHeight}`;
      const img = doc.createElement("img");
      img.alt = figure.getAttribute("aria-label") || "";
      pageEl.append(img);
      return pageEl;
    });
    figure.classList.add("sdt-source-crop-reserved");
    pages.replaceChildren(...pageElements);
    cropMap.set(figure, crops);
    figure.dataset.sourceCropState = "ready";
  }

  let destroyed = false;
  const loadFigure = async (figure: HTMLElement) => {
    if (destroyed || figure.dataset.sourceCropState !== "ready") return;
    figure.dataset.sourceCropState = "loading";
    const crops = cropMap.get(figure);
    cropMap.delete(figure);
    if (!crops) {
      figure.dataset.sourceCropState = "unavailable";
      return;
    }
    const pages = figure.querySelector(".sdt-source-crop-pages");
    if (!pages) {
      figure.dataset.sourceCropState = "unavailable";
      return;
    }
    const imgs = Array.from(pages.querySelectorAll<HTMLImageElement>("img"));
    try {
      const srcs: string[] = [];
      for (const crop of crops) {
        if (destroyed || !figure.isConnected) return;
        srcs.push(await crop.render());
      }
      if (destroyed || !figure.isConnected) return;
      for (let i = 0; i < imgs.length; i++) {
        if (srcs[i]) {
          imgs[i].src = srcs[i];
        }
      }
      figure.dataset.sourceCropState = "loaded";
      onCropLoaded?.(figure);
    } catch (e) {
      console.warn("[Interlinear ZoteroSDT] Failed to render SDT crop:", e);
      if (!destroyed && figure.isConnected) {
        figure.dataset.sourceCropState = "unavailable";
      }
    }
  };

  // 使用 IntersectionObserver 结合 scrollerRoot 提前 1400px 预加载公式与图表截图
  let observer: IntersectionObserver | null = null;
  if (typeof IntersectionObserver !== "undefined") {
    observer = new IntersectionObserver(
      (entries) => {
        if (destroyed) return;
        for (const entry of entries) {
          if (!entry.isIntersecting) continue;
          observer?.unobserve(entry.target);
          void loadFigure(entry.target as HTMLElement);
        }
      },
      {
        root: scrollerRoot ?? null,
        rootMargin: "1400px 0px",
      }
    );
    for (const figure of figures) {
      if (figure.dataset.sourceCropState === "ready") {
        observer.observe(figure);
      }
    }
  } else {
    for (const figure of figures) {
      if (figure.dataset.sourceCropState === "ready") {
        void loadFigure(figure);
      }
    }
  }

  return () => {
    destroyed = true;
    observer?.disconnect();
  };
}
