import { clearPref, getPref, setPref } from "./platform/storage";
import { setUILocale, type UILocale } from "./utils/locale";
import {
  COLOR_LIST_MAX_LENGTH,
  DEFAULT_APPEARANCE,
  FONT_SIZE_MAX,
  FONT_SIZE_MIN,
  RECENT_COLORS_MAX,
  SAVED_COLORS_MAX,
  buildFontStack,
  normalizeAppearance,
  normalizeAppearancePresets,
  normalizeColorList,
  normalizeColorToken,
  normalizeThemeColor,
  parseFontStack,
  pushColorUnique,
  type AppearancePreset,
  type AppearanceSettings,
  type ColorRole,
} from "./appearance";
import {
  FONT_DETECTION_CACHE_MAX_FONTS,
  FONT_DETECTION_CACHE_VERSION,
  normalizeFontFavorites,
  parseFontDetectionCache,
} from "./fontCatalog";
import { DEFAULT_AZURE_ENDPOINT } from "./providers/azureProtocol";
import {
  DEFAULT_CLAUDE_ENDPOINT,
  normalizeClaudeEndpoint,
} from "./providers/claudeProtocol";
import {
  DEFAULT_GEMINI_BASE_URL,
  DEFAULT_GEMINI_MODEL,
  normalizeGeminiModel,
} from "./providers/geminiProtocol";
import {
  DEFAULT_GOOGLE_BASE_URL,
  DEFAULT_GOOGLE_CLIENT,
  GOOGLE_CLIENTS,
  normalizeGoogleClient,
  normalizeGoogleEndpoint,
} from "./providers/googleProtocol";
import { normalizeChatCompletionsEndpoint } from "./providers/openaiProtocol";
import { buildLanguageDirective } from "./providers/prompts";
import type { ProviderId } from "./providers/types";
import {
  DEFAULT_DISPLAY_MODE,
  normalizeDisplayMode,
  type DisplayMode,
} from "./displayMode";
import {
  buildGlossaryDirective,
  glossaryHash,
  parseGlossary,
  type GlossaryEntry,
} from "./glossary";
import {
  DEFAULT_SHORTCUT,
  isValidShortcut,
  normalizeShortcut,
  parseShortcut,
  type ShortcutSpec,
} from "./shortcut";
import { logError, setLogSecretsProvider } from "./utils/log";
import { SECRET_PREFS, getSecret, setSecret } from "./secrets";

export type { AppearanceSettings } from "./appearance";
export type { DisplayMode } from "./displayMode";
export { DEFAULT_AZURE_ENDPOINT, DEFAULT_GOOGLE_BASE_URL, DEFAULT_DISPLAY_MODE };

const BASE = "interlinear";


export type TranslationEngine = ProviderId;

export const DEFAULT_OLLAMA_URL = "http://127.0.0.1:11434";
export const DEFAULT_OLLAMA_MODEL = "gpt-oss:20b";
export const DEFAULT_OPENAI_ENDPOINT = "http://127.0.0.1:11434/v1/chat/completions";
export const DEFAULT_OPENAI_MODEL = "gpt-oss:20b";
export const DEFAULT_OPENAI_TEMPERATURE = 0.2;
export const DEFAULT_CLAUDE_MODEL = "claude-sonnet-4-5";
export const DEFAULT_CLAUDE_TEMPERATURE = 0.2;
export const DEFAULT_CLAUDE_MAX_TOKENS = 4096;
export const DEFAULT_GEMINI_TEMPERATURE = 0.2;
export { DEFAULT_GEMINI_MODEL };
export const DEFAULT_OPENAI_PROMPT = `你是学术论文翻译专家。把用户提供的段落准确翻译为指定的目标语言。

要求：
1. 只输出译文本身，不要解释、总结、致谢或添加原文没有的内容。
2. 不要输出任何包裹标签（如 <answer>）、代码块围栏、标题，也不要以“译文：”或“Translation:”开头。
3. 保持学术语体，术语使用领域通行译法并前后一致。
4. 原样保留数字、单位、公式、变量、基因/蛋白/药物名称、文献引用和图表编号。
5. ⟦IL0⟧ 这类形如“⟦IL数字⟧”的占位符代表已保护的内容，必须逐字保留、编号不变、位置不变。
6. 若原文含 [[BRSEG_0000]] 这类分段标记，必须逐字保留并保持顺序，不得翻译、删除或合并段落。
7. 被标记分隔的段落逐段翻译，输出顺序与输入一致；一句原文对应一句译文，不要擅自合并或拆分句子。`;
export const DEFAULT_OLLAMA_PROMPT = DEFAULT_OPENAI_PROMPT;
export const DEFAULT_SOURCE_LANGUAGE = "auto";
export const DEFAULT_TARGET_LANGUAGE = "zh-CN";
export const SOURCE_LANGUAGES = [
  "auto",
  "en",
  "zh-CN",
  "zh-TW",
  "ja",
  "ko",
  "fr",
  "de",
  "es",
  "ru",
  "pt",
  "it",
  "ar",
  "hi",
] as const;
export const TARGET_LANGUAGES = SOURCE_LANGUAGES.filter(
  (code) => code !== "auto",
) as readonly string[];
/**
 * Selectable free translation services. `auto` rotates through the healthy
 * Google client pools first, then Microsoft Edge, then MyMemory and a
 * user-supplied LibreTranslate instance. A specific value pins the run to that
 * service.
 */
export const FREE_BACKENDS = [
  "auto",
  "google:it",
  "google:at",
  "google:gtx",
  "google:dict-chrome-ex",
  "google:firefox-a",
  "alibaba",
  "azure",
  "microsoft",
  "mymemory",
  "libretranslate",
  "custom",
] as const;
export type FreeBackendId = (typeof FREE_BACKENDS)[number];
export const DEFAULT_FREE_BACKEND: FreeBackendId = "mymemory";
export const DEFAULT_FREE_AUTO_FALLBACK = true;
export const DEFAULT_LIBRE_TRANSLATE_URL = "";
export const DEFAULT_MYMEMORY_URL = "https://api.mymemory.translated.net/get";
export const DEFAULT_FREE_GOOGLE_MIRRORS = "";
export const DEFAULT_FREE_CUSTOM_URL = "";
export const DEFAULT_FREE_CUSTOM_RESULT_PATH = "responseData.translatedText";
export const DEFAULT_AZURE_REGION = "";

