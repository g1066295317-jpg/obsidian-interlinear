// SPDX-License-Identifier: AGPL-3.0-or-later
// Interlinear for Obsidian — 五标签可视化设置面板（翻译服务 / 显示与交互 / 译文外观 / 术语表 / 高级）

import { App, Notice, Plugin, PluginSettingTab } from "obsidian";
import { DISPLAY_MODES, type DisplayMode } from "../displayMode";
import { parseGlossary, serializeGlossary } from "../glossary";
import { httpRequest } from "../platform/http";
import { getFreeActiveBackend, getFreeBackendStates, readFreeConfig, testFreeConnection } from "../providers/free";
import {
  testClaudeConnection,
  testGeminiConnection,
  testOpenAIConnection,
} from "../providers/index";
import {
  clearSecret,
  getSecretStatus,
  isKeystoreAvailable,
  SECRET_PREFS,
  setSecret,
  type SecretPrefKey,
} from "../secrets";
import {
  DEFAULT_CLAUDE_TEMPERATURE,
  DEFAULT_DISPLAY_SHORTCUT,
  DEFAULT_GEMINI_TEMPERATURE,
  DEFAULT_OPENAI_TEMPERATURE,
  DEFAULT_SHORTCUT,
  DEFAULT_TOGGLE_SHORTCUT,
  FREE_BACKENDS,
  getAlibabaAccessKeyId,
  getAlibabaAccessKeySecret,
  getAutoTranslateOnOpen,
  getAzureApiKey,
  getAzureEndpoint,
  getAzureRegion,
  getClaudeApiKey,
  getClaudeEndpoint,
  getClaudeModel,
  getClaudePrompt,
  getClaudeTemperature,
  getDisplayMode,
  getDisplayShortcut,
  getDisplayShortcutEnabled,
  getEngine,
  getFreeAutoFallback,
  getFreeBackend,
  getFreeCustomResultPath,
  getFreeCustomURL,
  getFreeGoogleMirrors,
  getGeminiApiKey,
  getGeminiBaseURL,
  getGeminiModel,
  getGeminiPrompt,
  getGeminiTemperature,
  getGlossaryEntries,
  getGlossaryText,
  getGoogleBaseURL,
  getGoogleClient,
  getHoverHighlightEnabled,
  getLibreTranslateApiKey,
  getLibreTranslateURL,
  getMaxBatchParagraphs,
  getMaxCharsPerRequest,
  getMaxConcurrent,
  getMaxConsecutiveErrors,
  getMyMemoryEmail,
  getMyMemoryURL,
  getOllamaModel,
  getOllamaPrompt,
  getOllamaURL,
  getOpenAIApiKey,
  getOpenAIEndpoint,
  getOpenAIModel,
  getOpenAIPrompt,
  getOpenAITemperature,
  getRequestGapMs,
  getRequestTimeoutMs,
  getScopeBody,
  getScopeCaptions,
  getScopeListItems,
  getScopeNotes,
  getScopeTitles,
  getSelectionHighlightEnabled,
  getShortcut,
  getShortcutEnabled,
  getSkipLastPages,
  getSkipReferences,
  getSourceLanguage,
  getSyncReaderTabsEnabled,
  getTargetLanguage,
  getToggleShortcut,
  getToggleShortcutEnabled,
  getUILocale,
  GOOGLE_CLIENTS,
  setAlibabaAccessKeyId,
  setAlibabaAccessKeySecret,
  setAutoTranslateOnOpen,
  setAzureApiKey,
  setAzureEndpoint,
  setAzureRegion,
  setClaudeApiKey,
  setClaudeEndpoint,
  setClaudeModel,
  setClaudePrompt,
  setClaudeTemperature,
  setDisplayMode,
  setDisplayShortcut,
  setDisplayShortcutEnabled,
  setEngine,
  setFreeAutoFallback,
  setFreeBackend,
  setFreeCustomResultPath,
  setFreeCustomURL,
  setFreeGoogleMirrors,
  setGeminiApiKey,
  setGeminiBaseURL,
  setGeminiModel,
  setGeminiPrompt,
  setGeminiTemperature,
  setGlossaryText,
  setGoogleBaseURL,
  setGoogleClient,
  setHoverHighlightEnabled,
  setLibreTranslateApiKey,
  setLibreTranslateURL,
  setMaxBatchParagraphs,
  setMaxCharsPerRequest,
  setMaxConcurrent,
  setMaxConsecutiveErrors,
  setMyMemoryEmail,
  setMyMemoryURL,
  setOllamaModel,
  setOllamaPrompt,
  setOllamaURL,
  setOpenAIApiKey,
  setOpenAIEndpoint,
  setOpenAIModel,
  setOpenAIPrompt,
  setOpenAITemperature,
  setRequestGapMs,
  setRequestTimeoutMs,
  setScopeBody,
  setScopeCaptions,
  setScopeListItems,
  setScopeNotes,
  setScopeTitles,
  setSelectionHighlightEnabled,
  setShortcut,
  setShortcutEnabled,
  setSkipLastPages,
  setSkipReferences,
  setSourceLanguage,
  setSyncReaderTabsEnabled,
  setTargetLanguage,
  setToggleShortcut,
  setToggleShortcutEnabled,
  setUILocaleSetting,
  SOURCE_LANGUAGES,
  TARGET_LANGUAGES,
  type TranslationEngine,
} from "../settings";
import { formatShortcut, shortcutFromEvent } from "../shortcut";
import { clearTranslationCache, getCacheStats } from "../translationCache";
import { assessEndpoint } from "../utils/endpointSafety";
import { getString, type UILocale } from "../utils/locale";
import { redactForDisplay } from "../utils/log";
import { renderAppearanceTab } from "./appearanceSettingsTab";

