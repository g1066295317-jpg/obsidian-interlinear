// SPDX-License-Identifier: AGPL-3.0-or-later
// Interlinear for Obsidian — 统一 HTTP 适配层（封装 Obsidian requestUrl 与可注入测试替身）

import { requestUrl } from "obsidian";

export interface HttpRequestOptions {
  headers?: Record<string, string>;
  body?: string;
  responseType?: string;
  timeout?: number;
  followRedirects?: boolean;
  noRetryOnThrottle?: boolean;
  errorDelayMax?: number;
}

export interface HttpResponseLike {
  status: number;
  statusText: string;
  response: string;
  responseText: string;
  headers: Record<string, string>;
  getResponseHeader(name: string): string | null;
}

export type HttpRequestHandler = (
  method: string,
  url: string,
  options?: HttpRequestOptions,
) => Promise<HttpResponseLike>;

let customHandler: HttpRequestHandler | null = null;

/** 单元测试可注入自定义 HTTP 处理器 */
export function setHttpHandler(handler: HttpRequestHandler | null): void {
  customHandler = handler;
}

export function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, Math.max(0, ms)));
}

function normalizeHeaders(raw: Record<string, string> | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!raw) return out;
  for (const [k, v] of Object.entries(raw)) {
    out[k.toLowerCase()] = String(v);
  }
  return out;
}

function makeResponse(
  status: number,
  text: string,
  headers: Record<string, string> = {},
  statusText = "",
): HttpResponseLike {
  const lower = normalizeHeaders(headers);
  return {
    status,
    statusText: statusText || (status >= 200 && status < 300 ? "OK" : `HTTP ${status}`),
    response: text,
    responseText: text,
    headers: lower,
    getResponseHeader(name: string): string | null {
      const key = name.toLowerCase();
      return key in lower ? lower[key] : null;
    },
  };
}

/**
 * 桌面端若需要严格禁止重定向（携带 API 密钥的请求），优先尝试 Node http/https；
 * 否则统一使用 Obsidian 内置 requestUrl（无 CORS 限制、兼容移动端）。
 */
async function nodeRequestNoRedirect(
  method: string,
  url: string,
  options: HttpRequestOptions,
): Promise<HttpResponseLike | null> {
  // 仅在桌面端 Electron/Node 环境且明确要求禁止重定向时启用
  if (options.followRedirects !== false) return null;
  const reqFn = (globalThis as any).require;
  if (typeof reqFn !== "function") return null;

  let httpMod: any;
  let httpsMod: any;
  try {
    httpMod = reqFn("http");
    httpsMod = reqFn("https");
  } catch {
    return null;
  }

  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;

  const transport = parsed.protocol === "https:" ? httpsMod : httpMod;
  const timeout = typeof options.timeout === "number" && options.timeout > 0 ? options.timeout : 60000;

  return new Promise<HttpResponseLike>((resolve, reject) => {
    const req = transport.request(
      parsed,
      {
        method,
        headers: options.headers || {},
        timeout,
      },
      (res: any) => {
        const chunks: Buffer[] = [];
        res.on("data", (chunk: any) => {
          chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
        });
        res.on("end", () => {
          const text = Buffer.concat(chunks).toString("utf8");
          const headers: Record<string, string> = {};
          for (const [k, v] of Object.entries(res.headers || {})) {
            if (Array.isArray(v)) headers[k] = v.join(", ");
            else if (v !== undefined) headers[k] = String(v);
          }
          resolve(makeResponse(res.statusCode || 0, text, headers, res.statusMessage || ""));
        });
      },
    );

    req.on("timeout", () => {
      req.destroy(new Error(`Request timed out after ${timeout}ms`));
    });
    req.on("error", (err: Error) => {
      reject(err);
    });

    if (options.body !== undefined) {
      req.write(options.body);
    }
    req.end();
  });
}

export async function httpRequest(
  method: string,
  url: string,
  options: HttpRequestOptions = {},
): Promise<HttpResponseLike> {
  if (customHandler) {
    return customHandler(method, url, options);
  }

  // 在桌面端对禁止重定向的凭据请求走 Node 底层 HTTP，防止 3xx 泄露请求头中的密钥；
  // 如果当前环境无 Node 模块（移动端）或系统走 Electron 代理导致底层失败，则回退到 Obsidian requestUrl。
  if (options.followRedirects === false && options.headers && (
    options.headers.Authorization ||
    options.headers["x-api-key"] ||
    options.headers["x-goog-api-key"] ||
    options.headers["Ocp-Apim-Subscription-Key"]
  )) {
    try {
      const res = await nodeRequestNoRedirect(method, url, options);
      if (res) return res;
    } catch {
      // 回退到 Obsidian requestUrl（例如用户通过 Electron 系统代理访问外网时）
    }
  }

  const timeout = typeof options.timeout === "number" && options.timeout > 0 ? options.timeout : 60000;
  let timer: ReturnType<typeof setTimeout> | null = null;

  const reqPromise = requestUrl({
    url,
    method,
    headers: options.headers,
    body: options.body,
    throw: false,
  }).then((res) => makeResponse(res.status, res.text, res.headers || {}));

  const timeoutPromise = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(new Error(`Request timed out after ${timeout}ms`));
    }, timeout);
  });

  try {
    return await Promise.race([reqPromise, timeoutPromise]);
  } finally {
    if (timer !== null) clearTimeout(timer);
  }
}