/** Extra gateway pools are generated at runtime, e.g. `google-m1:gtx`. */
export function isMirrorBackendId(value: string): boolean {
  return /^google-m\d+:[a-z0-9-]+$/iu.test(String(value || "").trim());
}
export { DEFAULT_GOOGLE_CLIENT, GOOGLE_CLIENTS };

export const DEFAULT_REQUEST_GAP_MS = 250;
export const DEFAULT_MAX_CONCURRENT = 2;
export const DEFAULT_MAX_CHARS_PER_REQUEST = 2800;
export const DEFAULT_MAX_BATCH_PARAGRAPHS = 6;
export const DEFAULT_MAX_CONSECUTIVE_ERRORS = 3;
export const DEFAULT_REQUEST_TIMEOUT_MS = 60000;
export const DEFAULT_SKIP_LAST_PAGES = 1;
export const DEFAULT_SHORTCUT_ENABLED = true;
export { DEFAULT_SHORTCUT };

const ENGINE_PREF = `${BASE}.engine`;
const OLLAMA_URL_PREF = `${BASE}.ollama.url`;
const OLLAMA_MODEL_PREF = `${BASE}.ollama.model`;
const OLLAMA_PROMPT_PREF = `${BASE}.ollama.prompt`;
const GOOGLE_BASE_URL_PREF = `${BASE}.google.baseUrl`;
const FREE_BACKEND_PREF = `${BASE}.free.backend`;
const FREE_AUTO_FALLBACK_PREF = `${BASE}.free.autoFallback`;
const FREE_GOOGLE_CLIENT_PREF = `${BASE}.free.googleClient`;
const FREE_MYMEMORY_EMAIL_PREF = `${BASE}.free.myMemoryEmail`;
const FREE_MYMEMORY_URL_PREF = `${BASE}.free.myMemoryUrl`;
const FREE_LIBRE_URL_PREF = `${BASE}.free.libreTranslateUrl`;
const FREE_GOOGLE_MIRRORS_PREF = `${BASE}.free.googleMirrors`;
const FREE_CUSTOM_URL_PREF = `${BASE}.free.customUrl`;
const FREE_CUSTOM_RESULT_PATH_PREF = `${BASE}.free.customResultPath`;
const AZURE_REGION_PREF = `${BASE}.azure.region`;
const AZURE_ENDPOINT_PREF = `${BASE}.azure.endpoint`;
const LIBRE_API_KEY_PREF = SECRET_PREFS.libreTranslate;
const OPENAI_ENDPOINT_PREF = `${BASE}.openai.endpoint`;
const OPENAI_MODEL_PREF = `${BASE}.openai.model`;
const OPENAI_API_KEY_PREF = SECRET_PREFS.openai;
const OPENAI_PROMPT_PREF = `${BASE}.openai.prompt`;
const OPENAI_TEMPERATURE_PREF = `${BASE}.openai.temperature`;
const CLAUDE_ENDPOINT_PREF = `${BASE}.claude.endpoint`;
const CLAUDE_MODEL_PREF = `${BASE}.claude.model`;
const CLAUDE_API_KEY_PREF = SECRET_PREFS.claude;
const CLAUDE_PROMPT_PREF = `${BASE}.claude.prompt`;
const CLAUDE_TEMPERATURE_PREF = `${BASE}.claude.temperature`;
const GEMINI_BASE_URL_PREF = `${BASE}.gemini.baseUrl`;
const GEMINI_MODEL_PREF = `${BASE}.gemini.model`;
const GEMINI_API_KEY_PREF = SECRET_PREFS.gemini;
const GEMINI_PROMPT_PREF = `${BASE}.gemini.prompt`;
const GEMINI_TEMPERATURE_PREF = `${BASE}.gemini.temperature`;
const LANGUAGE_SOURCE_PREF = `${BASE}.language.source`;
const LANGUAGE_TARGET_PREF = `${BASE}.language.target`;
const REQUEST_GAP_PREF = `${BASE}.requestGapMs`;
const MAX_CONCURRENT_PREF = `${BASE}.maxConcurrent`;
const MAX_CHARS_PREF = `${BASE}.maxCharsPerRequest`;
const MAX_BATCH_PARAGRAPHS_PREF = `${BASE}.maxBatchParagraphs`;
const MAX_ERRORS_PREF = `${BASE}.maxConsecutiveErrors`;
const REQUEST_TIMEOUT_PREF = `${BASE}.requestTimeoutMs`;
const SKIP_LAST_PAGES_PREF = `${BASE}.skipLastPages`;
const SHORTCUT_ENABLED_PREF = `${BASE}.interaction.shortcutEnabled`;
const SHORTCUT_PREF = `${BASE}.interaction.shortcut`;
const APPEARANCE_FONT_SIZE_PREF = `${BASE}.appearance.fontSize`;
const APPEARANCE_COLOR_PREF = `${BASE}.appearance.color`;
const APPEARANCE_FONT_FAMILY_PREF = `${BASE}.appearance.fontFamily`;
const APPEARANCE_LINE_HEIGHT_PREF = `${BASE}.appearance.lineHeightPercent`;
const APPEARANCE_PARAGRAPH_SPACING_PREF = `${BASE}.appearance.paragraphSpacing`;
const APPEARANCE_BACKGROUND_PREF = `${BASE}.appearance.background`;
const APPEARANCE_THEME_PREF = `${BASE}.appearance.theme`;
const APPEARANCE_UNDERLINE_PREF = `${BASE}.appearance.underline`;
const APPEARANCE_UNDERLINE_COLOR_PREF = `${BASE}.appearance.underlineColor`;
const APPEARANCE_RIBBON_PREF = `${BASE}.appearance.ribbon`;
const APPEARANCE_RIBBON_COLOR_PREF = `${BASE}.appearance.ribbonColor`;
const SCOPE_TITLES_PREF = `${BASE}.scope.titles`;
const SCOPE_CAPTIONS_PREF = `${BASE}.scope.captions`;
const SCOPE_LIST_ITEMS_PREF = `${BASE}.scope.listItems`;
const SCOPE_NOTES_PREF = `${BASE}.scope.notes`;
const SCOPE_BODY_PREF = `${BASE}.scope.body`;
const TOGGLE_SHORTCUT_ENABLED_PREF = `${BASE}.interaction.toggleShortcutEnabled`;
const TOGGLE_SHORTCUT_PREF = `${BASE}.interaction.toggleShortcut`;
const DISPLAY_SHORTCUT_ENABLED_PREF = `${BASE}.interaction.displayShortcutEnabled`;
const DISPLAY_SHORTCUT_PREF = `${BASE}.interaction.displayShortcut`;
const AUTO_TRANSLATE_ON_OPEN_PREF = `${BASE}.interaction.autoTranslateOnOpen`;
const APPEARANCE_V2_PREF = `${BASE}.appearance.v2`;
const APPEARANCE_SCHEMA_PREF = `${BASE}.appearance.schema`;
const APPEARANCE_SCHEMA_VERSION = 3;
const APPEARANCE_PRESETS_PREF = `${BASE}.appearance.presets`;
const FONT_FAVORITES_PREF = `${BASE}.appearance.fontFavorites`;
const FONT_DETECTION_PREF = `${BASE}.appearance.fontDetection`;
const RECENT_COLORS_PREF = `${BASE}.appearance.recentColors`;
const SAVED_COLORS_PREF = `${BASE}.appearance.savedColors`;
const DISPLAY_MODE_PREF = `${BASE}.displayMode`;
const HOVER_HIGHLIGHT_PREF = `${BASE}.reader.hoverHighlight`;
const SELECTION_HIGHLIGHT_PREF = `${BASE}.reader.selectionHighlight`;
const SYNC_TABS_PREF = `${BASE}.reader.syncTabs`;
const GLOSSARY_PREF = `${BASE}.glossary`;

