// SPDX-License-Identifier: AGPL-3.0-or-later
// Interlinear for Obsidian — CodeMirror 6 实时预览（Live Preview）行间译文扩展

import {
  RangeSetBuilder,
  StateEffect,
  StateField,
  type Extension,
} from "@codemirror/state";
import {
  Decoration,
  EditorView,
  WidgetType,
  type DecorationSet,
} from "@codemirror/view";
import { Menu, Notice } from "obsidian";
import type { DisplayMode } from "../displayMode";
import { TRANSLATION_CLASS } from "../readerHighlight";
import { renderTranslationFragment } from "../translationFormat";
import { getString } from "../utils/locale";

export type LivePreviewBlockState = "loading" | "done" | "error" | "paused";

export interface LivePreviewTranslationEntry {
  refPath: string;
  /** 放置译文块的行尾文档偏移 */
  pos: number;
  sourceText: string;
  text: string;
  state: LivePreviewBlockState;
}

export interface LivePreviewWidgetCallbacks {
  onRetry(view: EditorView, refPath: string): void;
  onRetranslate(view: EditorView, refPath: string): void;
  onToggleRemove(view: EditorView, refPath: string): void;
}

export type LivePreviewCommand =
  | { type: "upsert"; entry: LivePreviewTranslationEntry }
  | { type: "remove"; refPath: string }
  | { type: "clear" }
  | { type: "visibility"; hidden: boolean }
  | { type: "display-mode"; mode: DisplayMode }
  | { type: "set-all"; entries: LivePreviewTranslationEntry[]; hidden: boolean; mode: DisplayMode };

export const livePreviewEffect = StateEffect.define<LivePreviewCommand>();

let globalCallbacks: LivePreviewWidgetCallbacks | null = null;

export function setLivePreviewWidgetCallbacks(
  callbacks: LivePreviewWidgetCallbacks | null,
): void {
  globalCallbacks = callbacks;
}

async function copyText(text: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
    new Notice(getString("block-menu-copied"), 2000);
  } catch {
    new Notice(getString("block-menu-copy-failed"), 2500);
  }
}

class InterlinearCmWidget extends WidgetType {
  readonly entry: LivePreviewTranslationEntry;

  constructor(entry: LivePreviewTranslationEntry) {
    super();
    this.entry = entry;
  }

  eq(other: InterlinearCmWidget): boolean {
    return (
      this.entry.refPath === other.entry.refPath &&
      this.entry.text === other.entry.text &&
      this.entry.state === other.entry.state
    );
  }

  toDOM(view: EditorView): HTMLElement {
    const doc = view.dom.ownerDocument;
    const block = doc.createElement("div");
    block.className = `${TRANSLATION_CLASS} interlinear-cm-widget is-${this.entry.state}`;
    block.dataset.sourceRefPath = this.entry.refPath;
    block.dataset.state = this.entry.state;
    block.setAttribute("contenteditable", "false");

    if (this.entry.state === "done") {
      block.dataset.translationText = this.entry.text;
      block.append(renderTranslationFragment(doc, this.entry.text));
    } else if (this.entry.state === "error" || this.entry.state === "paused") {
      block.setAttribute("role", "button");
      block.setAttribute("tabindex", "0");
      block.title = getString("paragraph-retry-title");
      block.textContent = this.entry.text;
    } else {
      block.textContent = this.entry.text;
    }

    // 点击处理：Alt+Click 收起；失败/暂停态点击重试（排除划词复制报错文字）
    block.addEventListener("mousedown", (e) => {
      // 阻止 CM6 把在译文块内的拖选当成编辑器光标移动，保证可以直接划词复制译文
      if (e.button === 0) {
        e.stopPropagation();
      }
    });

    block.addEventListener("click", (e) => {
      if (e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey) {
        e.preventDefault();
        e.stopPropagation();
        globalCallbacks?.onToggleRemove(view, this.entry.refPath);
        return;
      }
      if (this.entry.state === "error" || this.entry.state === "paused") {
        const sel = doc.getSelection();
        if (sel && !sel.isCollapsed) return;
        e.preventDefault();
        e.stopPropagation();
        globalCallbacks?.onRetry(view, this.entry.refPath);
      }
    });

    block.addEventListener("keydown", (e) => {
      if (
        (e.key === "Enter" || e.key === " ") &&
        (this.entry.state === "error" || this.entry.state === "paused")
      ) {
        e.preventDefault();
        globalCallbacks?.onRetry(view, this.entry.refPath);
      }
    });

    const openMenu = (e: MouseEvent) => {
      e.preventDefault();
      e.stopPropagation();
      const menu = new Menu();
      menu.addItem((item) =>
        item
          .setTitle(getString("block-menu-retranslate"))
          .setIcon("refresh-cw")
          .onClick(() => globalCallbacks?.onRetranslate(view, this.entry.refPath)),
      );
      if (this.entry.state === "done" && this.entry.text) {
        menu.addItem((item) =>
          item
            .setTitle(getString("block-menu-copy-translation"))
            .setIcon("copy")
            .onClick(() => void copyText(this.entry.text)),
        );
      }
      if (this.entry.sourceText) {
        menu.addItem((item) =>
          item
            .setTitle(getString("block-menu-copy-source"))
            .setIcon("file-text")
            .onClick(() => void copyText(this.entry.sourceText)),
        );
      }
      menu.showAtMouseEvent(e);
    };

    block.addEventListener("contextmenu", openMenu);
    block.addEventListener("dblclick", openMenu);

    return block;
  }

