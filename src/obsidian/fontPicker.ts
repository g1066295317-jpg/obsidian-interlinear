// SPDX-License-Identifier: AGPL-3.0-or-later
// Interlinear for Obsidian — 本机已安装字体探测器与字体堆栈构建器

import {
  buildFontStack,
  FONT_STACK_MAX_FALLBACKS,
  parseFontStack,
  type FontGeneric,
  type FontStack,
} from "../appearance";
import {
  buildFontSections,
  detectAvailableFonts,
  filterFontCandidates,
  FONT_CANDIDATES,
  type FontGroup,
} from "../fontCatalog";
import {
  clearCachedFontDetection,
  getCachedFontDetection,
  getFontFavorites,
  setCachedFontDetection,
  setFontFavorites,
} from "../settings";
import { getString } from "../utils/locale";

function createCanvasMeasurer(): (family: string, text: string) => number {
  const canvas = document.createElement("canvas");
  const ctx = canvas.getContext("2d");
  return (family: string, text: string): number => {
    if (!ctx) return 0;
    ctx.font = `48px ${family}`;
    return ctx.measureText(text).width;
  };
}

const GROUP_LABEL_KEY: Record<FontGroup, string> = {
  sans: "font-group-sans",
  serif: "font-group-serif",
  mono: "font-group-mono",
  zh: "font-group-zh",
  "ja-ko": "font-group-ja-ko",
  other: "font-group-other",
};

export interface FontPickerOptions {
  container: HTMLElement;
  fontStack: FontStack;
  onChange: (stack: FontStack, cssFamily: string) => void;
}