type TabId = "service" | "display" | "appearance" | "glossary" | "advanced";

export class InterlinearSettingTab extends PluginSettingTab {
  private activeTab: TabId = "service";
  private onSettingsChanged: () => void;

  constructor(app: App, plugin: Plugin, onSettingsChanged: () => void) {
    super(app, plugin);
    this.onSettingsChanged = onSettingsChanged;
  }

  display(): void {
    const { containerEl } = this;
    containerEl.empty();
    containerEl.addClass("interlinear-settings-root");

    // 顶部简介与隐私提示
    const intro = containerEl.createDiv({ cls: "interlinear-settings-intro" });
    intro.createEl("p", { text: getString("settings-intro") });
    intro.createEl("p", {
      cls: "interlinear-privacy-note",
      text: getString("settings-privacy-notice"),
    });

    // 五标签导航栏（固定粘性顶部）
    const tabBar = containerEl.createDiv({ cls: "interlinear-tab-bar" });
    const tabs: Array<{ id: TabId; labelKey: string }> = [
      { id: "service", labelKey: "settings-tab-service" },
      { id: "display", labelKey: "settings-tab-display" },
      { id: "appearance", labelKey: "settings-tab-appearance" },
      { id: "glossary", labelKey: "settings-tab-glossary" },
      { id: "advanced", labelKey: "settings-tab-advanced" },
    ];

    const panel = containerEl.createDiv({ cls: "interlinear-tab-panel" });

    const renderTabs = () => {
      tabBar.empty();
      for (const tab of tabs) {
        const btn = tabBar.createEl("button", {
          type: "button",
          cls: `interlinear-tab-btn${this.activeTab === tab.id ? " is-active" : ""}`,
          text: getString(tab.labelKey),
        });
        btn.addEventListener("click", () => {
          this.activeTab = tab.id;
          renderTabs();
          renderActivePanel();
        });
      }
    };

    const renderActivePanel = () => {
      panel.empty();
      switch (this.activeTab) {
        case "service":
          this.renderServiceTab(panel);
          break;
        case "display":
          this.renderDisplayTab(panel);
          break;
        case "appearance":
          renderAppearanceTab(this.app, panel, this.onSettingsChanged);
          break;
        case "glossary":
          this.renderGlossaryTab(panel);
          break;
        case "advanced":
          this.renderAdvancedTab(panel);
          break;
      }
    };

    renderTabs();
    renderActivePanel();
  }

  private renderSecretInput(
    parent: HTMLElement,
    label: string,
    help: string,
    secretKey: SecretPrefKey,
    initialValue: string,
    onSave: (val: string) => void,
  ): HTMLInputElement {
    const row = parent.createDiv({ cls: "interlinear-field-row" });
    const header = row.createDiv({ cls: "interlinear-secret-header" });
    header.createEl("label", { text: label });
    const statusBadge = header.createSpan({ cls: "interlinear-secret-badge" });

    const refreshStatus = () => {
      const st = getSecretStatus(secretKey);
      const map: Record<string, string> = {
        encrypted: getString("settings-secret-status-encrypted"),
        plaintext: getString("settings-secret-status-plaintext"),
        session: getString("settings-secret-status-session"),
        "needs-reentry": getString("settings-secret-status-reentry"),
        missing: "",
      };
      statusBadge.textContent = map[st] || "";
      statusBadge.style.display = map[st] ? "inline-block" : "none";
    };

    const ctrl = row.createDiv({ cls: "interlinear-secret-controls" });
    const input = ctrl.createEl("input", {
      type: "password",
      value: initialValue,
    });
    const toggleBtn = ctrl.createEl("button", {
      type: "button",
      text: getString("settings-show-secret"),
      cls: "interlinear-mini-btn",
    });
    toggleBtn.addEventListener("click", () => {
      const hidden = input.type === "password";
      input.type = hidden ? "text" : "password";
      toggleBtn.textContent = hidden
        ? getString("settings-hide-secret")
        : getString("settings-show-secret");
    });

    const clearBtn = ctrl.createEl("button", {
      type: "button",
      text: getString("settings-secret-clear"),
      cls: "interlinear-mini-btn",
    });
    clearBtn.addEventListener("click", () => {
      clearSecret(secretKey);
      input.value = "";
      refreshStatus();
      new Notice(getString("settings-secret-cleared"), 2000);
    });

    input.addEventListener("change", () => {
      const val = input.value.trim();
      if (!val) {
        clearSecret(secretKey);
      } else if (isKeystoreAvailable()) {
        onSave(val);
      } else {
        // 无系统密钥库时尊重原插件安全策略：询问仅会话或明文落盘
        const allowPlain = window.confirm(getString("settings-secret-keystore-warning"));
        setSecret(secretKey, val, allowPlain ? { allowPlaintext: true } : { sessionOnly: true });
      }
      refreshStatus();
    });

    row.createDiv({ cls: "interlinear-field-help", text: help });
    refreshStatus();
    return input;
  }

  private warnIfInsecureHttp(endpoint: string): boolean {
    const check = assessEndpoint(endpoint);
    if (check.needsConfirmation) {
      return window.confirm(
        getString("settings-save-insecure-warning", { args: { hosts: check.host || endpoint } }),
      );
    }
    return true;
  }

