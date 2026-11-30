<!-- README_SYNC: source=working-tree; updated=2026-11-30 -->

<p align="center">
  <a href="./README.md">简体中文</a> · English
</p>

# Interlinear for Obsidian

> Immersive paragraph-by-paragraph bilingual reading for Obsidian, ported from [Muanyan-mjq/zotero-interlinear](https://github.com/Muanyan-mjq/zotero-interlinear) — bringing on-demand translation, inline side-by-side split view, and bidirectional anchor scroll sync to Markdown Live Preview, Reading View, and academic PDFs (with native Zotero 10 SDT engine support).

If this plugin helps your bilingual reading and research workflow in Obsidian, consider giving it a **Star** on [GitHub Stargazers](https://github.com/g1066295317-jpg/obsidian-interlinear/stargazers) to bookmark it and help others discover it.

<p align="center">
  <a href="https://github.com/g1066295317-jpg/obsidian-interlinear/stargazers"><img src="https://img.shields.io/github/stars/g1066295317-jpg/obsidian-interlinear?style=flat-square" alt="GitHub Stars" /></a>
  <a href="https://github.com/g1066295317-jpg/obsidian-interlinear/releases"><img src="https://img.shields.io/github/v/release/g1066295317-jpg/obsidian-interlinear?style=flat-square" alt="Release" /></a>
  <a href="https://obsidian.md"><img src="https://img.shields.io/badge/Obsidian-%3E%3D1.5.0-7C3AED?style=flat-square" alt="Obsidian >= 1.5.0" /></a>
  <a href="./LICENSE"><img src="https://img.shields.io/badge/License-AGPL--3.0--or--later-blue?style=flat-square" alt="License: AGPL-3.0-or-later" /></a>
  <a href="https://github.com/g1066295317-jpg/obsidian-interlinear/issues"><img src="https://img.shields.io/github/issues/g1066295317-jpg/obsidian-interlinear?style=flat-square" alt="Issues" /></a>
  <a href="https://github.com/g1066295317-jpg/obsidian-interlinear/commits/main"><img src="https://img.shields.io/github/last-commit/g1066295317-jpg/obsidian-interlinear?style=flat-square" alt="Last Commit" /></a>
</p>

---

## Why Interlinear?

| Common Bilingual Reading Friction | How Interlinear Solves It |
| --- | --- |
| Copy-pasting whole documents breaks context, math formulas, and code blocks | **Non-destructive paragraph injection**: leaves your Markdown source and native DOM intact while masking inline/block LaTeX, code spans, and URLs |
| Naive PDF text extraction scrambles two-column papers and equations | **Zotero 10 SDT Engine Integration**: automatically uses your local Zotero 10 `omni.ja` ONNX layout models for cross-column paragraph merging and high-DPI formula/figure crops (with a built-in single-column slicer fallback) |
| Opening extra tabs or split windows disrupts your reading flow | **In-place switching & inline split pane**: one click next to the PDF header's three-dots menu switches in place and auto-translates; side-by-side split opens inside the same tab with a draggable divider |
| Losing track of which translated sentence matches the source | **Synced hover/selection highlights & anchor scroll**: hovering or selecting text highlights its counterpart via CSS Custom Highlight API; bidirectional scroll sync interpolates monotonically across paragraph anchors |

---

## Key Capabilities

- **All Three Obsidian Views**: Works across **Markdown Live Preview** (CodeMirror 6 widgets), **Reading View**, and the built-in **PDF Reader Mode**.
- **Four Layout Modes + Inline Split**: Top-bottom, Side-by-side (49% / 49%), Target-only (preserving figures, tables, and equations), and Source-only, plus a single-tab resizable inline split view.
- **Five Translation Backends & Free Fallback Chain**:
  - Zero-config free chain: Google Translate (5 rotating quota pools + mirror fallback), Aliyun, Azure AI Translator, Microsoft Edge, MyMemory, LibreTranslate, and custom GET templates.
  - LLM backends: OpenAI-compatible (DeepSeek, LM Studio, relays), Anthropic Claude, Google Gemini, and local Ollama.
- **Viewport-First Scheduler**: 6-state toolbar toggle machine that dynamically prioritizes paragraphs near the current viewport, with 429 cooldown resume, error circuit-breaking, and single-paragraph retry.
- **Glossary, Reading Assistant & Export**: CSV/TSV glossary (prompt injection + post-translation boundary replacement), per-document sidebar Reading Assistant, and bilingual export to **Markdown**, standalone **HTML**, or **A4 PDF**.
- **Appearance Presets & Keychain Security**: 6 built-in themes, local system font detection, HSV color picker, and desktop API key encryption via Electron `safeStorage`.

---

## Quick Start

### Option 1: Install from Releases (Recommended)

1. Download `main.js`, `manifest.json`, and `styles.css` from the [Releases page](https://github.com/g1066295317-jpg/obsidian-interlinear/releases) (or install via **BRAT** using `g1066295317-jpg/obsidian-interlinear`).
2. Create `<YourVault>/.obsidian/plugins/obsidian-interlinear/` and place those three files inside.
3. Open Obsidian **Settings → Community plugins**, reload the list, and enable **Interlinear**.
4. Open any Markdown note or PDF:
   - **Markdown**: click the translation icon in the view header, or press `Alt + Click` / `Alt + Enter` on a single paragraph;
   - **PDF**: click the translation icon next to the three-dots menu in the PDF header to switch in place and start translating automatically.

### Option 2: Build from Source

```bash
git clone https://github.com/g1066295317-jpg/obsidian-interlinear.git
cd obsidian-interlinear
npm install
npm test
npm run build
```

Copy the resulting `main.js`, `manifest.json`, and `styles.css` into `<YourVault>/.obsidian/plugins/obsidian-interlinear/`.

---

## Architecture & Runtime Notes

- **Pipeline & Format Protection**: `src/translationPipeline.ts` and `src/translationFormat.ts` handle short-paragraph batching, math/code/URL masking, output sanitization, and local LRU caching (`cache.json`).
- **Dual-Mode View Integration**:
  - **Live Preview**: CodeMirror 6 `StateField` + `WidgetType` (`src/obsidian/livePreviewExtension.ts`) renders interlinear widgets without mutating your Markdown file.
  - **Reading View & PDF**: `src/obsidian/documentSession.ts` drives viewport-prioritized concurrency; `src/obsidian/inlineSplitPane.ts` and `src/readerScrollSync.ts` use keyed incremental DOM patching and piecewise-linear anchor interpolation for smooth bidirectional scrolling.
- **Zotero SDT PDF Engine**: On desktop, `src/obsidian/zoteroSdtEngine.ts` and `src/obsidian/zoteroSdtRenderer.ts` locate your locally installed Zotero 10 `omni.ja` at runtime (no Zotero binaries or ONNX models are bundled in this repository), run structural extraction in a Web Worker, and cache `.zotero-sdt-cache` locally. When Zotero is absent, it gracefully falls back to `src/obsidian/pdfColumnSlicer.ts`.

---

## Privacy, Security & License

- **Privacy & Credentials**: No telemetry or analytics are collected. Source text is sent only to the translation provider you configure; plain `http://` public endpoints require explicit confirmation; API keys are encrypted via Electron `safeStorage` on desktop.
- **License**: Licensed under **[AGPL-3.0-or-later](./LICENSE)**. Core translation protocols, pipeline, glossary, appearance engine, and reader interactions are ported from [Muanyan-mjq/zotero-interlinear](https://github.com/Muanyan-mjq/zotero-interlinear) and upstream [quillamio/bilingual-reader](https://github.com/quillamio/bilingual-reader). See [NOTICE.md](./NOTICE.md) for full attribution and modification notes.

---

If this plugin makes bilingual reading in Obsidian smoother for you, feel free to leave a **Star**, **Watch Releases** for updates, or open an **Issue / PR** with feedback.