function getStringPref(key: string, fallback: string): string {
  const value = getPref(key);
  return typeof value === "string" && value.trim() ? value.trim() : fallback;
}

function getRawStringPref(key: string): string {
  const value = getPref(key);
  return typeof value === "string" ? value : "";
}

function setStringPref(key: string, value: string): void {
  setPref(key, value);
}

function getBoolPref(key: string, fallback: boolean): boolean {
  const value = getPref(key);
  return typeof value === "boolean" ? value : fallback;
}

function setBoolPref(key: string, value: boolean): void {
  setPref(key, !!value);
}

function getNumberPref(key: string, fallback: number, min: number, max: number): number {
  const raw = getPref(key);
  if (raw === undefined || raw === null || raw === "") return fallback;
  const value = Number(raw);
  if (!Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, Math.round(value)));
}

function setNumberPref(key: string, value: number, min: number, max: number): void {
  const normalized = Math.min(max, Math.max(min, Math.round(value)));
  setPref(key, normalized);
}

export function getEngine(): TranslationEngine {
  const value = getStringPref(ENGINE_PREF, "google");
  return value === "ollama" ||
    value === "openai" ||
    value === "claude" ||
    value === "gemini"
    ? value
    : "google";
}

export function setEngine(engine: TranslationEngine): void {
  setStringPref(ENGINE_PREF, engine);
}

export function getSourceLanguage(): string {
  const value = getStringPref(LANGUAGE_SOURCE_PREF, DEFAULT_SOURCE_LANGUAGE);
  return (SOURCE_LANGUAGES as readonly string[]).includes(value)
    ? value
    : DEFAULT_SOURCE_LANGUAGE;
}

export function setSourceLanguage(language: string): void {
  setStringPref(
    LANGUAGE_SOURCE_PREF,
    (SOURCE_LANGUAGES as readonly string[]).includes(language)
      ? language
      : DEFAULT_SOURCE_LANGUAGE,
  );
}

export function getTargetLanguage(): string {
  const value = getStringPref(LANGUAGE_TARGET_PREF, DEFAULT_TARGET_LANGUAGE);
  return TARGET_LANGUAGES.includes(value) ? value : DEFAULT_TARGET_LANGUAGE;
}

export function setTargetLanguage(language: string): void {
  setStringPref(
    LANGUAGE_TARGET_PREF,
    TARGET_LANGUAGES.includes(language) ? language : DEFAULT_TARGET_LANGUAGE,
  );
}

export function getOllamaURL(): string {
  return getStringPref(OLLAMA_URL_PREF, DEFAULT_OLLAMA_URL).replace(/\/+$/, "");
}

export function setOllamaURL(url: string): void {
  setStringPref(OLLAMA_URL_PREF, url.trim().replace(/\/+$/, "") || DEFAULT_OLLAMA_URL);
}

export function getOllamaModel(): string {
  return getStringPref(OLLAMA_MODEL_PREF, DEFAULT_OLLAMA_MODEL);
}

export function setOllamaModel(model: string): void {
  setStringPref(OLLAMA_MODEL_PREF, model.trim() || DEFAULT_OLLAMA_MODEL);
}

export function getOllamaPrompt(): string {
  return getRawStringPref(OLLAMA_PROMPT_PREF).trim() || DEFAULT_OLLAMA_PROMPT;
}

export function setOllamaPrompt(prompt: string): void {
  setStringPref(OLLAMA_PROMPT_PREF, prompt.trim() || DEFAULT_OLLAMA_PROMPT);
}

export function getOllamaSystemPrompt(): string {
  return appendGlossaryDirective(`${getOllamaPrompt()}\n\n${buildLanguageDirective(
    getSourceLanguage(),
    getTargetLanguage(),
  )}`);
}

export function getGoogleBaseURL(): string {
  return getStringPref(GOOGLE_BASE_URL_PREF, DEFAULT_GOOGLE_BASE_URL);
}

export function setGoogleBaseURL(url: string): void {
  setStringPref(GOOGLE_BASE_URL_PREF, url.trim() || DEFAULT_GOOGLE_BASE_URL);
}

export function getFreeBackend(): string {
  const raw = getStringPref(FREE_BACKEND_PREF, DEFAULT_FREE_BACKEND).trim();
  return (FREE_BACKENDS as readonly string[]).includes(raw) || isMirrorBackendId(raw)
    ? raw
    : DEFAULT_FREE_BACKEND;
}

export function setFreeBackend(value: string): void {
  const raw = value.trim();
  const valid =
    (FREE_BACKENDS as readonly string[]).includes(raw) || isMirrorBackendId(raw)
      ? raw
      : DEFAULT_FREE_BACKEND;
  setStringPref(FREE_BACKEND_PREF, valid);
}

export function getFreeAutoFallback(): boolean {
  return getBoolPref(FREE_AUTO_FALLBACK_PREF, DEFAULT_FREE_AUTO_FALLBACK);
}

export function setFreeAutoFallback(value: boolean): void {
  setBoolPref(FREE_AUTO_FALLBACK_PREF, value);
}