  private renderServiceTab(panel: HTMLElement): void {
    const sec = panel.createDiv({ cls: "interlinear-settings-section" });
    sec.createEl("h3", { text: getString("settings-service-title") });

    // 主引擎选择
    const engineRow = sec.createDiv({ cls: "interlinear-field-row interlinear-field-inline" });
    engineRow.createEl("label", { text: getString("provider-engine-label") });
    const engineSel = engineRow.createEl("select");
    const engines: Array<{ id: TranslationEngine; label: string }> = [
      { id: "google", label: getString("provider-engine-google") },
      { id: "openai", label: getString("provider-engine-openai") },
      { id: "claude", label: getString("provider-engine-claude") },
      { id: "gemini", label: getString("provider-engine-gemini") },
      { id: "ollama", label: getString("provider-engine-ollama") },
    ];
    for (const eng of engines) {
      const opt = engineSel.createEl("option", { value: eng.id, text: eng.label });
      if (eng.id === getEngine()) opt.selected = true;
    }

    // 原文/译文语言
    const langRow = sec.createDiv({ cls: "interlinear-field-grid-2" });
    const srcCol = langRow.createDiv({ cls: "interlinear-field-row" });
    srcCol.createEl("label", { text: getString("language-source-label") });
    const srcSel = srcCol.createEl("select");
    for (const code of SOURCE_LANGUAGES) {
      const opt = srcSel.createEl("option", {
        value: code,
        text: getString(`language-name-${code}`) || code,
      });
      if (code === getSourceLanguage()) opt.selected = true;
    }
    srcSel.addEventListener("change", () => {
      setSourceLanguage(srcSel.value);
      this.onSettingsChanged();
    });

    const tgtCol = langRow.createDiv({ cls: "interlinear-field-row" });
    tgtCol.createEl("label", { text: getString("language-target-label") });
    const tgtSel = tgtCol.createEl("select");
    for (const code of TARGET_LANGUAGES) {
      const opt = tgtSel.createEl("option", {
        value: code,
        text: getString(`language-name-${code}`) || code,
      });
      if (code === getTargetLanguage()) opt.selected = true;
    }
    tgtSel.addEventListener("change", () => {
      setTargetLanguage(tgtSel.value);
      this.onSettingsChanged();
    });
    sec.createDiv({ cls: "interlinear-field-help", text: getString("language-help") });

    const providerBody = panel.createDiv({ cls: "interlinear-provider-body" });

    const renderProviderForm = (engine: TranslationEngine) => {
      providerBody.empty();
      if (engine === "google") this.renderFreeProviderForm(providerBody);
      else if (engine === "openai") this.renderOpenAIForm(providerBody);
      else if (engine === "claude") this.renderClaudeForm(providerBody);
      else if (engine === "gemini") this.renderGeminiForm(providerBody);
      else if (engine === "ollama") this.renderOllamaForm(providerBody);
    };

    engineSel.addEventListener("change", () => {
      const next = engineSel.value as TranslationEngine;
      setEngine(next);
      this.onSettingsChanged();
      renderProviderForm(next);
    });

    renderProviderForm(getEngine());
  }