export function renderFontStackPicker(opts: FontPickerOptions): void {
  const root = opts.container.createDiv({ cls: "interlinear-font-picker" });
  let stack: FontStack = {
    primary: opts.fontStack.primary,
    fallbacks: [...opts.fontStack.fallbacks],
    generic: opts.fontStack.generic,
  };
  let detectedSet: Set<string> | null = null;
  let showAll = false;
  let query = "";

  const notify = () => {
    const css = buildFontStack(stack);
    opts.onChange({ primary: stack.primary, fallbacks: [...stack.fallbacks], generic: stack.generic }, css);
    renderChips();
    advancedInput.value = css;
  };

  // 1. 当前堆栈 Chips + 通用族兜底
  const stackHeader = root.createDiv({ cls: "interlinear-font-stack-bar" });
  const chipsEl = stackHeader.createDiv({ cls: "interlinear-font-chips" });

  const genericWrap = stackHeader.createDiv({ cls: "interlinear-font-generic-wrap" });
  genericWrap.createSpan({ text: getString("font-generic-label") });
  const genericSelect = genericWrap.createEl("select");
  const generics: Array<{ v: FontGeneric; label: string }> = [
    { v: "", label: getString("font-generic-none") },
    { v: "sans-serif", label: getString("font-generic-sans") },
    { v: "serif", label: getString("font-generic-serif") },
    { v: "monospace", label: getString("font-generic-mono") },
  ];
  for (const g of generics) {
    const o = genericSelect.createEl("option", { value: g.v, text: g.label });
    if (g.v === stack.generic) o.selected = true;
  }
  genericSelect.addEventListener("change", () => {
    stack.generic = genericSelect.value as FontGeneric;
    notify();
  });

  const renderChips = () => {
    chipsEl.empty();
    if (!stack.primary && !stack.fallbacks.length) {
      chipsEl.createSpan({
        cls: "interlinear-font-empty-hint",
        text: stack.generic
          ? getString("font-stack-generic-only", { args: { generic: stack.generic } })
          : getString("font-stack-inherit"),
      });
      return;
    }

    if (stack.primary) {
      const chip = chipsEl.createSpan({ cls: "interlinear-font-chip is-primary" });
      chip.createSpan({ text: getString("font-chip-primary", { args: { font: stack.primary } }) });
      const rm = chip.createEl("button", { type: "button", text: "×" });
      rm.title = getString("font-primary-remove", { args: { font: stack.primary } });
      rm.addEventListener("click", () => {
        stack.primary = stack.fallbacks.shift() || "";
        notify();
      });
    }

    stack.fallbacks.forEach((fb, idx) => {
      const chip = chipsEl.createSpan({ cls: "interlinear-font-chip" });
      chip.createSpan({ text: fb });
      if (idx > 0) {
        const up = chip.createEl("button", { type: "button", text: "↑" });
        up.addEventListener("click", () => {
          [stack.fallbacks[idx - 1], stack.fallbacks[idx]] = [stack.fallbacks[idx], stack.fallbacks[idx - 1]];
          notify();
        });
      }
      if (idx < stack.fallbacks.length - 1) {
        const down = chip.createEl("button", { type: "button", text: "↓" });
        down.addEventListener("click", () => {
          [stack.fallbacks[idx + 1], stack.fallbacks[idx]] = [stack.fallbacks[idx], stack.fallbacks[idx + 1]];
          notify();
        });
      }
      const rm = chip.createEl("button", { type: "button", text: "×" });
      rm.addEventListener("click", () => {
        stack.fallbacks.splice(idx, 1);
        notify();
      });
    });
  };

  // 2. 搜索、显示全部、重新扫描控制条
  const toolbar = root.createDiv({ cls: "interlinear-font-toolbar" });
  const searchInput = toolbar.createEl("input", {
    type: "search",
    placeholder: getString("font-search-placeholder"),
  });
  const showAllLabel = toolbar.createEl("label", { cls: "interlinear-inline-check" });
  const showAllCheck = showAllLabel.createEl("input", { type: "checkbox" });
  showAllLabel.createSpan({ text: getString("font-show-all-label") });

  const rescanBtn = toolbar.createEl("button", {
    type: "button",
    text: getString("font-rescan"),
    cls: "interlinear-mini-btn",
  });
  const statusEl = root.createDiv({ cls: "interlinear-font-status" });
  const listEl = root.createDiv({ cls: "interlinear-font-list" });

  const renderList = () => {
    listEl.empty();
    const favList = getFontFavorites();
    const favorites = new Set(favList);
    const candidates = filterFontCandidates({
      query,
      detected: detectedSet,
      showAll,
      favorites: favList,
    });

    if (!candidates.length) {
      listEl.createDiv({ cls: "interlinear-font-empty-hint", text: getString("font-no-results") });
      return;
    }

    const addItem = (name: string, parent: HTMLElement) => {
      const row = parent.createDiv({ cls: "interlinear-font-row" });
      if (stack.primary === name) row.addClass("is-selected");

      const nameBtn = row.createEl("button", {
        type: "button",
        cls: "interlinear-font-name-btn",
        text: name,
      });
      nameBtn.style.fontFamily = `"${name}", sans-serif`;
      nameBtn.addEventListener("click", () => {
        stack.primary = name;
        stack.fallbacks = stack.fallbacks.filter((f) => f !== name);
        notify();
        renderList();
      });

      const actions = row.createDiv({ cls: "interlinear-font-row-actions" });
      const favBtn = actions.createEl("button", {
        type: "button",
        cls: "interlinear-mini-btn",
        text: favorites.has(name) ? "★" : "☆",
      });
      favBtn.title = favorites.has(name)
        ? getString("font-favorite-remove", { args: { font: name } })
        : getString("font-favorite-add", { args: { font: name } });
      favBtn.addEventListener("click", () => {
        const next = new Set(getFontFavorites());
        if (next.has(name)) next.delete(name);
        else next.add(name);
        setFontFavorites(Array.from(next));
        renderList();
      });

      const addFbBtn = actions.createEl("button", {
        type: "button",
        cls: "interlinear-mini-btn",
        text: "+",
      });
      addFbBtn.title = getString("font-fallback-add", { args: { font: name } });
      addFbBtn.disabled =
        stack.primary === name ||
        stack.fallbacks.includes(name) ||
        stack.fallbacks.length >= FONT_STACK_MAX_FALLBACKS;
      addFbBtn.addEventListener("click", () => {
        if (!stack.primary) {
          stack.primary = name;
        } else if (
          stack.primary !== name &&
          !stack.fallbacks.includes(name) &&
          stack.fallbacks.length < FONT_STACK_MAX_FALLBACKS
        ) {
          stack.fallbacks.push(name);
        }
        notify();
        renderList();
      });
    };

    const sections = buildFontSections(candidates, favList);
    for (const section of sections) {
      const label =
        section.group === "favorites"
          ? getString("font-group-favorites")
          : getString(GROUP_LABEL_KEY[section.group]);
      listEl.createDiv({ cls: "interlinear-font-group-title", text: label });
      for (const entry of section.fonts) addItem(entry.family, listEl);
    }
  };

  // 3. 高级 CSS font-family 输入框
  const advRow = root.createDiv({ cls: "interlinear-font-advanced" });
  advRow.createEl("label", { text: getString("appearance-font-advanced-label") });
  const advancedInput = advRow.createEl("input", {
    type: "text",
    value: buildFontStack(stack),
    attr: { placeholder: 'e.g. "Noto Serif SC", Georgia, serif' },
  });
  advancedInput.addEventListener("change", () => {
    stack = parseFontStack(advancedInput.value);
    genericSelect.value = stack.generic;
    notify();
    renderList();
  });

  const runDetection = (forceRescan = false) => {
    if (!forceRescan) {
      const cached = getCachedFontDetection();
      if (cached && cached.length) {
        detectedSet = new Set(cached);
        statusEl.textContent = getString("font-detection-cached", {
          args: { found: String(cached.length) },
        });
        renderList();
        return;
      }
    } else {
      clearCachedFontDetection();
    }

    try {
      const measurer = createCanvasMeasurer();
      const found = detectAvailableFonts(FONT_CANDIDATES, measurer);
      if (found.length) {
        detectedSet = new Set(found);
        setCachedFontDetection(found);
        statusEl.textContent = getString("font-detection-done", {
          args: { found: String(found.length) },
        });
      } else {
        detectedSet = null;
        statusEl.textContent = getString("font-detection-empty");
      }
    } catch {
      detectedSet = null;
      statusEl.textContent = getString("font-detection-failed");
    }
    renderList();
  };

  searchInput.addEventListener("input", () => {
    query = searchInput.value.trim();
    renderList();
  });
  showAllCheck.addEventListener("change", () => {
    showAll = showAllCheck.checked;
    renderList();
  });
  rescanBtn.addEventListener("click", () => runDetection(true));

  renderChips();
  runDetection(false);
}