export function getGoogleClient(): string {
  return normalizeGoogleClient(getStringPref(FREE_GOOGLE_CLIENT_PREF, DEFAULT_GOOGLE_CLIENT));
}

export function setGoogleClient(value: string): void {
  setStringPref(FREE_GOOGLE_CLIENT_PREF, normalizeGoogleClient(value));
}

/** Optional contact address raises MyMemory's anonymous daily quota. */
export function getMyMemoryEmail(): string {
  return getStringPref(FREE_MYMEMORY_EMAIL_PREF, "");
}

export function setMyMemoryEmail(value: string): void {
  setStringPref(FREE_MYMEMORY_EMAIL_PREF, value.trim());
}

export function getMyMemoryURL(): string {
  return getStringPref(FREE_MYMEMORY_URL_PREF, DEFAULT_MYMEMORY_URL);
}

export function setMyMemoryURL(value: string): void {
  setStringPref(FREE_MYMEMORY_URL_PREF, value.trim() || DEFAULT_MYMEMORY_URL);
}

export function getLibreTranslateURL(): string {
  return getStringPref(FREE_LIBRE_URL_PREF, DEFAULT_LIBRE_TRANSLATE_URL);
}

export function setLibreTranslateURL(value: string): void {
  setStringPref(FREE_LIBRE_URL_PREF, value.trim());
}

/**
 * Extra Google gateway hosts (one per line). Each one contributes its own set
 * of client quota pools, which is what makes a long run survive an IP-level
 * throttle on the default host. Empty by default for backwards compatibility.
 */
export function getFreeGoogleMirrors(): string {
  return getStringPref(FREE_GOOGLE_MIRRORS_PREF, DEFAULT_FREE_GOOGLE_MIRRORS);
}

export function setFreeGoogleMirrors(value: string): void {
  setStringPref(FREE_GOOGLE_MIRRORS_PREF, value.trim());
}

/** GET URL template with `{text}`, `{from}`, `{to}` placeholders. */
export function getFreeCustomURL(): string {
  return getStringPref(FREE_CUSTOM_URL_PREF, DEFAULT_FREE_CUSTOM_URL);
}

export function setFreeCustomURL(value: string): void {
  setStringPref(FREE_CUSTOM_URL_PREF, value.trim());
}

/** Dotted path into the JSON answer; empty means the answer is plain text. */
export function getFreeCustomResultPath(): string {
  return getStringPref(FREE_CUSTOM_RESULT_PATH_PREF, DEFAULT_FREE_CUSTOM_RESULT_PATH);
}

export function setFreeCustomResultPath(value: string): void {
  setStringPref(FREE_CUSTOM_RESULT_PATH_PREF, value.trim());
}

export function getLibreTranslateApiKey(): string {
  return getSecret(LIBRE_API_KEY_PREF).trim();
}

export function setLibreTranslateApiKey(value: string): void {
  setSecret(LIBRE_API_KEY_PREF, value);
}

/** Alibaba AccessKey ID; stored as a secret because it pairs with the secret. */
export function getAlibabaAccessKeyId(): string {
  return getSecret(SECRET_PREFS.alibabaAccessKeyId).trim();
}

export function setAlibabaAccessKeyId(value: string): void {
  setSecret(SECRET_PREFS.alibabaAccessKeyId, value);
}

export function getAlibabaAccessKeySecret(): string {
  return getSecret(SECRET_PREFS.alibabaAccessKeySecret).trim();
}

export function setAlibabaAccessKeySecret(value: string): void {
  setSecret(SECRET_PREFS.alibabaAccessKeySecret, value);
}

export function getAzureApiKey(): string {
  return getSecret(SECRET_PREFS.azure).trim();
}

export function setAzureApiKey(value: string): void {
  setSecret(SECRET_PREFS.azure, value);
}

/** Empty is valid for a global Translator resource; regional ones need it. */
export function getAzureRegion(): string {
  return getStringPref(AZURE_REGION_PREF, DEFAULT_AZURE_REGION);
}

export function setAzureRegion(value: string): void {
  setStringPref(AZURE_REGION_PREF, value.trim());
}

export function getAzureEndpoint(): string {
  return getStringPref(AZURE_ENDPOINT_PREF, DEFAULT_AZURE_ENDPOINT).replace(
    /\/+$/u,
    "",
  );
}

export function setAzureEndpoint(value: string): void {
  setStringPref(
    AZURE_ENDPOINT_PREF,
    value.trim().replace(/\/+$/u, "") || DEFAULT_AZURE_ENDPOINT,
  );
}

export function getOpenAIEndpoint(): string {
  return getStringPref(OPENAI_ENDPOINT_PREF, DEFAULT_OPENAI_ENDPOINT);
}

export function setOpenAIEndpoint(endpoint: string): void {
  setStringPref(
    OPENAI_ENDPOINT_PREF,
    normalizeChatCompletionsEndpoint(endpoint) || DEFAULT_OPENAI_ENDPOINT,
  );
}

export function getOpenAIModel(): string {
  return getStringPref(OPENAI_MODEL_PREF, DEFAULT_OPENAI_MODEL);
}

export function setOpenAIModel(model: string): void {
  setStringPref(OPENAI_MODEL_PREF, model.trim() || DEFAULT_OPENAI_MODEL);
}

export function getOpenAIApiKey(): string {
  return getSecret(OPENAI_API_KEY_PREF).trim();
}

export function setOpenAIApiKey(apiKey: string): void {
  // Encryption and persistence live in secrets.ts; this stays synchronous for
  // the provider config builders and the settings form.
  setSecret(OPENAI_API_KEY_PREF, apiKey);
}

export function getOpenAIPrompt(): string {
  return (
    getRawStringPref(OPENAI_PROMPT_PREF).trim() || DEFAULT_OPENAI_PROMPT
  );
}

export function setOpenAIPrompt(prompt: string): void {
  setStringPref(OPENAI_PROMPT_PREF, prompt.trim() || DEFAULT_OPENAI_PROMPT);
}

export function getOpenAITemperature(): number {
  const value = Number(getStringPref(OPENAI_TEMPERATURE_PREF, String(DEFAULT_OPENAI_TEMPERATURE)));
  if (!Number.isFinite(value)) return DEFAULT_OPENAI_TEMPERATURE;
  return Math.min(2, Math.max(0, value));
}

export function setOpenAITemperature(value: number): void {
  const normalized = Number.isFinite(value)
    ? Math.min(2, Math.max(0, value))
    : DEFAULT_OPENAI_TEMPERATURE;
  setStringPref(OPENAI_TEMPERATURE_PREF, String(normalized));
}