  private renderFreeProviderForm(container: HTMLElement): void {
    const sec = container.createDiv({ cls: "interlinear-settings-section" });
    sec.createEl("h3", { text: getString("provider-free-backend-label") });

    // 当前生效服务与冷却状态
    const active = getFreeActiveBackend();
    const states = getFreeBackendStates();
    const cooling = states.filter((s) => !s.available).map((s) => `${s.id} (${s.seconds}s)`);
    const statusText = active
      ? `${getString("provider-free-status-label")}: ${active}${cooling.length ? ` · 冷却中: ${cooling.join(", ")}` : ""}`
      : `${getString("provider-free-status-label")}: ${getString("provider-free-status-none")}`;
    sec.createDiv({ cls: "interlinear-free-status", text: statusText });

    const backendLabels: Record<string, string> = {
      auto: getString("provider-free-backend-auto"),
      "google:it": getString("provider-free-backend-google-it"),
      "google:at": getString("provider-free-backend-google-at"),
      "google:gtx": getString("provider-free-backend-google-gtx"),
      "google:dict-chrome-ex": getString("provider-free-backend-google-chrome"),
      "google:firefox-a": getString("provider-free-backend-google-firefox"),
      alibaba: getString("provider-free-backend-alibaba"),
      azure: getString("provider-free-backend-azure"),
      microsoft: getString("provider-free-backend-microsoft"),
      mymemory: getString("provider-free-backend-mymemory"),
      libretranslate: getString("provider-free-backend-libre"),
      custom: getString("provider-free-backend-custom"),
    };

    const bkRow = sec.createDiv({ cls: "interlinear-field-row interlinear-field-inline" });
    bkRow.createEl("label", { text: getString("provider-free-backend-label") });
    const bkSel = bkRow.createEl("select");
    for (const id of FREE_BACKENDS) {
      const o = bkSel.createEl("option", { value: id, text: backendLabels[id] || id });
      if (id === getFreeBackend()) o.selected = true;
    }
    bkSel.addEventListener("change", () => setFreeBackend(bkSel.value));
    sec.createDiv({ cls: "interlinear-field-help", text: getString("provider-free-backend-help") });

    const fbRow = sec.createDiv({ cls: "interlinear-field-row" });
    const fbLabel = fbRow.createEl("label", { cls: "interlinear-inline-check" });
    const fbCheck = fbLabel.createEl("input", { type: "checkbox" });
    fbCheck.checked = getFreeAutoFallback();
    fbLabel.createSpan({ text: getString("provider-free-fallback-label") });
    fbCheck.addEventListener("change", () => setFreeAutoFallback(fbCheck.checked));
    fbRow.createDiv({ cls: "interlinear-field-help", text: getString("provider-free-fallback-help") });

    // Google 配置
    const googleUrlIn = this.addTextField(sec, getString("provider-google-base-label"), getGoogleBaseURL(), getString("provider-google-base-help"), (v) => setGoogleBaseURL(v));
    const clientRow = sec.createDiv({ cls: "interlinear-field-row interlinear-field-inline" });
    clientRow.createEl("label", { text: getString("provider-free-client-label") });
    const clientSel = clientRow.createEl("select");
    for (const c of GOOGLE_CLIENTS) {
      const o = clientSel.createEl("option", { value: c, text: c });
      if (c === getGoogleClient()) o.selected = true;
    }
    clientSel.addEventListener("change", () => setGoogleClient(clientSel.value));

    const mirrorsArea = this.addTextareaField(sec, getString("provider-free-mirrors-label"), getFreeGoogleMirrors(), getString("provider-free-mirrors-help"), 2, (v) => setFreeGoogleMirrors(v));

    // MyMemory 配置
    const mmEmailIn = this.addTextField(sec, getString("provider-free-mymemory-label"), getMyMemoryEmail(), getString("provider-free-mymemory-help"), (v) => setMyMemoryEmail(v));
    const mmUrlIn = this.addTextField(sec, getString("provider-free-mymemory-url-label"), getMyMemoryURL(), getString("provider-free-mymemory-url-help"), (v) => setMyMemoryURL(v));

    // 折叠备用服务（阿里云 / Azure / LibreTranslate / 自定义接口）
    const backup = sec.createEl("details", { cls: "interlinear-advanced-details" });
    backup.createEl("summary", { text: getString("provider-free-backup-summary") });

    // 阿里云
    backup.createEl("h4", { text: getString("provider-free-alibaba-subtitle") });
    backup.createDiv({ cls: "interlinear-field-help", text: getString("provider-free-alibaba-help") });
    const aliIdIn = this.renderSecretInput(backup, getString("provider-free-alibaba-id-label"), getString("provider-free-alibaba-id-help"), SECRET_PREFS.alibabaAccessKeyId, getAlibabaAccessKeyId(), (v) => setAlibabaAccessKeyId(v));
    const aliSecIn = this.renderSecretInput(backup, getString("provider-free-alibaba-secret-label"), getString("provider-free-alibaba-secret-help"), SECRET_PREFS.alibabaAccessKeySecret, getAlibabaAccessKeySecret(), (v) => setAlibabaAccessKeySecret(v));

    // Azure
    backup.createEl("h4", { text: getString("provider-free-azure-subtitle") });
    backup.createDiv({ cls: "interlinear-field-help", text: getString("provider-free-azure-help") });
    const azKeyIn = this.renderSecretInput(backup, getString("provider-free-azure-key-label"), getString("provider-free-azure-key-help"), SECRET_PREFS.azure, getAzureApiKey(), (v) => setAzureApiKey(v));
    const azRegIn = this.addTextField(backup, getString("provider-free-azure-region-label"), getAzureRegion(), getString("provider-free-azure-region-help"), (v) => setAzureRegion(v));
    const azEndIn = this.addTextField(backup, getString("provider-free-azure-endpoint-label"), getAzureEndpoint(), getString("provider-free-azure-endpoint-help"), (v) => {
      if (this.warnIfInsecureHttp(v)) setAzureEndpoint(v);
    });

    // LibreTranslate
    backup.createEl("h4", { text: getString("provider-free-libre-subtitle") });
    backup.createDiv({ cls: "interlinear-field-help", text: getString("provider-free-libre-help") });
    const libreUrlIn = this.addTextField(backup, getString("provider-free-libre-url-label"), getLibreTranslateURL(), getString("provider-free-libre-url-help"), (v) => setLibreTranslateURL(v));
    const libreKeyIn = this.renderSecretInput(backup, getString("provider-free-libre-key-label"), getString("provider-free-libre-key-help"), SECRET_PREFS.libreTranslate, getLibreTranslateApiKey(), (v) => setLibreTranslateApiKey(v));

    // 自定义 GET 接口
    backup.createEl("h4", { text: getString("provider-free-custom-subtitle") });
    const customUrlIn = this.addTextField(backup, getString("provider-free-custom-url-label"), getFreeCustomURL(), getString("provider-free-custom-url-help"), (v) => setFreeCustomURL(v));
    const customPathIn = this.addTextField(backup, getString("provider-free-custom-path-label"), getFreeCustomResultPath(), getString("provider-free-custom-path-help"), (v) => setFreeCustomResultPath(v));

    // 测试连接按钮（直接使用当前表单值）
    this.addConnectionTester(sec, async () => {
      const cfg = {
        ...readFreeConfig(),
        backend: bkSel.value,
        autoFallback: fbCheck.checked,
        googleClient: clientSel.value,
        googleBaseURL: googleUrlIn.value.trim(),
        googleMirrors: mirrorsArea.value.trim(),
        myMemoryEmail: mmEmailIn.value.trim(),
        myMemoryUrl: mmUrlIn.value.trim(),
        libreURL: libreUrlIn.value.trim(),
        libreKey: libreKeyIn.value.trim(),
        customUrl: customUrlIn.value.trim(),
        customResultPath: customPathIn.value.trim(),
        alibabaAccessKeyId: aliIdIn.value.trim(),
        alibabaAccessKeySecret: aliSecIn.value.trim(),
        azureKey: azKeyIn.value.trim(),
        azureRegion: azRegIn.value.trim(),
        azureEndpoint: azEndIn.value.trim(),
      };
      return testFreeConnection(getTargetLanguage(), cfg);
    });
  }

