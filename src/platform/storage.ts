// SPDX-License-Identifier: AGPL-3.0-or-later
// Interlinear for Obsidian — 键值偏好存储适配层（同步内存读 + 防抖异步持久化）

export interface StorageBackend {
  load(): Promise<Record<string, unknown>>;
  save(data: Record<string, unknown>): Promise<void>;
}

let store: Record<string, unknown> = {};
let backend: StorageBackend | null = null;
let flushTimer: ReturnType<typeof setTimeout> | null = null;
let pendingFlush: Promise<void> | null = null;
const changeListeners = new Set<() => void>();

export async function initStorage(storageBackend: StorageBackend): Promise<void> {
  backend = storageBackend;
  try {
    const loaded = await backend.load();
    store = loaded && typeof loaded === "object" ? { ...loaded } : {};
  } catch {
    store = {};
  }
}

export function resetStorageForTests(initial: Record<string, unknown> = {}): void {
  if (flushTimer !== null) {
    clearTimeout(flushTimer);
    flushTimer = null;
  }
  backend = null;
  store = { ...initial };
}

export function onStorageChange(listener: () => void): () => void {
  changeListeners.add(listener);
  return () => changeListeners.delete(listener);
}

function notifyChange(): void {
  for (const listener of changeListeners) {
    try {
      listener();
    } catch {
      // 忽略单个监听器异常
    }
  }
}

function scheduleFlush(): void {
  if (!backend) return;
  if (flushTimer !== null) clearTimeout(flushTimer);
  flushTimer = setTimeout(() => {
    flushTimer = null;
    void flushStorage();
  }, 150);
}

export async function flushStorage(): Promise<void> {
  if (flushTimer !== null) {
    clearTimeout(flushTimer);
    flushTimer = null;
  }
  if (!backend) return;
  const snapshot = { ...store };
  const task = backend.save(snapshot).catch(() => {});
  pendingFlush = task;
  await task;
  if (pendingFlush === task) pendingFlush = null;
}

export function getPref(key: string): unknown {
  return store[key];
}

export function setPref(key: string, value: unknown): void {
  store[key] = value;
  scheduleFlush();
  notifyChange();
}

export function clearPref(key: string): void {
  if (key in store) {
    delete store[key];
    scheduleFlush();
    notifyChange();
  }
}

export function getAllPrefs(): Record<string, unknown> {
  return { ...store };
}
