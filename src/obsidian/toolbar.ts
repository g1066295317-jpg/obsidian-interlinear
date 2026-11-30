// SPDX-License-Identifier: AGPL-3.0-or-later
// Interlinear for Obsidian — 视图标题栏工具按钮组（开关+右键菜单、进度、显示模式、左右分屏、刷新、导出）

import { Menu, setIcon } from "obsidian";
import type { DisplayMode } from "../displayMode";
import { getString } from "../utils/locale";
import type { SessionSnapshot } from "./documentSession";

export interface ToolbarCallbacks {
  onToggle(): void;
  onParagraphMode(): void;
  onRetranslate(): void;
  onCancel(): void;
  onCycleDisplay(): void;
  onToggleSplit(): void;
  onExport(): void;
  onOpenSettings(): void;
  onExitPdfMode?: () => void;
}

export interface ViewToolbarHandle {
  update(snapshot: SessionSnapshot): void;
  dispose(): void;
}

function modeLabel(mode: DisplayMode): string {
  switch (mode) {
    case "top-bottom":
      return getString("display-mode-top-bottom");
    case "side-by-side":
      return getString("display-mode-side-by-side");
    case "target-only":
      return getString("display-mode-target-only");
    case "source-only":
      return getString("display-mode-source-only");
  }
}

export function mountViewToolbar(
  viewContainerEl: HTMLElement,
  callbacks: ToolbarCallbacks,
): ViewToolbarHandle | null {
  const actionsHost = viewContainerEl.querySelector(".view-actions") as HTMLElement | null;
  if (!actionsHost) return null;

  // 避免重复挂载
  const existing = actionsHost.querySelector(".interlinear-toolbar-group");
  if (existing) existing.remove();

  const doc = viewContainerEl.ownerDocument;
  const group = doc.createElement("div");
  group.className = "interlinear-toolbar-group";

  const openContextMenu = (event: MouseEvent): void => {
    event.preventDefault();
    event.stopPropagation();
    const menu = new Menu();
    menu.addItem((item) =>
      item.setTitle(getString("toolbar-menu-toggle")).setIcon("languages").onClick(callbacks.onToggle),
    );
    menu.addItem((item) =>
      item
        .setTitle(getString("toolbar-menu-paragraph-mode"))
        .setIcon("mouse-pointer-click")
        .onClick(callbacks.onParagraphMode),
    );
    menu.addSeparator();
    menu.addItem((item) =>
      item
        .setTitle(getString("toolbar-menu-refresh"))
        .setIcon("refresh-cw")
        .onClick(callbacks.onRetranslate),
    );
    menu.addItem((item) =>
      item.setTitle(getString("toolbar-menu-cancel")).setIcon("square").onClick(callbacks.onCancel),
    );
    menu.addSeparator();
    menu.addItem((item) =>
      item.setTitle(getString("toolbar-menu-export")).setIcon("download").onClick(callbacks.onExport),
    );
    menu.addItem((item) =>
      item
        .setTitle(getString("toolbar-menu-settings"))
        .setIcon("settings")
        .onClick(callbacks.onOpenSettings),
    );
    menu.showAtMouseEvent(event);
  };

  const makeBtn = (icon: string, title: string, onClick: () => void, withContextMenu = false) => {
    const btn = doc.createElement("button");
    btn.type = "button";
    btn.className = "clickable-icon view-action interlinear-toolbar-btn";
    btn.setAttribute("aria-label", title);
    btn.title = title;
    setIcon(btn, icon);
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      onClick();
    });
    if (withContextMenu) {
      btn.addEventListener("contextmenu", openContextMenu);
    }
    return btn;
  };

  // 1. 进度徽标
  const progressEl = doc.createElement("span");
  progressEl.className = "interlinear-toolbar-progress";
  progressEl.style.display = "none";

  // 2. 主开关按钮
  const toggleBtn = makeBtn("languages", getString("toolbar-toggle-title"), callbacks.onToggle, true);
  // 3. 显示模式循环按钮
  const displayBtn = makeBtn(
    "layout-panel-left",
    getString("toolbar-display-title", { args: { mode: modeLabel("side-by-side") } }),
    callbacks.onCycleDisplay,
    true,
  );
  // 4. 左右分屏按钮
  const splitBtn = makeBtn("columns-2", getString("toolbar-split-title"), callbacks.onToggleSplit);
  // 5. 刷新按钮
  const refreshBtn = makeBtn("refresh-cw", getString("toolbar-refresh-title"), callbacks.onRetranslate);
  // 6. 导出按钮
  const exportBtn = makeBtn("download", getString("toolbar-export-title"), callbacks.onExport);

  group.append(progressEl, toggleBtn, displayBtn, splitBtn, refreshBtn, exportBtn);

  // 若在 PDF 阅读模式，提供一键切回原生 PDF 视图的按钮（位于最右侧，紧挨三个点）
  if (callbacks.onExitPdfMode) {
    const backBtn = makeBtn("file-text", "返回原生 PDF 视图", callbacks.onExitPdfMode);
    backBtn.classList.add("interlinear-toolbar-back-btn");
    group.append(backBtn);
  }

  // 插入到右上角「更多选项（三个点）」按钮紧邻左侧
  const moreOptionsBtn = actionsHost.querySelector(
    'button[aria-label="更多选项"], button[aria-label="More options"], .view-action:last-child',
  );
  if (moreOptionsBtn && moreOptionsBtn.parentElement === actionsHost) {
    actionsHost.insertBefore(group, moreOptionsBtn);
  } else {
    actionsHost.appendChild(group);
  }

  const update = (snapshot: SessionSnapshot): void => {
    if (snapshot.running && snapshot.total > 0) {
      progressEl.style.display = "inline-flex";
      progressEl.textContent = `${snapshot.done}/${snapshot.total}`;
    } else {
      progressEl.style.display = "none";
    }

    toggleBtn.classList.toggle(
      "is-active",
      snapshot.toggleState === "running" ||
        snapshot.toggleState === "shown" ||
        snapshot.toggleState === "shown-paused",
    );

    const toggleTitle =
      snapshot.toggleState === "running"
        ? getString("toolbar-toggle-running-title", {
            args: { done: String(snapshot.done), total: String(snapshot.total) },
          })
        : snapshot.toggleState === "shown" || snapshot.toggleState === "shown-paused"
          ? getString("toolbar-toggle-hide-title")
          : snapshot.toggleState === "hidden"
            ? getString("toolbar-toggle-show-title")
            : snapshot.toggleState === "hidden-paused"
              ? getString("toolbar-toggle-resume-title")
              : getString("toolbar-toggle-title");
    toggleBtn.title = toggleTitle;
    toggleBtn.setAttribute("aria-label", toggleTitle);

    const dTitle = getString("toolbar-display-title", {
      args: { mode: modeLabel(snapshot.displayMode) },
    });
    displayBtn.title = dTitle;
    displayBtn.setAttribute("aria-label", dTitle);

    splitBtn.classList.toggle("is-active", snapshot.splitActive);
    const sTitle = snapshot.splitActive
      ? getString("toolbar-split-active-title")
      : getString("toolbar-split-title");
    splitBtn.title = sTitle;
    splitBtn.setAttribute("aria-label", sTitle);
  };

  return {
    update,
    dispose() {
      group.remove();
    },
  };
}