  private renderOpenAIForm(container: HTMLElement): void {
    const sec = container.createDiv({ cls: "interlinear-settings-section" });
    sec.createEl("h3", { text: getString("provider-openai-title") });
    const epIn = this.addTextField(sec, getString("provider-openai-endpoint-label"), getOpenAIEndpoint(), getString("provider-openai-endpoint-help"), (v) => {
      if (this.warnIfInsecureHttp(v)) setOpenAIEndpoint(v);
    });
    const modelIn = this.addTextField(sec, getString("provider-openai-model-label"), getOpenAIModel(), undefined, (v) => setOpenAIModel(v));
    const keyIn = this.renderSecretInput(sec, getString("provider-openai-api-key-label"), getString("provider-openai-api-key-help"), SECRET_PREFS.openai, getOpenAIApiKey(), (v) => setOpenAIApiKey(v));
    const tempIn = this.addNumberField(sec, getString("provider-openai-temperature-label"), getOpenAITemperature(), 0, 2, 0.1, getString("provider-openai-temperature-help"), (v) => setOpenAITemperature(v));
    this.addTextareaField(sec, getString("provider-openai-prompt-label"), getOpenAIPrompt(), getString("provider-openai-prompt-help"), 5, (v) => setOpenAIPrompt(v));

    this.addConnectionTester(sec, () =>
      testOpenAIConnection({
        endpoint: epIn.value.trim(),
        apiKey: keyIn.value.trim(),
        model: modelIn.value.trim(),
        temperature: Number(tempIn.value) || DEFAULT_OPENAI_TEMPERATURE,
      }),
    );
  }

  private renderClaudeForm(container: HTMLElement): void {
    const sec = container.createDiv({ cls: "interlinear-settings-section" });
    sec.createEl("h3", { text: getString("provider-claude-title") });
    const epIn = this.addTextField(sec, getString("provider-claude-endpoint-label"), getClaudeEndpoint(), getString("provider-claude-endpoint-help"), (v) => {
      if (this.warnIfInsecureHttp(v)) setClaudeEndpoint(v);
    });
    const modelIn = this.addTextField(sec, getString("provider-claude-model-label"), getClaudeModel(), undefined, (v) => setClaudeModel(v));
    const keyIn = this.renderSecretInput(sec, getString("provider-claude-api-key-label"), getString("provider-claude-api-key-help"), SECRET_PREFS.claude, getClaudeApiKey(), (v) => setClaudeApiKey(v));
    const tempIn = this.addNumberField(sec, getString("provider-claude-temperature-label"), getClaudeTemperature(), 0, 1, 0.1, getString("provider-claude-temperature-help"), (v) => setClaudeTemperature(v));
    this.addTextareaField(sec, getString("provider-claude-prompt-label"), getClaudePrompt(), getString("provider-claude-prompt-help"), 5, (v) => setClaudePrompt(v));

    this.addConnectionTester(sec, () =>
      testClaudeConnection({
        endpoint: epIn.value.trim(),
        apiKey: keyIn.value.trim(),
        model: modelIn.value.trim(),
        temperature: Number(tempIn.value) || DEFAULT_CLAUDE_TEMPERATURE,
      }),
    );
  }

  private renderGeminiForm(container: HTMLElement): void {
    const sec = container.createDiv({ cls: "interlinear-settings-section" });
    sec.createEl("h3", { text: getString("provider-gemini-title") });
    const baseIn = this.addTextField(sec, getString("provider-gemini-base-label"), getGeminiBaseURL(), getString("provider-gemini-base-help"), (v) => {
      if (this.warnIfInsecureHttp(v)) setGeminiBaseURL(v);
    });
    const modelIn = this.addTextField(sec, getString("provider-gemini-model-label"), getGeminiModel(), undefined, (v) => setGeminiModel(v));
    const keyIn = this.renderSecretInput(sec, getString("provider-gemini-api-key-label"), getString("provider-gemini-api-key-help"), SECRET_PREFS.gemini, getGeminiApiKey(), (v) => setGeminiApiKey(v));
    const tempIn = this.addNumberField(sec, getString("provider-gemini-temperature-label"), getGeminiTemperature(), 0, 2, 0.1, getString("provider-gemini-temperature-help"), (v) => setGeminiTemperature(v));
    this.addTextareaField(sec, getString("provider-gemini-prompt-label"), getGeminiPrompt(), getString("provider-gemini-prompt-help"), 5, (v) => setGeminiPrompt(v));

    this.addConnectionTester(sec, () =>
      testGeminiConnection({
        baseURL: baseIn.value.trim(),
        apiKey: keyIn.value.trim(),
        model: modelIn.value.trim(),
        temperature: Number(tempIn.value) || DEFAULT_GEMINI_TEMPERATURE,
      }),
    );
  }

