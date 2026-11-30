// SPDX-License-Identifier: AGPL-3.0-or-later
// Interlinear for Obsidian — 安全请求与 429/5xx 退避重试层

import { delay, httpRequest, type HttpRequestOptions, type HttpResponseLike } from "../platform/http";
import { getString } from "../utils/locale";
import { isCaptchaRedirect } from "../utils/redirect";
import { isRetryableStatus, retryDelayMs } from "../utils/retry";

export function isRedirectStatus(status: unknown): boolean {
  return typeof status === "number" && status >= 300 && status < 400;
}

export function getRedirectLocation(xhr: any): string {
  try {
    const location = xhr?.getResponseHeader?.("Location");
    return typeof location === "string" ? location : "";
  } catch {
    return "";
  }
}

export function redirectErrorMessage(xhr: any): string {
  const location = getRedirectLocation(xhr);
  if (isCaptchaRedirect(location)) return getString("provider-error-captcha");
  return location
    ? getString("provider-error-redirect", { args: { location } })
    : getString("provider-error-redirect-unknown");
}

export const NO_REDIRECT_OPTIONS = {
  followRedirects: false,
  noRetryOnThrottle: true,
  errorDelayMax: 0,
} as const;

export async function requestWithRetry(
  method: string,
  url: string,
  options: HttpRequestOptions,
  attempts = 3,
): Promise<HttpResponseLike> {
  let lastXhr: HttpResponseLike | null = null;
  let lastError: unknown = null;

  for (let attempt = 0; attempt < attempts; attempt++) {
    try {
      const xhr = await httpRequest(method, url, options);
      if (attempt === attempts - 1 || !isRetryableStatus(xhr?.status)) return xhr;
      lastXhr = xhr;
    } catch (error: any) {
      lastError = error;
      const failed = error?.xmlhttp || error?.xhr;
      if (attempt === attempts - 1 || !isRetryableStatus(failed?.status)) throw error;
    }
    await delay(retryDelayMs(attempt));
  }

  if (lastXhr) return lastXhr;
  throw lastError;
}
