// SPDX-License-Identifier: AGPL-3.0-or-later
// Interlinear for Obsidian — PDF 阅读模式视图
//
// 核心架构：
// 1. 优先调用 Zotero 10 官方 `Zotero.SDT.ensure()` 神经网络版面分析引擎（`ZoteroSDTEngine` + `renderSDT`）：
//    - 通过 Web Worker + ONNX Runtime (`block-seg/clusterer/model.onnx`, `classifier/model.onnx`, `repair.onnx`)
//      提取与 Zotero 10 100% 一致的 `SDTStructure`（跨列/跨页自动拼接段落、软硬连字符自动消除、
//      精确的公式/图片/表格 `figure.sdt-source-crop` 裁剪框与 `renderPageRegionCrops` 高清截图）；
//    - 本地磁盘级 `.zotero-sdt-cache` 持久化缓存，二次打开瞬时加载。
// 2. 若当前环境无 Zotero `omni.ja` / `sdt-assets`（如移动端），自动优雅降级至内置单列重排切片器。

import { ItemView, loadPdfJs, TFile, type ViewStateResult, type WorkspaceLeaf } from "obsidian";
import { getString } from "../utils/locale";
import { logError } from "../utils/log";
import type { DocumentSession } from "./documentSession";
import {
  slicePdfPageToSingleColumn,
  type PdfSingleColumnSlice,
} from "./pdfColumnSlicer";
import type { PdfBBox, PdfRawTextItem } from "./pdfLayoutExtractor";
import { ZoteroSDTEngine } from "./zoteroSdtEngine";
import { hydrateSDTSourceCrops, renderSDT } from "./zoteroSdtRenderer";

export const INTERLINEAR_PDF_VIEW_TYPE = "interlinear-pdf-reader-view";

const SLICE_RENDER_SCALE = 2.2;

type Matrix6 = [number, number, number, number, number, number];

function multiplyMatrix(m1: Matrix6, m2: Matrix6): Matrix6 {
  return [
    m1[0] * m2[0] + m1[2] * m2[1],
    m1[1] * m2[0] + m1[3] * m2[1],
    m1[0] * m2[2] + m1[2] * m2[3],
    m1[1] * m2[2] + m1[3] * m2[3],
    m1[0] * m2[4] + m1[2] * m2[5] + m1[4],
    m1[1] * m2[4] + m1[3] * m2[5] + m1[5],
  ];
}

