import { describe, it } from "node:test";
import assert from "node:assert/strict";

import {
  maskProtectedSpans,
  restoreProtectedSpans,
  sanitizeModelOutput,
  tokenizeTranslation,
} from "../src/translationFormat.ts";
import {
  buildBatchPayload,
  packBatchItems,
  parseBatchResult,
  splitTextForRequest,
} from "../src/translationPipeline.ts";
import {
  applyGlossaryToTranslation,
  buildGlossaryDirective,
  parseGlossary,
  serializeGlossary,
} from "../src/glossary.ts";
import { isFailureText } from "../src/translationFailure.ts";
import { transition } from "../src/readerToggle.ts";
import {
  buildTranslationCSS,
  DEFAULT_APPEARANCE,
  parseAppearanceImport,
  serializeAppearanceExport,
} from "../src/appearance.ts";
import { BUILT_IN_APPEARANCE_PRESETS } from "../src/appearancePresets.ts";
import { buildDisplayModeCSS, normalizeDisplayMode } from "../src/displayMode.ts";
import { mapSelectionToTranslation } from "../src/highlightText.ts";
import { pickScrollAnchor, targetScrollTop } from "../src/readerScrollSync.ts";
import { assessEndpoint } from "../src/utils/endpointSafety.ts";
import { formatShortcut, matchesShortcut, parseShortcut } from "../src/shortcut.ts";
import { redactSecrets } from "../src/utils/redact.ts";
import {
  clearTranslationCache,
  getCachedTranslation,
  getCacheStats,
  resetCacheForTests,
  setCachedTranslation,
} from "../src/translationCache.ts";
import { ZH_CN_MESSAGES } from "../src/locales/zh-CN.ts";
import { EN_US_MESSAGES } from "../src/locales/en-US.ts";
import { getString, setUILocale } from "../src/utils/locale.ts";
import { findBlockAtOffset, parseMarkdownBlocks } from "../src/obsidian/markdownBlocks.ts";
import { analyzePdfPageLayout, scoreMathLine } from "../src/obsidian/pdfLayoutExtractor.ts";
import { detectTwoColumnGutter, slicePdfPageToSingleColumn } from "../src/obsidian/pdfColumnSlicer.ts";

describe("格式保护、模型清洗与分词渲染", () => {
  it("应保护 LaTeX 公式、行内代码与 URL 并在译后完整还原", () => {
    const src = "See $E=mc^2$ and `const x = 1` at https://obsidian.md/docs for details.";
    const { text: masked, tokens } = maskProtectedSpans(src);
    assert.equal(tokens.length, 3);
    assert.ok(!masked.includes("E=mc^2"));
    assert.ok(masked.includes("⟦IL0⟧"));
    const translated = masked.replace("See", "参见").replace("for details.", "了解详情。");
    const restored = restoreProtectedSpans(translated, tokens);
    assert.ok(restored.includes("$E=mc^2$"));
    assert.ok(restored.includes("`const x = 1`"));
    assert.ok(restored.includes("https://obsidian.md/docs"));
  });

  it("应清洗 LLM 输出的代码围栏、包裹标签与译文前缀", () => {
    assert.equal(sanitizeModelOutput("译文：这是测试。"), "这是测试。");
    assert.equal(sanitizeModelOutput("<answer>Hello</answer>"), "Hello");
    assert.equal(sanitizeModelOutput("```text\n内容\n```"), "内容");
  });

  it("应正确分词粗体、斜体、代码与公式 token", () => {
    const tokens = tokenizeTranslation("使用 **Transformer** 和 `code` 计算 $x^2$");
    const types = tokens.map((t) => t.type);
    assert.deepEqual(types, ["text", "strong", "text", "code", "text", "math"]);
  });
});

describe("翻译批处理与分片管线", () => {
  it("应正确打包短段落并往返解析 [[BRSEG]] 标记", () => {
    const items = [
      { id: "0", text: "First paragraph." },
      { id: "1", text: "Second paragraph." },
      { id: "2", text: "Third paragraph." },
    ];
    const batches = packBatchItems(items, 2000, 6);
    assert.equal(batches.length, 1);
    const payload = buildBatchPayload(batches[0]);
    const parsed = parseBatchResult(payload, 3);
    assert.deepEqual(parsed, ["First paragraph.", "Second paragraph.", "Third paragraph."]);
  });

  it("超长段落应按上限自动切分", () => {
    const longText = "Sentence one. ".repeat(100);
    const chunks = splitTextForRequest(longText, 200);
    assert.ok(chunks.length > 3);
    for (const c of chunks) {
      assert.ok(c.length <= 200);
    }
  });
});

