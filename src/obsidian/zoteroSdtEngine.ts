/**
 * Zotero 10 官方 Structured Document Text (SDT) 引擎移植版
 * 完整复刻 Zotero.SDT.ensure() / PDFWorker.getStructuredDocumentText + openStructuredDocumentTextPack
 * 支持独立引擎包 sdt-assets.zip 自动下载与本地持久化缓存（无需用户安装 Zotero 10）
 * 许可证：AGPL-3.0-or-later (与 Zotero 及本插件同源)
 */

const SDT_ASSETS_RELEASE_URL =
  "https://github.com/g1066295317-jpg/obsidian-interlinear/releases/download/1.1.0/sdt-assets.zip";

const SDT_ASSETS_MIRROR_URLS = [
  SDT_ASSETS_RELEASE_URL,
  `https://ghfast.top/${SDT_ASSETS_RELEASE_URL}`,
  `https://gh-proxy.com/${SDT_ASSETS_RELEASE_URL}`,
];

export interface SDTTextStyle {
  bold?: boolean;
  italic?: boolean;
  monospace?: boolean;
  sub?: boolean;
  sup?: boolean;
}

export interface SDTTextNode {
  text: string;
  style?: SDTTextStyle;
  target?: { url?: string };
  refs?: number[][];
  backRefs?: number[][];
  anchor?: {
    textMap?: string;
    pageRects?: [number, number, number, number, number][];
  };
}

export interface SDTBlockNode {
  type:
    | "paragraph"
    | "heading"
    | "math"
    | "image"
    | "caption"
    | "note"
    | "preformatted"
    | "blockquote"
    | "list"
    | "table"
    | string;
  flowClass?: "excluded" | string;
  reference?: boolean;
  ordered?: boolean;
  startIndex?: number;
  header?: boolean;
  colspan?: number;
  rowspan?: number;
  previousPart?: number[];
  nextPart?: number[];
  backRefs?: number[][];
  anchor?: {
    pageRects?: [number, number, number, number, number][];
  };
  content: (SDTTextNode | SDTBlockNode)[];
}

export interface SDTOutlineItem {
  title?: string;
  ref?: number[];
  children?: SDTOutlineItem[];
}

export interface SDTPageCatalogItem {
  pageIndex?: number;
  viewRect?: [number, number, number, number];
  rotation?: number;
  userUnit?: number;
  contentRange?: [number[], number[]];
}

export interface SDTStructure {
  schemaVersion: string;
  metadata: {
    processor?: {
      type?: string;
    };
    sourceHash?: string;
    [key: string]: unknown;
  };
  catalog: {
    pages: SDTPageCatalogItem[];
    outline?: SDTOutlineItem[];
    [key: string]: unknown;
  };
  content: SDTBlockNode[];
}

// ============================================================================
// 第一部分：Zotero structured-document-text 解包器与跨列/跨页合并逻辑 (1:1 移植)
// ============================================================================

const SDT_PACK_VERSION = 1;
const MAGIC = Uint8Array.of(137, 83, 68, 84, 13, 10, 26, 10);
const HEADER_SIZE = 16;
const INDEX_FIXED_SIZE = 8;
const U32_BYTES = 4;
const OFFSET_BYTES = 4;
const HEADER_LAST_IS_SOFT_HYPHEN = 1 << 0;
const TEXT_DECODER = new TextDecoder();

function toUint8Array(bytes: ArrayBuffer | ArrayBufferView): Uint8Array {
  if (ArrayBuffer.isView(bytes)) {
    return bytes instanceof Uint8Array &&
      bytes.byteOffset === 0 &&
      bytes.byteLength === bytes.buffer.byteLength
      ? bytes
      : new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  }
  if (bytes instanceof ArrayBuffer) {
    return new Uint8Array(bytes);
  }
  throw new TypeError("Expected Uint8Array or ArrayBuffer");
}

function readU32LE(bytes: Uint8Array, offset: number): number {
  return (
    (bytes[offset] +
      bytes[offset + 1] * 256 +
      bytes[offset + 2] * 65536 +
      bytes[offset + 3] * 16777216) >>>
    0
  );
}

