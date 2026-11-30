// SPDX-License-Identifier: AGPL-3.0-or-later
// Interlinear for Obsidian — 右侧边栏阅读助手视图（含快捷操作面板、范围选择、多轮对话）

import { ItemView, type WorkspaceLeaf } from "obsidian";
import { collectChatContextFromRoot, type ChatContextScope } from "../chatContext";
import { appendChatTurn, clearChatSession, getChatSession } from "../chatSession";
import { DISPLAY_MODES, type DisplayMode } from "../displayMode";
import { buildChatContextBlock } from "../providers/chatPrompts";
import type { ChatTurn } from "../providers/chatProtocol";
import { getChatProvider } from "../providers/index";
import { whenSecretsReady } from "../secrets";
import { getAppearance, getDisplayMode, getEngine } from "../settings";
import { getString } from "../utils/locale";
import { logError, redactForDisplay } from "../utils/log";
import type { DocumentSession } from "./documentSession";
import type { LivePreviewSession } from "./livePreviewSession";

export const INTERLINEAR_CHAT_VIEW_TYPE = "interlinear-chat-view";

export interface ChatViewHostActions {
  getActiveSession(): DocumentSession | LivePreviewSession | null;
  getActiveDocumentInfo(): {
    docKey: string;
    title: string;
    root: HTMLElement | null;
    scroller: HTMLElement | null;
    fallbackText?: string;
  } | null;
  onToggleTranslation(): Promise<void>;
  onRetranslate(): Promise<void>;
  onCancel(): void;
  onExport(): void;
  onOpenSettings(): void;
  onSetDisplayMode(mode: DisplayMode): void;
}

export class InterlinearChatView extends ItemView {
  private actions: ChatViewHostActions;
  private messagesEl: HTMLElement | null = null;
  private statusEl: HTMLElement | null = null;
  private scopeSelect: HTMLSelectElement | null = null;
  private modeSelect: HTMLSelectElement | null = null;
  private inputEl: HTMLTextAreaElement | null = null;
  private sendBtn: HTMLButtonElement | null = null;
  private sending = false;
  private currentDocKey = "";

  constructor(leaf: WorkspaceLeaf, actions: ChatViewHostActions) {
    super(leaf);
    this.actions = actions;
  }

  getViewType(): string {
    return INTERLINEAR_CHAT_VIEW_TYPE;
  }

  getDisplayText(): string {
    return getString("obsidian-open-chat");
  }

  getIcon(): string {
    return "message-square-text";
  }

  async onOpen(): Promise<void> {
    this.render();
  }

  async onClose(): Promise<void> {
    // 清理引用
  }

  refreshUI(): void {
    this.applyAppearanceToContainer();
    if (this.modeSelect) {
      const session = this.actions.getActiveSession();
      this.modeSelect.value = session ? session.getDisplayMode() : getDisplayMode();
    }
    const info = this.actions.getActiveDocumentInfo();
    const nextKey = info?.docKey || "";
    if (nextKey !== this.currentDocKey) {
      this.currentDocKey = nextKey;
      this.renderMessages();
    }
  }

  private applyAppearanceToContainer(): void {
    const container = this.containerEl.children[1] as HTMLElement | undefined;
    if (!container) return;
    const appearance = getAppearance();
    if (appearance.uiFollowAppearance) {
      container.style.fontFamily = appearance.fontFamily || "";
      container.style.fontSize =
        appearance.fontSizeMode === "em"
          ? `${appearance.fontSizeEm}em`
          : `${appearance.fontSize}px`;
    } else {
      container.style.fontFamily = "";
      container.style.fontSize = "";
    }
  }

  private render(): void {
    const container = this.containerEl.children[1] as HTMLElement;
    container.empty();
    container.addClass("interlinear-chat-view");
    this.applyAppearanceToContainer();

    // 1. 折叠式快捷操作面板
    const details = container.createEl("details", { cls: "interlinear-chat-actions" });
    details.createEl("summary", { text: getString("chat-actions-toggle") });

    const btnGrid = details.createDiv({ cls: "interlinear-chat-action-grid" });
    const addBtn = (label: string, handler: () => void) => {
      const btn = btnGrid.createEl("button", { text: label, cls: "interlinear-chat-action-btn" });
      btn.type = "button";
      btn.addEventListener("click", handler);
    };
    addBtn(getString("toolbar-menu-toggle"), () => void this.actions.onToggleTranslation());
    addBtn(getString("toolbar-menu-refresh"), () => void this.actions.onRetranslate());
    addBtn(getString("toolbar-menu-cancel"), () => this.actions.onCancel());
    addBtn(getString("toolbar-menu-export"), () => this.actions.onExport());
    addBtn(getString("toolbar-menu-settings"), () => this.actions.onOpenSettings());

    const modeRow = details.createDiv({ cls: "interlinear-chat-mode-row" });
    modeRow.createEl("label", { text: getString("display-mode-label") });
    this.modeSelect = modeRow.createEl("select");
    const modeLabels: Record<DisplayMode, string> = {
      "top-bottom": getString("display-mode-top-bottom"),
      "side-by-side": getString("display-mode-side-by-side"),
      "target-only": getString("display-mode-target-only"),
      "source-only": getString("display-mode-source-only"),
    };
    for (const mode of DISPLAY_MODES) {
      const opt = this.modeSelect.createEl("option", { value: mode, text: modeLabels[mode] });
      if (mode === getDisplayMode()) opt.selected = true;
    }
    this.modeSelect.addEventListener("change", () => {
      if (this.modeSelect) {
        this.actions.onSetDisplayMode(this.modeSelect.value as DisplayMode);
      }
    });

    // 2. 隐私提示
    container.createDiv({
      cls: "interlinear-chat-privacy",
      text: getString("chat-privacy"),
    });

    // 3. 上下文范围选择
    const scopeRow = container.createDiv({ cls: "interlinear-chat-scope-row" });
    scopeRow.createEl("label", { text: getString("chat-scope-label") });
    this.scopeSelect = scopeRow.createEl("select");
    const scopes: Array<{ value: ChatContextScope; label: string }> = [
      { value: "selection", label: getString("chat-scope-selection") },
      { value: "page", label: getString("chat-scope-page") },
      { value: "document", label: getString("chat-scope-document") },
    ];
    for (const sc of scopes) {
      const opt = this.scopeSelect.createEl("option", { value: sc.value, text: sc.label });
      if (sc.value === "page") opt.selected = true;
    }

    // 4. 状态提示
    this.statusEl = container.createDiv({ cls: "interlinear-chat-status" });

    // 5. 对话记录区
    this.messagesEl = container.createDiv({ cls: "interlinear-chat-messages" });

    // 6. 输入区与按钮
    const composer = container.createDiv({ cls: "interlinear-chat-composer" });
    this.inputEl = composer.createEl("textarea", {
      cls: "interlinear-chat-input",
      attr: {
        rows: "3",
        placeholder: getString("chat-input-placeholder"),
      },
    });
    this.inputEl.addEventListener("keydown", (e: KeyboardEvent) => {
      if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
        e.preventDefault();
        void this.handleSend();
      }
    });