describe("术语表解析、Prompt 注入与译后替换", () => {
  it("应解析 CSV 与 TSV、生成指令并在译文中强制应用术语", () => {
    const csvRaw = "# comment\nsource,target\nattention mechanism,注意力机制\nTransformer,变换器";
    const entries = parseGlossary(csvRaw);
    assert.equal(entries.length, 2);

    const tsvEntries = parseGlossary("source\ttarget\nneural network\t神经网络");
    assert.equal(tsvEntries.length, 1);
    assert.equal(tsvEntries[0].target, "神经网络");

    const directive = buildGlossaryDirective(entries);
    assert.ok(directive.includes("attention mechanism"));
    const applied = applyGlossaryToTranslation("This uses attention mechanism.", entries);
    assert.ok(applied.includes("注意力机制"));
    const csv = serializeGlossary(entries);
    assert.ok(csv.includes("attention mechanism"));
  });
});

describe("LRU 翻译缓存与失败文本拦截", () => {
  it("应命中有效缓存、拦截失败文本并支持一键清理", () => {
    resetCacheForTests();
    setCachedTranslation("openai:ep:m", "notes/a.md", "Hello world", "zh-CN", "你好世界");
    assert.equal(getCachedTranslation("openai:ep:m", "notes/a.md", "Hello world", "zh-CN"), "你好世界");

    // 失败提示文本绝不应写入缓存
    const failSample = "Request error: network timeout";
    assert.equal(isFailureText(failSample), true);
    assert.equal(isFailureText("[请求错误] 服务不可用"), true);
    setCachedTranslation("openai:ep:m", "notes/a.md", "Bad", "zh-CN", failSample);
    assert.equal(getCachedTranslation("openai:ep:m", "notes/a.md", "Bad", "zh-CN"), null);

    assert.equal(getCacheStats().entries, 1);
    const cleared = clearTranslationCache();
    assert.equal(cleared.entries, 1);
    assert.equal(getCacheStats().entries, 0);
  });
});

describe("工具栏状态机、外观引擎与显示模式", () => {
  it("6 状态开关状态机应遵循完整转换表", () => {
    const s1 = transition("empty", "toggle");
    assert.equal(s1.state, "running");
    assert.deepEqual(s1.effects, ["start-run"]);

    const s2 = transition("running", "toggle");
    assert.equal(s2.state, "hidden-paused");
    assert.deepEqual(s2.effects, ["pause-run", "hide"]);

    const s3 = transition("hidden-paused", "toggle");
    assert.equal(s3.state, "running");
    assert.deepEqual(s3.effects, ["show", "resume-run"]);

    const s4 = transition("running", "run-finished");
    assert.equal(s4.state, "shown");
  });

  it("外观引擎应生成 Obsidian .theme-dark 兼容 CSS 并支持 6 预设及 JSON 导入导出", () => {
    assert.equal(BUILT_IN_APPEARANCE_PRESETS.length, 6);
    const customAppearance = {
      ...DEFAULT_APPEARANCE,
      colors: {
        ...DEFAULT_APPEARANCE.colors,
        text: { mode: "split" as const, light: "#1e293b", dark: "#e2e8f0" },
      },
    };
    const css = buildTranslationCSS("interlinear-translation", customAppearance, "reader", {
      targetLanguage: "zh-CN",
      sourceClassName: "interlinear-source",
    });
    assert.ok(css.includes(".interlinear-translation"));
    assert.ok(css.includes(".theme-dark"));

    const json = serializeAppearanceExport(DEFAULT_APPEARANCE);
    const imported = parseAppearanceImport(json);
    assert.equal(imported.error, null);
    assert.equal(imported.appearance.fontSize, DEFAULT_APPEARANCE.fontSize);

    assert.equal(normalizeDisplayMode("side-by-side"), "side-by-side");
    const modeCss = buildDisplayModeCSS("interlinear-translation", "interlinear-source", 1.25);
    assert.ok(modeCss.includes('.interlinear-root[data-interlinear-display="side-by-side"]'));
  });
});