function decodeU32Array(bytes: Uint8Array, offset: number, length: number): number[] {
  const values = new Array<number>(length);
  for (let i = 0; i < length; i++) {
    values[i] = readU32LE(bytes, offset + i * 4);
  }
  return values;
}

function getBlockBytesFromContentChunk(
  chunkBytes: Uint8Array,
  blockCount: number,
  localBlockIndex: number
): Uint8Array {
  const headerByteLength = blockCount * OFFSET_BYTES;
  if (chunkBytes.byteLength < headerByteLength) {
    throw new Error("Invalid SDTPack content chunk offset table");
  }
  const start = readU32LE(chunkBytes, localBlockIndex * OFFSET_BYTES);
  const end =
    localBlockIndex + 1 < blockCount
      ? readU32LE(chunkBytes, (localBlockIndex + 1) * OFFSET_BYTES)
      : chunkBytes.byteLength - headerByteLength;
  if (start > end || headerByteLength + end > chunkBytes.byteLength) {
    throw new Error("Invalid SDTPack content chunk block range");
  }
  return chunkBytes.subarray(headerByteLength + start, headerByteLength + end);
}

/**
 * 将 Zotero SDT 二进制包 (.zotero-sdt-cache / SDTPack) 解包并物化为 SDTStructure
 */
export function materializeSDTPack(
  packBuffer: ArrayBuffer | Uint8Array,
  inflateRaw: (compressed: Uint8Array) => Uint8Array
): SDTStructure {
  const bytes = toUint8Array(packBuffer);
  if (bytes.byteLength < HEADER_SIZE) {
    throw new Error("Invalid SDTPack: file too small");
  }
  for (let i = 0; i < MAGIC.length; i++) {
    if (bytes[i] !== MAGIC[i]) {
      throw new Error("Invalid SDTPack magic");
    }
  }
  const packVersion = bytes[8];
  if (packVersion !== SDT_PACK_VERSION) {
    throw new Error(`Unsupported SDTPack version: ${packVersion}`);
  }
  const schemaVersion = `${bytes[9]}.${bytes[10]}.${bytes[11]}`;
  const indexLength = readU32LE(bytes, 12);
  const indexBytes = bytes.subarray(HEADER_SIZE, HEADER_SIZE + indexLength);
  const metadataLength = readU32LE(indexBytes, 0);
  const catalogLength = readU32LE(indexBytes, 4);
  const entryCount = (indexBytes.byteLength - INDEX_FIXED_SIZE) / (U32_BYTES * 2);
  const chunkByteOffsets = decodeU32Array(indexBytes, INDEX_FIXED_SIZE, entryCount);
  const chunkBlockStarts = decodeU32Array(
    indexBytes,
    INDEX_FIXED_SIZE + entryCount * U32_BYTES,
    entryCount
  );

  const metaOffset = HEADER_SIZE + indexLength;
  const catOffset = metaOffset + metadataLength;
  const contentStart = catOffset + catalogLength;

  const parseJson = (sub: Uint8Array) => JSON.parse(TEXT_DECODER.decode(inflateRaw(sub)));
  const metadata = parseJson(bytes.subarray(metaOffset, metaOffset + metadataLength));
  const catalog = parseJson(bytes.subarray(catOffset, catOffset + catalogLength));

  const content: SDTBlockNode[] = [];
  for (let chunkIndex = 0; chunkIndex < chunkByteOffsets.length - 1; chunkIndex++) {
    const cStart = contentStart + chunkByteOffsets[chunkIndex];
    const cEnd = contentStart + chunkByteOffsets[chunkIndex + 1];
    const chunkBytes = inflateRaw(bytes.subarray(cStart, cEnd));
    const blockCount = chunkBlockStarts[chunkIndex + 1] - chunkBlockStarts[chunkIndex];
    for (let local = 0; local < blockCount; local++) {
      const blockBytes = getBlockBytesFromContentChunk(chunkBytes, blockCount, local);
      content.push(JSON.parse(TEXT_DECODER.decode(blockBytes)));
    }
  }

  return {
    schemaVersion,
    metadata,
    catalog,
    content,
  };
}

export function refKey(ref: number[]): string {
  return Array.isArray(ref) ? ref.join(",") : "";
}