    const footer = composer.createDiv({ cls: "interlinear-chat-footer" });
    const clearBtn = footer.createEl("button", {
      text: getString("chat-clear"),
      cls: "interlinear-chat-clear-btn",
    });
    clearBtn.type = "button";
    clearBtn.addEventListener("click", () => {
      const info = this.actions.getActiveDocumentInfo();
      const key = info?.docKey || this.currentDocKey;
      if (key) clearChatSession(key);
      this.setStatus("");
      this.renderMessages();
    });

    this.sendBtn = footer.createEl("button", {
      text: getString("chat-send"),
      cls: "mod-cta interlinear-chat-send-btn",
    });
    this.sendBtn.type = "button";
    this.sendBtn.addEventListener("click", () => void this.handleSend());

    this.refreshUI();
    this.renderMessages();
  }

  private setStatus(text: string, isError = false): void {
    if (!this.statusEl) return;
    this.statusEl.textContent = text;
    this.statusEl.toggleClass("is-error", isError);
    this.statusEl.style.display = text ? "block" : "none";
  }

  private renderMessages(): void {
    if (!this.messagesEl) return;
    this.messagesEl.empty();

    const info = this.actions.getActiveDocumentInfo();
    const docKey = info?.docKey || this.currentDocKey;
    const history = docKey ? getChatSession(docKey) : [];

    if (!history.length) {
      this.messagesEl.createDiv({
        cls: "interlinear-chat-empty",
        text: getString("chat-empty"),
      });
      return;
    }

    for (const turn of history) {
      const msg = this.messagesEl.createDiv({
        cls: `interlinear-chat-bubble is-${turn.role}`,
      });
      msg.createDiv({
        cls: "interlinear-chat-role",
        text: turn.role === "user" ? getString("chat-you") : getString("chat-assistant"),
      });
      msg.createDiv({
        cls: "interlinear-chat-content",
        text: turn.content,
      });
    }

    this.messagesEl.scrollTop = this.messagesEl.scrollHeight;
  }

  private async handleSend(): Promise<void> {
    if (this.sending || !this.inputEl) return;
    const question = this.inputEl.value.trim();
    if (!question) {
      this.setStatus(getString("chat-status-empty-question"), true);
      return;
    }

    const provider = getChatProvider(getEngine());
    if (!provider) {
      this.setStatus(getString("chat-status-unsupported"), true);
      return;
    }

    const info = this.actions.getActiveDocumentInfo();
    if (!info) {
      this.setStatus(getString("obsidian-no-active-doc"), true);
      return;
    }

    this.currentDocKey = info.docKey;
    const scope = (this.scopeSelect?.value as ChatContextScope) || "page";
    const collected = collectChatContextFromRoot(
      info.root,
      info.scroller,
      scope,
      info.fallbackText,
    );

    if (!collected.text) {
      this.setStatus(
        scope === "selection"
          ? getString("chat-status-no-selection")
          : getString("chat-status-no-context"),
        true,
      );
      return;
    }

    if (collected.truncated) {
      this.setStatus(
        getString("chat-status-truncated", {
          args: { chars: String(collected.text.length) },
        }),
        false,
      );
    } else {
      this.setStatus(getString("chat-thinking"), false);
    }

    this.sending = true;
    if (this.sendBtn) this.sendBtn.disabled = true;
    this.inputEl.value = "";

    const history = getChatSession(info.docKey);
    const contextBlock = buildChatContextBlock(scope, collected.text, collected.truncated);
    const turns: ChatTurn[] = [
      { role: "user", content: contextBlock },
      ...history,
      { role: "user", content: question },
    ];

    // 先展示用户消息与思考态
    appendChatTurn(info.docKey, { role: "user", content: question });
    this.renderMessages();

    try {
      await whenSecretsReady();
      const reply = await provider.chat(turns);
      appendChatTurn(info.docKey, { role: "assistant", content: reply.trim() });
      if (!collected.truncated) this.setStatus("");
      this.renderMessages();
    } catch (error) {
      logError(error);
      this.setStatus(
        getString("chat-status-error", {
          args: { detail: redactForDisplay(error) },
        }),
        true,
      );
    } finally {
      this.sending = false;
      if (this.sendBtn) this.sendBtn.disabled = false;
    }
  }
}
