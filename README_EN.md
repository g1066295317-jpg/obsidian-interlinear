<!-- README_SYNC: source=working-tree; updated=2026-12-01 -->

<p align="center">
  <a href="./README.md">简体中文</a> · English
</p>

# Interlinear for Obsidian

> [!IMPORTANT]
> **Current status (2026-12-01)**: Today's review found that the feature port is not yet complete. The current version still requires Zotero 10 to be installed for the full feature set to work properly. The built-in fallback without Zotero is not yet a complete replacement. Fixes and improvements are in progress.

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
| Naive PDF text extraction scrambles two-column papers and equations | **Self-Contained SDT Neural Layout Engine (No Zotero Required)**: automatically downloads and caches the standalone 14 MB ONNX layout bundle (`sdt-assets.zip`) on first PDF open for cross-column paragraph merging and high-DPI formula/figure crops (with a gutter-safe offline slicer fallback) |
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

### Before You Install

- The plugin declares **Obsidian 1.5.0** as its minimum version. Open **Settings → Community plugins** in the intended vault and turn off Restricted mode to enable community plugins.
- `<Vault>` means your vault's root folder. The default configuration folder is `.obsidian`; replace it with your actual folder if you use a custom configuration directory. Installation and enabling are per vault.
- Manual and BRAT installation do not require Node.js. A development environment is needed only for building from source. The current version requires Zotero 10 for the full feature set to work properly; the built-in fallback without Zotero is still being improved.

### Option 1: Install from Releases (Recommended)

