// SPDX-License-Identifier: AGPL-3.0-or-later
// Interlinear for Obsidian — 双语文档导出（Markdown 笔记 / 独立 HTML / 静默 PDF）

import { App, Modal, Notice, normalizePath } from "obsidian";
import { buildTranslationCSS } from "../appearance";
import { DISPLAY_MODES, type DisplayMode } from "../displayMode";
import { buildExportLayoutCSS, wrapExportPairs } from "../exportLayout";
import { SOURCE_CLASS, TRANSLATION_CLASS } from "../readerHighlight";
import { getAppearance, getTargetLanguage } from "../settings";
import { getString } from "../utils/locale";
import { logError } from "../utils/log";
import type { DocumentSession } from "./documentSession";
import type { LivePreviewSession } from "./livePreviewSession";

export type ExportableSession = DocumentSession | LivePreviewSession;

export type ExportFormat = "markdown" | "html" | "pdf";

export interface ExportChoice {
  format: ExportFormat;
  layout: DisplayMode;
}

class ExportOptionsModal extends Modal {
  private currentMode: DisplayMode;
  private onChoose: (choice: ExportChoice) => void;
  private selectedFormat: ExportFormat = "markdown";
  private selectedLayout: DisplayMode;

  constructor(app: App, currentMode: DisplayMode, onChoose: (choice: ExportChoice) => void) {
    super(app);
    this.currentMode = currentMode;
    this.selectedLayout = currentMode;
    this.onChoose = onChoose;
  }

