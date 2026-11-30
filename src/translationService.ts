// SPDX-License-Identifier: AGPL-3.0-or-later
// Interlinear for Obsidian — 核心翻译管线服务（占位保护 → 分片/批量 → 模型清洗 → 术语替换 → 还原占位 → 缓存）

import type { CancellationToken } from "./cancellationToken";
import { applyGlossaryToTranslation } from "./glossary";
import { delay } from "./platform/http";
import { GoogleThrottleError } from "./providers/google";
import { getTranslationProvider } from "./providers/index";
import type { ProviderContext } from "./providers/types";
import { whenSecretsReady } from "./secrets";
import {
  getCacheEngineTag,
  getEngine,
  getGlossaryEntries,
  getMaxBatchParagraphs,
  getMaxCharsPerRequest,
  getMaxConcurrent,
  getRequestGapMs,
  getRequestTimeoutMs,
  getSourceLanguage,
  getTargetLanguage,
} from "./settings";
import { getCachedTranslation, setCachedTranslation } from "./translationCache";
import { isFailureText } from "./translationFailure";
import {
  maskProtectedSpans,
  restoreProtectedSpans,
  sanitizeModelOutput,
} from "./translationFormat";
import {
  buildBatchPayload,
  packBatchItems,
  parseBatchResult,
  splitTextForRequest,
  type BatchInput,
} from "./translationPipeline";
import { getString } from "./utils/locale";

export interface TranslateRunOptions {
  docKey: string;
  force?: boolean;
  token?: CancellationToken;
}

function buildContext(docKey: string): ProviderContext {
  return {
    itemID: docKey,
    sourceLanguage: getSourceLanguage(),
    targetLanguage: getTargetLanguage(),
    timeoutMs: getRequestTimeoutMs(),
  };
}

function postProcessTranslation(raw: string): string {
  const cleaned = sanitizeModelOutput(raw);
  const glossary = getGlossaryEntries();
  return applyGlossaryToTranslation(cleaned, glossary);
}

export class CancelledError extends Error {
  constructor() {
    super("Cancelled");
    this.name = "CancelledError";
  }
}

export function isCancellationError(err: unknown): boolean {
  return err instanceof CancelledError || (err instanceof Error && err.name === "CancelledError");
}

function checkCancelled(token?: CancellationToken): void {
  if (token?.cancelled) throw new CancelledError();
}

/** 翻译单个已 mask 的文本（必要时按最大字符数拆分） */
async function translateMaskedSingle(
  maskedText: string,
  docKey: string,
  token?: CancellationToken,
): Promise<string> {
  const provider = getTranslationProvider(getEngine());
  const context = buildContext(docKey);
  const maxChars = getMaxCharsPerRequest();
  const chunks = splitTextForRequest(maskedText, maxChars);

  const outputs: string[] = [];
  for (let i = 0; i < chunks.length; i++) {
    checkCancelled(token);
    if (i > 0) {
      const gap = getRequestGapMs();
      if (gap > 0) await delay(gap);
    }
    const res = await provider.translate(chunks[i], context);
    const processed = postProcessTranslation(res.text);
    if (!processed) {
      throw new Error(getString("selection-empty-translation"));
    }
    outputs.push(processed);
  }
  return outputs.join("\n");
}

/**
 * 翻译单段文本：保护公式/代码/URL → 查缓存 → 调用后端 → 清洗与术语表替换 → 恢复占位 → 写缓存。
 */
export async function translateParagraphText(
  sourceText: string,
  options: TranslateRunOptions,
): Promise<string> {
  await whenSecretsReady();
  const engineTag = getCacheEngineTag();
  const targetLanguage = getTargetLanguage();

  if (!options.force) {
    const cached = getCachedTranslation(engineTag, options.docKey, sourceText, targetLanguage);
    if (cached) return cached;
  }

  checkCancelled(options.token);
  const { text: masked, tokens } = maskProtectedSpans(sourceText);
  const translatedMasked = await translateMaskedSingle(masked, options.docKey, options.token);
  const restored = restoreProtectedSpans(translatedMasked, tokens).trim();

  if (!restored) {
    throw new Error(getString("selection-empty-translation"));
  }
  if (!isFailureText(restored)) {
    setCachedTranslation(engineTag, options.docKey, sourceText, targetLanguage, restored);
  }
  return restored;
}