1. Open the [Releases page](https://github.com/g1066295317-jpg/obsidian-interlinear/releases), expand **Assets** for your chosen release, and download `main.js`, `manifest.json`, and `styles.css` from that same version. The automatically generated **Source code (zip / tar.gz)** archives do not include a built `main.js`.
2. Close Obsidian, create `<Vault>/.obsidian/plugins/obsidian-interlinear/`, and place the three files directly inside it. Avoid an extra nested folder:

```text
<Vault>/
└── .obsidian/
    └── plugins/
        └── obsidian-interlinear/
            ├── main.js
            ├── manifest.json
            └── styles.css
```

3. Reopen the vault, go to **Settings → Community plugins → Installed plugins**, and enable **Interlinear**.
4. Follow “First Use” below to configure a provider, then try translating a short paragraph.

### Option 2: Install and Update with BRAT

1. Search for **BRAT** in Obsidian's community plugin browser, then install and enable it. BRAT itself requires **Obsidian 1.7.2 or later**; check the requirements of its current release.
2. Open the command palette and run BRAT's **Add a beta plugin for testing** command. The label may vary by BRAT version or language.
3. Enter `https://github.com/g1066295317-jpg/obsidian-interlinear`, select the version you want to track, and finish adding the plugin.
4. If it was not enabled automatically, enable **Interlinear** under **Settings → Community plugins → Installed plugins**. Use BRAT to check for updates. If you track a frozen version, change that selection before upgrading.

BRAT downloads the plugin files from GitHub Releases, so no manual copying is needed. See the [official BRAT documentation](https://github.com/TfTHacker/obsidian42-brat) for details.

### Option 3: Build from Source

Install **Git, Node.js, and npm** first. **Node.js 22** is recommended to match this repository's release workflow.

```bash
git clone https://github.com/g1066295317-jpg/obsidian-interlinear.git
cd obsidian-interlinear
npm ci
npm test
npm run build
```

`npm ci` installs dependencies from `package-lock.json`; `npm test` runs the existing tests, and `npm run build` checks types and generates `main.js`. Close Obsidian, copy the built `main.js` and the repository's `manifest.json` and `styles.css` into the plugin folder shown above, then reopen the vault and enable the plugin.

### First Use

1. Open **Settings → Interlinear** and check the translation engine and target language.
2. Free translation defaults to **MyMemory**. No API key is required, but an internet connection is needed, and availability and rate limits still apply. Public Google and Microsoft Edge endpoints also require network access. Aliyun and Azure require their respective credentials; LibreTranslate needs a service URL and any key required by that instance, and a custom GET service needs a URL template.
3. For an OpenAI-compatible endpoint, Claude, or Gemini, configure the service URL, model, and required API key. For local Ollama, start the service and prepare a model first. The sidebar Reading Assistant reuses the current model backend's configuration. The free translation engine does not support chat; switch to a chat-capable model backend before using the assistant.
4. **Markdown**: use Live Preview or Reading View and click the translation icon in the view header. You can also hold `Alt` and click a paragraph, or use the default `Alt + Enter` single-paragraph shortcut.
5. **PDF**: click the translation icon next to the native PDF header's three-dots menu to switch in place and start translating. A locally available Zotero 10 engine is preferred for parsing. If it is unavailable or parsing fails, the plugin falls back to its built-in single-column slicer, which may produce different layout results.

Source text is sent to the translation services actually used. Free translation enables automatic fallback by default and may try multiple providers after failures. To use a fixed provider, select that backend and turn off automatic fallback.

### Updates and Troubleshooting

- **Manual updates**: back up the plugin folder, close Obsidian, replace `main.js`, `manifest.json`, and `styles.css` with files from the same new release, then reopen the vault. Keep existing `data.json`, `cache.json`, and `sdt-cache/` to retain settings and caches; uninstalling first is unnecessary.
- **Plugin not listed**: check that you used the intended vault, the folder name matches the plugin ID in `manifest.json`, all three files are directly inside that folder, and Restricted mode is off. Then restart Obsidian.
- **Enabled but not translating**: test a short paragraph first, then check network access, the selected service URL, model, and credentials. If a public endpoint is rate-limited or unavailable, wait and retry or switch providers.

---

## Architecture & Runtime Notes

- **Pipeline & Format Protection**: `src/translationPipeline.ts` and `src/translationFormat.ts` handle short-paragraph batching, math/code/URL masking, output sanitization, and local LRU caching (`cache.json`).
- **Dual-Mode View Integration**:
  - **Live Preview**: CodeMirror 6 `StateField` + `WidgetType` (`src/obsidian/livePreviewExtension.ts`) renders interlinear widgets without mutating your Markdown file.
  - **Reading View & PDF**: `src/obsidian/documentSession.ts` drives viewport-prioritized concurrency; `src/obsidian/inlineSplitPane.ts` and `src/readerScrollSync.ts` use keyed incremental DOM patching and piecewise-linear anchor interpolation for smooth bidirectional scrolling.
- **Standalone SDT PDF Engine**: On desktop, `src/obsidian/zoteroSdtEngine.ts` and `src/obsidian/zoteroSdtRenderer.ts` run completely standalone (**no Zotero installation required**): if Zotero is not installed locally, the plugin automatically downloads the ~14 MB `sdt-assets.zip` ONNX engine bundle from GitHub Releases (with mirror fallbacks) once on first PDF open, runs structural extraction in a Web Worker, and caches `.zotero-sdt-cache` locally. When offline or on mobile, it gracefully falls back to `src/obsidian/pdfColumnSlicer.ts`.

---

## Privacy, Security & License

- **Privacy & Credentials**: No telemetry or analytics are collected. Source text is sent only to the translation provider you configure; plain `http://` public endpoints require explicit confirmation; API keys are encrypted via Electron `safeStorage` on desktop.
- **License**: Licensed under **[AGPL-3.0-or-later](./LICENSE)**. Core translation protocols, pipeline, glossary, appearance engine, and reader interactions are ported from [Muanyan-mjq/zotero-interlinear](https://github.com/Muanyan-mjq/zotero-interlinear) and upstream [quillamio/bilingual-reader](https://github.com/quillamio/bilingual-reader). See [NOTICE.md](./NOTICE.md) for full attribution and modification notes.

---

If this plugin makes bilingual reading in Obsidian smoother for you, feel free to leave a **Star**, **Watch Releases** for updates, or open an **Issue / PR** with feedback.
