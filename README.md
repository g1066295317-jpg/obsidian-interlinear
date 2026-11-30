<!-- README_SYNC: source=working-tree; updated=2026-11-30 -->

<p align="center">
  简体中文 · <a href="./README_EN.md">English</a>
</p>

# Interlinear for Obsidian

> 面向 Obsidian 用户的沉浸式段落对照翻译插件，完整移植自 [Muanyan-mjq/zotero-interlinear](https://github.com/Muanyan-mjq/zotero-interlinear) —— 让 Markdown 实时预览、阅读视图与学术 PDF（支持 Zotero 10 官方 SDT 版面引擎）在原窗口内实现按需翻译、左右内嵌对照与双向同步滚动。

如果这个项目解决了你在 Obsidian 里阅读英文文献和长文档的双语对照痛点，欢迎点击右上角或前往 [GitHub Stargazers](https://github.com/g1066295317-jpg/obsidian-interlinear/stargazers) 点亮一个 **Star** 收藏，并帮助更多需要的用户发现它。

<p align="center">
  <a href="https://github.com/g1066295317-jpg/obsidian-interlinear/stargazers"><img src="https://img.shields.io/github/stars/g1066295317-jpg/obsidian-interlinear?style=flat-square" alt="GitHub Stars" /></a>
  <a href="https://github.com/g1066295317-jpg/obsidian-interlinear/releases"><img src="https://img.shields.io/github/v/release/g1066295317-jpg/obsidian-interlinear?style=flat-square" alt="Release" /></a>
  <a href="https://obsidian.md"><img src="https://img.shields.io/badge/Obsidian-%3E%3D1.5.0-7C3AED?style=flat-square" alt="Obsidian >= 1.5.0" /></a>
  <a href="./LICENSE"><img src="https://img.shields.io/badge/License-AGPL--3.0--or--later-blue?style=flat-square" alt="License: AGPL-3.0-or-later" /></a>
  <a href="https://github.com/g1066295317-jpg/obsidian-interlinear/issues"><img src="https://img.shields.io/github/issues/g1066295317-jpg/obsidian-interlinear?style=flat-square" alt="Issues" /></a>
  <a href="https://github.com/g1066295317-jpg/obsidian-interlinear/commits/main"><img src="https://img.shields.io/github/last-commit/g1066295317-jpg/obsidian-interlinear?style=flat-square" alt="Last Commit" /></a>
</p>

---

## 为什么选择 Interlinear？

| 传统双语阅读痛点 | Interlinear 的解法 |
| --- | --- |
| 整篇复制进翻译软件，原文与译文割裂、公式和代码块错位 | **段落级原位注入**：绝不包裹破坏原 DOM 与 Markdown 源码，自动保护行内/块级 LaTeX 公式、代码与 URL |
| 双栏学术 PDF 直接抽取文本顺序混乱、公式变乱码 | **原生接入 Zotero 10 SDT 引擎**：本地存在 Zotero 10 时直接调用其 ONNX 版面模型，实现跨列段落拼接与公式/图表高清裁剪（无 Zotero 时自动回退内置单列切片器） |
| 切来切去或反复新开分屏窗口，打断阅读流 | **原窗口就地切换**：PDF 右上角「三个点」旁一键进入并自动翻译；支持在**同一标签页内**展开可拖拽宽度的左右对照分屏 |
| 只看翻译时不知道对应哪句原文 | **双向联动高亮与锚点滚动**：悬停或局部划词时高亮对端对应句段；基于段落锚点做分段线性插值双向同步滚动 |

---

## 核心特性

- **三模式全覆盖**：同时支持 Markdown **实时预览（Live Preview）**、**阅读视图（Reading View）** 与内置 **PDF 阅读模式**。
- **四种对照布局**：上下对照、左右并排（49% / 49%）、只看译文（智能保留图表与公式）、只看原文；另支持单标签**原窗口内嵌左右分屏**（带可拖拽分隔条）。
- **五类翻译后端 + 免费多池降级**：
  - 开箱即用的免费路由链：Google 5 独立配额池自动轮换与域名备用、阿里云、Azure AI Translator、微软 Edge、MyMemory、LibreTranslate 与自定义 GET 模板。
  - 大模型后端：OpenAI 兼容接口（DeepSeek / LM Studio / 中转站等）、Anthropic Claude、Google Gemini、本地 Ollama。
- **视口优先并发调度**：6 状态开关状态机，滚动时动态优先翻译可视区附近段落；支持 429 自动冷却续传、连续失败熔断与局部重试。
- **术语表、阅读助手与导出**：支持 CSV / TSV 术语表（LLM Prompt 注入 + 译后词边界强制替换）、按文档隔离的侧边栏阅读助手，以及导出为双语 **Markdown**、独立 **HTML** 或 **A4 PDF**。
- **外观预设与钥匙串加密**：6 套深浅色预设、本地字体探测、HSV 取色器；桌面端 API Key 通过系统钥匙串（Electron `safeStorage`）加密保存。

---

## 快速开始

### 方式一：下载 Release（推荐）

1. 前往 [Releases 页面](https://github.com/g1066295317-jpg/obsidian-interlinear/releases) 下载最新版本的 `main.js`、`manifest.json` 和 `styles.css`（也可使用 Obsidian **BRAT** 插件添加仓库 `g1066295317-jpg/obsidian-interlinear` 自动安装）。
2. 在你的 Obsidian 知识库中新建目录：`<Vault>/.obsidian/plugins/obsidian-interlinear/`，并将上述 3 个文件放入其中。
3. 打开 Obsidian **设置 → 第三方插件**，刷新列表并启用 **Interlinear**。
4. 打开任意 Markdown 笔记或 PDF：
   - **Markdown**：点击视图右上角工具栏的翻译图标，或按 `Alt + Click` / `Alt + Enter` 单段翻译；
   - **PDF**：点击原生 PDF 右上角「三个点」旁边的翻译图标，即可在原窗口切入阅读模式并自动开始翻译。

### 方式二：从源码构建

```bash
git clone https://github.com/g1066295317-jpg/obsidian-interlinear.git
cd obsidian-interlinear
npm install
npm test
npm run build
```

构建完成后，将生成的 `main.js`、`manifest.json` 和 `styles.css` 复制到 `<Vault>/.obsidian/plugins/obsidian-interlinear/`。

---

## 架构与运行机制

- **翻译调度与格式保护**：`src/translationPipeline.ts` 与 `src/translationFormat.ts` 负责短段批处理打包、公式/代码/URL 占位符保护、模型输出清洗以及本地 LRU 缓存（`cache.json`）。
- **双模视图集成**：
  - **Markdown 实时预览**：通过 CodeMirror 6 `StateField` + `WidgetType`（`src/obsidian/livePreviewExtension.ts`）在不改写笔记源文件的前提下注入行间译文小部件。
  - **阅读视图 & PDF 模式**：`src/obsidian/documentSession.ts` 管理按视口优先的并发队列，`src/obsidian/inlineSplitPane.ts` 与 `src/readerScrollSync.ts` 采用增量 DOM Patch 与锚点分段线性插值实现双向同步滚动。
- **PDF Zotero SDT 引擎适配**：`src/obsidian/zoteroSdtEngine.ts` 与 `src/obsidian/zoteroSdtRenderer.ts` 在桌面端会自动探测本机已安装的 Zotero 10 `omni.ja`（不随本仓库分发任何 Zotero 二进制或 ONNX 模型文件），在后台 Web Worker 中执行结构提取并本地缓存 `.zotero-sdt-cache`；若当前设备未安装 Zotero，则自动降级为 `src/obsidian/pdfColumnSlicer.ts` 内置单列切片器。

---

## 隐私、安全与开源协议

- **隐私与密钥**：本插件无任何遥测或后台统计。启用免费翻译或自定义模型时，待译文本会直接发送至你所选的服务商；公网明文 `http://` 端点会触发安全确认提示；自定义 API Key 在桌面端优先通过 Electron `safeStorage` 系统钥匙串加密保存。
- **开源协议**：本项目沿用 **[AGPL-3.0-or-later](./LICENSE)** 协议开源。核心翻译管线、协议适配、术语表、外观引擎与交互逻辑移植自 [Muanyan-mjq/zotero-interlinear](https://github.com/Muanyan-mjq/zotero-interlinear) 及上游 [quillamio/bilingual-reader](https://github.com/quillamio/bilingual-reader)，完整署名与修改记录见 [NOTICE.md](./NOTICE.md)。

---

如果这个插件让你的文献阅读和笔记双语整理更顺手，欢迎点个 **Star** 支持，也欢迎关注 **Watch Releases** 获取后续更新或提交 **Issue / PR** 反馈问题。