function applyMatrix(m: Matrix6, x: number, y: number): [number, number] {
  return [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
}

async function extractImageBoxesFromPage(
  page: any,
  viewport: any,
  OPS: Record<string, number>,
): Promise<PdfBBox[]> {
  const boxes: PdfBBox[] = [];
  try {
    const opList = await page.getOperatorList();
    const fnArray: number[] = opList.fnArray || [];
    const argsArray: any[] = opList.argsArray || [];

    const vpTransform: Matrix6 = viewport.transform as Matrix6;
    let ctm: Matrix6 = [1, 0, 0, 1, 0, 0];
    const stack: Matrix6[] = [];

    const imageOps = new Set<number>(
      [
        OPS?.paintImageXObject,
        OPS?.paintInlineImageXObject,
        OPS?.paintImageMaskXObject,
        OPS?.paintImageXObjectRepeat,
      ].filter((v): v is number => typeof v === "number"),
    );

    for (let i = 0; i < fnArray.length; i++) {
      const fn = fnArray[i];
      const args = argsArray[i];
      if (fn === OPS?.save) {
        stack.push([...ctm] as Matrix6);
      } else if (fn === OPS?.restore) {
        ctm = stack.pop() || [1, 0, 0, 1, 0, 0];
      } else if (fn === OPS?.transform && Array.isArray(args) && args.length >= 6) {
        ctm = multiplyMatrix(ctm, [
          Number(args[0]) || 0,
          Number(args[1]) || 0,
          Number(args[2]) || 0,
          Number(args[3]) || 0,
          Number(args[4]) || 0,
          Number(args[5]) || 0,
        ]);
      } else if (imageOps.has(fn)) {
        const full = multiplyMatrix(vpTransform, ctm);
        const corners = [
          applyMatrix(full, 0, 0),
          applyMatrix(full, 1, 0),
          applyMatrix(full, 0, 1),
          applyMatrix(full, 1, 1),
        ];
        const xs = corners.map((c) => c[0]);
        const ys = corners.map((c) => c[1]);
        const x1 = Math.max(0, Math.min(...xs));
        const y1 = Math.max(0, Math.min(...ys));
        const x2 = Math.min(viewport.width, Math.max(...xs));
        const y2 = Math.min(viewport.height, Math.max(...ys));
        if (x2 - x1 >= 24 && y2 - y1 >= 20) {
          boxes.push({ x: x1, y: y1, width: x2 - x1, height: y2 - y1 });
        }
      }
    }
  } catch {
    // 忽略特殊 PDF 操作流错误
  }
  return boxes;
}

function extractRawTextItems(textContent: any, viewport: any): PdfRawTextItem[] {
  const styles = textContent?.styles || {};
  const vpTransform: Matrix6 = viewport.transform as Matrix6;
  const result: PdfRawTextItem[] = [];

  for (const item of textContent?.items || []) {
    const str = typeof item?.str === "string" ? item.str : "";
    if (!str.trim()) continue;
    const tx = Array.isArray(item.transform) ? item.transform : [10, 0, 0, 10, 0, 0];
    const m = multiplyMatrix(vpTransform, [
      Number(tx[0]) || 0,
      Number(tx[1]) || 0,
      Number(tx[2]) || 0,
      Number(tx[3]) || 0,
      Number(tx[4]) || 0,
      Number(tx[5]) || 0,
    ]);
    const fontSize = Math.max(5, Math.hypot(m[0], m[1]) || Math.hypot(m[2], m[3]) || 10);
    const height = Math.max(fontSize, Math.abs(Number(item.height) || 0) * viewport.scale);
    const width = Math.max(1, Math.abs(Number(item.width) || 0) * viewport.scale);
    const x = m[4];
    const y = m[5] - height * 0.85;
    const styleObj = item.fontName ? styles[item.fontName] : null;
    const fontName = `${item.fontName || ""} ${styleObj?.fontFamily || ""}`.trim();

    result.push({
      str,
      x,
      y,
      width,
      height,
      fontSize,
      fontName,
    });
  }
  return result;
}

interface PendingSliceRenderTask {
  pageNumber: number;
  slice: PdfSingleColumnSlice;
  imgEl: HTMLImageElement;
  hostEl: HTMLElement;
}

// 全局共享单例 ZoteroSDTEngine，避免重复加载 ONNX Runtime Web Worker
let sharedSdtEngine: ZoteroSDTEngine | null = null;

function getOrCreateSdtEngine(pluginDir?: string): ZoteroSDTEngine {
  if (!sharedSdtEngine) {
    sharedSdtEngine = new ZoteroSDTEngine(pluginDir);
  }
  return sharedSdtEngine;
}

export function destroySharedSdtEngine(): void {
  if (sharedSdtEngine) {
    sharedSdtEngine.destroy();
    sharedSdtEngine = null;
  }
}

export class InterlinearPdfReaderView extends ItemView {
  private filePath = "";
  private scrollerEl: HTMLElement | null = null;
  private contentRootEl: HTMLElement | null = null;
  private totalPages = 0;
  private pdfDoc: any = null;
  private pageCanvasCache = new Map<number, HTMLCanvasElement>();
  private pageRenderPromises = new Map<number, Promise<HTMLCanvasElement | null>>();
  private sliceObserver: IntersectionObserver | null = null;
  private sdtCropCleanup: (() => void) | null = null;
  private onReadyCallback: ((view: InterlinearPdfReaderView) => void) | null = null;
  private pluginAbsDir: string | undefined;
  session: DocumentSession | null = null;

  constructor(
    leaf: WorkspaceLeaf,
    onReady?: (view: InterlinearPdfReaderView) => void,
    pluginAbsDir?: string,
  ) {
    super(leaf);
    this.onReadyCallback = onReady ?? null;
    this.pluginAbsDir = pluginAbsDir;
  }

  getViewType(): string {
    return INTERLINEAR_PDF_VIEW_TYPE;
  }

  getDisplayText(): string {
    if (!this.filePath) return getString("obsidian-pdf-title");
    const name = this.filePath.split("/").pop() || this.filePath;
    return `${name} · Interlinear`;
  }

  getIcon(): string {
    return "book-open";
  }

  getFilePath(): string {
    return this.filePath;
  }

  getTotalPages(): number {
    return this.totalPages;
  }

  getScroller(): HTMLElement | null {
    return this.scrollerEl;
  }

  getContentRoot(): HTMLElement | null {
    return this.contentRootEl;
  }

  getState(): Record<string, unknown> {
    return { filePath: this.filePath };
  }

  async setState(state: unknown, result: ViewStateResult): Promise<void> {
    const nextPath =
      state && typeof state === "object" && typeof (state as any).filePath === "string"
        ? (state as any).filePath
        : "";
    if (nextPath && nextPath !== this.filePath) {
      this.filePath = nextPath;
      await this.loadPdfFile(nextPath);
    }
    await super.setState(state, result);
  }

  async onOpen(): Promise<void> {
    const container = this.containerEl.children[1] as HTMLElement;
    container.empty();
    container.addClass("interlinear-pdf-container");

    this.scrollerEl = container.createDiv({ cls: "interlinear-pdf-scroller" });
    this.contentRootEl = this.scrollerEl.createDiv({
      cls: "interlinear-root interlinear-pdf-root markdown-preview-section",
    });
  }

  async onClose(): Promise<void> {
    this.cleanupResources();
  }

  private cleanupResources(): void {
    this.sdtCropCleanup?.();
    this.sdtCropCleanup = null;
    this.sliceObserver?.disconnect();
    this.sliceObserver = null;
    this.session?.dispose();
    this.session = null;
    this.pageCanvasCache.clear();
    this.pageRenderPromises.clear();
    if (this.pdfDoc) {
      try {
        void this.pdfDoc.destroy?.();
      } catch {
        // 忽略销毁错误
      }
      this.pdfDoc = null;
    }
  }

  private resolvePluginAbsDir(): string | undefined {
    if (this.pluginAbsDir) return this.pluginAbsDir;
    try {
      const adapter: any = this.app.vault.adapter;
      const basePath = typeof adapter?.getBasePath === "function" ? adapter.getBasePath() : "";
      if (basePath) {
        const path = require("path") as typeof import("path");
        return path.join(basePath, this.app.vault.configDir, "plugins", "obsidian-interlinear");
      }
    } catch {
      // 忽略路径解析失败
    }
    return undefined;
  }

  async loadPdfFile(path: string): Promise<void> {
    this.filePath = path;
    if (!this.contentRootEl) return;
    this.cleanupResources();
    this.contentRootEl.empty();

    const loading = this.contentRootEl.createDiv({
      cls: "interlinear-pdf-status",
      text: getString("obsidian-pdf-loading"),
    });

    try {
      const abstract = this.app.vault.getAbstractFileByPath(path);
      if (!(abstract instanceof TFile)) {
        loading.textContent = getString("obsidian-no-active-doc");
        return;
      }

      const data = await this.app.vault.readBinary(abstract);
      const pdfBytes = new Uint8Array(data);
      const pdfjs = await loadPdfJs();
      const docTask = pdfjs.getDocument({ data: pdfBytes.slice() });
      const pdfDoc = await docTask.promise;
      this.pdfDoc = pdfDoc;
      this.totalPages = pdfDoc.numPages || 0;

      // 优先使用独立内置 SDT 神经网络版面引擎（未安装 Zotero 时自动首次下载 14MB 引擎包）
      const sdtEngine = getOrCreateSdtEngine(this.resolvePluginAbsDir());
      const sdtReady = await sdtEngine.ensureAssetsReady((msg) => {
        if (loading.isConnected) {
          loading.textContent = msg;
        }
      });
      if (sdtReady) {
        try {
          loading.textContent = `${getString("obsidian-pdf-loading")} (Zotero SDT Engine 0%)`;
          const structure = await sdtEngine.ensure(pdfBytes, {
            onProgress: (pct) => {
              if (loading.isConnected) {
                loading.textContent = `${getString("obsidian-pdf-loading")} (Zotero SDT Engine ${Math.round(pct)}%)`;
              }
            },
          });

          if (structure?.content?.length && this.contentRootEl) {
            this.contentRootEl.empty();
            const doc = this.contentRootEl.ownerDocument;
            const sdtArticle = renderSDT(structure, doc, {
              renderSourceCrops: true,
            });
            this.contentRootEl.appendChild(sdtArticle);

            // 绑定 Zotero 官方 _getSDTBlockCropGeometry + renderPageRegionCrops 懒加载截图
            this.sdtCropCleanup = hydrateSDTSourceCrops(
              sdtArticle,
              structure,
              pdfDoc,
              () => {
                this.session?.notifyMirrorDirty();
              },
              this.scrollerEl,
            );

            this.onReadyCallback?.(this);
            return;
          }
        } catch (sdtErr) {
          console.warn(
            "[Interlinear] Zotero SDT 引擎解析失败，自动回退至内置单列重排切片器:",
            sdtErr,
          );
        }
      }

      // 备用回退方案：内置单列重排切片器（用于未安装 Zotero 10 的设备）
      await this.loadPdfWithFallbackSlicer(pdfDoc, pdfjs, loading);
    } catch (error) {
      logError(error);
      loading.textContent = `${getString("error-reader-unavailable")} (${String(error)})`;
    }
  }

  private async renderPageCanvas(pageNumber: number): Promise<HTMLCanvasElement | null> {
    const cached = this.pageCanvasCache.get(pageNumber);
    if (cached) return cached;

    const inflight = this.pageRenderPromises.get(pageNumber);
    if (inflight) return inflight;

    const promise = (async (): Promise<HTMLCanvasElement | null> => {
      if (!this.pdfDoc) return null;
      try {
        const page = await this.pdfDoc.getPage(pageNumber);
        const viewport = page.getViewport({ scale: SLICE_RENDER_SCALE });
        const canvas = document.createElement("canvas");
        canvas.width = Math.max(1, Math.ceil(viewport.width));
        canvas.height = Math.max(1, Math.ceil(viewport.height));
        const ctx = canvas.getContext("2d");
        if (!ctx) return null;
        ctx.fillStyle = "#ffffff";
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        await page.render({ canvasContext: ctx, viewport }).promise;

        if (this.pageCanvasCache.size >= 6) {
          const oldest = this.pageCanvasCache.keys().next().value;
          if (oldest !== undefined) this.pageCanvasCache.delete(oldest);
        }
        this.pageCanvasCache.set(pageNumber, canvas);
        return canvas;
      } catch (err) {
        logError(err);
        return null;
      } finally {
        this.pageRenderPromises.delete(pageNumber);
      }
    })();

    this.pageRenderPromises.set(pageNumber, promise);
    return promise;
  }

  private async materializeSlice(task: PendingSliceRenderTask): Promise<void> {
    if (!task.imgEl.isConnected || task.imgEl.dataset.loaded === "true") return;
    task.imgEl.dataset.loaded = "true";

    const pageCanvas = await this.renderPageCanvas(task.pageNumber);
    if (!pageCanvas || !task.imgEl.isConnected) return;

    // 裁剪框已在 pdfColumnSlicer 中做了中缝钳位与相邻行防重叠，不再二次外扩避免串入邻列或上下行
    const padX = task.slice.sliceKind === "visual-only" ? 1 : 0;
    const padY = task.slice.sliceKind === "visual-only" ? 1 : 0;
    const sx = Math.max(0, Math.floor((task.slice.bbox.x - padX) * SLICE_RENDER_SCALE));
    const sy = Math.max(0, Math.floor((task.slice.bbox.y - padY) * SLICE_RENDER_SCALE));
    const sw = Math.min(
      pageCanvas.width - sx,
      Math.ceil((task.slice.bbox.width + padX * 2) * SLICE_RENDER_SCALE),
    );
    const sh = Math.min(
      pageCanvas.height - sy,
      Math.ceil((task.slice.bbox.height + padY * 2) * SLICE_RENDER_SCALE),
    );
    if (sw <= 4 || sh <= 4) return;

    const out = document.createElement("canvas");
    out.width = sw;
    out.height = sh;
    const ctx = out.getContext("2d");
    if (!ctx) return;
    ctx.drawImage(pageCanvas, sx, sy, sw, sh, 0, 0, sw, sh);

    if (task.slice.sliceKind === "visual-only" && isMostlyBlankCanvas(ctx, sw, sh)) {
      task.hostEl.remove();
      return;
    }

    task.imgEl.src = out.toDataURL("image/png");
    task.hostEl.classList.remove("is-pending");
    this.session?.notifyMirrorDirty();
  }

  private async loadPdfWithFallbackSlicer(
    pdfDoc: any,
    pdfjs: any,
    loading: HTMLElement,
  ): Promise<void> {
    if (!this.contentRootEl) return;
    const OPS = pdfjs.OPS || {};
    const sliceTasks = new WeakMap<Element, PendingSliceRenderTask>();
    const observedElements: Element[] = [];

    this.contentRootEl.empty();
    let renderedCount = 0;

    for (let p = 1; p <= this.totalPages; p++) {
      const page = await pdfDoc.getPage(p);
      const viewport = page.getViewport({ scale: 1 });
      const [textContent, imageBoxes] = await Promise.all([
        page.getTextContent(),
        extractImageBoxesFromPage(page, viewport, OPS),
      ]);

      const rawItems = extractRawTextItems(textContent, viewport);
      const { isTwoColumn, slices } = slicePdfPageToSingleColumn(
        rawItems,
        imageBoxes,
        viewport.width,
        viewport.height,
      );
      if (!slices.length) continue;

      const section = this.contentRootEl.createEl("section", {
        cls: "interlinear-pdf-page",
      });
      section.dataset.pageIndex = String(p);

      const layoutBadge = isTwoColumn ? "双列已切单列 · 2→1 Column" : "单列 · 1 Column";
      const badge = section.createDiv({
        cls: "interlinear-pdf-page-badge interlinear-skip",
        text: `Page ${p} / ${this.totalPages} (${layoutBadge})`,
      });
      badge.setAttribute("aria-hidden", "true");

      for (const slice of slices) {
        if (slice.sliceKind === "visual-only") {
          const figure = section.createEl("figure", {
            cls: `interlinear-pdf-crop is-${slice.role} is-pending interlinear-skip`,
          });
          figure.dataset.refPath = `pdf-crop-${p}-${renderedCount}`;
          const img = figure.createEl("img", {
            attr: { alt: slice.role, loading: "lazy" },
          });
          sliceTasks.set(figure, {
            pageNumber: p,
            slice,
            imgEl: img,
            hostEl: figure,
          });
          observedElements.push(figure);
          renderedCount++;
          continue;
        }

        const tag =
          slice.role === "heading"
            ? "h2"
            : slice.role === "caption"
              ? "figcaption"
              : "p";
        const el = section.createEl(tag, {
          cls: `interlinear-pdf-slice is-${slice.role} is-col-${slice.columnTag} is-pending`,
        });
        el.dataset.sourceText = slice.text;

        const img = el.createEl("img", {
          cls: "interlinear-pdf-slice-img",
          attr: {
            alt: slice.text.slice(0, 120),
            loading: "lazy",
          },
        });

        sliceTasks.set(el, {
          pageNumber: p,
          slice,
          imgEl: img,
          hostEl: el,
        });
        observedElements.push(el);
        renderedCount++;
      }
    }

    if (renderedCount === 0) {
      this.contentRootEl.createDiv({
        cls: "interlinear-pdf-status",
        text: getString("obsidian-pdf-empty"),
      });
      return;
    }

    if (observedElements.length && this.scrollerEl) {
      this.sliceObserver = new IntersectionObserver(
        (entries) => {
          for (const entry of entries) {
            if (!entry.isIntersecting) continue;
            const task = sliceTasks.get(entry.target);
            if (task) {
              this.sliceObserver?.unobserve(entry.target);
              void this.materializeSlice(task);
            }
          }
        },
        {
          root: this.scrollerEl,
          rootMargin: "800px 0px",
        },
      );
      for (const el of observedElements) {
        this.sliceObserver.observe(el);
      }
    }

    this.onReadyCallback?.(this);
  }
}

function isMostlyBlankCanvas(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
): boolean {
  try {
    const stepX = Math.max(1, Math.floor(width / 40));
    const stepY = Math.max(1, Math.floor(height / 40));
    const data = ctx.getImageData(0, 0, width, height).data;
    let nonWhite = 0;
    let sampled = 0;
    for (let y = 0; y < height; y += stepY) {
      for (let x = 0; x < width; x += stepX) {
        const idx = (y * width + x) * 4;
        sampled++;
        if (data[idx] < 242 || data[idx + 1] < 242 || data[idx + 2] < 242) {
          nonWhite++;
        }
      }
    }
    return sampled > 0 && nonWhite / sampled < 0.008;
  } catch {
    return false;
  }
}
