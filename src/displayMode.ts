// SPDX-License-Identifier: AGPL-3.0-or-later
// Interlinear for Obsidian — 显示模式模型与 4 种对照布局 CSS 生成器

export type DisplayMode = "top-bottom" | "side-by-side" | "target-only" | "source-only";

export const DISPLAY_MODES: readonly DisplayMode[] = [
  "top-bottom",
  "side-by-side",
  "target-only",
  "source-only",
];

export const DEFAULT_DISPLAY_MODE: DisplayMode = "side-by-side";

export function normalizeDisplayMode(value: unknown): DisplayMode {
  return DISPLAY_MODES.includes(value as DisplayMode)
    ? (value as DisplayMode)
    : DEFAULT_DISPLAY_MODE;
}

/**
 * 面向 Obsidian 阅读视图 / PDF 阅读视图 / 镜像视图的 4 种对照布局样式。
 * 所有布局通过 `.interlinear-root[data-interlinear-display="..."]` 控制，
 * 绝不包裹或移动原文节点，确保 Obsidian 原生选区、折叠、高亮与链接完整无损。
 */
export function buildDisplayModeCSS(
  translationClass: string,
  sourceClass: string,
  paragraphSpacing: number,
  rootSelector = ".interlinear-root",
): string {
  const sideBySide = `${rootSelector}[data-interlinear-display="side-by-side"]`;
  const columnSources = [
    `${sideBySide} p.${sourceClass}`,
    ...["h1", "h2", "h3", "h4", "h5", "h6"].map(
      (tag) => `${sideBySide} ${tag}.${sourceClass}`,
    ),
    `${sideBySide} blockquote.${sourceClass}`,
    `${sideBySide} figcaption.${sourceClass}.interlinear-pdf-slice`,
    `${sideBySide} aside.sdt-note.${sourceClass}`,
  ].join(",\n    ");

  return `    /* 只看译文模式保留包含图表、表格、图片、公式的视觉块，避免丢失非文本内容 */
    ${rootSelector}[data-interlinear-display="target-only"] .${sourceClass}:not(.interlinear-pdf-slice):not(:has(figure, table, img, svg, canvas, video, .math-block, mjx-container[display="true"])) {
      display: none !important;
    }
    ${rootSelector}[data-interlinear-display="target-only"] .${sourceClass}.interlinear-pdf-slice {
      display: none !important;
    }
    ${rootSelector}[data-interlinear-display="target-only"] .${sourceClass}:not(.interlinear-pdf-slice):has(figure, table, img, svg, canvas, video, .math-block, mjx-container[display="true"]) {
      display: block;
      margin: 0 0 ${paragraphSpacing}em;
    }
    ${rootSelector}[data-interlinear-display="source-only"] .${translationClass} {
      display: none !important;
    }
    ${sideBySide} .${sourceClass} {
      vertical-align: top;
      box-sizing: border-box;
      margin-top: 0;
      margin-block-start: 0;
    }
    /* 段落、标题、引用块与 PDF 单列图注切片并排显示；列表项保持块级 */
    ${columnSources} {
      display: inline-block;
      width: 49%;
    }
    ${sideBySide} .${translationClass} {
      display: inline-block;
      width: 49%;
      vertical-align: top;
      box-sizing: border-box;
      margin: 0 0 ${paragraphSpacing}em 1%;
      padding-top: 0;
    }
    ${sideBySide} li.${sourceClass} + .${translationClass},
    ${sideBySide} li.${sourceClass} > .${translationClass},
    ${sideBySide} figcaption.${sourceClass}:not(.interlinear-pdf-slice) + .${translationClass} {
      display: block;
      width: auto;
      margin-left: 0;
    }
`;
}