  private renderOllamaForm(container: HTMLElement): void {
    const sec = container.createDiv({ cls: "interlinear-settings-section" });
    sec.createEl("h3", { text: getString("settings-ollama-title") });
    const urlIn = this.addTextField(sec, getString("settings-ollama-url-label"), getOllamaURL(), undefined, (v) => setOllamaURL(v));
    const modelIn = this.addTextField(sec, getString("settings-ollama-model-label"), getOllamaModel(), undefined, (v) => setOllamaModel(v));
    this.addTextareaField(sec, getString("settings-ollama-prompt-label"), getOllamaPrompt(), getString("settings-ollama-prompt-help"), 5, (v) => setOllamaPrompt(v));

    this.addConnectionTester(sec, async () => {
      const base = urlIn.value.trim().replace(/\/+$/u, "");
      const model = modelIn.value.trim();
      const res = await httpRequest("GET", `${base}/api/tags`, { timeout: 10000 });
      if (res.status < 200 || res.status >= 300) {
        throw new Error(getString("provider-error-ollama-http", { args: { status: String(res.status) } }));
      }
      const parsed = JSON.parse(res.response || "{}");
      const names: string[] = Array.isArray(parsed?.models)
        ? parsed.models.map((m: any) => String(m?.name || "")).filter(Boolean)
        : [];
      if (!names.length) return getString("ollama-test-no-model-list");
      if (names.some((n) => n === model || n.startsWith(`${model}:`))) {
        return getString("ollama-test-success", { args: { model } });
      }
      return getString("ollama-test-missing-model", {
        args: { model, models: names.slice(0, 8).join(", ") },
      });
    }, getString("settings-test-ollama"));
  }

  private renderDisplayTab(panel: HTMLElement): void {
    const sec = panel.createDiv({ cls: "interlinear-settings-section" });
    sec.createEl("h3", { text: getString("display-mode-title") });

    const modeLabels: Record<DisplayMode, string> = {
      "top-bottom": getString("display-mode-top-bottom"),
      "side-by-side": getString("display-mode-side-by-side"),
      "target-only": getString("display-mode-target-only"),
      "source-only": getString("display-mode-source-only"),
    };
    const modeRow = sec.createDiv({ cls: "interlinear-field-row interlinear-field-inline" });
    modeRow.createEl("label", { text: getString("display-mode-label") });
    const modeSel = modeRow.createEl("select");
    for (const m of DISPLAY_MODES) {
      const o = modeSel.createEl("option", { value: m, text: modeLabels[m] });
      if (m === getDisplayMode()) o.selected = true;
    }
    modeSel.addEventListener("change", () => {
      setDisplayMode(modeSel.value);
      this.onSettingsChanged();
    });
    sec.createDiv({ cls: "interlinear-field-help", text: getString("display-mode-help") });

    // 高亮与同步滚动
    this.addCheckboxField(sec, getString("hover-highlight-label"), undefined, getHoverHighlightEnabled(), (v) => setHoverHighlightEnabled(v));
    this.addCheckboxField(sec, getString("selection-highlight-label"), undefined, getSelectionHighlightEnabled(), (v) => setSelectionHighlightEnabled(v));
    this.addCheckboxField(sec, getString("sync-tabs-label"), undefined, getSyncReaderTabsEnabled(), (v) => setSyncReaderTabsEnabled(v));

    // 自动翻译策略
    const autoRow = sec.createDiv({ cls: "interlinear-field-row interlinear-field-inline" });
    autoRow.createEl("label", { text: getString("interaction-auto-translate-label") });
    const autoSel = autoRow.createEl("select");
    const autoOpts = [
      { v: "off", label: getString("interaction-auto-translate-off") },
      { v: "cached", label: getString("interaction-auto-translate-cached") },
      { v: "always", label: getString("interaction-auto-translate-always") },
    ];
    for (const opt of autoOpts) {
      const o = autoSel.createEl("option", { value: opt.v, text: opt.label });
      if (opt.v === getAutoTranslateOnOpen()) o.selected = true;
    }
    const autoWarn = sec.createDiv({ cls: "interlinear-field-help", text: getString("interaction-auto-translate-warning") });
    autoWarn.style.display = getAutoTranslateOnOpen() === "always" ? "block" : "none";
    autoSel.addEventListener("change", () => {
      setAutoTranslateOnOpen(autoSel.value);
      autoWarn.style.display = autoSel.value === "always" ? "block" : "none";
    });

    // 单段翻译与额外快捷键录制
    const scSec = panel.createDiv({ cls: "interlinear-settings-section" });
    scSec.createEl("h3", { text: getString("interaction-title") });
    this.addCheckboxField(scSec, getString("interaction-shortcut-enabled-label"), undefined, getShortcutEnabled(), (v) => setShortcutEnabled(v));
    this.addShortcutRecorder(scSec, getString("interaction-shortcut-label"), getShortcut(), DEFAULT_SHORTCUT, true, getString("interaction-shortcut-help"), (v) => setShortcut(v));

    scSec.createEl("h4", { text: getString("interaction-extra-shortcuts-title") });
    this.addCheckboxField(scSec, getString("interaction-toggle-shortcut-enabled-label"), undefined, getToggleShortcutEnabled(), (v) => setToggleShortcutEnabled(v));
    this.addShortcutRecorder(scSec, getString("interaction-toggle-shortcut-label"), getToggleShortcut(), DEFAULT_TOGGLE_SHORTCUT, false, undefined, (v) => setToggleShortcut(v));

    this.addCheckboxField(scSec, getString("interaction-display-shortcut-enabled-label"), undefined, getDisplayShortcutEnabled(), (v) => setDisplayShortcutEnabled(v));
    this.addShortcutRecorder(scSec, getString("interaction-display-shortcut-label"), getDisplayShortcut(), DEFAULT_DISPLAY_SHORTCUT, false, undefined, (v) => setDisplayShortcut(v));
  }