describe("高亮映射、滚动同步、快捷键与端点安全", () => {
  it("划词选区应启发式映射到译文对应句段", () => {
    const src = "First sentence here. Second sentence is longer.";
    const tgt = "第一句话在这里。第二句话稍微长一点。";
    const span = mapSelectionToTranslation(21, src.length, src, tgt);
    assert.ok(span);
    assert.ok(span!.start >= 6);
    assert.ok(span!.end <= tgt.length);
  });

  it("滚动同步锚点与目标位置计算正确", () => {
    const pick = pickScrollAnchor([
      { refPath: "p:1", top: -120, height: 100 },
      { refPath: "p:2", top: -25, height: 100 },
    ]);
    assert.deepEqual(pick, { refPath: "p:2", progress: 0.25 });
    assert.equal(targetScrollTop(500, { top: 40, height: 80 }, 0.25), 560);
  });

  it("端点安全校验应放行 HTTPS 与本地地址、拦截公网明文 HTTP", () => {
    assert.equal(assessEndpoint("https://api.openai.com/v1/chat/completions").needsConfirmation, false);
    assert.equal(assessEndpoint("http://127.0.0.1:11434/v1/chat/completions").needsConfirmation, false);
    assert.equal(assessEndpoint("http://example.com/v1/chat/completions").needsConfirmation, true);
  });

  it("快捷键解析、格式化与单键匹配正确", () => {
    const spec = parseShortcut("Alt+Enter", { allowPlainKey: true });
    assert.ok(spec);
    assert.equal(formatShortcut(spec!), "Alt+Enter");
    assert.equal(matchesShortcut({ key: "Enter", code: "Enter", altKey: true }, spec!), true);
    assert.equal(matchesShortcut({ key: "Enter", code: "Enter", altKey: false }, spec!), false);
  });

  it("日志脱敏应遮蔽 Bearer/sk- 密钥", () => {
    const redacted = redactSecrets("Authorization: Bearer sk-1234567890abcdef1234567890");
    assert.ok(!redacted.includes("sk-1234567890abcdef1234567890"));
  });

  it("中英双语国际化字典键值完整对齐", () => {
    const zhKeys = Object.keys(ZH_CN_MESSAGES).sort();
    const enKeys = Object.keys(EN_US_MESSAGES).sort();
    assert.deepEqual(zhKeys, enKeys);
    setUILocale("zh-CN");
    assert.ok(getString("obsidian-export-saved", { args: { path: "a.md" } }).includes("a.md"));
    setUILocale("en-US");
    assert.ok(getString("obsidian-export-saved", { args: { path: "a.md" } }).includes("a.md"));
  });
});

describe("实时预览（Live Preview）Markdown 段落解析", () => {
  it("应正确跳过 frontmatter、代码块、公式块、表格与参考文献，并保留段落偏移", () => {
    const md = [
      "---",
      "title: Demo",
      "---",
      "",
      "# Attention Is All You Need",
      "",
      "The dominant sequence transduction models are based on `RNN` and $E=mc^2$.",
      "They connect the encoder and decoder.",
      "",
      "```python",
      "print('skip code block')",
      "```",
      "",
      "- First list item with [[WikiLink|alias]]",
      "> [!note] Callout title",
      "> Important quoted note.",
      "",
      "## References",
      "",
      "Vaswani et al. 2017.",
    ].join("\n");

    const blocks = parseMarkdownBlocks(md, {
      body: true,
      titles: true,
      listItems: true,
      notes: true,
      skipReferences: true,
    });

    assert.equal(blocks.length, 4);
    assert.equal(blocks[0].kind, "heading");
    assert.equal(blocks[0].text, "Attention Is All You Need");
    assert.equal(blocks[1].kind, "paragraph");
    assert.ok(blocks[1].text.includes("$E=mc^2$"));
    assert.ok(blocks[1].text.includes("connect the encoder"));
    assert.equal(blocks[2].kind, "list-item");
    assert.equal(blocks[2].text, "First list item with alias");
    assert.equal(blocks[3].kind, "quote");
    assert.ok(blocks[3].text.includes("Important quoted note."));

    // 偏移查找应精准命中正文段落
    const hit = findBlockAtOffset(blocks, blocks[1].fromOffset + 5);
    assert.equal(hit?.refPath, blocks[1].refPath);
  });
});