  ignoreEvent(event: Event): boolean {
    // 译文块内的鼠标与键盘事件由译文块自行处理，不干扰编辑器光标
    return (
      event.type === "click" ||
      event.type === "dblclick" ||
      event.type === "contextmenu" ||
      event.type === "mousedown"
    );
  }
}

interface LivePreviewInternalState {
  entries: Map<string, LivePreviewTranslationEntry>;
  hidden: boolean;
  displayMode: DisplayMode;
  decorations: DecorationSet;
}

function buildDecorations(
  docLength: number,
  entries: Map<string, LivePreviewTranslationEntry>,
  hidden: boolean,
  displayMode: DisplayMode,
): DecorationSet {
  if (hidden || displayMode === "source-only" || entries.size === 0) {
    return Decoration.none;
  }

  // CM6 RangeSetBuilder 要求按文档偏移升序添加
  const sorted = Array.from(entries.values())
    .map((entry) => ({
      ...entry,
      pos: Math.max(0, Math.min(docLength, entry.pos)),
    }))
    .sort((a, b) => a.pos - b.pos);

  const builder = new RangeSetBuilder<Decoration>();
  for (const entry of sorted) {
    builder.add(
      entry.pos,
      entry.pos,
      Decoration.widget({
        widget: new InterlinearCmWidget(entry),
        block: true,
        side: 1,
      }),
    );
  }
  return builder.finish();
}

export const livePreviewField = StateField.define<LivePreviewInternalState>({
  create(): LivePreviewInternalState {
    return {
      entries: new Map(),
      hidden: false,
      displayMode: "top-bottom",
      decorations: Decoration.none,
    };
  },

  update(value, tr): LivePreviewInternalState {
    let entries = value.entries;
    let hidden = value.hidden;
    let displayMode = value.displayMode;
    let dirty = false;

    // 文档发生编辑时自动映射所有已挂载译文块的偏移位置
    if (tr.docChanged && entries.size > 0) {
      const mapped = new Map<string, LivePreviewTranslationEntry>();
      for (const [ref, entry] of entries.entries()) {
        const nextPos = tr.changes.mapPos(entry.pos, 1);
        mapped.set(ref, { ...entry, pos: nextPos });
      }
      entries = mapped;
      dirty = true;
    }

    for (const effect of tr.effects) {
      if (!effect.is(livePreviewEffect)) continue;
      const cmd = effect.value;
      dirty = true;
      if (cmd.type === "upsert") {
        if (entries === value.entries) entries = new Map(entries);
        entries.set(cmd.entry.refPath, cmd.entry);
      } else if (cmd.type === "remove") {
        if (entries === value.entries) entries = new Map(entries);
        entries.delete(cmd.refPath);
      } else if (cmd.type === "clear") {
        entries = new Map();
      } else if (cmd.type === "visibility") {
        hidden = cmd.hidden;
      } else if (cmd.type === "display-mode") {
        displayMode = cmd.mode;
      } else if (cmd.type === "set-all") {
        entries = new Map();
        for (const e of cmd.entries) entries.set(e.refPath, e);
        hidden = cmd.hidden;
        displayMode = cmd.mode;
      }
    }

    if (!dirty) return value;

    return {
      entries,
      hidden,
      displayMode,
      decorations: buildDecorations(tr.state.doc.length, entries, hidden, displayMode),
    };
  },

  provide: (field) => EditorView.decorations.from(field, (s) => s.decorations),
});

export function createLivePreviewExtension(): Extension {
  return [livePreviewField];
}

/** 辅助方法：从 EditorView 读取当前渲染的译文条目（用于镜像分屏和双语导出） */
export function getLivePreviewEntries(
  view: EditorView,
): LivePreviewTranslationEntry[] {
  try {
    const state = view.state.field(livePreviewField, false);
    if (!state) return [];
    return Array.from(state.entries.values()).sort((a, b) => a.pos - b.pos);
  } catch {
    return [];
  }
}

export function dispatchLivePreview(
  view: EditorView,
  cmd: LivePreviewCommand,
): void {
  try {
    view.dispatch({ effects: livePreviewEffect.of(cmd) });
  } catch {
    // 编辑器已销毁时安全忽略
  }
}