/**
 * 在 Obsidian 原生 PDF 视图右上角（紧邻「三个点 / 更多选项」按钮旁）挂载一键进入 Interlinear 阅读模式按钮
 */
export function mountNativePdfEntryButton(
  viewContainerEl: HTMLElement,
  onEnter: () => void,
): (() => void) | null {
  const actionsHost = viewContainerEl.querySelector(".view-actions") as HTMLElement | null;
  if (!actionsHost) return null;

  const existing = actionsHost.querySelector(".interlinear-pdf-entry-btn");
  if (existing) existing.remove();

  const doc = viewContainerEl.ownerDocument;
  const btn = doc.createElement("button");
  btn.type = "button";
  btn.className = "clickable-icon view-action interlinear-pdf-entry-btn";
  const label = getString("obsidian-open-pdf-reader");
  btn.setAttribute("aria-label", label);
  btn.title = label;
  setIcon(btn, "languages");
  btn.addEventListener("click", (e) => {
    e.preventDefault();
    e.stopPropagation();
    onEnter();
  });

  // 紧邻「更多选项（三个点）」左侧插入
  const moreOptionsBtn = actionsHost.querySelector(
    'button[aria-label="更多选项"], button[aria-label="More options"], .view-action:last-child',
  );
  if (moreOptionsBtn && moreOptionsBtn.parentElement === actionsHost) {
    actionsHost.insertBefore(btn, moreOptionsBtn);
  } else {
    actionsHost.appendChild(btn);
  }

  return () => {
    btn.remove();
  };
}