  private renderGlossaryTab(panel: HTMLElement): void {
    const sec = panel.createDiv({ cls: "interlinear-settings-section" });
    sec.createEl("h3", { text: getString("glossary-title") });
    sec.createDiv({ cls: "interlinear-field-help", text: getString("glossary-help") });

    const countEl = sec.createDiv({ cls: "interlinear-glossary-count" });
    const textarea = sec.createEl("textarea", {
      cls: "interlinear-glossary-textarea",
      attr: { rows: "12", placeholder: "source,target\nTransformer,Transformer\nattention mechanism,注意力机制" },
    });
    textarea.value = getGlossaryText();

    const updateCount = () => {
      const entries = parseGlossary(textarea.value);
      countEl.textContent = entries.length
        ? `${entries.length} entries`
        : getString("glossary-status-empty");
    };
    updateCount();

    textarea.addEventListener("change", () => {
      setGlossaryText(textarea.value);
      updateCount();
      this.onSettingsChanged();
    });

    const bar = sec.createDiv({ cls: "interlinear-preset-bar" });
    const importBtn = bar.createEl("button", { type: "button", text: getString("glossary-import") });
    importBtn.addEventListener("click", () => {
      const input = document.createElement("input");
      input.type = "file";
      input.accept = ".csv,.tsv,.txt";
      input.addEventListener("change", async () => {
        const file = input.files?.[0];
        if (!file) return;
        try {
          const text = await file.text();
          const parsed = parseGlossary(text);
          const serialized = serializeGlossary(parsed);
          textarea.value = serialized;
          setGlossaryText(serialized);
          updateCount();
          new Notice(getString("glossary-status-imported", { args: { count: String(parsed.length) } }), 2500);
        } catch (err) {
          new Notice(getString("glossary-status-error", { args: { detail: String(err) } }), 3500);
        }
      });
      input.click();
    });

    const exportBtn = bar.createEl("button", { type: "button", text: getString("glossary-export") });
    exportBtn.addEventListener("click", () => {
      const entries = getGlossaryEntries();
      if (!entries.length) {
        new Notice(getString("glossary-status-empty"), 2000);
        return;
      }
      const csv = serializeGlossary(entries);
      const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = "interlinear-glossary.csv";
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      new Notice(getString("glossary-status-exported", { args: { count: String(entries.length) } }), 2500);
    });
  }

  private renderAdvancedTab(panel: HTMLElement): void {
    // 1. 内容翻译范围
    const scopeSec = panel.createDiv({ cls: "interlinear-settings-section" });
    scopeSec.createEl("h3", { text: getString("scope-title") });
    this.addCheckboxField(scopeSec, getString("scope-body-label"), undefined, getScopeBody(), (v) => setScopeBody(v));
    this.addCheckboxField(scopeSec, getString("scope-titles-label"), undefined, getScopeTitles(), (v) => setScopeTitles(v));
    this.addCheckboxField(scopeSec, getString("scope-captions-label"), undefined, getScopeCaptions(), (v) => setScopeCaptions(v));
    this.addCheckboxField(scopeSec, getString("scope-list-items-label"), undefined, getScopeListItems(), (v) => setScopeListItems(v));
    this.addCheckboxField(scopeSec, getString("scope-notes-label"), undefined, getScopeNotes(), (v) => setScopeNotes(v));
    this.addCheckboxField(scopeSec, getString("obsidian-skip-references-label"), getString("obsidian-skip-references-help"), getSkipReferences(), (v) => setSkipReferences(v));
    scopeSec.createDiv({ cls: "interlinear-field-help", text: getString("scope-help") });

    // 2. 页面范围与速度稳定性
    const speedSec = panel.createDiv({ cls: "interlinear-settings-section" });
    speedSec.createEl("h3", { text: getString("settings-speed-title") });
    this.addNumberField(speedSec, getString("settings-skip-last-label"), getSkipLastPages(), 0, 50, 1, getString("settings-skip-last-help"), (v) => setSkipLastPages(v));
    this.addNumberField(speedSec, getString("settings-max-concurrent-label"), getMaxConcurrent(), 1, 3, 1, getString("settings-max-concurrent-help"), (v) => setMaxConcurrent(v));
    this.addNumberField(speedSec, getString("settings-request-gap-label"), getRequestGapMs(), 0, 5000, 50, getString("settings-request-gap-help"), (v) => setRequestGapMs(v));
    this.addNumberField(speedSec, getString("settings-max-chars-label"), getMaxCharsPerRequest(), 500, 8000, 100, getString("settings-max-chars-help"), (v) => setMaxCharsPerRequest(v));
    this.addNumberField(speedSec, getString("settings-max-batch-label"), getMaxBatchParagraphs(), 1, 12, 1, getString("settings-max-batch-help"), (v) => setMaxBatchParagraphs(v));
    this.addNumberField(speedSec, getString("settings-timeout-label"), getRequestTimeoutMs(), 5000, 300000, 1000, getString("settings-timeout-help"), (v) => setRequestTimeoutMs(v));
    this.addNumberField(speedSec, getString("settings-max-errors-label"), getMaxConsecutiveErrors(), 1, 20, 1, getString("settings-max-errors-help"), (v) => setMaxConsecutiveErrors(v));

    // 3. 翻译缓存统计与一键清除
    const cacheSec = panel.createDiv({ cls: "interlinear-settings-section" });
    cacheSec.createEl("h3", { text: getString("settings-cache-title") });
    const cacheStatusEl = cacheSec.createDiv({ cls: "interlinear-field-help" });
    const refreshCacheStatus = () => {
      const stats = getCacheStats();
      const mib = (stats.bytesEstimate / (1024 * 1024)).toFixed(2);
      cacheStatusEl.textContent = getString("cache-status", {
        args: { entries: String(stats.entries), size: mib },
      });
    };
    refreshCacheStatus();
    const clearBtn = cacheSec.createEl("button", { type: "button", text: getString("settings-clear-cache") });
    clearBtn.addEventListener("click", () => {
      const cleared = clearTranslationCache();
      const mib = (cleared.bytesEstimate / (1024 * 1024)).toFixed(2);
      refreshCacheStatus();
      new Notice(getString("cache-cleared", { args: { entries: String(cleared.entries), size: mib } }), 3000);
    });
    cacheSec.createDiv({ cls: "interlinear-field-help", text: getString("settings-cache-help") });

    // 4. 界面语言与关于信息
    const aboutSec = panel.createDiv({ cls: "interlinear-settings-section" });
    aboutSec.createEl("h3", { text: getString("settings-about-title") });
    const locRow = aboutSec.createDiv({ cls: "interlinear-field-row interlinear-field-inline" });
    locRow.createEl("label", { text: getString("obsidian-ui-locale-label") });
    const locSel = locRow.createEl("select");
    const locales: Array<{ v: UILocale; label: string }> = [
      { v: "auto", label: getString("obsidian-ui-locale-auto") },
      { v: "zh-CN", label: getString("obsidian-ui-locale-zh") },
      { v: "en-US", label: getString("obsidian-ui-locale-en") },
    ];
    for (const l of locales) {
      const o = locSel.createEl("option", { value: l.v, text: l.label });
      if (l.v === getUILocale()) o.selected = true;
    }
    locSel.addEventListener("change", () => {
      setUILocaleSetting(locSel.value as UILocale);
      this.onSettingsChanged();
      this.display();
    });

    aboutSec.createDiv({
      cls: "interlinear-field-help",
      text: getString("settings-footer-note", { args: { version: "1.0.0" } }),
    });
  }

