// SPDX-License-Identifier: AGPL-3.0-or-later
// Interlinear for Obsidian — HSV 颜色选择器弹窗与三模式（跟随主题/统一/浅深双色）颜色控件

import { App, Modal, Notice } from "obsidian";
import {
  hslToRgba,
  normalizeColorToken,
  normalizeThemeColor,
  parseColorToRgba,
  rgbaToHex,
  rgbaToHsl,
  type ThemeColor,
} from "../appearance";
import {
  addSavedColor,
  getRecentColors,
  getSavedColors,
  pushRecentColor,
  removeSavedColor,
} from "../settings";
import { getString } from "../utils/locale";

const QUICK_PALETTE = [
  "#1e293b", "#0f172a", "#475569", "#64748b", "#94a3b8", "#e2e8f0", "#ffffff",
  "#2563eb", "#0284c7", "#0d9488", "#16a34a", "#ca8a04", "#ea580c", "#dc2626",
  "#9333ea", "#db2777", "#fef9c3", "#f0fdf4", "#eff6ff", "#faf5ff", "#1e1e1e",
];

function rgbToHsv(r: number, g: number, b: number): { h: number; s: number; v: number } {
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const d = max - min;
  let h = 0;
  if (d !== 0) {
    if (max === rn) h = ((gn - bn) / d) % 6;
    else if (max === gn) h = (bn - rn) / d + 2;
    else h = (rn - gn) / d + 4;
    h = Math.round(h * 60);
    if (h < 0) h += 360;
  }
  const s = max === 0 ? 0 : d / max;
  return { h, s, v: max };
}

function hsvToRgb(h: number, s: number, v: number): { r: number; g: number; b: number } {
  const c = v * s;
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
  const m = v - c;
  let rn = 0;
  let gn = 0;
  let bn = 0;
  if (h < 60) [rn, gn, bn] = [c, x, 0];
  else if (h < 120) [rn, gn, bn] = [x, c, 0];
  else if (h < 180) [rn, gn, bn] = [0, c, x];
  else if (h < 240) [rn, gn, bn] = [0, x, c];
  else if (h < 300) [rn, gn, bn] = [x, 0, c];
  else [rn, gn, bn] = [c, 0, x];
  return {
    r: Math.round((rn + m) * 255),
    g: Math.round((gn + m) * 255),
    b: Math.round((bn + m) * 255),
  };
}

class HSVColorPickerModal extends Modal {
  private currentToken: string;
  private onApply: (color: string) => void;
  private h = 215;
  private s = 0.7;
  private v = 0.7;
  private a = 1;

  constructor(app: App, initialColor: string, onApply: (color: string) => void) {
    super(app);
    const parsed = parseColorToRgba(initialColor || "#3b82f6") || { r: 59, g: 130, b: 246, a: 1 };
    const hsv = rgbToHsv(parsed.r, parsed.g, parsed.b);
    this.h = hsv.h;
    this.s = hsv.s;
    this.v = hsv.v;
    this.a = parsed.a;
    this.currentToken = rgbaToHex(parsed);
    this.onApply = onApply;
  }

