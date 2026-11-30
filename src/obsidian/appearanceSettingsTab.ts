// SPDX-License-Identifier: AGPL-3.0-or-later
// Interlinear for Obsidian — 译文外观标签页（实时预览、6 内置预设、撤销、命名方案、JSON 导入导出、字体栈与全部高级样式）

import { App, Notice } from "obsidian";
import {
  buildTranslationCSS,
  CONTRAST_AA_MIN,
  contrastRatioOver,
  DEFAULT_APPEARANCE,
  DEFAULT_COLORS,
  normalizeAppearance,
  normalizePresetName,
  parseAppearanceImport,
  resolveThemeColor,
  serializeAppearanceExport,
  THEME_PREVIEW_PALETTE,
  type AppearancePreset,
  type AppearanceSettings,
  type BorderStyle,
  type ColorRole,
  type DecorationStyle,
  type RibbonPosition,
  type TextAlign,
  type TextDecoration,
} from "../appearance";
import { BUILT_IN_APPEARANCE_PRESETS } from "../appearancePresets";
import { SOURCE_CLASS, TRANSLATION_CLASS } from "../readerHighlight";
import {
  getAppearance,
  getAppearancePresets,
  getTargetLanguage,
  setAppearance,
  setAppearancePresets,
} from "../settings";
import { getString } from "../utils/locale";
import { renderThemeColorField } from "./colorPicker";
import { renderFontStackPicker } from "./fontPicker";

const PREVIEW_STYLE_ID = "interlinear-settings-preview-style";

