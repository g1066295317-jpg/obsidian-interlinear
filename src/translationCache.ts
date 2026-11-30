// SPDX-License-Identifier: AGPL-3.0-or-later
// Interlinear for Obsidian — LRU 翻译缓存（独立 cache.json 持久化 + 失败文本拦截）

import { buildTranslationCacheKey } from "./translationCacheKey";
import { isFailureText } from "./translationFailure";

export interface CacheEntry {
  key: string;
  value: string;
  size: number;
  updatedAt: number;
}

export interface CachePersistenceBackend {
  load(): Promise<Record<string, CacheEntry>>;
  save(entries: Record<string, CacheEntry>): Promise<void>;
}

const MAX_CACHE_ENTRIES = 1500;
const MAX_CACHE_CHARS = 6_000_000;

let cacheMap = new Map<string, CacheEntry>();
let persistence: CachePersistenceBackend | null = null;
let flushTimer: ReturnType<typeof setTimeout> | null = null;

export async function initTranslationCache(backend: CachePersistenceBackend): Promise<void> {
  persistence = backend;
  cacheMap = new Map();
  try {
    const loaded = await backend.load();
    if (loaded && typeof loaded === "object") {
      for (const [key, entry] of Object.entries(loaded)) {
        if (
          entry &&
          typeof entry.value === "string" &&
          entry.value.trim() &&
          !isFailureText(entry.value)
        ) {
          cacheMap.set(key, {
            key,
            value: entry.value,
            size: typeof entry.size === "number" ? entry.size : entry.value.length,
            updatedAt: typeof entry.updatedAt === "number" ? entry.updatedAt : Date.now(),
          });
        }
      }
      pruneCache();
    }
  } catch {
    cacheMap = new Map();
  }
}

export function resetCacheForTests(): void {
  if (flushTimer !== null) {
    clearTimeout(flushTimer);
    flushTimer = null;
  }
  persistence = null;
  cacheMap = new Map();
}

function scheduleFlush(): void {
  if (!persistence) return;
  if (flushTimer !== null) clearTimeout(flushTimer);
  flushTimer = setTimeout(() => {
    flushTimer = null;
    void flushTranslationCache();
  }, 500);
}

export async function flushTranslationCache(): Promise<void> {
  if (flushTimer !== null) {
    clearTimeout(flushTimer);
    flushTimer = null;
  }
  if (!persistence) return;
  const record: Record<string, CacheEntry> = {};
  for (const [k, v] of cacheMap.entries()) {
    record[k] = v;
  }
  try {
    await persistence.save(record);
  } catch {
    // 忽略落盘异常，保留内存缓存
  }
}

function pruneCache(): void {
  let totalChars = 0;
  for (const entry of cacheMap.values()) {
    totalChars += entry.size;
  }
  if (cacheMap.size <= MAX_CACHE_ENTRIES && totalChars <= MAX_CACHE_CHARS) return;

  const sorted = Array.from(cacheMap.values()).sort((a, b) => a.updatedAt - b.updatedAt);
  for (const entry of sorted) {
    if (cacheMap.size <= MAX_CACHE_ENTRIES && totalChars <= MAX_CACHE_CHARS) break;
    cacheMap.delete(entry.key);
    totalChars -= entry.size;
  }
}

export function getCachedTranslation(
  engineTag: string,
  docKey: string,
  sourceText: string,
  targetLanguage: string,
): string | null {
  const key = buildTranslationCacheKey({
    engineTag,
    itemKey: docKey,
    sourceText,
    targetLanguage,
  });
  const entry = cacheMap.get(key);
  if (!entry) return null;
  if (isFailureText(entry.value)) {
    cacheMap.delete(key);
    scheduleFlush();
    return null;
  }
  entry.updatedAt = Date.now();
  return entry.value;
}

export function setCachedTranslation(
  engineTag: string,
  docKey: string,
  sourceText: string,
  targetLanguage: string,
  translation: string,
): void {
  const cleaned = String(translation || "").trim();
  if (!cleaned || isFailureText(cleaned)) return;
  const key = buildTranslationCacheKey({
    engineTag,
    itemKey: docKey,
    sourceText,
    targetLanguage,
  });
  cacheMap.set(key, {
    key,
    value: cleaned,
    size: cleaned.length,
    updatedAt: Date.now(),
  });
  pruneCache();
  scheduleFlush();
}

export function hasAnyCachedForDocument(
  engineTag: string,
  docKey: string,
  sources: readonly string[],
  targetLanguage: string,
): boolean {
  for (const text of sources) {
    if (getCachedTranslation(engineTag, docKey, text, targetLanguage)) return true;
  }
  return false;
}

export function getCacheStats(): { entries: number; chars: number; bytesEstimate: number } {
  let chars = 0;
  for (const entry of cacheMap.values()) {
    chars += entry.size;
  }
  return {
    entries: cacheMap.size,
    chars,
    bytesEstimate: chars * 2,
  };
}

export function clearTranslationCache(): { entries: number; bytesEstimate: number } {
  const stats = getCacheStats();
  cacheMap.clear();
  scheduleFlush();
  return { entries: stats.entries, bytesEstimate: stats.bytesEstimate };
}