  private addTextField(
    parent: HTMLElement,
    label: string,
    value: string,
    help: string | undefined,
    onChange: (val: string) => void,
  ): HTMLInputElement {
    const row = parent.createDiv({ cls: "interlinear-field-row" });
    row.createEl("label", { text: label });
    const input = row.createEl("input", { type: "text", value });
    input.addEventListener("change", () => onChange(input.value));
    if (help) row.createDiv({ cls: "interlinear-field-help", text: help });
    return input;
  }

  private addNumberField(
    parent: HTMLElement,
    label: string,
    value: number,
    min: number,
    max: number,
    step: number,
    help: string | undefined,
    onChange: (val: number) => void,
  ): HTMLInputElement {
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
    return input;
  }

  private addTextareaField(
    parent: HTMLElement,
    label: string,
    value: string,
    help: string | undefined,
    rows: number,
    onChange: (val: string) => void,
  ): HTMLTextAreaElement {
    const row = parent.createDiv({ cls: "interlinear-field-row" });
    row.createEl("label", { text: label });
    const area = row.createEl("textarea", { attr: { rows: String(rows) } });
    area.value = value;
    area.addEventListener("change", () => onChange(area.value));
    if (help) row.createDiv({ cls: "interlinear-field-help", text: help });
    return area;
  }

  private addCheckboxField(
    parent: HTMLElement,
    label: string,
    help: string | undefined,
    checked: boolean,
    onChange: (val: boolean) => void,
  ): HTMLInputElement {
    const row = parent.createDiv({ cls: "interlinear-field-row" });
    const lbl = row.createEl("label", { cls: "interlinear-inline-check" });
    const cb = lbl.createEl("input", { type: "checkbox" });
    cb.checked = checked;
    lbl.createSpan({ text: label });
    cb.addEventListener("change", () => onChange(cb.checked));
    if (help) row.createDiv({ cls: "interlinear-field-help", text: help });
    return cb;
  }

  private addShortcutRecorder(
    parent: HTMLElement,
    label: string,
    initial: string,
    fallback: string,
    allowPlainKey: boolean,
    help: string | undefined,
    onChange: (val: string) => void,
  ): void {
    const row = parent.createDiv({ cls: "interlinear-field-row interlinear-field-inline" });
    const left = row.createDiv({ cls: "interlinear-field-meta" });
    left.createEl("label", { text: label });
    if (help) left.createDiv({ cls: "interlinear-field-help", text: help });
    const input = row.createEl("input", {
      type: "text",
      value: initial,
      attr: { readonly: "true" },
      cls: "interlinear-shortcut-input",
    });
    input.addEventListener("keydown", (event: KeyboardEvent) => {
      event.preventDefault();
      event.stopPropagation();
      if (event.key === "Backspace" || event.key === "Delete") {
        input.value = fallback;
        onChange(fallback);
        return;
      }
      const recorded = shortcutFromEvent(event, { allowPlainKey });
      if (recorded) {
        const formatted = formatShortcut(recorded);
        input.value = formatted;
        onChange(formatted);
      }
    });
  }

  private addConnectionTester(
    parent: HTMLElement,
    runner: () => Promise<string>,
    buttonText = getString("provider-test-connection"),
  ): void {
    const row = parent.createDiv({ cls: "interlinear-test-row" });
    const btn = row.createEl("button", { type: "button", text: buttonText, cls: "mod-cta" });
    const resultEl = row.createSpan({ cls: "interlinear-test-result" });
    btn.addEventListener("click", async () => {
      btn.disabled = true;
      resultEl.classList.remove("is-error", "is-ok");
      resultEl.textContent = getString("provider-test-running");
      try {
        const translated = await runner();
        resultEl.classList.add("is-ok");
        resultEl.textContent = getString("provider-test-success", { args: { text: translated } });
      } catch (err) {
        resultEl.classList.add("is-error");
        resultEl.textContent = getString("provider-test-failed", {
          args: { detail: redactForDisplay(err) },
        });
      } finally {
        btn.disabled = false;
      }
    });
  }
}