export function getNodeByRef(structure: SDTStructure, ref: number[]): SDTBlockNode | null {
  if (!Array.isArray(ref)) return null;
  let node: any = { content: structure?.content };
  for (const index of ref) {
    if (!Number.isInteger(index) || !Array.isArray(node?.content)) {
      return null;
    }
    node = node.content[index];
    if (!node || typeof node !== "object") {
      return null;
    }
  }
  return node as SDTBlockNode;
}

export function getFirstTextNode(node: any): SDTTextNode | null {
  if (!node || typeof node !== "object") return null;
  if (typeof node.text === "string") return node as SDTTextNode;
  if (!Array.isArray(node.content)) return null;
  for (const child of node.content) {
    const textNode = getFirstTextNode(child);
    if (textNode) return textNode;
  }
  return null;
}

export function getLastTextNode(node: any): SDTTextNode | null {
  if (!node || typeof node !== "object") return null;
  if (typeof node.text === "string") return node as SDTTextNode;
  if (!Array.isArray(node.content)) return null;
  for (let i = node.content.length - 1; i >= 0; i--) {
    const textNode = getLastTextNode(node.content[i]);
    if (textNode) return textNode;
  }
  return null;
}

function parseTextMap(textMap?: string): any[] {
  if (typeof textMap !== "string") return [];
  try {
    const parsed = JSON.parse(textMap);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function textNodeEndsWithSoftHyphen(node: SDTTextNode | null): boolean {
  const runs = parseTextMap(node?.anchor?.textMap);
  const lastRun = runs[runs.length - 1];
  return Array.isArray(lastRun) && (lastRun[0] & HEADER_LAST_IS_SOFT_HYPHEN) !== 0;
}

export function shouldDropHardHyphenAtPartBoundary(
  prevBlock: SDTBlockNode,
  nextBlock: SDTBlockNode
): boolean {
  const lastNode = getLastTextNode(prevBlock);
  const firstNode = getFirstTextNode(nextBlock);
  const firstChar = firstNode?.text?.charAt(0) ?? "";
  return (
    typeof lastNode?.text === "string" &&
    lastNode.text.endsWith("-") &&
    firstChar >= "a" &&
    firstChar <= "z"
  );
}

export function getPartRoot(structure: SDTStructure, ref: number[]): number[] | null {
  let currentRef: number[] | null = Array.isArray(ref) ? [...ref] : null;
  const seen = new Set<string>();
  while (currentRef) {
    const key = refKey(currentRef);
    if (seen.has(key)) return currentRef;
    seen.add(key);
    const node = getNodeByRef(structure, currentRef);
    if (!Array.isArray(node?.previousPart)) {
      return currentRef;
    }
    currentRef = [...node.previousPart];
  }
  return null;
}

export function getPartChain(
  structure: SDTStructure,
  ref: number[],
  options: { include?: (ref: number[], node: SDTBlockNode) => boolean } = {}
): { ref: number[]; block: SDTBlockNode }[] {
  const include = typeof options.include === "function" ? options.include : null;
  const root = getPartRoot(structure, ref);
  if (!Array.isArray(root)) return [];
  const chain: { ref: number[]; block: SDTBlockNode }[] = [];
  const seen = new Set<string>();
  let currentRef: number[] | null = [...root];
  while (currentRef) {
    const key = refKey(currentRef);
    if (seen.has(key)) break;
    seen.add(key);
    const node = getNodeByRef(structure, currentRef);
    if (!node) break;
    if (include && !include(currentRef, node)) break;
    chain.push({ ref: currentRef, block: node });
    if (!Array.isArray(node.nextPart)) break;
    currentRef = [...node.nextPart];
  }
  return chain;
}

export function getPartBoundarySeparator(
  prevBlock: SDTBlockNode,
  nextBlock: SDTBlockNode
): string {
  const lastNode = getLastTextNode(prevBlock);
  const firstNode = getFirstTextNode(nextBlock);
  if (!lastNode || !firstNode) return "";
  if (/\s$/.test(lastNode.text) || /^\s/.test(firstNode.text)) return "";
  if (textNodeEndsWithSoftHyphen(lastNode)) return "";
  if (/[\p{L}\p{N}]$/u.test(lastNode.text) && /^[\p{L}\p{N}]/u.test(firstNode.text)) {
    return " ";
  }
  return "";
}

export function getContentRangeBlockSpan(
  contentRange: [number[], number[]] | undefined,
  topLevelBlockCount: number
): { startIndex: number; endIndexExclusive: number } | null {
  if (
    !Array.isArray(contentRange) ||
    contentRange.length !== 2 ||
    !Array.isArray(contentRange[0]) ||
    !Array.isArray(contentRange[1])
  ) {
    return null;
  }
  const start = contentRange[0];
  const end = contentRange[1];
  const startIndex = start[0];
  if (!Number.isInteger(startIndex) || startIndex < 0 || startIndex > topLevelBlockCount) {
    return null;
  }
  if (start.length === end.length && start.every((v, i) => v === end[i])) {
    return { startIndex, endIndexExclusive: startIndex };
  }
  const endIdx = end[0];
  if (!Number.isInteger(endIdx) || endIdx < 0 || endIdx > topLevelBlockCount) {
    return null;
  }
  const endIndexExclusive =
    endIdx === topLevelBlockCount ? topLevelBlockCount : end.length === 1 ? endIdx : endIdx + 1;
  return {
    startIndex,
    endIndexExclusive: Math.max(startIndex, endIndexExclusive),
  };
}

// ============================================================================
// 第二部分：Zotero omni.ja / sdt-assets 资源定位器与 Web Worker 宿主调度器
// ============================================================================

interface ZipEntryInfo {
  compMethod: number;
  compSize: number;
  uncompSize: number;
  localHeaderOffset: number;
}

/**
 * 从 Zotero 安装目录的 omni.ja (ZIP 容器) 或插件目录下的 sdt-assets 读取 Zotero SDT 引擎资产
 */
export class ZoteroAssetProvider {
  private omniBuf: Buffer | null = null;
  private zipIndex: Map<string, ZipEntryInfo> | null = null;
  private memCache = new Map<string, Uint8Array>();
  private resolvedSourceDesc: string | null = null;

  constructor(private pluginDir?: string, private customZoteroPath?: string) {}

  /**
   * 检测当前系统是否具备可用的 Zotero 10 SDT 引擎资产
   */
  public isAvailable(): boolean {
    try {
      this.ensureInitialized();
      return this.zipIndex !== null || this.hasLocalAssetsDir();
    } catch {
      return false;
    }
  }

  public getSourceDescription(): string | null {
    try {
      this.ensureInitialized();
      return this.resolvedSourceDesc;
    } catch {
      return null;
    }
  }

  public reset(): void {
    this.omniBuf = null;
    this.zipIndex = null;
    this.memCache.clear();
    this.resolvedSourceDesc = null;
  }

  private hasLocalAssetsDir(): boolean {
    if (!this.pluginDir) return false;
    try {
      const fs = require("fs") as typeof import("fs");
      const path = require("path") as typeof import("path");
      return fs.existsSync(path.join(this.pluginDir, "sdt-assets", "worker.js"));
    } catch {
      return false;
    }
  }

  private findOmniJaPath(): string | null {
    try {
      const fs = require("fs") as typeof import("fs");
      const path = require("path") as typeof import("path");
      const candidates: string[] = [];

      if (this.customZoteroPath?.trim()) {
        const custom = this.customZoteroPath.trim();
        candidates.push(custom);
        candidates.push(path.join(custom, "omni.ja"));
        candidates.push(path.join(custom, "app", "omni.ja"));
        candidates.push(path.join(path.dirname(custom), "app", "omni.ja"));
      }

      if (this.pluginDir) {
        // 优先使用插件自带的独立 SDT 引擎包（无需用户安装 Zotero）
        candidates.push(path.join(this.pluginDir, "sdt-assets.zip"));
        candidates.push(path.join(this.pluginDir, "omni.ja"));
      }

      // Windows / macOS / Linux 常见 Zotero 10 安装路径
      candidates.push(
        "D:\\Program Files\\Zotero\\app\\omni.ja",
        "C:\\Program Files\\Zotero\\app\\omni.ja",
        "C:\\Program Files (x86)\\Zotero\\app\\omni.ja",
        "D:\\Zotero\\app\\omni.ja",
        "C:\\Zotero\\app\\omni.ja",
        "/Applications/Zotero.app/Contents/Resources/app/omni.ja",
        "/Applications/Zotero.app/Contents/Resources/omni.ja",
        "/opt/zotero/app/omni.ja",
        "/usr/lib/zotero/app/omni.ja"
      );

      if (process.env.LOCALAPPDATA) {
        candidates.push(path.join(process.env.LOCALAPPDATA, "Zotero", "app", "omni.ja"));
      }
      if (process.env.PROGRAMFILES) {
        candidates.push(path.join(process.env.PROGRAMFILES, "Zotero", "app", "omni.ja"));
      }

      for (const candidate of candidates) {
        if (candidate && fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
          return candidate;
        }
      }
    } catch {
      // 忽略文件系统探测异常
    }
    return null;
  }

  private ensureInitialized(): void {
    if (this.zipIndex !== null || this.hasLocalAssetsDir()) {
      if (this.hasLocalAssetsDir() && !this.resolvedSourceDesc && this.pluginDir) {
        this.resolvedSourceDesc = `${this.pluginDir}/sdt-assets`;
      }
      return;
    }

    const omniPath = this.findOmniJaPath();
    if (!omniPath) {
      throw new Error("未找到本地 Zotero 10 引擎包 (omni.ja) 或 sdt-assets 目录");
    }

    const fs = require("fs") as typeof import("fs");
    const buf = fs.readFileSync(omniPath);

    // 解析 ZIP End of Central Directory (0x06054b50)
    let eocd = -1;
    for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) {
      if (buf.readUInt32LE(i) === 0x06054b50) {
        eocd = i;
        break;
      }
    }
    if (eocd === -1) {
      throw new Error(`无效的 omni.ja 容器: ${omniPath}`);
    }

    const totalEntries = buf.readUInt16LE(eocd + 10);
    const cdOffset = buf.readUInt32LE(eocd + 16);
    const index = new Map<string, ZipEntryInfo>();
    let pos = cdOffset;

    for (let i = 0; i < totalEntries; i++) {
      const compMethod = buf.readUInt16LE(pos + 10);
      const compSize = buf.readUInt32LE(pos + 20);
      const uncompSize = buf.readUInt32LE(pos + 24);
      const nameLen = buf.readUInt16LE(pos + 28);
      const extraLen = buf.readUInt16LE(pos + 30);
      const commentLen = buf.readUInt16LE(pos + 32);
      const localHeaderOffset = buf.readUInt32LE(pos + 42);
      const name = buf.toString("utf8", pos + 46, pos + 46 + nameLen);

      if (
        name.startsWith("resource/document-worker/") ||
        name.startsWith("resource/reader/pdf/web/cmaps/") ||
        name.startsWith("resource/reader/pdf/web/standard_fonts/")
      ) {
        index.set(name, {
          compMethod,
          compSize,
          uncompSize,
          localHeaderOffset,
        });
      }
      pos += 46 + nameLen + extraLen + commentLen;
    }

    if (!index.has("resource/document-worker/worker.js")) {
      throw new Error(`当前 Zotero omni.ja 不包含 SDT 引擎 (需要 Zotero 8/10+): ${omniPath}`);
    }

    this.omniBuf = buf;
    this.zipIndex = index;
    this.resolvedSourceDesc = omniPath;
  }

  private readZipEntry(entryName: string): Uint8Array {
    this.ensureInitialized();
    const cached = this.memCache.get(entryName);
    if (cached) return cached;

    if (this.hasLocalAssetsDir() && this.pluginDir) {
      const fs = require("fs") as typeof import("fs");
      const path = require("path") as typeof import("path");
      const rel = entryName
        .replace(/^resource\/document-worker\//, "")
        .replace(/^resource\/reader\/pdf\/web\//, "");
      const localFile = path.join(this.pluginDir, "sdt-assets", rel);
      if (fs.existsSync(localFile)) {
        const bytes = new Uint8Array(fs.readFileSync(localFile));
        this.memCache.set(entryName, bytes);
        return bytes;
      }
    }

    if (!this.omniBuf || !this.zipIndex) {
      throw new Error(`无法读取 SDT 资产: ${entryName}`);
    }
    const info = this.zipIndex.get(entryName);
    if (!info) {
      throw new Error(`omni.ja 中未找到条目: ${entryName}`);
    }

    const zlib = require("zlib") as typeof import("zlib");
    const lho = info.localHeaderOffset;
    const nameLen = this.omniBuf.readUInt16LE(lho + 26);
    const extraLen = this.omniBuf.readUInt16LE(lho + 28);
    const dataStart = lho + 30 + nameLen + extraLen;
    const rawSlice = this.omniBuf.subarray(dataStart, dataStart + info.compSize);

    let out: Uint8Array;
    if (info.compMethod === 0) {
      out = new Uint8Array(rawSlice.buffer, rawSlice.byteOffset, rawSlice.byteLength);
    } else if (info.compMethod === 8) {
      const inflated = zlib.inflateRawSync(rawSlice);
      out = new Uint8Array(inflated.buffer, inflated.byteOffset, inflated.byteLength);
    } else {
      throw new Error(`不支持的 ZIP 压缩方式 ${info.compMethod}: ${entryName}`);
    }

    this.memCache.set(entryName, out);
    return out;
  }

  /**
   * 获取 Zotero document-worker 主脚本源码
   */
  public getWorkerScriptBytes(): Uint8Array {
    return this.readZipEntry("resource/document-worker/worker.js");
  }

  /**
   * 响应 worker.js 的 FetchData(relativePath) 请求
   * 完全对应 Zotero PDFWorker Manager (chrome/content/zotero/xpcom/pdfWorker/manager.js):
   * - cmaps/* 和 standard_fonts/* -> resource/reader/pdf/web/${relativePath}
   * - 其余 (block-seg/*, onnx/*, wasm/*) -> resource/document-worker/${relativePath}
   */
  public fetchWorkerData(relativePath: string): Uint8Array {
    const clean = relativePath.replace(/^\/+/, "");
    const entryName =
      clean.startsWith("cmaps/") || clean.startsWith("standard_fonts/")
        ? `resource/reader/pdf/web/${clean}`
        : `resource/document-worker/${clean}`;
    const bytes = this.readZipEntry(entryName);
    // 返回独立拷贝，避免 postMessage Transferable 把缓存的 ArrayBuffer detach 掉！
    return bytes.slice();
  }
}

/**
 * Zotero.SDT.ensure() 核心引擎
 * 负责管理 Web Worker 生命周期、磁盘级 .sdt 缓存、ONNX 模型推理与 SDTPack 解包
 */
export class ZoteroSDTEngine {
  private assetProvider: ZoteroAssetProvider;
  private worker: Worker | null = null;
  private workerBlobUrl: string | null = null;
  private nextMessageId = 1;
  private pendingRequests = new Map<
    number,
    {
      resolve: (data: any) => void;
      reject: (err: Error) => void;
      onProgress?: (progress: number) => void;
    }
  >();

  private downloadPromise: Promise<boolean> | null = null;

  constructor(private pluginDir?: string, customZoteroPath?: string) {
    this.assetProvider = new ZoteroAssetProvider(pluginDir, customZoteroPath);
  }

  public isAvailable(): boolean {
    return this.assetProvider.isAvailable();
  }

  /**
   * 确保 SDT 神经网络引擎包已就绪：
   * 1. 若本地已有 sdt-assets.zip 或已安装 Zotero 10 omni.ja，立即返回 true；
   * 2. 若未安装 Zotero 10，则首次自动从本插件 GitHub Release（含国内镜像回退）下载 14MB 独立引擎包 sdt-assets.zip 并永久缓存。
   */
  public async ensureAssetsReady(onStatus?: (msg: string) => void): Promise<boolean> {
    if (this.isAvailable()) return true;
    if (!this.pluginDir) return false;
    if (this.downloadPromise) return this.downloadPromise;

    this.downloadPromise = (async () => {
      try {
        const fs = require("fs") as typeof import("fs");
        const path = require("path") as typeof import("path");
        const { requestUrl } = require("obsidian") as typeof import("obsidian");
        const targetPath = path.join(this.pluginDir!, "sdt-assets.zip");
        const tmpPath = `${targetPath}.tmp`;

        for (let i = 0; i < SDT_ASSETS_MIRROR_URLS.length; i++) {
          const url = SDT_ASSETS_MIRROR_URLS[i];
          const sourceLabel = i === 0 ? "GitHub Release" : `备用镜像 ${i}`;
          onStatus?.(`首次使用：正在自动下载内置 SDT 版面引擎（约 14 MB，${sourceLabel}）...`);
          try {
            const resp = await requestUrl({
              url,
              method: "GET",
              throw: false,
            });
            if (resp.status >= 200 && resp.status < 300 && resp.arrayBuffer) {
              const bytes = new Uint8Array(resp.arrayBuffer);
              // 校验 ZIP 魔数 (PK\x03\x04) 且文件完整（> 5 MB）
              if (
                bytes.byteLength > 5 * 1024 * 1024 &&
                bytes[0] === 0x50 &&
                bytes[1] === 0x4b &&
                bytes[2] === 0x03 &&
                bytes[3] === 0x04
              ) {
                fs.mkdirSync(this.pluginDir!, { recursive: true });
                fs.writeFileSync(tmpPath, Buffer.from(bytes));
                fs.renameSync(tmpPath, targetPath);
                this.assetProvider.reset();
                if (this.isAvailable()) {
                  onStatus?.("内置 SDT 版面引擎已就绪，正在解析论文结构...");
                  return true;
                }
              }
            }
          } catch (err) {
            console.warn(`[Interlinear ZoteroSDT] 从 ${sourceLabel} 下载引擎包失败:`, err);
          }
        }
      } catch (err) {
        console.warn("[Interlinear ZoteroSDT] 自动下载内置 SDT 引擎包异常:", err);
      }
      return false;
    })();

    try {
      return await this.downloadPromise;
    } finally {
      this.downloadPromise = null;
    }
  }

  public getSourceDescription(): string | null {
    return this.assetProvider.getSourceDescription();
  }

  /**
   * 计算 PDF 字节流的 MD5 sourceHash (与 Zotero Zotero.Utilities.Internal.md5 一致，32位十六进制)
   */
  public computeSourceHash(pdfBytes: Uint8Array): string {
    try {
      const crypto = require("crypto") as typeof import("crypto");
      return crypto.createHash("md5").update(pdfBytes).digest("hex");
    } catch {
      // 浏览器端回退哈希 (生成 32 位 hex)
      let h1 = 0x811c9dc5;
      let h2 = 0x01000193;
      for (let i = 0; i < pdfBytes.length; i++) {
        h1 ^= pdfBytes[i];
        h1 = Math.imul(h1, 0x01000193) >>> 0;
        h2 ^= pdfBytes[i];
        h2 = Math.imul(h2, 0x85ebca6b) >>> 0;
      }
      return (
        h1.toString(16).padStart(8, "0") +
        h2.toString(16).padStart(8, "0") +
        (h1 ^ h2).toString(16).padStart(8, "0") +
        pdfBytes.length.toString(16).padStart(8, "0").slice(-8)
      );
    }
  }

  private getDiskCachePath(sourceHash: string): string | null {
    if (!this.pluginDir) return null;
    try {
      const path = require("path") as typeof import("path");
      return path.join(this.pluginDir, "sdt-cache", `${sourceHash}.zotero-sdt-cache`);
    } catch {
      return null;
    }
  }

  private inflateRawSync(compressed: Uint8Array): Uint8Array {
    const zlib = require("zlib") as typeof import("zlib");
    const buf = zlib.inflateRawSync(compressed);
    return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
  }

  private ensureWorker(): Worker {
    if (this.worker) return this.worker;

    const scriptBytes = this.assetProvider.getWorkerScriptBytes();
    const blob = new Blob([scriptBytes as unknown as BlobPart], {
      type: "application/javascript",
    });
    this.workerBlobUrl = URL.createObjectURL(blob);
    const worker = new Worker(this.workerBlobUrl);

    worker.onmessage = (event: MessageEvent) => {
      const msg = event.data;
      if (!msg || typeof msg !== "object") return;

      // 1. 进度通知
      if (msg.progressID !== undefined) {
        const pending = this.pendingRequests.get(msg.progressID);
        if (pending?.onProgress && typeof msg.data?.progress === "number") {
          pending.onProgress(msg.data.progress);
        }
        return;
      }

      // 2. Worker 完成结果
      if (msg.responseID !== undefined) {
        const pending = this.pendingRequests.get(msg.responseID);
        if (!pending) return;
        this.pendingRequests.delete(msg.responseID);
        if (msg.error) {
          const err = new Error(msg.error.message || JSON.stringify(msg.error));
          pending.reject(err);
        } else {
          pending.resolve(msg.data);
        }
        return;
      }

      // 3. Worker 向主线程请求 ONNX 模型 / WASM / CMap / 标准字体 (FetchData)
      if (msg.action === "FetchData") {
        try {
          const data = this.assetProvider.fetchWorkerData(String(msg.data));
          worker.postMessage(
            {
              responseID: msg.id,
              data,
            },
            [data.buffer]
          );
        } catch (err: any) {
          worker.postMessage({
            responseID: msg.id,
            error: {
              name: err?.name || "Error",
              message: err?.message || String(err),
            },
          });
        }
      }
    };

    worker.onerror = (err) => {
      console.error("[Interlinear ZoteroSDT] Worker error:", err);
    };

    this.worker = worker;
    return worker;
  }

  /**
   * 复刻 Zotero.SDT.ensure(item, { onProgress })
   * 输入 PDF 原始字节，返回 Zotero 10 官方完整 SDTStructure
   */
  public async ensure(
    pdfBytes: Uint8Array,
    options: {
      onProgress?: (progress: number) => void;
      forceRebuild?: boolean;
    } = {}
  ): Promise<SDTStructure> {
    const sourceHash = this.computeSourceHash(pdfBytes);
    const cachePath = this.getDiskCachePath(sourceHash);

    // 1. 优先命中磁盘上的 .zotero-sdt-cache 缓存
    if (!options.forceRebuild && cachePath) {
      try {
        const fs = require("fs") as typeof import("fs");
        if (fs.existsSync(cachePath)) {
          const cachedBytes = new Uint8Array(fs.readFileSync(cachePath));
          const structure = materializeSDTPack(cachedBytes, (c) => this.inflateRawSync(c));
          if (structure?.metadata?.sourceHash === sourceHash && structure.content?.length > 0) {
            options.onProgress?.(100);
            return structure;
          }
        }
      } catch (e) {
        console.warn("[Interlinear ZoteroSDT] 读取 SDT 缓存失败，将重新生成:", e);
      }
    }

    // 2. 启动 Zotero document-worker 运行 ONNX 神经网络版面分割与结构提取
    const worker = this.ensureWorker();
    const id = this.nextMessageId++;
    const pdfCopy = pdfBytes.slice().buffer;

    const result = await new Promise<{ buf: ArrayBuffer }>((resolve, reject) => {
      this.pendingRequests.set(id, {
        resolve,
        reject,
        onProgress: options.onProgress,
      });
      worker.postMessage(
        {
          id,
          action: "getStructuredDocumentText",
          data: {
            buf: pdfCopy,
            contentType: "application/pdf",
            sourceHash,
            reportProgress: typeof options.onProgress === "function",
          },
        },
        [pdfCopy]
      );
    });

    const packBytes = new Uint8Array(result.buf);

    // 3. 写入本地 .zotero-sdt-cache 持久化缓存（下次打开秒开）
    if (cachePath) {
      try {
        const fs = require("fs") as typeof import("fs");
        const path = require("path") as typeof import("path");
        fs.mkdirSync(path.dirname(cachePath), { recursive: true });
        fs.writeFileSync(cachePath, Buffer.from(packBytes));
      } catch (e) {
        console.warn("[Interlinear ZoteroSDT] 写入 SDT 缓存失败:", e);
      }
    }

    // 4. 解包并物化为 SDTStructure
    const structure = materializeSDTPack(packBytes, (c) => this.inflateRawSync(c));
    options.onProgress?.(100);
    return structure;
  }

  public destroy(): void {
    if (this.worker) {
      this.worker.terminate();
      this.worker = null;
    }
    if (this.workerBlobUrl) {
      URL.revokeObjectURL(this.workerBlobUrl);
      this.workerBlobUrl = null;
    }
    this.pendingRequests.clear();
  }
}