  onOpen(): void {
    const { contentEl } = this;
    contentEl.empty();
    contentEl.addClass("interlinear-color-modal");
    contentEl.createEl("h3", { text: getString("appearance-color-picker-title") });

    // SV 面板
    const svWrap = contentEl.createDiv({ cls: "interlinear-sv-panel" });
    const svThumb = svWrap.createDiv({ cls: "interlinear-sv-thumb" });

    // 色相与不透明度滑块
    const sliders = contentEl.createDiv({ cls: "interlinear-color-sliders" });
    const hueRow = sliders.createDiv({ cls: "interlinear-slider-row" });
    hueRow.createSpan({ text: getString("appearance-color-picker-hue") });
    const hueInput = hueRow.createEl("input", {
      type: "range",
      attr: { min: "0", max: "360", value: String(Math.round(this.h)) },
    });

    const alphaRow = sliders.createDiv({ cls: "interlinear-slider-row" });
    alphaRow.createSpan({ text: getString("appearance-color-picker-alpha") });
    const alphaInput = alphaRow.createEl("input", {
      type: "range",
      attr: { min: "0", max: "100", value: String(Math.round(this.a * 100)) },
    });

    // 预览与 HEX / 系统取色器
    const previewRow = contentEl.createDiv({ cls: "interlinear-color-preview-row" });
    const swatch = previewRow.createDiv({ cls: "interlinear-color-swatch-lg" });
    const hexInput = previewRow.createEl("input", {
      type: "text",
      cls: "interlinear-hex-input",
      attr: { placeholder: "#RRGGBB" },
    });
    const nativeInput = previewRow.createEl("input", {
      type: "color",
      attr: { title: getString("appearance-color-picker-native") },
    });
    const copyBtn = previewRow.createEl("button", {
      type: "button",
      text: getString("appearance-color-picker-copy"),
    });
    const pasteBtn = previewRow.createEl("button", {
      type: "button",
      text: getString("appearance-color-picker-paste"),
    });

    // RGB & HSL 数值框
    const channels = contentEl.createDiv({ cls: "interlinear-color-channels" });
    const makeNum = (label: string, max: number) => {
      const wrap = channels.createDiv({ cls: "interlinear-channel-field" });
      wrap.createEl("label", { text: label });
      return wrap.createEl("input", { type: "number", attr: { min: "0", max: String(max) } });
    };
    const rIn = makeNum("R", 255);
    const gIn = makeNum("G", 255);
    const bIn = makeNum("B", 255);
    const hIn = makeNum("H", 360);
    const sIn = makeNum("S", 100);
    const lIn = makeNum("L", 100);

    const syncUI = (): void => {
      const rgb = hsvToRgb(this.h, this.s, this.v);
      this.currentToken = rgbaToHex({ r: rgb.r, g: rgb.g, b: rgb.b, a: this.a });
      svWrap.style.backgroundColor = `hsl(${this.h}, 100%, 50%)`;
      svThumb.style.left = `${this.s * 100}%`;
      svThumb.style.top = `${(1 - this.v) * 100}%`;
      swatch.style.backgroundColor = this.currentToken;
      hexInput.value = this.currentToken;
      nativeInput.value = rgbaToHex({ r: rgb.r, g: rgb.g, b: rgb.b, a: 1 });
      hueInput.value = String(Math.round(this.h));
      alphaInput.value = String(Math.round(this.a * 100));

      rIn.value = String(rgb.r);
      gIn.value = String(rgb.g);
      bIn.value = String(rgb.b);
      const hsl = rgbaToHsl({ r: rgb.r, g: rgb.g, b: rgb.b, a: 1 });
      hIn.value = String(Math.round(hsl.h));
      sIn.value = String(Math.round(hsl.s));
      lIn.value = String(Math.round(hsl.l));
    };

    const applyToken = (raw: string): boolean => {
      const parsed = parseColorToRgba(raw);
      if (!parsed) return false;
      const hsv = rgbToHsv(parsed.r, parsed.g, parsed.b);
      this.h = hsv.h;
      this.s = hsv.s;
      this.v = hsv.v;
      this.a = parsed.a;
      syncUI();
      return true;
    };

    // SV 拖拽交互
    const updateSvFromPointer = (ev: PointerEvent): void => {
      const rect = svWrap.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;
      this.s = Math.max(0, Math.min(1, (ev.clientX - rect.left) / rect.width));
      this.v = Math.max(0, Math.min(1, 1 - (ev.clientY - rect.top) / rect.height));
      syncUI();
    };
    svWrap.addEventListener("pointerdown", (ev: PointerEvent) => {
      svWrap.setPointerCapture(ev.pointerId);
      updateSvFromPointer(ev);
      const onMove = (e: PointerEvent) => updateSvFromPointer(e);
      const onUp = () => {
        svWrap.removeEventListener("pointermove", onMove);
        svWrap.removeEventListener("pointerup", onUp);
      };
      svWrap.addEventListener("pointermove", onMove);
      svWrap.addEventListener("pointerup", onUp);
    });

    hueInput.addEventListener("input", () => {
      this.h = Number(hueInput.value) || 0;
      syncUI();
    });
    alphaInput.addEventListener("input", () => {
      this.a = Math.max(0, Math.min(1, (Number(alphaInput.value) || 0) / 100));
      syncUI();
    });
    hexInput.addEventListener("change", () => {
      if (!applyToken(hexInput.value)) {
        new Notice(getString("appearance-color-picker-invalid"), 2500);
        syncUI();
      }
    });
    nativeInput.addEventListener("input", () => {
      const parsed = parseColorToRgba(nativeInput.value);
      if (parsed) {
        const hsv = rgbToHsv(parsed.r, parsed.g, parsed.b);
        this.h = hsv.h;
        this.s = hsv.s;
        this.v = hsv.v;
        syncUI();
      }
    });

    const onRgbChange = () => {
      const r = Math.max(0, Math.min(255, Number(rIn.value) || 0));
      const g = Math.max(0, Math.min(255, Number(gIn.value) || 0));
      const b = Math.max(0, Math.min(255, Number(bIn.value) || 0));
      const hsv = rgbToHsv(r, g, b);
      this.h = hsv.h;
      this.s = hsv.s;
      this.v = hsv.v;
      syncUI();
    };
    rIn.addEventListener("change", onRgbChange);
    gIn.addEventListener("change", onRgbChange);
    bIn.addEventListener("change", onRgbChange);

    const onHslChange = () => {
      const h = Math.max(0, Math.min(360, Number(hIn.value) || 0));
      const s = Math.max(0, Math.min(100, Number(sIn.value) || 0));
      const l = Math.max(0, Math.min(100, Number(lIn.value) || 0));
      const rgb = hslToRgba({ h, s, l, a: this.a });
      const hsv = rgbToHsv(rgb.r, rgb.g, rgb.b);
      this.h = hsv.h;
      this.s = hsv.s;
      this.v = hsv.v;
      syncUI();
    };
    hIn.addEventListener("change", onHslChange);
    sIn.addEventListener("change", onHslChange);
    lIn.addEventListener("change", onHslChange);

    copyBtn.addEventListener("click", async () => {
      try {
        await navigator.clipboard.writeText(this.currentToken);
        new Notice(getString("appearance-color-picker-copied"), 1800);
      } catch {
        new Notice(getString("appearance-color-picker-copy-failed"), 2500);
      }
    });
    pasteBtn.addEventListener("click", async () => {
      try {
        const text = (await navigator.clipboard.readText()).trim();
        if (applyToken(text)) {
          new Notice(getString("appearance-color-picker-pasted"), 1800);
        } else {
          new Notice(getString("appearance-color-picker-invalid"), 2500);
        }
      } catch {
        new Notice(getString("appearance-color-picker-invalid"), 2500);
      }
    });

    // 色板 + 最近使用 + 我的颜色
    const renderSwatchRow = (
      title: string,
      colors: readonly string[],
      container: HTMLElement,
      removable = false,
    ) => {
      container.empty();
      container.createDiv({ cls: "interlinear-swatch-title", text: title });
      const grid = container.createDiv({ cls: "interlinear-swatch-grid" });
      for (const col of colors) {
        const chip = grid.createEl("button", {
          type: "button",
          cls: "interlinear-swatch-chip",
          attr: { title: col },
        });
        chip.style.backgroundColor = col;
        chip.addEventListener("click", () => applyToken(col));
        if (removable) {
          chip.addEventListener("contextmenu", (e) => {
            e.preventDefault();
            removeSavedColor(col);
            renderSaved();
          });
        }
      }
    };

    const paletteBox = contentEl.createDiv({ cls: "interlinear-swatch-section" });
    renderSwatchRow(getString("appearance-color-picker-palette"), QUICK_PALETTE, paletteBox);

    const recentColors = getRecentColors();
    if (recentColors.length) {
      const recentBox = contentEl.createDiv({ cls: "interlinear-swatch-section" });
      renderSwatchRow(getString("appearance-color-picker-recent"), recentColors, recentBox);
    }

    const savedBox = contentEl.createDiv({ cls: "interlinear-swatch-section" });
    const renderSaved = () => {
      renderSwatchRow(getString("appearance-color-picker-saved"), getSavedColors(), savedBox, true);
    };
    renderSaved();

    const footer = contentEl.createDiv({ cls: "interlinear-color-footer" });
    const saveColorBtn = footer.createEl("button", {
      type: "button",
      text: getString("appearance-color-picker-save"),
    });
    saveColorBtn.addEventListener("click", () => {
      addSavedColor(this.currentToken);
      renderSaved();
      new Notice(getString("appearance-color-picker-saved-status"), 1800);
    });

    const cancelBtn = footer.createEl("button", {
      type: "button",
      text: getString("appearance-color-picker-close"),
    });
    cancelBtn.addEventListener("click", () => this.close());

    const okBtn = footer.createEl("button", {
      type: "button",
      text: getString("appearance-apply-preset"),
      cls: "mod-cta",
    });
    okBtn.addEventListener("click", () => {
      pushRecentColor(this.currentToken);
      this.onApply(this.currentToken);
      this.close();
    });

    syncUI();
  }
}