/** The user-editable prompt plus the languages selected for this run. */
export function getOpenAISystemPrompt(): string {
  return appendGlossaryDirective(`${getOpenAIPrompt()}\n\n${buildLanguageDirective(
    getSourceLanguage(),
    getTargetLanguage(),
  )}`);
}

export function getClaudeEndpoint(): string {
  return getStringPref(CLAUDE_ENDPOINT_PREF, DEFAULT_CLAUDE_ENDPOINT);
}

export function setClaudeEndpoint(endpoint: string): void {
  setStringPref(
    CLAUDE_ENDPOINT_PREF,
    normalizeClaudeEndpoint(endpoint) || DEFAULT_CLAUDE_ENDPOINT,
  );
}

export function getClaudeModel(): string {
  return getStringPref(CLAUDE_MODEL_PREF, DEFAULT_CLAUDE_MODEL);
}

export function setClaudeModel(model: string): void {
  setStringPref(CLAUDE_MODEL_PREF, model.trim() || DEFAULT_CLAUDE_MODEL);
}

export function getClaudeApiKey(): string {
  return getSecret(CLAUDE_API_KEY_PREF).trim();
}

export function setClaudeApiKey(apiKey: string): void {
  setSecret(CLAUDE_API_KEY_PREF, apiKey);
}

export function getClaudePrompt(): string {
  return getRawStringPref(CLAUDE_PROMPT_PREF).trim() || DEFAULT_OPENAI_PROMPT;
}

export function setClaudePrompt(prompt: string): void {
  setStringPref(CLAUDE_PROMPT_PREF, prompt.trim() || DEFAULT_OPENAI_PROMPT);
}

export function getClaudeTemperature(): number {
  const value = Number(
    getStringPref(CLAUDE_TEMPERATURE_PREF, String(DEFAULT_CLAUDE_TEMPERATURE)),
  );
  if (!Number.isFinite(value)) return DEFAULT_CLAUDE_TEMPERATURE;
  return Math.min(1, Math.max(0, value));
}

export function setClaudeTemperature(value: number): void {
  const normalized = Number.isFinite(value)
    ? Math.min(1, Math.max(0, value))
    : DEFAULT_CLAUDE_TEMPERATURE;
  setStringPref(CLAUDE_TEMPERATURE_PREF, String(normalized));
}

export function getClaudeSystemPrompt(): string {
  return appendGlossaryDirective(`${getClaudePrompt()}\n\n${buildLanguageDirective(
    getSourceLanguage(),
    getTargetLanguage(),
  )}`);
}

export function getGeminiBaseURL(): string {
  return getStringPref(GEMINI_BASE_URL_PREF, DEFAULT_GEMINI_BASE_URL).replace(
    /\/+$/u,
    "",
  );
}

export function setGeminiBaseURL(url: string): void {
  setStringPref(
    GEMINI_BASE_URL_PREF,
    url.trim().replace(/\/+$/u, "") || DEFAULT_GEMINI_BASE_URL,
  );
}

export function getGeminiModel(): string {
  return (
    normalizeGeminiModel(getStringPref(GEMINI_MODEL_PREF, DEFAULT_GEMINI_MODEL)) ||
    DEFAULT_GEMINI_MODEL
  );
}

export function setGeminiModel(model: string): void {
  setStringPref(
    GEMINI_MODEL_PREF,
    normalizeGeminiModel(model) || DEFAULT_GEMINI_MODEL,
  );
}

export function getGeminiApiKey(): string {
  return getSecret(GEMINI_API_KEY_PREF).trim();
}

export function setGeminiApiKey(apiKey: string): void {
  setSecret(GEMINI_API_KEY_PREF, apiKey);
}

// Error messages and debug output must never carry a key this session holds in
// memory. The logger calls this lazily, so rotating a key needs no re-wiring.
setLogSecretsProvider(() => [
  getOpenAIApiKey(),
  getClaudeApiKey(),
  getGeminiApiKey(),
  getLibreTranslateApiKey(),
  getAlibabaAccessKeyId(),
  getAlibabaAccessKeySecret(),
  getAzureApiKey(),
]);

export function getGeminiPrompt(): string {
  return getRawStringPref(GEMINI_PROMPT_PREF).trim() || DEFAULT_OPENAI_PROMPT;
}

export function setGeminiPrompt(prompt: string): void {
  setStringPref(GEMINI_PROMPT_PREF, prompt.trim() || DEFAULT_OPENAI_PROMPT);
}

export function getGeminiTemperature(): number {
  const value = Number(
    getStringPref(GEMINI_TEMPERATURE_PREF, String(DEFAULT_GEMINI_TEMPERATURE)),
  );
  if (!Number.isFinite(value)) return DEFAULT_GEMINI_TEMPERATURE;
  return Math.min(2, Math.max(0, value));
}

export function setGeminiTemperature(value: number): void {
  const normalized = Number.isFinite(value)
    ? Math.min(2, Math.max(0, value))
    : DEFAULT_GEMINI_TEMPERATURE;
  setStringPref(GEMINI_TEMPERATURE_PREF, String(normalized));
}

export function getGeminiSystemPrompt(): string {
  return appendGlossaryDirective(`${getGeminiPrompt()}\n\n${buildLanguageDirective(
    getSourceLanguage(),
    getTargetLanguage(),
  )}`);
}

export function getRequestGapMs(): number {
  return getNumberPref(REQUEST_GAP_PREF, DEFAULT_REQUEST_GAP_MS, 0, 5000);
}

export function setRequestGapMs(value: number): void {
  setNumberPref(REQUEST_GAP_PREF, value, 0, 5000);
}

export function getMaxConcurrent(): number {
  return getNumberPref(MAX_CONCURRENT_PREF, DEFAULT_MAX_CONCURRENT, 1, 3);
}

export function setMaxConcurrent(value: number): void {
  setNumberPref(MAX_CONCURRENT_PREF, value, 1, 3);
}

export function getMaxCharsPerRequest(): number {
  return getNumberPref(MAX_CHARS_PREF, DEFAULT_MAX_CHARS_PER_REQUEST, 500, 8000);
}

export function setMaxCharsPerRequest(value: number): void {
  setNumberPref(MAX_CHARS_PREF, value, 500, 8000);
}

export function getMaxBatchParagraphs(): number {
  return getNumberPref(MAX_BATCH_PARAGRAPHS_PREF, DEFAULT_MAX_BATCH_PARAGRAPHS, 1, 12);
}

