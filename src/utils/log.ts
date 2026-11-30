// SPDX-License-Identifier: AGPL-3.0-or-later
// Interlinear for Obsidian — 脱敏错误日志入口，防止 API 密钥泄露到控制台或界面提示

import { redactError } from "./redact";

type SecretsProvider = () => Array<string | undefined>;

let secretsProvider: SecretsProvider = () => [];

export function setLogSecretsProvider(provider: SecretsProvider): void {
  secretsProvider = provider;
}

function currentSecrets(): Array<string | undefined> {
  try {
    return secretsProvider() || [];
  } catch {
    return [];
  }
}

export function logError(error: unknown): void {
  try {
    console.error("[Interlinear]", redactError(error, currentSecrets()));
  } catch {
    // 日志输出绝不应中断调用方
  }
}

export function redactForDisplay(text: unknown): string {
  return redactError(text, currentSecrets()).message;
}
