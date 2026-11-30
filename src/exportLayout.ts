// SPDX-License-Identifier: AGPL-3.0-or-later
// Interlinear for Obsidian — 双语 HTML / PDF 打印导出排版

import type { DisplayMode } from "./displayMode";

export const PAIR_CLASS = "interlinear-pair";

export function wrapExportPairs(
  root: HTMLElement,
  translationClass: string,
  sourceClass: string,
): number {
  const doc = root.ownerDocument;
  if (!doc) return 0;
  let count = 0;
  for (const block of Array.from(
    root.querySelectorAll(`.${translationClass}`),
  ) as HTMLElement[]) {
    const source = block.previousElementSibling as HTMLElement | null;
    if (!source?.classList.contains(sourceClass)) continue;
    if (source.parentElement?.classList.contains(PAIR_CLASS)) continue;
    if (source.tagName.toLowerCase() === "li") continue;

    const pair = doc.createElement("div");
    pair.className = PAIR_CLASS;
    source.before(pair);
    pair.append(source, block);
    count += 1;
  }
  return count;
}

export function buildExportLayoutCSS(
  mode: DisplayMode,
  translationClass: string,
  sourceClass: string,
  rootSelector = ".interlinear-root",
): string {
  if (mode === "source-only") {
    return `${rootSelector} .${translationClass} { display: none !important; }`;
  }
  if (mode === "target-only") {
    return `${rootSelector} .${sourceClass}:not(:has(figure, table, img, svg, canvas, video)) { display: none !important; }`;
  }

  const root = `${rootSelector}[data-export-layout="${mode}"]`;
  if (mode === "side-by-side") {
    return `
  ${root} .${PAIR_CLASS} {
    display: flex;
    align-items: flex-start;
    gap: 2%;
    break-inside: avoid;
    page-break-inside: avoid;
    margin-bottom: 0.9em;
  }
  ${root} .${PAIR_CLASS} > .${sourceClass} {
    width: 49%;
    margin: 0;
    box-sizing: border-box;
  }
  ${root} .${PAIR_CLASS} > .${translationClass} {
    width: 49%;
    margin: 0;
    box-sizing: border-box;
  }`;
  }

  return `
  ${root} .${PAIR_CLASS} {
    break-inside: avoid;
    page-break-inside: avoid;
    margin-bottom: 0.9em;
  }
  ${root} .${PAIR_CLASS} > .${translationClass} {
    margin-top: 0.35em;
  }`;
}