export function setMaxBatchParagraphs(value: number): void {
  setNumberPref(MAX_BATCH_PARAGRAPHS_PREF, value, 1, 12);
}

export function getMaxConsecutiveErrors(): number {
  return getNumberPref(MAX_ERRORS_PREF, DEFAULT_MAX_CONSECUTIVE_ERRORS, 1, 20);
}

export function setMaxConsecutiveErrors(value: number): void {
  setNumberPref(MAX_ERRORS_PREF, value, 1, 20);
}

export function getRequestTimeoutMs(): number {
  return getNumberPref(REQUEST_TIMEOUT_PREF, DEFAULT_REQUEST_TIMEOUT_MS, 5000, 300000);
}

export function setRequestTimeoutMs(value: number): void {
  setNumberPref(REQUEST_TIMEOUT_PREF, value, 5000, 300000);
}

export function getSkipLastPages(): number {
  return getNumberPref(SKIP_LAST_PAGES_PREF, DEFAULT_SKIP_LAST_PAGES, 0, 50);
}

export function setSkipLastPages(value: number): void {
  setNumberPref(SKIP_LAST_PAGES_PREF, value, 0, 50);
}

export const DEFAULT_TOGGLE_SHORTCUT = "Alt+Shift+T";
export const DEFAULT_DISPLAY_SHORTCUT = "Alt+Shift+D";
export type AutoTranslateOnOpen = "off" | "cached" | "always";

function normalizeShortcutOrDefault(raw: string, fallback: string): string {
  const normalized = normalizeShortcut(raw);
  return isValidShortcut(normalized) ? normalized : fallback;
}

export function getToggleShortcutEnabled(): boolean {
  return getBoolPref(TOGGLE_SHORTCUT_ENABLED_PREF, false);
}
export function setToggleShortcutEnabled(value: boolean): void {
  setBoolPref(TOGGLE_SHORTCUT_ENABLED_PREF, value);
}
export function getToggleShortcut(): string {
  return normalizeShortcutOrDefault(
    getRawStringPref(TOGGLE_SHORTCUT_PREF),
    DEFAULT_TOGGLE_SHORTCUT,
  );
}
export function setToggleShortcut(value: string): void {
  setStringPref(
    TOGGLE_SHORTCUT_PREF,
    normalizeShortcutOrDefault(value, DEFAULT_TOGGLE_SHORTCUT),
  );
}
export function getDisplayShortcutEnabled(): boolean {
  return getBoolPref(DISPLAY_SHORTCUT_ENABLED_PREF, false);
}
export function setDisplayShortcutEnabled(value: boolean): void {
  setBoolPref(DISPLAY_SHORTCUT_ENABLED_PREF, value);
}
export function getDisplayShortcut(): string {
  return normalizeShortcutOrDefault(
    getRawStringPref(DISPLAY_SHORTCUT_PREF),
    DEFAULT_DISPLAY_SHORTCUT,
  );
}
export function setDisplayShortcut(value: string): void {
  setStringPref(
    DISPLAY_SHORTCUT_PREF,
    normalizeShortcutOrDefault(value, DEFAULT_DISPLAY_SHORTCUT),
  );
}
export function getAutoTranslateOnOpen(): AutoTranslateOnOpen {
  const value = getRawStringPref(AUTO_TRANSLATE_ON_OPEN_PREF);
  return value === "cached" || value === "always" ? value : "off";
}
export function setAutoTranslateOnOpen(value: string): void {
  setStringPref(
    AUTO_TRANSLATE_ON_OPEN_PREF,
    value === "cached" || value === "always" ? value : "off",
  );
}

export function getShortcutEnabled(): boolean {
  return getBoolPref(SHORTCUT_ENABLED_PREF, DEFAULT_SHORTCUT_ENABLED);
}

export function setShortcutEnabled(value: boolean): void {
  setBoolPref(SHORTCUT_ENABLED_PREF, value);
}

export function getShortcut(): string {
  return normalizeShortcut(getRawStringPref(SHORTCUT_PREF), DEFAULT_SHORTCUT, {
    allowPlainKey: true,
  });
}

export function setShortcut(value: string): void {
  setStringPref(
    SHORTCUT_PREF,
    normalizeShortcut(value, DEFAULT_SHORTCUT, { allowPlainKey: true }),
  );
}

export function getShortcutSpec(): ShortcutSpec | null {
  return parseShortcut(getShortcut(), { allowPlainKey: true });
}

export function getAppearance(): AppearanceSettings {
  const stored = getRawStringPref(APPEARANCE_V2_PREF);
  if (stored) {
    try {
      const parsed = JSON.parse(stored);
      if (parsed && typeof parsed === "object") {
        return normalizeAppearance(parsed as Partial<AppearanceSettings>);
      }
    } catch (_) {
      // Fall through to the legacy per-field prefs.
    }
  }
  return normalizeAppearance({
    fontSize: getNumberPref(APPEARANCE_FONT_SIZE_PREF, 16, FONT_SIZE_MIN, FONT_SIZE_MAX),
    color: getRawStringPref(APPEARANCE_COLOR_PREF),
    fontFamily: getRawStringPref(APPEARANCE_FONT_FAMILY_PREF),
    lineHeight: getNumberPref(APPEARANCE_LINE_HEIGHT_PREF, 175, 100, 250) / 100,
    paragraphSpacing: getNumberPref(APPEARANCE_PARAGRAPH_SPACING_PREF, 125, 0, 300) / 100,
    background: getRawStringPref(APPEARANCE_BACKGROUND_PREF),
    theme: getRawStringPref(APPEARANCE_THEME_PREF) as AppearanceSettings["theme"],
    underline: getBoolPref(APPEARANCE_UNDERLINE_PREF, false),
    underlineColor: getRawStringPref(APPEARANCE_UNDERLINE_COLOR_PREF),
    ribbon: getBoolPref(APPEARANCE_RIBBON_PREF, DEFAULT_APPEARANCE.ribbon),
    ribbonColor: getRawStringPref(APPEARANCE_RIBBON_COLOR_PREF),
  });
}