  onOpen(): void {
    const { contentEl } = this;
    contentEl.empty();
    contentEl.addClass("interlinear-export-modal");
    contentEl.createEl("h3", { text: getString("obsidian-export-format-title") });

    // 1. 格式选择
    const formatGroup = contentEl.createDiv({ cls: "interlinear-export-group" });
    const formats: Array<{ id: ExportFormat; label: string }> = [
      { id: "markdown", label: getString("obsidian-export-format-md") },
      { id: "html", label: getString("obsidian-export-format-html") },
      { id: "pdf", label: getString("obsidian-export-format-pdf") },
    ];
    for (const fmt of formats) {
      const row = formatGroup.createEl("label", { cls: "interlinear-export-radio" });
      const radio = row.createEl("input", { type: "radio", attr: { name: "il-export-fmt", value: fmt.id } });
      radio.checked = fmt.id === this.selectedFormat;
      radio.addEventListener("change", () => {
        if (radio.checked) this.selectedFormat = fmt.id;
      });
      row.createSpan({ text: fmt.label });
    }

    // 2. 排版模式选择
    contentEl.createEl("h4", { text: getString("export-layout-title") });
    const layoutGroup = contentEl.createDiv({ cls: "interlinear-export-group" });
    const modeLabels: Record<DisplayMode, string> = {
      "top-bottom": getString("display-mode-top-bottom"),
      "side-by-side": getString("display-mode-side-by-side"),
      "target-only": getString("display-mode-target-only"),
      "source-only": getString("display-mode-source-only"),
    };
    for (const mode of DISPLAY_MODES) {
      const row = layoutGroup.createEl("label", { cls: "interlinear-export-radio" });
      const radio = row.createEl("input", { type: "radio", attr: { name: "il-export-layout", value: mode } });
      radio.checked = mode === this.currentMode;
      radio.addEventListener("change", () => {
        if (radio.checked) this.selectedLayout = mode;
      });
      const suffix = mode === this.currentMode ? " ✓" : "";
      row.createSpan({ text: `${modeLabels[mode]}${suffix}` });
    }

    // 3. 操作按钮
    const footer = contentEl.createDiv({ cls: "interlinear-export-footer" });
    const cancelBtn = footer.createEl("button", { text: getString("export-layout-cancel") });
    cancelBtn.type = "button";
    cancelBtn.addEventListener("click", () => this.close());

    const okBtn = footer.createEl("button", {
      text: getString("toolbar-menu-export").replace(/…$/u, ""),
      cls: "mod-cta",
    });
    okBtn.type = "button";
    okBtn.addEventListener("click", () => {
      this.close();
      this.onChoose({ format: this.selectedFormat, layout: this.selectedLayout });
    });
  }
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function buildUniqueVaultPath(app: App, sourcePath: string, suffix: string, ext: string): string {
  const parts = sourcePath.split("/");
  const fileName = parts.pop() || "document";
  const baseName = fileName.replace(/\.[^.]+$/u, "");
  const dir = parts.join("/");
  const prefix = dir ? `${dir}/` : "";

  let candidate = normalizePath(`${prefix}${baseName}${suffix}.${ext}`);
  let n = 1;
  while (app.vault.getAbstractFileByPath(candidate)) {
    candidate = normalizePath(`${prefix}${baseName}${suffix} (${n}).${ext}`);
    n++;
  }
  return candidate;
}

/** 构造双语 Markdown 文本 */
function buildBilingualMarkdown(
  session: ExportableSession,
  layout: DisplayMode,
): string {
  const pairs = session.collectPairsForExport();
  const title = session.host.title || getString("export-default-title");
  const lines: string[] = [`# ${title}`, ""];

  if (layout === "side-by-side") {
    lines.push("| 原文 / Source | 译文 / Translation |");
    lines.push("| --- | --- |");
    for (const pair of pairs) {
      const s = pair.source.replace(/\|/g, "\\|").replace(/\n/g, "<br>");
      const t = (pair.translation || "").replace(/\|/g, "\\|").replace(/\n/g, "<br>");
      lines.push(`| ${s} | ${t} |`);
    }
    return lines.join("\n") + "\n";
  }

  for (const pair of pairs) {
    const headingMatch = /^h([1-6])$/.exec(pair.tag);
    const prefix = headingMatch ? `${"#".repeat(Number(headingMatch[1]))} ` : pair.tag === "li" ? "- " : "";
    if (layout === "source-only") {
      lines.push(`${prefix}${pair.source}`, "");
    } else if (layout === "target-only") {
      const content = pair.translation || pair.source;
      lines.push(`${prefix}${content}`, "");
    } else {
      // top-bottom
      lines.push(`${prefix}${pair.source}`);
      if (pair.translation) {
        lines.push(`> ${pair.translation}`);
      }
      lines.push("");
    }
  }
  return lines.join("\n");
}

/** 构造独立可打印的双语 HTML 文档 */
function buildBilingualHTML(session: ExportableSession, layout: DisplayMode): string {
  let rootHtml = "";
  let isDarkTheme = document.body.classList.contains("theme-dark");

  if ("contentRoot" in session.host) {
    const doc = session.host.contentRoot.ownerDocument;
    isDarkTheme = doc.body.classList.contains("theme-dark");
    const clone = session.host.contentRoot.cloneNode(true) as HTMLElement;

    for (const el of Array.from(
      clone.querySelectorAll("script, iframe, button, input, select, textarea, .interlinear-skip, .interlinear-selection-popup"),
    )) {
      el.remove();
    }
    for (const block of Array.from(clone.querySelectorAll(`.${TRANSLATION_CLASS}`))) {
      if (!block.classList.contains("is-done")) {
        block.remove();
      }
    }

    clone.classList.add("interlinear-root");
    clone.setAttribute("data-export-layout", layout);
    clone.removeAttribute("data-interlinear-display");
    wrapExportPairs(clone, TRANSLATION_CLASS, SOURCE_CLASS);
    rootHtml = clone.outerHTML;
  } else {
    // Live Preview 编辑模式：基于结构化原文/译文对构造干净的双语 HTML 容器
    const doc = document;
    const wrapper = doc.createElement("div");
    wrapper.className = "interlinear-root";
    wrapper.setAttribute("data-export-layout", layout);
    for (const pair of session.collectPairsForExport()) {
      const srcEl = doc.createElement(pair.tag === "li" ? "p" : pair.tag);
      srcEl.className = SOURCE_CLASS;
      srcEl.textContent = pair.source;
      wrapper.appendChild(srcEl);
      if (pair.translation) {
        const transEl = doc.createElement("div");
        transEl.className = `${TRANSLATION_CLASS} is-done`;
        transEl.textContent = pair.translation;
        wrapper.appendChild(transEl);
      }
    }
    wrapExportPairs(wrapper, TRANSLATION_CLASS, SOURCE_CLASS);
    rootHtml = wrapper.outerHTML;
  }

  const appearance = getAppearance();
  const isPrint = appearance.exportMode === "print";
  const translationCSS = buildTranslationCSS(
    TRANSLATION_CLASS,
    appearance,
    isPrint ? "print" : "reader",
    {
      targetLanguage: getTargetLanguage(),
      sourceClassName: SOURCE_CLASS,
    },
  );
  const layoutCSS = buildExportLayoutCSS(layout, TRANSLATION_CLASS, SOURCE_CLASS);
  const title = escapeHtml(session.host.title || getString("export-default-title"));
  const darkBody = !isPrint && isDarkTheme;

  return `<!DOCTYPE html>
<html lang="${escapeHtml(getTargetLanguage())}">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${title}</title>
  <style>
    @page { size: A4; margin: 16mm 14mm; }
    body {
      margin: 0 auto;
      max-width: 960px;
      padding: 24px 28px;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif;
      line-height: 1.65;
      color: ${darkBody ? "#e2e8f0" : "#1f2937"};
      background: ${darkBody ? "#1e1e1e" : "#ffffff"};
    }
    img, svg, canvas { max-width: 100%; height: auto; }
    table { border-collapse: collapse; width: 100%; margin: 1em 0; }
    th, td { border: 1px solid rgba(128,128,128,0.3); padding: 6px 10px; text-align: left; }
    ${translationCSS}
    ${layoutCSS}
  </style>
</head>
<body class="${darkBody ? "theme-dark" : "theme-light"}">
  <h1 style="margin-top:0;font-size:1.5em;">${title}</h1>
  ${rootHtml}
</body>
</html>`;
}

/** 在 Electron 桌面端通过隐藏 BrowserWindow 静默渲染 A4 PDF；不可用时回退保存 HTML */
async function renderHtmlToPdfBuffer(html: string): Promise<Uint8Array | null> {
  try {
    const reqFn = (globalThis as any).require;
    if (typeof reqFn !== "function") return null;
    const electron = reqFn("electron");
    const BrowserWindow = electron?.remote?.BrowserWindow ?? electron?.BrowserWindow;
    if (!BrowserWindow) return null;

    const fs = reqFn("fs");
    const os = reqFn("os");
    const path = reqFn("path");
    const tmpFile = path.join(os.tmpdir(), `interlinear-export-${Date.now()}.html`);
    fs.writeFileSync(tmpFile, html, "utf8");

    const win = new BrowserWindow({
      show: false,
      width: 960,
      height: 1200,
      webPreferences: {
        javascript: false,
        sandbox: true,
      },
    });

    try {
      await win.loadFile(tmpFile);
      const pdfBuf: Buffer = await win.webContents.printToPDF({
        pageSize: "A4",
        printBackground: true,
        margins: { top: 0.4, bottom: 0.4, left: 0.4, right: 0.4 },
      });
      return new Uint8Array(pdfBuf);
    } finally {
      win.destroy();
      try {
        fs.unlinkSync(tmpFile);
      } catch {
        // 忽略临时文件清理失败
      }
    }
  } catch (error) {
    logError(error);
    return null;
  }
}

export function openExportDialog(app: App, session: ExportableSession): void {
  const counts = session.getExportCounts();
  if (counts.done === 0) {
    new Notice(getString("export-error-no-translations"), 4000);
    return;
  }

  if (counts.unfinished > 0) {
    const proceed = window.confirm(
      getString("export-confirm-partial", {
        args: { done: String(counts.done), unfinished: String(counts.unfinished) },
      }),
    );
    if (!proceed) return;
  }

  const modal = new ExportOptionsModal(app, session.getDisplayMode(), async (choice) => {
    try {
      const suffix = " - Interlinear";
      if (choice.format === "markdown") {
        const md = buildBilingualMarkdown(session, choice.layout);
        const outPath = buildUniqueVaultPath(app, session.host.docKey, suffix, "md");
        await app.vault.create(outPath, md);
        new Notice(getString("obsidian-export-saved", { args: { path: outPath } }), 5000);
        return;
      }

      const html = buildBilingualHTML(session, choice.layout);
      if (choice.format === "html") {
        const outPath = buildUniqueVaultPath(app, session.host.docKey, suffix, "html");
        await app.vault.create(outPath, html);
        new Notice(getString("obsidian-export-saved", { args: { path: outPath } }), 5000);
        return;
      }

      // PDF 导出
      const pdfBytes = await renderHtmlToPdfBuffer(html);
      if (pdfBytes && pdfBytes.byteLength > 0) {
        const outPath = buildUniqueVaultPath(app, session.host.docKey, suffix, "pdf");
        const ab = pdfBytes.buffer.slice(
          pdfBytes.byteOffset,
          pdfBytes.byteOffset + pdfBytes.byteLength,
        ) as ArrayBuffer;
        await app.vault.createBinary(outPath, ab);
        new Notice(getString("obsidian-export-saved", { args: { path: outPath } }), 5000);
      } else {
        // 移动端或无 Electron BrowserWindow 时降级保存 HTML 并提示打印
        const outPath = buildUniqueVaultPath(app, session.host.docKey, suffix, "html");
        await app.vault.create(outPath, html);
        new Notice(
          `${getString("obsidian-export-saved", { args: { path: outPath } })} (HTML)`,
          6000,
        );
      }
    } catch (error) {
      logError(error);
      new Notice(
        getString("export-error-failed", { args: { detail: String(error) } }),
        6000,
      );
    }
  });

  modal.open();
}
