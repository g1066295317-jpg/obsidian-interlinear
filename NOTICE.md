# Notice & Acknowledgements

This plugin (`obsidian-interlinear`) is maintained at [g1066295317-jpg/obsidian-interlinear](https://github.com/g1066295317-jpg/obsidian-interlinear) and licensed under **AGPL-3.0-or-later** (see [LICENSE](./LICENSE)).

## Upstream Projects & Attribution

- **Direct Upstream**: [Muanyan-mjq/zotero-interlinear](https://github.com/Muanyan-mjq/zotero-interlinear) (`AGPL-3.0-or-later`), by Muanyan-mjq.
- **Original Base**: [quillamio/bilingual-reader](https://github.com/quillamio/bilingual-reader) (`AGPL-3.0-or-later`), by quillamio and contributors.
- **Adapted Upstream Pull Requests**:
  - PR #20 by `daxiaxiong88` (`AGPL-3.0-or-later`): OpenAI-compatible provider approach in `src/providers/openai.ts` and `src/providers/openaiProtocol.ts`.
  - PR #19 (`AGPL-3.0-or-later`): Paragraph-marker rules for batched translations.
- **Zotero SDT Engine**: The PDF Structured Document Text (SDT) unpacker, DOM renderer, and standalone `sdt-assets.zip` release bundle (`src/obsidian/zoteroSdtEngine.ts`, `src/obsidian/zoteroSdtRenderer.ts`, `resource/document-worker/*`) are ported/packaged from Zotero (`AGPL-3.0-or-later`). Binary ONNX/WASM assets are distributed via GitHub Releases (`sdt-assets.zip`) under the same `AGPL-3.0-or-later` license rather than committed into the Git source tree.

## Summary of Modifications (2026-11)

- Ported core translation engines, pipeline, glossary, cache, appearance engine, highlight mapping, and scroll sync from Zotero to Obsidian (`obsidian` API).
- Added CodeMirror 6 Live Preview interlinear translation widgets (`src/obsidian/livePreviewExtension.ts`, `src/obsidian/livePreviewSession.ts`).
- Added in-place PDF Interlinear Reading Mode with Zotero 10 SDT support and built-in single-column fallback (`src/obsidian/pdfReaderView.ts`, `src/obsidian/pdfColumnSlicer.ts`).
- Added single-tab inline side-by-side split pane (`src/obsidian/inlineSplitPane.ts`), Obsidian sidebar Reading Assistant (`src/obsidian/chatView.ts`), and bilingual exporter (`src/obsidian/exporter.ts`).