export function setAppearance(input: Partial<AppearanceSettings>): void {
  const current = getAppearance();
  const merged = { ...current, ...input };
  // Legacy callers only send the flat fields. Translate them into colors so
  // normalizeAppearance does not keep the previous structured mode.
  if (input.colors === undefined) {
    const colors = { ...current.colors };
    const applyLegacy = (role: ColorRole, value: string | undefined) => {
      if (value !== undefined) colors[role] = normalizeThemeColor(value);
    };
    applyLegacy("text", input.color);
    applyLegacy("background", input.background);
    applyLegacy("underline", input.underlineColor);
    applyLegacy("ribbon", input.ribbonColor);
    merged.colors = colors;
  }
  // A caller that only changes the CSS font-family string still gets a
  // structured stack, so the next read and the stack UI agree.
  if (input.fontFamily !== undefined && input.fontStack === undefined) {
    merged.fontStack = parseFontStack(input.fontFamily);
    merged.fontFamily = buildFontStack(merged.fontStack);
  }
  const settings = normalizeAppearance(merged);
  setNumberPref(APPEARANCE_FONT_SIZE_PREF, settings.fontSize, FONT_SIZE_MIN, FONT_SIZE_MAX);
  setStringPref(APPEARANCE_COLOR_PREF, settings.color);
  setStringPref(APPEARANCE_FONT_FAMILY_PREF, settings.fontFamily);
  setNumberPref(
    APPEARANCE_LINE_HEIGHT_PREF,
    Math.round(settings.lineHeight * 100),
    100,
    250,
  );
  setNumberPref(
    APPEARANCE_PARAGRAPH_SPACING_PREF,
    Math.round(settings.paragraphSpacing * 100),
    0,
    300,
  );
  setStringPref(APPEARANCE_BACKGROUND_PREF, settings.background);
  setStringPref(APPEARANCE_THEME_PREF, settings.theme);
  setBoolPref(APPEARANCE_UNDERLINE_PREF, settings.underline);
  setStringPref(APPEARANCE_UNDERLINE_COLOR_PREF, settings.underlineColor);
  setBoolPref(APPEARANCE_RIBBON_PREF, settings.ribbon);
  setStringPref(APPEARANCE_RIBBON_COLOR_PREF, settings.ribbonColor);
  setStringPref(APPEARANCE_V2_PREF, JSON.stringify(settings));
  setNumberPref(APPEARANCE_SCHEMA_PREF, APPEARANCE_SCHEMA_VERSION, 1, 99);
}

export function getAppearancePresets(): AppearancePreset[] {
  const stored = getRawStringPref(APPEARANCE_PRESETS_PREF);
  if (!stored) return [];
  try {
    return normalizeAppearancePresets(JSON.parse(stored));
  } catch (_) {
    return [];
  }
}

export function setAppearancePresets(presets: AppearancePreset[]): void {
  setStringPref(
    APPEARANCE_PRESETS_PREF,
    JSON.stringify(normalizeAppearancePresets(presets)),
  );
}

export function getFontFavorites(): string[] {
  const stored = getRawStringPref(FONT_FAVORITES_PREF);
  if (!stored) return [];
  try {
    return normalizeFontFavorites(JSON.parse(stored));
  } catch (_) {
    return [];
  }
}

export function setFontFavorites(value: readonly string[]): void {
  setStringPref(FONT_FAVORITES_PREF, JSON.stringify(normalizeFontFavorites(value)));
}

function readColorListPref(key: string, max: number): string[] {
  const stored = getRawStringPref(key);
  if (!stored || stored.length > COLOR_LIST_MAX_LENGTH) return [];
  try {
    return normalizeColorList(JSON.parse(stored), max);
  } catch (_) {
    return [];
  }
}

function writeColorListPref(key: string, colors: readonly string[], max: number): string[] {
  const normalized = normalizeColorList(colors, max);
  setStringPref(key, JSON.stringify(normalized));
  return normalized;
}

export function getRecentColors(): string[] {
  return readColorListPref(RECENT_COLORS_PREF, RECENT_COLORS_MAX);
}

export function setRecentColors(colors: readonly string[]): void {
  writeColorListPref(RECENT_COLORS_PREF, colors, RECENT_COLORS_MAX);
}

export function pushRecentColor(color: string): string[] {
  return writeColorListPref(
    RECENT_COLORS_PREF,
    pushColorUnique(getRecentColors(), color, RECENT_COLORS_MAX),
    RECENT_COLORS_MAX,
  );
}

export function getSavedColors(): string[] {
  return readColorListPref(SAVED_COLORS_PREF, SAVED_COLORS_MAX);
}

export function setSavedColors(colors: readonly string[]): void {
  writeColorListPref(SAVED_COLORS_PREF, colors, SAVED_COLORS_MAX);
}

export function addSavedColor(color: string): string[] {
  return writeColorListPref(
    SAVED_COLORS_PREF,
    pushColorUnique(getSavedColors(), color, SAVED_COLORS_MAX),
    SAVED_COLORS_MAX,
  );
}

export function removeSavedColor(color: string): string[] {
  const token = normalizeColorToken(color);
  if (!token) return getSavedColors();
  const remaining = getSavedColors().filter((entry) => entry !== token);
  return writeColorListPref(SAVED_COLORS_PREF, remaining, SAVED_COLORS_MAX);
}

export function getCachedFontDetection(): string[] | null {
  return parseFontDetectionCache(getRawStringPref(FONT_DETECTION_PREF));
}

export function setCachedFontDetection(fonts: readonly string[]): void {
  setStringPref(
    FONT_DETECTION_PREF,
    JSON.stringify({
      version: FONT_DETECTION_CACHE_VERSION,
      at: Date.now(),
      fonts: fonts.slice(0, FONT_DETECTION_CACHE_MAX_FONTS),
    }),
  );
}

export function clearCachedFontDetection(): void {
  try {
    clearPref(FONT_DETECTION_PREF);
  } catch (_) {
    // The preference may already have been removed.
  }
}

export function getScopeTitles(): boolean {
  return getBoolPref(SCOPE_TITLES_PREF, true);
}
export function setScopeTitles(value: boolean): void {
  setBoolPref(SCOPE_TITLES_PREF, value);
}
export function getScopeCaptions(): boolean {
  return getBoolPref(SCOPE_CAPTIONS_PREF, true);
}
export function setScopeCaptions(value: boolean): void {
  setBoolPref(SCOPE_CAPTIONS_PREF, value);
}
export function getScopeListItems(): boolean {
  return getBoolPref(SCOPE_LIST_ITEMS_PREF, true);
}
export function setScopeListItems(value: boolean): void {
  setBoolPref(SCOPE_LIST_ITEMS_PREF, value);
}
export function getScopeNotes(): boolean {
  return getBoolPref(SCOPE_NOTES_PREF, true);
}
export function setScopeNotes(value: boolean): void {
  setBoolPref(SCOPE_NOTES_PREF, value);
}
export function getScopeBody(): boolean {
  return getBoolPref(SCOPE_BODY_PREF, true);
}
export function setScopeBody(value: boolean): void {
  setBoolPref(SCOPE_BODY_PREF, value);
}