/**
 * 批量翻译若干短段：优先使用原生 translateBatch（如 Google/Azure/Edge/LibreTranslate），
 * 否则走 [[BRSEG_0000]] 标记批量；若批量结果不对齐则自动降级为逐段翻译。
 */
export async function translateParagraphBatch(
  sources: readonly string[],
  options: TranslateRunOptions,
): Promise<string[]> {
  if (!sources.length) return [];
  if (sources.length === 1) {
    return [await translateParagraphText(sources[0], options)];
  }

  await whenSecretsReady();
  const engineTag = getCacheEngineTag();
  const targetLanguage = getTargetLanguage();
  const provider = getTranslationProvider(getEngine());
  const context = buildContext(options.docKey);

  const maskedList = sources.map((src) => maskProtectedSpans(src));
  const maskedTexts = maskedList.map((m) => m.text);

  // 1. 尝试原生批量接口（Google / Microsoft Edge / Azure / LibreTranslate）
  if (typeof provider.translateBatch === "function") {
    try {
      checkCancelled(options.token);
      const rawResults = await provider.translateBatch(maskedTexts, context);
      if (Array.isArray(rawResults) && rawResults.length === sources.length) {
        const finalResults: string[] = [];
        let allValid = true;
        for (let i = 0; i < sources.length; i++) {
          const processed = postProcessTranslation(rawResults[i] || "");
          const restored = restoreProtectedSpans(processed, maskedList[i].tokens).trim();
          if (!restored || isFailureText(restored)) {
            allValid = false;
            break;
          }
          finalResults.push(restored);
        }
        if (allValid) {
          for (let i = 0; i < sources.length; i++) {
            setCachedTranslation(engineTag, options.docKey, sources[i], targetLanguage, finalResults[i]);
          }
          return finalResults;
        }
      }
    } catch (error) {
      if (error instanceof GoogleThrottleError) throw error;
      // 非限流异常降级为逐段翻译
    }
  } else {
    // 2. LLM 后端走 [[BRSEG_0000]] 标记批量
    try {
      checkCancelled(options.token);
      const payload = buildBatchPayload(
        maskedTexts.map((text, idx) => ({ id: String(idx), text })),
      );
      const res = await provider.translate(payload, context);
      const parsed = parseBatchResult(res.text, sources.length);
      if (parsed && parsed.length === sources.length) {
        const finalResults: string[] = [];
        let allValid = true;
        for (let i = 0; i < sources.length; i++) {
          const processed = postProcessTranslation(parsed[i]);
          const restored = restoreProtectedSpans(processed, maskedList[i].tokens).trim();
          if (!restored || isFailureText(restored)) {
            allValid = false;
            break;
          }
          finalResults.push(restored);
        }
        if (allValid) {
          for (let i = 0; i < sources.length; i++) {
            setCachedTranslation(engineTag, options.docKey, sources[i], targetLanguage, finalResults[i]);
          }
          return finalResults;
        }
      }
    } catch (error) {
      if (error instanceof GoogleThrottleError) throw error;
      // 标记未对齐或批量失败，降级逐段翻译
    }
  }

  // 3. 降级为逐段翻译
  const fallback: string[] = [];
  for (let i = 0; i < sources.length; i++) {
    checkCancelled(options.token);
    if (i > 0) {
      const gap = getRequestGapMs();
      if (gap > 0) await delay(gap);
    }
    fallback.push(await translateParagraphText(sources[i], options));
  }
  return fallback;
}

export function getEffectiveConcurrency(): number {
  const engine = getEngine();
  const configured = getMaxConcurrent();
  if (engine === "ollama") return 1;
  if (engine === "google") return Math.min(configured, 2);
  return configured;
}

export function packParagraphsForTranslation<T extends { text: string }>(
  items: readonly T[],
): Array<Array<T>> {
  const maxChars = getMaxCharsPerRequest();
  const maxParagraphs = getMaxBatchParagraphs();
  const wrapped: Array<BatchInput & { orig: T }> = items.map((orig, idx) => ({
    id: String(idx),
    orig,
    text: orig.text,
  }));
  return packBatchItems(wrapped, maxChars, maxParagraphs).map((batch) =>
    batch.map((entry) => entry.orig),
  );
}