describe("PDF 版面分析与公式/算法/行内变量保护", () => {
  it("应保护行内希腊字母公式表达式免被机翻破坏", () => {
    const src = "where the unary energy ψu(xi) and pairwise energy ψp(xi, xj) measure cost.";
    const { text: masked, tokens } = maskProtectedSpans(src);
    assert.equal(tokens.length, 2);
    assert.ok(tokens.includes("ψu(xi)"));
    assert.ok(tokens.includes("ψp(xi, xj)"));
    const restored = restoreProtectedSpans(masked, tokens);
    assert.equal(restored, src);
  });

  it("应将独立公式行与算法伪代码识别为高清裁剪块，同时保留含 1×1/3×3/5×5 的正常正文与标题", () => {
    assert.ok(scoreMathLine("E(x) = ∑ i ψu(xi) + ∑ i<j ψp(xi, xj), (1)", []) >= 0.55);
    assert.ok(scoreMathLine("where the unary energy components measure the inverse likelihood.", []) < 0.55);
    // 回归测试：含 1×1, 3×3, 5×5 的正常英文正文行绝不能被误判为公式裁剪
    assert.equal(
      scoreMathLine("architecture are restricted to filter sizes 1×1, 3×3 and 5×5; this decision was based more on convenience.", []),
      0,
    );
    assert.equal(
      scoreMathLine("suggests that the ratio of 3×3 and 5×5 convolutions should increase as we move to higher layers.", []),
      0,
    );

    const blocks = analyzePdfPageLayout(
      [
        { str: "1 Introduction", x: 60, y: 80, width: 120, height: 15, fontSize: 14, fontName: "Nimbus-Bold" },
        { str: "Volumetric data is abundant in biomedical image analysis.", x: 60, y: 110, width: 320, height: 11, fontSize: 10, fontName: "Times" },
        { str: "E(x) = ∑ i ψu(xi) + ∑ i<j ψp(xi, xj), (1)", x: 100, y: 150, width: 220, height: 12, fontSize: 10, fontName: "CMMI10" },
        { str: "Algorithm 1 Mean-field in dense CRFs.", x: 60, y: 200, width: 240, height: 11, fontSize: 10, fontName: "Times-Bold" },
        { str: "Qi(l) ← 1/Zi exp(Ui(l)) for all i", x: 70, y: 220, width: 220, height: 11, fontSize: 10, fontName: "CMMI10" },
        { str: "while not converged do Q(l) ← ∑ w Q(l)", x: 70, y: 238, width: 240, height: 11, fontSize: 10, fontName: "CMMI10" },
      ],
      [{ x: 80, y: 300, width: 300, height: 160 }],
      595,
      842,
    );

    const kinds = blocks.map((b) => (b.kind === "crop" ? `crop:${b.cropType}` : b.kind));
    assert.ok(kinds.includes("heading"));
    assert.ok(kinds.includes("paragraph"));
    assert.ok(kinds.includes("crop:formula"));
    assert.ok(kinds.includes("caption"));
    assert.ok(kinds.includes("crop:algorithm"));
    assert.ok(kinds.includes("crop:figure"));
  });

  it("应正确识别双列 PDF 版面并将其按「通栏 → 左列 → 右列」切割重排为单列，且吸收矢量图短标签", () => {
    const items = [];
    // 顶部通栏大标题
    items.push({
      str: "Going Deeper with Convolutions",
      x: 120,
      y: 60,
      width: 350,
      height: 18,
      fontSize: 16,
      fontName: "Times-Bold",
    });
    // 左列 10 行正文（x: 50..270）
    for (let i = 0; i < 10; i++) {
      items.push({
        str: `Left column sentence line ${i + 1} with normal English prose words.`,
        x: 50,
        y: 120 + i * 16,
        width: 220,
        height: 10,
        fontSize: 10,
        fontName: "Times",
      });
    }
    // 右列 10 行正文（x: 310..530）
    for (let i = 0; i < 10; i++) {
      items.push({
        str: `Right column sentence line ${i + 1} discussing convolutional architectures.`,
        x: 310,
        y: 120 + i * 16,
        width: 220,
        height: 10,
        fontSize: 10,
        fontName: "Times",
      });
    }
    // 右列底部的矢量架构图短标签 + (a) 子图图注
    items.push({
      str: "Filter concatenation",
      x: 360,
      y: 340,
      width: 90,
      height: 9,
      fontSize: 9,
      fontName: "Helvetica",
    });
    items.push({
      str: "1x1 convolutions 3x3 convolutions 5x5 convolutions",
      x: 320,
      y: 375,
      width: 200,
      height: 9,
      fontSize: 9,
      fontName: "Helvetica",
    });
    items.push({
      str: "Previous layer",
      x: 370,
      y: 410,
      width: 70,
      height: 9,
      fontSize: 9,
      fontName: "Helvetica",
    });
    items.push({
      str: "(a) Inception module, na¨ıve version",
      x: 330,
      y: 440,
      width: 170,
      height: 10,
      fontSize: 10,
      fontName: "Times",
    });

    const gutter = detectTwoColumnGutter(items, 595);
    assert.equal(gutter.isTwoColumn, true);
    assert.ok(gutter.gutterX > 270 && gutter.gutterX < 310);

    const sliced = slicePdfPageToSingleColumn(items, [], 595, 842);
    assert.equal(sliced.isTwoColumn, true);

    // 验证阅读顺序：full -> left -> right
    const tags = sliced.slices.map((s) => s.columnTag);
    assert.equal(tags[0], "full");
    assert.ok(tags.indexOf("left") < tags.indexOf("right"));

    // 验证图内短标签（Filter concatenation / Previous layer）已被吸收为 visual-only figure，不再作为独立可翻译段落出现
    const translatableTexts = sliced.slices
      .filter((s) => s.sliceKind === "translatable")
      .map((s) => s.text);
    assert.ok(!translatableTexts.some((t) => t.includes("Filter concatenation")));
    assert.ok(!translatableTexts.some((t) => t.includes("Previous layer")));
    // 且子图图注已被清洗连字为 naïve 并保留为可翻译 caption
    assert.ok(translatableTexts.some((t) => t.includes("(a) Inception module, naïve version")));
    assert.ok(sliced.slices.some((s) => s.sliceKind === "visual-only" && s.role === "figure"));

    // 验证左右列切片绝不越过双栏中缝串字，且同列相邻切片在垂直方向无重叠
    for (const s of sliced.slices) {
      if (s.columnTag === "left") {
        assert.ok(s.bbox.x + s.bbox.width <= sliced.gutterX, "左列切片不得越过中缝");
      } else if (s.columnTag === "right") {
        assert.ok(s.bbox.x >= sliced.gutterX, "右列切片不得侵入左列");
      }
    }
    const leftOnly = sliced.slices.filter((s) => s.columnTag === "left");
    for (let i = 1; i < leftOnly.length; i++) {
      const prevEnd = leftOnly[i - 1].bbox.y + leftOnly[i - 1].bbox.height;
      assert.ok(prevEnd <= leftOnly[i].bbox.y + 0.01, "相邻切片垂直方向不得重叠切到邻行");
    }
  });

  it("Zotero 10 官方 SDT 引擎应支持跨列/跨页段落拼接、连字符消除与公式图表裁剪几何计算", () => {
    const { interpolatePosition } = require("../src/readerScrollSync");
    const pairs = [
      { src: 0, peer: 0 },
      { src: 100, peer: 300 },
      { src: 400, peer: 600 },
    ];
    assert.equal(interpolatePosition(pairs, 0), 0);
    assert.equal(interpolatePosition(pairs, 50), 150);
    assert.equal(interpolatePosition(pairs, 250), 450);
    assert.equal(interpolatePosition(pairs, 999), 600);
    const {
      getPartChain,
      shouldDropHardHyphenAtPartBoundary,
      getPartBoundarySeparator,
    } = require("../src/obsidian/zoteroSdtEngine");
    const {
      getSDTBlockCropGeometry,
      buildBlockPageMap,
    } = require("../src/obsidian/zoteroSdtRenderer");

    const mockStructure = {
      schemaVersion: "1.2.0",
      metadata: { processor: { type: "pdf" }, sourceHash: "0123456789abcdef0123456789abcdef" },
      catalog: {
        pages: [
          {
            pageIndex: 0,
            viewRect: [0, 0, 595, 842],
            rotation: 0,
            userUnit: 1,
            contentRange: [[0], [3]],
          },
        ],
        outline: [],
      },
      content: [
        {
          type: "paragraph",
          nextPart: [1],
          content: [{ text: "In order to avoid patch-alignment issues, current incarnations of the Incep-" }],
        },
        {
          type: "paragraph",
          previousPart: [0],
          content: [{ text: "tion architecture are restricted to filter sizes 1×1, 3×3 and 5×5." }],
        },
        {
          type: "math",
          anchor: {
            pageRects: [[0, 100, 300, 420, 340]],
          },
          content: [{ text: "E(x) = sum psi_u(x_i)" }],
        },
      ],
    };

    const chain = getPartChain(mockStructure, [0]);
    assert.equal(chain.length, 2);
    assert.equal(
      shouldDropHardHyphenAtPartBoundary(chain[0].block, chain[1].block),
      true,
    );
    assert.equal(
      getPartBoundarySeparator(chain[0].block, chain[1].block),
      "",
    );

    const crops = getSDTBlockCropGeometry(mockStructure, [2]);
    assert.equal(crops.length, 1);
    assert.equal(crops[0].pageIndex, 0);
    assert.deepEqual(crops[0].rect, [100, 300, 420, 340]);
    assert.ok(crops[0].displayWidth > 400);
    assert.ok(crops[0].displayHeight > 50);

    const pageMap = buildBlockPageMap(mockStructure);
    assert.equal(pageMap.get(0), 1);
    assert.equal(pageMap.get(2), 1);
  });
});