export function getDisplayMode(): DisplayMode {
  return normalizeDisplayMode(getRawStringPref(DISPLAY_MODE_PREF));
}

export function setDisplayMode(mode: string): void {
  setStringPref(DISPLAY_MODE_PREF, normalizeDisplayMode(mode));
}

/** Hovering a paragraph tints its counterpart in the other view. */
export function getHoverHighlightEnabled(): boolean {
  return getBoolPref(HOVER_HIGHLIGHT_PREF, true);
}

export function setHoverHighlightEnabled(enabled: boolean): void {
  setBoolPref(HOVER_HIGHLIGHT_PREF, enabled);
}

/** Selecting text tints the matching sentence of its translation. */
export function getSelectionHighlightEnabled(): boolean {
  return getBoolPref(SELECTION_HIGHLIGHT_PREF, true);
}

export function setSelectionHighlightEnabled(enabled: boolean): void {
  setBoolPref(SELECTION_HIGHLIGHT_PREF, enabled);
}

/** Keep two reader tabs of the same attachment on the same paragraph. */
export function getSyncReaderTabsEnabled(): boolean {
  return getBoolPref(SYNC_TABS_PREF, false);
}

export function setSyncReaderTabsEnabled(enabled: boolean): void {
  setBoolPref(SYNC_TABS_PREF, enabled);
}

export function getGlossaryText(): string {
  return getRawStringPref(GLOSSARY_PREF);
}

export function setGlossaryText(text: string): void {
  setStringPref(GLOSSARY_PREF, text.replace(/\r\n?/gu, "\n"));
}

let glossaryEntriesCache: { text: string; entries: GlossaryEntry[] } | null = null;

export function getGlossaryEntries(): GlossaryEntry[] {
  const text = getGlossaryText();
  if (glossaryEntriesCache?.text !== text) {
    glossaryEntriesCache = { text, entries: parseGlossary(text) };
  }
  return glossaryEntriesCache.entries;
}

export function getGlossaryDirective(): string {
  return buildGlossaryDirective(getGlossaryEntries());
}

export function getGlossaryHash(): string {
  return glossaryHash(getGlossaryEntries());
}

/** The glossary consumes prompt space only for LLM-backed providers. */
function appendGlossaryDirective(prompt: string): string {
  const directive = getGlossaryDirective();
  return directive ? `${prompt}\n\n${directive}` : prompt;
}

function glossaryTag(): string {
  const hash = getGlossaryHash();
  return hash ? `:g:${hash}` : "";
}

function hashTag(text: string): string {
  let result = 2166136261;
  for (let i = 0; i < text.length; i++) {
    result = Math.imul(result ^ text.charCodeAt(i), 16777619);
  }
  return (result >>> 0).toString(16);
}

function languageTag(): string {
  const source = getSourceLanguage();
  const target = getTargetLanguage();
  // Keep the historical tag for the default pair so existing caches still hit.
  return source === DEFAULT_SOURCE_LANGUAGE && target === DEFAULT_TARGET_LANGUAGE
    ? ""
    : `:${source}>${target}`;
}

export function getCacheEngineTag(): string {
  const engine = getEngine();
  const language = languageTag();
  const glossary = glossaryTag();
  if (engine === "ollama") {
    // Keep the historical tag while the prompt is untouched so existing caches
    // still hit; a custom prompt must not reuse translations it did not produce.
    const prompt = getOllamaPrompt();
    const promptTag = prompt === DEFAULT_OLLAMA_PROMPT ? "" : `:${hashTag(prompt)}`;
    return `ollama:${getOllamaURL()}:${getOllamaModel()}${promptTag}${language}${glossary}`;
  }
  if (engine === "openai") {
    // The API key is intentionally absent: rotating a key must not invalidate
    // translations, and cache keys must never carry secrets.
    return `openai:${normalizeChatCompletionsEndpoint(getOpenAIEndpoint())}:${getOpenAIModel()}:${hashTag(
      `${getOpenAIPrompt()}\u0000${getOpenAITemperature()}`,
    )}${language}${glossary}`;
  }
  if (engine === "claude") {
    return `claude:${normalizeClaudeEndpoint(getClaudeEndpoint())}:${getClaudeModel()}:${hashTag(
      `${getClaudePrompt()}\u0000${getClaudeTemperature()}`,
    )}${language}${glossary}`;
  }
  if (engine === "gemini") {
    return `gemini:${getGeminiBaseURL()}:${getGeminiModel()}:${hashTag(
      `${getGeminiPrompt()}\u0000${getGeminiTemperature()}`,
    )}${language}${glossary}`;
  }
  // Google is also the fallback cache namespace for removed backend values.
  const backend = getFreeBackend();
  const family =
    backend === "auto" || backend.startsWith("google:") ? "" : `:${backend}`;
  return `google:${normalizeGoogleEndpoint(getGoogleBaseURL())}${family}${language}${glossary}`;
}

/**
 * v0.1.3 passed already-qualified keys without Zotero's `global` flag. Zotero
 * therefore stored them under `extensions.zotero.extensions.zotero...`.
 * Move that branch once so existing user settings and caches are not lost.
 */

const UI_LOCALE_PREF = `${BASE}.ui.locale`;
const SKIP_REFERENCES_PREF = `${BASE}.skipReferences`;

export function getUILocale(): UILocale {
  const value = getRawStringPref(UI_LOCALE_PREF);
  return value === "zh-CN" || value === "en-US" ? value : "auto";
}

export function setUILocaleSetting(value: UILocale): void {
  const normalized: UILocale = value === "zh-CN" || value === "en-US" ? value : "auto";
  setStringPref(UI_LOCALE_PREF, normalized);
  setUILocale(normalized);
}

export function getSkipReferences(): boolean {
  return getBoolPref(SKIP_REFERENCES_PREF, true);
}

export function setSkipReferences(value: boolean): void {
  setBoolPref(SKIP_REFERENCES_PREF, value);
}

export function syncLocaleFromSettings(): void {
  setUILocale(getUILocale());
}
