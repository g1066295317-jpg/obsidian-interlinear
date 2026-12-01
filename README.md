<!-- README_SYNC: source=working-tree; updated=2026-12-01 -->

<p align="center">
  简体中文 · <a href="./README_EN.md">English</a>
</p>

# Interlinear for Obsidian

> [!IMPORTANT]
> **当前状态（2026-12-01）**：今日发现功能移植尚不完善，当前版本仍需安装 Zotero 10 才能正常使用完整功能。未安装 Zotero 时的内置回退方案尚不能替代完整功能，目前正在修改和完善。

> 面向 Obsidian 用户的沉浸式段落对照翻译插件，移植自 [Muanyan-mjq/zotero-interlinear](https://github.com/Muanyan-mjq/zotero-interlinear) —— 让 Markdown 实时预览、阅读视图与学术 PDF（支持 Zotero 10 官方 SDT 版面引擎）在原窗口内实现按需翻译、左右内嵌对照与双向同步滚动。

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
| 双栏学术 PDF 直接抽取文本顺序混乱、公式变乱码 | **完整移植 SDT 神经网络版面引擎（无需安装 Zotero）**：首次打开 PDF 自动下载并缓存 14 MB 独立 ONNX 版面引擎包（`sdt-assets.zip`），实现跨列段落无缝拼接与公式/图表高清裁剪（纯离线环境自动回退防串字单列切片器） |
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

### 安装前

- 插件声明的最低版本为 **Obsidian 1.5.0**。在当前知识库的 **设置 → 第三方插件** 中关闭受限模式，允许启用第三方插件。
- 下文的 `<Vault>` 指你的知识库根目录，默认配置目录为 `.obsidian`；如果使用了自定义配置目录，请替换为实际目录。安装和启用按知识库分别管理。
- 手动安装和 BRAT 安装无需 Node.js；只有从源码构建才需要开发环境。当前版本需安装 Zotero 10 才能正常使用完整功能；未安装时的内置回退方案仍在完善中。

### 方式一：下载 Release（推荐）

1. 打开 [Releases 页面](https://github.com/g1066295317-jpg/obsidian-interlinear/releases)，展开所选版本的 **Assets**，下载同一版本的 `main.js`、`manifest.json` 和 `styles.css`。自动生成的 **Source code (zip / tar.gz)** 是源码归档，不包含构建好的 `main.js`。
2. 关闭 Obsidian，在当前知识库中创建 `<Vault>/.obsidian/plugins/obsidian-interlinear/`，将三个文件直接放入该目录，避免多嵌套一层文件夹：

```text
<Vault>/
└── .obsidian/
    └── plugins/
        └── obsidian-interlinear/
            ├── main.js
            ├── manifest.json
            └── styles.css
```

3. 重新打开该知识库，进入 **设置 → 第三方插件 → 已安装插件**，启用 **Interlinear**。
4. 按下方“首次使用”完成服务配置，再尝试翻译一段短文本。

### 方式二：使用 BRAT 安装与更新

1. 在 Obsidian 的第三方插件市场中搜索 **BRAT**，安装并启用。BRAT 自身要求 **Obsidian 1.7.2 或更高版本**；以其当前版本要求为准。
2. 打开命令面板，执行 BRAT 的 **Add a beta plugin for testing** 命令；界面文字可能随 BRAT 版本或语言变化。
3. 输入仓库地址 `https://github.com/g1066295317-jpg/obsidian-interlinear`，选择需要跟踪的版本并完成添加。
4. 若未自动启用，到 **设置 → 第三方插件 → 已安装插件** 中启用 **Interlinear**。以后可通过 BRAT 检查更新；固定跟踪某一版本时，需要先调整版本选择才能升级。

BRAT 从 GitHub Release 下载插件文件，无需手动复制。详细操作见 [BRAT 官方文档](https://github.com/TfTHacker/obsidian42-brat)。

### 方式三：从源码构建

先安装 **Git、Node.js 和 npm**。建议使用 **Node.js 22**，与本仓库发布工作流一致。

```bash
git clone https://github.com/g1066295317-jpg/obsidian-interlinear.git
cd obsidian-interlinear
npm ci
npm test
npm run build
```

`npm ci` 根据 `package-lock.json` 安装依赖；`npm test` 运行现有测试，`npm run build` 执行类型检查并生成 `main.js`。关闭 Obsidian，将构建后的 `main.js` 与仓库中的 `manifest.json`、`styles.css` 复制到上述插件目录，随后重新打开知识库并启用插件。

### 首次使用

1. 打开 **设置 → Interlinear**，确认翻译引擎和目标语言。
2. 免费翻译默认使用 **MyMemory**，无需 API Key，但需要联网，并受服务可用性和限流影响。Google、微软 Edge 等公共接口也依赖网络；阿里云、Azure 需要配置相应凭据，LibreTranslate 需要服务地址及该实例要求的密钥，自定义 GET 服务需要 URL 模板。
3. 使用 OpenAI 兼容接口、Claude 或 Gemini 时，填写对应服务地址、模型及所需 API Key；使用本地 Ollama 时，先启动服务并准备模型。侧边栏阅读助手复用当前模型后端的配置；免费翻译引擎不支持对话，使用阅读助手前需切换到支持聊天的模型后端。
4. **Markdown**：切换到实时预览或阅读视图，点击视图右上角的翻译图标；也可按住 `Alt` 点击段落，或使用默认的 `Alt + Enter` 单段翻译快捷键。
5. **PDF**：点击原生 PDF 右上角“三个点”旁的翻译图标，在原窗口进入阅读模式并开始翻译。本机可用的 Zotero 10 引擎会优先用于解析；未找到引擎或解析失败时，自动回退到内置单列重排切片器，版面效果可能不同。

待译文本会发送至实际使用的翻译服务。免费翻译默认开启自动降级，失败时可能依次尝试多个服务商；如需固定服务商，请指定后端并关闭自动降级。

### 更新与常见问题

- **手动更新**：先备份插件目录，关闭 Obsidian，用同一新版本的 `main.js`、`manifest.json`、`styles.css` 覆盖旧文件，再重新打开知识库。保留已有的 `data.json`、`cache.json` 和 `sdt-cache/`，以保留设置与缓存；无需删除后重装。
- **找不到插件**：确认操作的是当前知识库，目录名称与 `manifest.json` 中的插件 ID 一致，三个文件直接位于插件目录中，且受限模式已关闭；随后重启 Obsidian。
- **能启用但不能翻译**：先用一段短文本测试，检查所选服务的网络、地址、模型和凭据；公共接口限流或不可用时，可等待重试或切换服务。

---

## 架构与运行机制

- **翻译调度与格式保护**：`src/translationPipeline.ts` 与 `src/translationFormat.ts` 负责短段批处理打包、公式/代码/URL 占位符保护、模型输出清洗以及本地 LRU 缓存（`cache.json`）。
- **双模视图集成**：
  - **Markdown 实时预览**：通过 CodeMirror 6 `StateField` + `WidgetType`（`src/obsidian/livePreviewExtension.ts`）在不改写笔记源文件的前提下注入行间译文小部件。
  - **阅读视图 & PDF 模式**：`src/obsidian/documentSession.ts` 管理按视口优先的并发队列，`src/obsidian/inlineSplitPane.ts` 与 `src/readerScrollSync.ts` 采用增量 DOM Patch 与锚点分段线性插值实现双向同步滚动。
- **PDF 独立 SDT 引擎适配**：`src/obsidian/zoteroSdtEngine.ts` 与 `src/obsidian/zoteroSdtRenderer.ts` 在桌面端完全独立运行（**无需用户安装 Zotero**）：若本机未装 Zotero，首次打开 PDF 时会自动从本仓库 GitHub Release（含国内加速镜像回退）下载约 14 MB 的 `sdt-assets.zip` 独立 ONNX 引擎包并永久缓存于插件目录，在后台 Web Worker 中执行结构提取并本地缓存 `.zotero-sdt-cache`；纯离线或移动端则自动降级为 `src/obsidian/pdfColumnSlicer.ts` 内置单列切片器。

---

## 隐私、安全与开源协议

- **隐私与密钥**：本插件无任何遥测或后台统计。启用免费翻译或自定义模型时，待译文本会直接发送至你所选的服务商；公网明文 `http://` 端点会触发安全确认提示；自定义 API Key 在桌面端优先通过 Electron `safeStorage` 系统钥匙串加密保存。
- **开源协议**：本项目沿用 **[AGPL-3.0-or-later](./LICENSE)** 协议开源。核心翻译管线、协议适配、术语表、外观引擎与交互逻辑移植自 [Muanyan-mjq/zotero-interlinear](https://github.com/Muanyan-mjq/zotero-interlinear) 及上游 [quillamio/bilingual-reader](https://github.com/quillamio/bilingual-reader)，完整署名与修改记录见 [NOTICE.md](./NOTICE.md)。

---

如果这个插件让你的文献阅读和笔记双语整理更顺手，欢迎点个 **Star** 支持，也欢迎关注 **Watch Releases** 获取后续更新或提交 **Issue / PR** 反馈问题。
