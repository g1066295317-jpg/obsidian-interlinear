// SPDX-License-Identifier: AGPL-3.0-or-later
// Interlinear for Obsidian — API 密钥安全存储（优先 Electron safeStorage 系统钥匙串，降级为仅会话或经确认明文）

import { clearPref, getPref, setPref } from "./platform/storage";
import { logError } from "./utils/log";

export const SECRET_PREFS = {
  openai: "interlinear.openai.apiKey",
  claude: "interlinear.claude.apiKey",
  gemini: "interlinear.gemini.apiKey",
  libreTranslate: "interlinear.libreTranslate.apiKey",
  alibabaAccessKeyId: "interlinear.alibaba.accessKeyId",
  alibabaAccessKeySecret: "interlinear.alibaba.accessKeySecret",
  azure: "interlinear.azure.apiKey",
} as const;

export type SecretPrefKey = (typeof SECRET_PREFS)[keyof typeof SECRET_PREFS];
export type SecretStatus = "missing" | "encrypted" | "plaintext" | "session" | "needs-reentry";

const ENCRYPTED_PREFIX = "oskv1:";

const cache = new Map<string, string>();
const sessionOnly = new Set<string>();
const needsReentry = new Set<string>();

let readyPromise: Promise<void> | null = null;
let keystoreAvailable = false;
let lastWriteError: Error | null = null;

type WarningHandler = (message: string) => void;
let warningHandler: WarningHandler | null = null;

export function setSecretWarningHandler(handler: WarningHandler | null): void {
  warningHandler = handler;
}

function warn(message: string): void {
  try {
    warningHandler?.(message);
  } catch (error) {
    logError(error);
  }
}

interface SafeStorageLike {
  isEncryptionAvailable(): boolean;
  encryptString(plainText: string): Buffer;
  decryptString(encrypted: Buffer): string;
}

function getSafeStorage(): SafeStorageLike | null {
  try {
    const reqFn = (globalThis as any).require;
    if (typeof reqFn !== "function") return null;
    const electron = reqFn("electron");
    const ss = electron?.remote?.safeStorage ?? electron?.safeStorage;
    if (
      ss &&
      typeof ss.isEncryptionAvailable === "function" &&
      typeof ss.encryptString === "function" &&
      typeof ss.decryptString === "function" &&
      ss.isEncryptionAvailable()
    ) {
      return ss;
    }
    return null;
  } catch {
    return null;
  }
}

function readRawPref(key: string): string {
  const value = getPref(key);
  return typeof value === "string" ? value : "";
}

export function isEncryptedValue(value: string): boolean {
  return typeof value === "string" && value.startsWith(ENCRYPTED_PREFIX);
}

export function isKeystoreAvailable(): boolean {
  return keystoreAvailable && !!getSafeStorage();
}

export function initSecrets(options: { force?: boolean } = {}): Promise<void> {
  if (options.force) {
    readyPromise = null;
    needsReentry.clear();
    sessionOnly.clear();
    cache.clear();
  }
  if (readyPromise) return readyPromise;

  readyPromise = (async () => {
    const store = getSafeStorage();
    keystoreAvailable = !!store;

    for (const key of Object.values(SECRET_PREFS)) {
      const raw = readRawPref(key);
      if (!raw) continue;

      if (!isEncryptedValue(raw)) {
        cache.set(key, raw);
        continue;
      }

      if (!store) {
        needsReentry.add(key);
        continue;
      }

      try {
        const b64 = raw.slice(ENCRYPTED_PREFIX.length);
        const buf = Buffer.from(b64, "base64");
        const plain = store.decryptString(buf);
        cache.set(key, plain);
      } catch (error) {
        needsReentry.add(key);
        logError(error);
      }
    }

    if (keystoreAvailable) {
      await migratePlaintextSecrets();
    }
  })();

  return readyPromise;
}

export function whenSecretsReady(): Promise<void> {
  return readyPromise ?? Promise.resolve();
}

export function getSecret(key: string): string {
  const cached = cache.get(key);
  if (cached !== undefined) return cached;
  if (needsReentry.has(key)) return "";
  const raw = readRawPref(key);
  if (!raw || isEncryptedValue(raw)) return "";
  return raw;
}

export function getSecretStatus(key: string): SecretStatus {
  if (needsReentry.has(key)) return "needs-reentry";
  const raw = readRawPref(key);
  if (!raw) return sessionOnly.has(key) ? "session" : "missing";
  if (isEncryptedValue(raw)) return "encrypted";
  return "plaintext";
}

export interface SecretWriteOptions {
  sessionOnly?: boolean;
  allowPlaintext?: boolean;
}

export function setSecret(key: string, value: string, options: SecretWriteOptions = {}): void {
  const trimmed = (value ?? "").trim();

  if (!trimmed) {
    cache.delete(key);
    sessionOnly.delete(key);
    needsReentry.delete(key);
    clearPref(key);
    return;
  }

  cache.set(key, trimmed);
  needsReentry.delete(key);

  if (options.sessionOnly) {
    sessionOnly.add(key);
    clearPref(key);
    return;
  }

  sessionOnly.delete(key);

  if (options.allowPlaintext) {
    setPref(key, trimmed);
    return;
  }

  const store = getSafeStorage();
  if (!store) {
    sessionOnly.add(key);
    clearPref(key);
    lastWriteError = new Error("OS key store unavailable");
    warn("keystore-unavailable");
    return;
  }

  const previous = readRawPref(key);
  try {
    const encrypted = store.encryptString(trimmed);
    const stored = `${ENCRYPTED_PREFIX}${encrypted.toString("base64")}`;
    setPref(key, stored);
  } catch (error) {
    if (previous) setPref(key, previous);
    else clearPref(key);
    lastWriteError = error as Error;
    logError(error);
    warn("keystore-write-failed");
  }
}

export function clearSecret(key: string): void {
  cache.delete(key);
  sessionOnly.delete(key);
  needsReentry.delete(key);
  clearPref(key);
}

export async function migratePlaintextSecrets(): Promise<void> {
  const store = getSafeStorage();
  if (!store) return;

  for (const key of Object.values(SECRET_PREFS)) {
    const raw = readRawPref(key);
    if (!raw || isEncryptedValue(raw)) continue;
    try {
      const encrypted = store.encryptString(raw);
      setPref(key, `${ENCRYPTED_PREFIX}${encrypted.toString("base64")}`);
      cache.set(key, raw);
    } catch (error) {
      logError(error);
    }
  }
}

export function consumeSecretWriteError(): Error | null {
  const err = lastWriteError;
  lastWriteError = null;
  return err;
}