function downloadTextFile(filename: string, content: string, mime = "application/json"): void {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

function pickTextFile(accept: string, onRead: (text: string) => void): void {
  const input = document.createElement("input");
  input.type = "file";
  input.accept = accept;
  input.addEventListener("change", async () => {
    const file = input.files?.[0];
    if (!file) return;
    const text = await file.text();
    onRead(text);
  });
  input.click();
}

export function renderAppearanceTab(
  app: App,
  container: HTMLElement,
  onAppearanceUpdated: () => void,
): void {
  let draft: AppearanceSettings = getAppearance();
  let previousSnapshot: AppearanceSettings | null = null;
  let previewDark = document.body.classList.contains("theme-dark");

  const persist = () => {
    draft = normalizeAppearance(draft);
    setAppearance(draft);
    onAppearanceUpdated();
    refreshPreview();
  };

  // 1. 实时预览区
  const previewCard = container.createDiv({ cls: "interlinear-preview-card" });
  const previewTop = previewCard.createDiv({ cls: "interlinear-preview-header" });
  previewTop.createEl("strong", { text: getString("appearance-preview-label") });
  const schemeToggle = previewTop.createEl("label", { cls: "interlinear-inline-check" });
  const schemeCheck = schemeToggle.createEl("input", { type: "checkbox" });
  schemeCheck.checked = previewDark;
  schemeToggle.createSpan({ text: getString("appearance-preview-scheme") });

  const previewStage = previewCard.createDiv({ cls: "interlinear-preview-stage interlinear-root" });
  const previewSource = previewStage.createEl("p", {
    cls: SOURCE_CLASS,
    text: getString("appearance-preview-source"),
  });
  const previewTarget = previewStage.createDiv({
    cls: `${TRANSLATION_CLASS} is-done`,
    text: getString("appearance-preview-target"),
  });
  const contrastWarnEl = previewCard.createDiv({ cls: "interlinear-contrast-warning" });

  const refreshPreview = () => {
    previewStage.setAttribute("data-color-scheme", previewDark ? "dark" : "light");
    previewStage.classList.toggle("theme-dark", previewDark);
    previewStage.classList.toggle("theme-light", !previewDark);
    previewStage.style.backgroundColor = previewDark ? "#1e1e1e" : "#ffffff";
    previewStage.style.color = previewDark ? "#e2e8f0" : "#1f2937";
    previewSource.textContent = getString("appearance-preview-source");
    previewTarget.textContent = getString("appearance-preview-target");

    const css = buildTranslationCSS(TRANSLATION_CLASS, draft, "reader", {
      targetLanguage: getTargetLanguage(),
      colorScheme: previewDark ? "dark" : "light",
      sourceClassName: SOURCE_CLASS,
    });
    let styleEl = document.getElementById(PREVIEW_STYLE_ID) as HTMLStyleElement | null;
    if (!styleEl) {
      styleEl = document.createElement("style");
      styleEl.id = PREVIEW_STYLE_ID;
      document.head.appendChild(styleEl);
    }
    styleEl.textContent = css;

    // WCAG AA 对比度检测
    const checkScheme = (scheme: "light" | "dark"): number | null => {
      const palette = THEME_PREVIEW_PALETTE[scheme];
      const fg = resolveThemeColor(draft.colors.text, scheme, "text") || palette.text;
      const bg = resolveThemeColor(draft.colors.background, scheme, "background") || palette.background;
      const base = scheme === "dark" ? "#1e1e1e" : "#ffffff";
      return contrastRatioOver(fg, bg, base);
    };
    const lightRatio = checkScheme("light");
    const darkRatio = checkScheme("dark");
    const lowLight = lightRatio !== null && lightRatio < CONTRAST_AA_MIN;
    const lowDark = darkRatio !== null && darkRatio < CONTRAST_AA_MIN;
    if (lowLight && lowDark) {
      contrastWarnEl.style.display = "block";
      contrastWarnEl.textContent = getString("appearance-contrast-warning-schemes", {
        args: { light: lightRatio!.toFixed(1), dark: darkRatio!.toFixed(1) },
      });
    } else if (lowLight || lowDark) {
      const ratio = lowLight ? lightRatio! : darkRatio!;
      contrastWarnEl.style.display = "block";
      contrastWarnEl.textContent = getString("appearance-contrast-warning", {
        args: { ratio: ratio.toFixed(1) },
      });
    } else {
      contrastWarnEl.style.display = "none";
    }
  };

  schemeCheck.addEventListener("change", () => {
    previewDark = schemeCheck.checked;
    refreshPreview();
  });

  // 2. 外观方案（6 内置预设 + 撤销 + 自定义方案 + JSON 导入/导出 + 重置全部）
  const presetSection = container.createDiv({ cls: "interlinear-settings-section" });
  presetSection.createEl("h3", { text: getString("appearance-presets-title") });

  const builtInBar = presetSection.createDiv({ cls: "interlinear-preset-bar" });
  for (const preset of BUILT_IN_APPEARANCE_PRESETS) {
    const label = getString(`appearance-preset-${preset.id}`) || preset.id;
    const btn = builtInBar.createEl("button", { type: "button", text: label });
    btn.addEventListener("click", () => {
      previousSnapshot = { ...draft };
      draft = normalizeAppearance({
        ...DEFAULT_APPEARANCE,
        ...(preset.appearance as Partial<AppearanceSettings>),
      });
      persist();
      new Notice(getString("appearance-preset-applied", { args: { name: label } }), 2000);
      rerender();
    });
  }

  // 我的方案管理
  const customPresetBar = presetSection.createDiv({ cls: "interlinear-preset-custom-bar" });
  const presetSelect = customPresetBar.createEl("select");
  const presetNameInput = customPresetBar.createEl("input", {
    type: "text",
    placeholder: getString("appearance-preset-name-label"),
  });

  const refreshPresetSelect = () => {
    presetSelect.empty();
    const list = getAppearancePresets();
    presetSelect.createEl("option", { value: "", text: getString("appearance-my-presets-label") });
    for (const item of list) {
      presetSelect.createEl("option", { value: item.name, text: item.name });
    }
  };
  refreshPresetSelect();

  const applyCustomBtn = customPresetBar.createEl("button", {
    type: "button",
    text: getString("appearance-apply-preset"),
  });
  applyCustomBtn.addEventListener("click", () => {
    const name = presetSelect.value;
    const found = getAppearancePresets().find((p) => p.name === name);
    if (!found) {
      new Notice(getString("appearance-preset-missing"), 2000);
      return;
    }
    previousSnapshot = { ...draft };
    draft = normalizeAppearance(found.appearance);
    persist();
    new Notice(getString("appearance-preset-applied", { args: { name } }), 2000);
    rerender();
  });

  const saveCustomBtn = customPresetBar.createEl("button", {
    type: "button",
    text: getString("appearance-save-preset"),
  });
  saveCustomBtn.addEventListener("click", () => {
    const name = normalizePresetName(presetNameInput.value || presetSelect.value);
    if (!name) {
      new Notice(getString("appearance-preset-name-required"), 2000);
      return;
    }
    const list = getAppearancePresets().filter((p) => p.name !== name);
    const next: AppearancePreset[] = [...list, { name, appearance: normalizeAppearance(draft) }];
    setAppearancePresets(next);
    refreshPresetSelect();
    presetSelect.value = name;
    new Notice(getString("appearance-preset-saved", { args: { name } }), 2000);
  });

  const renameCustomBtn = customPresetBar.createEl("button", {
    type: "button",
    text: getString("appearance-rename-preset"),
  });
  renameCustomBtn.addEventListener("click", () => {
    const oldName = presetSelect.value;
    const newName = normalizePresetName(presetNameInput.value);
    if (!oldName) {
      new Notice(getString("appearance-preset-missing"), 2000);
      return;
    }
    if (!newName) {
      new Notice(getString("appearance-preset-name-required"), 2000);
      return;
    }
    const list = getAppearancePresets().map((p) =>
      p.name === oldName ? { ...p, name: newName } : p,
    );
    setAppearancePresets(list);
    refreshPresetSelect();
    presetSelect.value = newName;
    new Notice(getString("appearance-preset-renamed", { args: { name: newName } }), 2000);
  });

  const deleteCustomBtn = customPresetBar.createEl("button", {
    type: "button",
    text: getString("appearance-delete-preset"),
  });
  deleteCustomBtn.addEventListener("click", () => {
    const name = presetSelect.value;
    if (!name) {
      new Notice(getString("appearance-preset-missing"), 2000);
      return;
    }
    setAppearancePresets(getAppearancePresets().filter((p) => p.name !== name));
    refreshPresetSelect();
    new Notice(getString("appearance-preset-deleted", { args: { name } }), 2000);
  });

  const presetUtilBar = presetSection.createDiv({ cls: "interlinear-preset-bar" });
  const undoBtn = presetUtilBar.createEl("button", {
    type: "button",
    text: getString("appearance-undo-preset"),
  });
  undoBtn.addEventListener("click", () => {
    if (!previousSnapshot) {
      new Notice(getString("appearance-undo-empty"), 2000);
      return;
    }
    const restore = previousSnapshot;
    previousSnapshot = { ...draft };
    draft = normalizeAppearance(restore);
    persist();
    new Notice(getString("appearance-undo-done"), 2000);
    rerender();
  });

  const importBtn = presetUtilBar.createEl("button", {
    type: "button",
    text: getString("appearance-import-preset"),
  });
  importBtn.addEventListener("click", () => {
    pickTextFile(".json,application/json", (text) => {
      const parsed = parseAppearanceImport(text);
      if (parsed.error) {
        new Notice(
          getString("appearance-preset-import-error", { args: { reason: parsed.error } }),
          3500,
        );
        return;
      }
      previousSnapshot = { ...draft };
      draft = normalizeAppearance(parsed.appearance);
      persist();
      const ignored = parsed.ignoredKeys?.length
        ? ` (${getString("appearance-preset-imported-ignored", { args: { count: String(parsed.ignoredKeys.length) } })})`
        : "";
      new Notice(getString("appearance-preset-imported", { args: { ignored } }), 2500);
      rerender();
    });
  });

  const exportBtn = presetUtilBar.createEl("button", {
    type: "button",
    text: getString("appearance-export-preset"),
  });
  exportBtn.addEventListener("click", () => {
    downloadTextFile("interlinear-appearance.json", serializeAppearanceExport(draft));
    new Notice(getString("appearance-preset-exported"), 2000);
  });

  const resetAllBtn = presetUtilBar.createEl("button", {
    type: "button",
    text: getString("appearance-reset-all"),
  });
  resetAllBtn.addEventListener("click", () => {
    if (!window.confirm(getString("appearance-reset-confirm"))) return;
    previousSnapshot = { ...draft };
    draft = normalizeAppearance(DEFAULT_APPEARANCE);
    persist();
    new Notice(getString("appearance-reset-done"), 2000);
    rerender();
  });

  const bodyMount = container.createDiv({ cls: "interlinear-appearance-body" });

  const rerender = () => {
    bodyMount.empty();

    // 3. 基础排版与字体堆栈
    const typeSec = bodyMount.createDiv({ cls: "interlinear-settings-section" });
    typeSec.createEl("h3", { text: getString("appearance-type-title") });

    // 字体选择器
    renderFontStackPicker({
      container: typeSec,
      fontStack: draft.fontStack,
      onChange: (stack, cssFamily) => {
        draft = { ...draft, fontStack: stack, fontFamily: cssFamily };
        persist();
      },
    });

    const addCheckbox = (parent: HTMLElement, label: string, help: string | undefined, checked: boolean, onChange: (v: boolean) => void) => {
      const row = parent.createDiv({ cls: "interlinear-field-row" });
      const lbl = row.createEl("label", { cls: "interlinear-inline-check" });
      const cb = lbl.createEl("input", { type: "checkbox" });
      cb.checked = checked;
      lbl.createSpan({ text: label });
      cb.addEventListener("change", () => onChange(cb.checked));
      if (help) row.createDiv({ cls: "interlinear-field-help", text: help });
    };

    const addNumber = (
      parent: HTMLElement,
      label: string,
      value: number,
      min: number,
      max: number,
      step: number,
      help: string | undefined,
      onChange: (v: number) => void,
    ) => {
      const row = parent.createDiv({ cls: "interlinear-field-row interlinear-field-inline" });
      const left = row.createDiv({ cls: "interlinear-field-meta" });
      left.createEl("label", { text: label });
      if (help) left.createDiv({ cls: "interlinear-field-help", text: help });
      const input = row.createEl("input", {
        type: "number",
        value: String(value),
        attr: { min: String(min), max: String(max), step: String(step) },
      });
      input.addEventListener("change", () => {
        const n = Number(input.value);
        if (Number.isFinite(n)) onChange(n);
      });
    };

    const addSelect = <T extends string>(
      parent: HTMLElement,
      label: string,
      value: T,
      options: Array<{ v: T; label: string }>,
      help: string | undefined,
      onChange: (v: T) => void,
    ) => {
      const row = parent.createDiv({ cls: "interlinear-field-row interlinear-field-inline" });
      const left = row.createDiv({ cls: "interlinear-field-meta" });
      left.createEl("label", { text: label });
      if (help) left.createDiv({ cls: "interlinear-field-help", text: help });
      const sel = row.createEl("select");
      for (const opt of options) {
        const o = sel.createEl("option", { value: opt.v, text: opt.label });
        if (opt.v === value) o.selected = true;
      }
      sel.addEventListener("change", () => onChange(sel.value as T));
    };

    addCheckbox(
      typeSec,
      getString("font-auto-language-label"),
      getString("font-auto-language-help"),
      draft.autoFontByLanguage,
      (v) => {
        draft = { ...draft, autoFontByLanguage: v };
        persist();
      },
    );

    addSelect(
      typeSec,
      getString("appearance-theme-label"),
      draft.theme,
      [
        { v: "auto", label: getString("appearance-theme-auto") },
        { v: "light", label: getString("appearance-theme-light") },
        { v: "dark", label: getString("appearance-theme-dark") },
      ],
      getString("appearance-theme-help"),
      (v) => {
        draft = { ...draft, theme: v };
        persist();
      },
    );

    addSelect(
      typeSec,
      getString("font-size-mode-label"),
      draft.fontSizeMode,
      [
        { v: "px", label: getString("font-size-mode-px") },
        { v: "em", label: getString("font-size-mode-em") },
      ],
      getString("font-size-mode-help"),
      (v) => {
        draft = { ...draft, fontSizeMode: v };
        persist();
        rerender();
      },
    );

    if (draft.fontSizeMode === "em") {
      addNumber(typeSec, getString("font-size-em-label"), draft.fontSizeEm, 0.9, 1.2, 0.05, undefined, (v) => {
        draft = { ...draft, fontSizeEm: v };
        persist();
      });
    } else {
      addNumber(typeSec, getString("appearance-font-size-label"), draft.fontSize, 10, 32, 1, getString("appearance-font-size-help"), (v) => {
        draft = { ...draft, fontSize: v };
        persist();
      });
    }

    addNumber(typeSec, getString("appearance-line-height-label"), draft.lineHeight, 1, 2.5, 0.05, getString("appearance-line-height-help"), (v) => {
      draft = { ...draft, lineHeight: v };
      persist();
    });
    addNumber(typeSec, getString("appearance-paragraph-spacing-label"), draft.paragraphSpacing, 0, 3, 0.1, getString("appearance-paragraph-spacing-help"), (v) => {
      draft = { ...draft, paragraphSpacing: v };
      persist();
    });

    // 4. 高级外观折叠组（颜色、装饰、分隔线、色带、块级盒模型、界面与导出）
    const advDetails = bodyMount.createEl("details", { cls: "interlinear-advanced-details" });
    advDetails.createEl("summary", { text: getString("appearance-advanced-summary") });

    // 4.1 细粒度字体参数
    addNumber(advDetails, getString("font-weight-label"), draft.fontWeight, 100, 900, 100, getString("font-weight-help"), (v) => {
      draft = { ...draft, fontWeight: v };
      persist();
    });
    addCheckbox(advDetails, getString("font-italic-label"), undefined, draft.fontStyle === "italic", (v) => {
      draft = { ...draft, fontStyle: v ? "italic" : "normal" };
      persist();
    });
    addNumber(advDetails, getString("font-letter-spacing-label"), draft.letterSpacing, -0.05, 0.3, 0.01, getString("font-letter-spacing-help"), (v) => {
      draft = { ...draft, letterSpacing: v };
      persist();
    });
    addSelect(
      advDetails,
      getString("font-direction-label"),
      draft.textDirection,
      [
        { v: "auto", label: getString("font-direction-auto") },
        { v: "ltr", label: getString("font-direction-ltr") },
        { v: "rtl", label: getString("font-direction-rtl") },
      ],
      getString("font-direction-help"),
      (v) => {
        draft = { ...draft, textDirection: v };
        persist();
      },
    );

    // 4.2 10 项语义颜色
    const colorSec = advDetails.createDiv({ cls: "interlinear-sub-section" });
    colorSec.createEl("h4", { text: getString("appearance-colors-title") });
    const colorRolesMeta: Array<{ role: ColorRole; labelKey: string; helpKey?: string }> = [
      { role: "text", labelKey: "appearance-color-label" },
      { role: "background", labelKey: "appearance-background-label" },
      { role: "ribbon", labelKey: "appearance-ribbon-color-label" },
      { role: "underline", labelKey: "appearance-underline-color-label" },
      { role: "border", labelKey: "appearance-border-color-label", helpKey: "appearance-border-color-help" },
      { role: "divider", labelKey: "appearance-divider-color-label", helpKey: "appearance-divider-color-help" },
      { role: "source", labelKey: "appearance-source-color-label", helpKey: "appearance-source-color-help" },
      { role: "loading", labelKey: "appearance-loading-color-label", helpKey: "appearance-loading-color-help" },
      { role: "highlight", labelKey: "appearance-highlight-color-label", helpKey: "appearance-highlight-color-help" },
      { role: "error", labelKey: "appearance-error-color-label", helpKey: "appearance-error-color-help" },
    ];
    for (const meta of colorRolesMeta) {
      renderThemeColorField({
        app,
        container: colorSec,
        label: getString(meta.labelKey),
        help: meta.helpKey ? getString(meta.helpKey) : undefined,
        value: draft.colors[meta.role],
        defaultValue: DEFAULT_COLORS[meta.role],
        onChange: (next) => {
          draft = { ...draft, colors: { ...draft.colors, [meta.role]: next } };
          persist();
        },
      });
    }

    // 4.3 文字装饰
    const decSec = advDetails.createDiv({ cls: "interlinear-sub-section" });
    decSec.createEl("h4", { text: getString("decoration-title") });
    const toggleDec = (dec: TextDecoration, enabled: boolean) => {
      const set = new Set(draft.textDecoration);
      if (enabled) set.add(dec);
      else set.delete(dec);
      draft = { ...draft, textDecoration: Array.from(set), underline: set.has("underline") };
      persist();
    };
    addCheckbox(decSec, getString("decoration-underline-label"), undefined, draft.textDecoration.includes("underline"), (v) => toggleDec("underline", v));
    addCheckbox(decSec, getString("decoration-overline-label"), undefined, draft.textDecoration.includes("overline"), (v) => toggleDec("overline", v));
    addCheckbox(decSec, getString("decoration-line-through-label"), undefined, draft.textDecoration.includes("line-through"), (v) => toggleDec("line-through", v));
    addSelect<DecorationStyle>(
      decSec,
      getString("decoration-style-label"),
      draft.textDecorationStyle,
      [
        { v: "solid", label: getString("decoration-style-solid") },
        { v: "double", label: getString("decoration-style-double") },
        { v: "dotted", label: getString("decoration-style-dotted") },
        { v: "dashed", label: getString("decoration-style-dashed") },
        { v: "wavy", label: getString("decoration-style-wavy") },
      ],
      undefined,
      (v) => {
        draft = { ...draft, textDecorationStyle: v };
        persist();
      },
    );
    addNumber(decSec, getString("decoration-thickness-label"), draft.textDecorationThickness, 0, 8, 0.5, getString("decoration-thickness-help"), (v) => {
      draft = { ...draft, textDecorationThickness: v };
      persist();
    });
    addNumber(decSec, getString("decoration-offset-label"), draft.textUnderlineOffset, -1, 12, 1, getString("decoration-offset-help"), (v) => {
      draft = { ...draft, textUnderlineOffset: v };
      persist();
    });
    addCheckbox(decSec, getString("decoration-skip-ink-label"), undefined, draft.textDecorationSkipInk === "auto", (v) => {
      draft = { ...draft, textDecorationSkipInk: v ? "auto" : "none" };
      persist();
    });

    // 4.4 段落分隔线与色带
    const borderStyleOpts: Array<{ v: BorderStyle; label: string }> = [
      { v: "solid", label: getString("border-style-solid") },
      { v: "dashed", label: getString("border-style-dashed") },
      { v: "dotted", label: getString("border-style-dotted") },
      { v: "double", label: getString("border-style-double") },
    ];
    const divSec = advDetails.createDiv({ cls: "interlinear-sub-section" });
    divSec.createEl("h4", { text: getString("divider-title") });
    addCheckbox(divSec, getString("divider-label"), undefined, draft.divider, (v) => {
      draft = { ...draft, divider: v };
      persist();
    });
    addSelect(divSec, getString("divider-style-label"), draft.dividerStyle, borderStyleOpts, undefined, (v) => {
      draft = { ...draft, dividerStyle: v };
      persist();
    });
    addNumber(divSec, getString("divider-width-label"), draft.dividerWidth, 1, 6, 1, undefined, (v) => {
      draft = { ...draft, dividerWidth: v };
      persist();
    });
    addNumber(divSec, getString("divider-offset-label"), draft.dividerOffset, 0, 24, 1, getString("divider-offset-help"), (v) => {
      draft = { ...draft, dividerOffset: v };
      persist();
    });

    const ribSec = advDetails.createDiv({ cls: "interlinear-sub-section" });
    ribSec.createEl("h4", { text: getString("ribbon-title") });
    addCheckbox(ribSec, getString("appearance-ribbon-label"), undefined, draft.ribbon, (v) => {
      draft = { ...draft, ribbon: v };
      persist();
    });
    addSelect<RibbonPosition>(
      ribSec,
      getString("ribbon-position-label"),
      draft.ribbonPosition,
      [
        { v: "left", label: getString("ribbon-position-left") },
        { v: "right", label: getString("ribbon-position-right") },
      ],
      undefined,
      (v) => {
        draft = { ...draft, ribbonPosition: v };
        persist();
      },
    );
    addNumber(ribSec, getString("ribbon-width-label"), draft.ribbonWidth, 1, 12, 1, undefined, (v) => {
      draft = { ...draft, ribbonWidth: v };
      persist();
    });
    addSelect(ribSec, getString("ribbon-style-label"), draft.ribbonStyle, borderStyleOpts, undefined, (v) => {
      draft = { ...draft, ribbonStyle: v };
      persist();
    });
    addNumber(ribSec, getString("ribbon-radius-label"), draft.ribbonRadius, 0, 8, 1, undefined, (v) => {
      draft = { ...draft, ribbonRadius: v };
      persist();
    });
    addNumber(ribSec, getString("ribbon-padding-label"), draft.ribbonPadding, 0, 2, 0.1, undefined, (v) => {
      draft = { ...draft, ribbonPadding: v };
      persist();
    });

    // 4.5 块级盒模型布局
    const blockSec = advDetails.createDiv({ cls: "interlinear-sub-section" });
    blockSec.createEl("h4", { text: getString("block-title") });
    addNumber(blockSec, getString("block-padding-y-label"), draft.blockPaddingY, 0, 2, 0.1, undefined, (v) => {
      draft = { ...draft, blockPaddingY: v };
      persist();
    });
    addNumber(blockSec, getString("block-padding-x-label"), draft.blockPaddingX, 0, 2, 0.1, undefined, (v) => {
      draft = { ...draft, blockPaddingX: v };
      persist();
    });
    addNumber(blockSec, getString("block-radius-label"), draft.blockRadius, 0, 16, 1, undefined, (v) => {
      draft = { ...draft, blockRadius: v };
      persist();
    });
    addNumber(blockSec, getString("block-border-width-label"), draft.blockBorderWidth, 0, 4, 1, undefined, (v) => {
      draft = { ...draft, blockBorderWidth: v };
      persist();
    });
    addSelect(blockSec, getString("block-border-style-label"), draft.blockBorderStyle, borderStyleOpts, undefined, (v) => {
      draft = { ...draft, blockBorderStyle: v };
      persist();
    });
    addNumber(blockSec, getString("block-indent-label"), draft.blockIndent, 0, 4, 0.2, undefined, (v) => {
      draft = { ...draft, blockIndent: v };
      persist();
    });
    addNumber(blockSec, getString("first-line-indent-label"), draft.firstLineIndent, 0, 4, 0.2, undefined, (v) => {
      draft = { ...draft, firstLineIndent: v };
      persist();
    });
    addSelect<TextAlign>(
      blockSec,
      getString("block-align-label"),
      draft.textAlign,
      [
        { v: "start", label: getString("block-align-start") },
        { v: "justify", label: getString("block-align-justify") },
        { v: "center", label: getString("block-align-center") },
      ],
      undefined,
      (v) => {
        draft = { ...draft, textAlign: v };
        persist();
      },
    );
    addNumber(blockSec, getString("block-max-width-label"), draft.maxWidthCh, 0, 100, 5, undefined, (v) => {
      draft = { ...draft, maxWidthCh: v };
      persist();
    });
    addNumber(blockSec, getString("block-opacity-label"), draft.opacity, 40, 100, 5, undefined, (v) => {
      draft = { ...draft, opacity: v };
      persist();
    });
    addNumber(blockSec, getString("source-dim-label"), draft.sourceDim, 40, 100, 5, undefined, (v) => {
      draft = { ...draft, sourceDim: v };
      persist();
    });
    addNumber(blockSec, getString("source-gap-label"), draft.sourceGap, 0, 2, 0.05, undefined, (v) => {
      draft = { ...draft, sourceGap: v };
      persist();
    });

    // 4.6 界面跟随、导出与动效
    const uiSec = advDetails.createDiv({ cls: "interlinear-sub-section" });
    uiSec.createEl("h4", { text: getString("interface-title") });
    addCheckbox(uiSec, getString("ui-follow-appearance-label"), undefined, draft.uiFollowAppearance, (v) => {
      draft = { ...draft, uiFollowAppearance: v };
      persist();
    });
    addNumber(uiSec, getString("popup-max-width-label"), draft.popupMaxWidth, 280, 720, 20, undefined, (v) => {
      draft = { ...draft, popupMaxWidth: v };
      persist();
    });
    addSelect(
      uiSec,
      getString("export-mode-label"),
      draft.exportMode,
      [
        { v: "reader", label: getString("export-mode-reader") },
        { v: "print", label: getString("export-mode-print") },
      ],
      undefined,
      (v) => {
        draft = { ...draft, exportMode: v };
        persist();
      },
    );
    addCheckbox(uiSec, getString("state-animation-label"), undefined, draft.stateAnimation, (v) => {
      draft = { ...draft, stateAnimation: v };
      persist();
    });
    addCheckbox(uiSec, getString("reduce-motion-label"), undefined, draft.reduceMotion, (v) => {
      draft = { ...draft, reduceMotion: v };
      persist();
    });
  };

  rerender();
  refreshPreview();
}
