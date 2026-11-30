// SPDX-License-Identifier: AGPL-3.0-or-later
// Interlinear for Obsidian — 双语国际化（简体中文 / English）

import { ZH_CN_MESSAGES } from "../locales/zh-CN";
import { EN_US_MESSAGES } from "../locales/en-US";

export type UILocale = "auto" | "zh-CN" | "en-US";

let preferredLocale: UILocale = "auto";

export function setUILocale(locale: UILocale): void {
  preferredLocale = locale === "zh-CN" || locale === "en-US" ? locale : "auto";
}

export function getEffectiveLocale(): "zh-CN" | "en-US" {
  if (preferredLocale === "zh-CN" || preferredLocale === "en-US") {
    return preferredLocale;
  }
  try {
    const stored =
      typeof window !== "undefined" && window.localStorage
        ? window.localStorage.getItem("language")
        : "";
    const lang =
      stored ||
      (typeof navigator !== "undefined" ? navigator.language : "") ||
      "en";
    return /^zh/iu.test(lang) ? "zh-CN" : "en-US";
  } catch {
    return "en-US";
  }
}

export function getString(
  id: string,
  options?: string | { branch?: string; args?: Record<string, unknown> },
): string {
  const locale = getEffectiveLocale();
  const dict = locale === "zh-CN" ? ZH_CN_MESSAGES : EN_US_MESSAGES;
  const fallbackDict = EN_US_MESSAGES;
  const key =
    typeof options === "string"
      ? `${id}.${options}`
      : options?.branch
        ? `${id}.${options.branch}`
        : id;
  let template = dict[key] ?? dict[id] ?? fallbackDict[key] ?? fallbackDict[id] ?? id;

  const args = typeof options === "object" ? options?.args : undefined;
  if (args) {
    template = template.replace(/\{\s*\$([a-zA-Z0-9_-]+)\s*\}/gu, (_, name: string) => {
      const val = args[name];
      return val === undefined || val === null ? "" : String(val);
    });
  }
  return template;
}