export interface ThemeColorFieldOptions {
  app: App;
  container: HTMLElement;
  label: string;
  help?: string;
  value: ThemeColor;
  defaultValue: ThemeColor;
  onChange: (next: ThemeColor) => void;
}

/** 渲染支持 跟随主题 / 统一颜色 / 浅深分别设置 的语义颜色编辑器 */
export function renderThemeColorField(opts: ThemeColorFieldOptions): void {
  const row = opts.container.createDiv({ cls: "interlinear-color-role-row" });
  const header = row.createDiv({ cls: "interlinear-color-role-header" });
  header.createSpan({ cls: "interlinear-color-role-label", text: opts.label });
  if (opts.help) {
    row.createDiv({ cls: "interlinear-field-help", text: opts.help });
  }

  let current: ThemeColor = normalizeThemeColor(opts.value);

  const controls = row.createDiv({ cls: "interlinear-color-role-controls" });
  const modeSelect = controls.createEl("select");
  const modes: Array<{ v: ThemeColor["mode"]; label: string }> = [
    { v: "theme", label: getString("appearance-color-mode-theme") },
    { v: "single", label: getString("appearance-color-mode-single") },
    { v: "split", label: getString("appearance-color-mode-split") },
  ];
  for (const m of modes) {
    const o = modeSelect.createEl("option", { value: m.v, text: m.label });
    if (m.v === current.mode) o.selected = true;
  }

  const pickersWrap = controls.createDiv({ cls: "interlinear-color-pickers-inline" });

  const makePickerTrigger = (
    caption: string,
    getVal: () => string,
    setVal: (col: string) => void,
  ) => {
    const group = pickersWrap.createDiv({ cls: "interlinear-color-trigger-group" });
    if (caption) group.createSpan({ text: caption, cls: "interlinear-color-sub-label" });
    const btn = group.createEl("button", {
      type: "button",
      cls: "interlinear-color-trigger",
    });
    const dot = btn.createSpan({ cls: "interlinear-color-dot" });
    const code = btn.createSpan({ cls: "interlinear-color-code" });
    const refresh = () => {
      const val = getVal();
      dot.style.backgroundColor = val || "transparent";
      code.textContent = val || getString("appearance-color-preview-inherit");
    };
    refresh();
    btn.addEventListener("click", () => {
      new HSVColorPickerModal(opts.app, getVal() || "#3b82f6", (picked) => {
        const normalized = normalizeColorToken(picked);
        if (normalized) {
          setVal(normalized);
          refresh();
          opts.onChange({ ...current });
        }
      }).open();
    });
  };

  const renderPickers = () => {
    pickersWrap.empty();
    if (current.mode === "single") {
      makePickerTrigger(
        "",
        () => current.light || current.dark || "#3b82f6",
        (col) => {
          current = { mode: "single", light: col, dark: col };
        },
      );
    } else if (current.mode === "split") {
      makePickerTrigger(
        getString("appearance-theme-light"),
        () => current.light || "#1e293b",
        (col) => {
          current = { ...current, mode: "split", light: col };
        },
      );
      makePickerTrigger(
        getString("appearance-color-dark-label"),
        () => current.dark || "#e2e8f0",
        (col) => {
          current = { ...current, mode: "split", dark: col };
        },
      );
    }
  };

  modeSelect.addEventListener("change", () => {
    const nextMode = modeSelect.value as ThemeColor["mode"];
    if (nextMode === "theme") {
      current = { mode: "theme", light: "", dark: "" };
    } else if (nextMode === "single") {
      const col = current.light || current.dark || "#3b82f6";
      current = { mode: "single", light: col, dark: col };
    } else {
      current = {
        mode: "split",
        light: current.light || "#1e293b",
        dark: current.dark || "#e2e8f0",
      };
    }
    renderPickers();
    opts.onChange({ ...current });
  });

  const resetBtn = controls.createEl("button", {
    type: "button",
    text: getString("appearance-color-reset"),
    cls: "interlinear-mini-btn",
  });
  resetBtn.addEventListener("click", () => {
    current = normalizeThemeColor(opts.defaultValue);
    modeSelect.value = current.mode;
    renderPickers();
    opts.onChange({ ...current });
  });

  renderPickers();
}
