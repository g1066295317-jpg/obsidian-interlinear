// SPDX-License-Identifier: AGPL-3.0-or-later
// Interlinear for Obsidian — 主插件入口（完整支持实时预览 Live Preview、阅读视图 Reading View 与 PDF 流式阅读模式）

import type { EditorView } from "@codemirror/view";
import {
  loadMathJax,
  MarkdownView,
  Notice,
  Plugin,
  renderMath,
  TFile,
  WorkspaceLeaf,
} from "obsidian";
import { flushStorage, initStorage } from "./platform/storage";
import { createScrollSync, type ScrollSyncHandle } from "./readerScrollSync";
import { initSecrets } from "./secrets";
import { getSyncReaderTabsEnabled, syncLocaleFromSettings } from "./settings";
import {
  flushTranslationCache,
  initTranslationCache,
  type CacheEntry,
} from "./translationCache";
import { setMathRenderer } from "./translationFormat";
import { getString } from "./utils/locale";
import { logError } from "./utils/log";
import {
  INTERLINEAR_CHAT_VIEW_TYPE,
  InterlinearChatView,
} from "./obsidian/chatView";
import {
  applyDynamicStyles,
  DocumentSession,
  STYLE_ELEMENT_ID,
} from "./obsidian/documentSession";
import { openExportDialog } from "./obsidian/exporter";
import {
  createLivePreviewExtension,
  setLivePreviewWidgetCallbacks,
} from "./obsidian/livePreviewExtension";
import { LivePreviewSession } from "./obsidian/livePreviewSession";
import { InlineSplitPane } from "./obsidian/inlineSplitPane";
import {
  INTERLINEAR_MIRROR_VIEW_TYPE,
  InterlinearMirrorView,
} from "./obsidian/mirrorView";
import {
  destroySharedSdtEngine,
  INTERLINEAR_PDF_VIEW_TYPE,
  InterlinearPdfReaderView,
} from "./obsidian/pdfReaderView";
import { InterlinearSettingTab } from "./obsidian/settingsTab";
import {
  mountNativePdfEntryButton,
  mountViewToolbar,
  type ViewToolbarHandle,
} from "./obsidian/toolbar";

interface ManagedLeafState {
  session: DocumentSession;
  liveSession: LivePreviewSession | null;
  toolbar: ViewToolbarHandle | null;
  inlineSplit: InlineSplitPane | null;
}

export default class InterlinearPlugin extends Plugin {
  private managedByLeaf = new Map<WorkspaceLeaf, ManagedLeafState>();
  private nativePdfButtons = new Map<WorkspaceLeaf, () => void>();
  private tabSyncHandles = new Map<string, ScrollSyncHandle>();
  private lastActiveDocLeaf: WorkspaceLeaf | null = null;

  async onload(): Promise<void> {
    // 1. 初始化配置存储（data.json）
    await initStorage({
      load: async () => {
        const data = await this.loadData();
        return data && typeof data === "object" ? (data as Record<string, unknown>) : {};
      },
      save: async (data) => {
        await this.saveData(data);
      },
    });
    syncLocaleFromSettings();

    // 2. 初始化加密密钥与独立翻译缓存文件（cache.json）
    await initSecrets();
    const cachePath = `${this.manifest.dir}/cache.json`;
    await initTranslationCache({
      load: async () => {
        try {
          if (await this.app.vault.adapter.exists(cachePath)) {
            const raw = await this.app.vault.adapter.read(cachePath);
            const parsed = JSON.parse(raw);
            return parsed && typeof parsed === "object"
              ? (parsed as Record<string, CacheEntry>)
              : {};
          }
        } catch (err) {
          logError(err);
        }
        return {};
      },
      save: async (entries) => {
        try {
          await this.app.vault.adapter.write(cachePath, JSON.stringify(entries));
        } catch (err) {
          logError(err);
        }
      },
    });

    // 3. 接入 Obsidian 原生 MathJax 公式渲染器
    void loadMathJax().catch(() => {});
    setMathRenderer((source, display) => {
      try {
        return renderMath(source, display);
      } catch {
        return null;
      }
    });

    // 4. 注册 CodeMirror 6 实时预览（Live Preview）行间译文扩展与小部件回调
    this.registerEditorExtension(createLivePreviewExtension());
    setLivePreviewWidgetCallbacks({
      onRetry: (cmView, refPath) => {
        const ls = this.findLiveSessionByCm(cmView);
        if (ls) void ls.handleWidgetAction(refPath, "retry");
      },
      onRetranslate: (cmView, refPath) => {
        const ls = this.findLiveSessionByCm(cmView);
        if (ls) void ls.handleWidgetAction(refPath, "retranslate");
      },
      onToggleRemove: (cmView, refPath) => {
        const ls = this.findLiveSessionByCm(cmView);
        if (ls) void ls.handleWidgetAction(refPath, "remove");
      },
    });

    // 5. 注册三个专属原生视图：阅读助手侧边栏 / 左右分屏镜像视图 / PDF 流式阅读视图
    this.registerView(
      INTERLINEAR_CHAT_VIEW_TYPE,
      (leaf) =>
        new InterlinearChatView(leaf, {
          getActiveSession: () => this.getActiveModeSession(),
          getActiveDocumentInfo: () => this.getActiveDocumentInfo(),
          onToggleTranslation: () => this.toggleActiveTranslation(),
          onRetranslate: () => this.retranslateActive(),
          onCancel: () => this.cancelActive(),
          onExport: () => this.exportActive(),
          onOpenSettings: () => this.openSettings(),
          onSetDisplayMode: (mode) => {
            const session = this.getActiveModeSession();
            if (session) session.setMode(mode, true);
          },
        }),
    );

    this.registerView(
      INTERLINEAR_MIRROR_VIEW_TYPE,
      (leaf) => new InterlinearMirrorView(leaf),
    );

    this.registerView(
      INTERLINEAR_PDF_VIEW_TYPE,
      (leaf) =>
        new InterlinearPdfReaderView(leaf, (pdfView) => {
          this.attachPdfReaderSession(pdfView);
        }),
    );

    // 6. 注册五标签设置页
    this.addSettingTab(
      new InterlinearSettingTab(this.app, this, () => {
        this.refreshAllAppearances();
      }),
    );

    // 7. Ribbon 图标
    this.addRibbonIcon("languages", getString("toolbar-toggle-title"), () => {
      void this.toggleActiveTranslation();
    });
    this.addRibbonIcon("message-square-text", getString("obsidian-open-chat"), () => {
      void this.activateChatView();
    });

    // 8. 注册全套命令面板指令
    this.registerCommands();

    // 9. 文件右键菜单：对 .pdf 文件提供“以 Interlinear 阅读模式打开”
    this.registerEvent(
      this.app.workspace.on("file-menu", (menu, file) => {
        if (file instanceof TFile && file.extension.toLowerCase() === "pdf") {
          menu.addItem((item) =>
            item
              .setTitle(getString("obsidian-open-pdf-reader"))
              .setIcon("book-open")
              .onClick(() => {
                void this.openPdfInInterlinearMode(file);
              }),
          );
        }
      }),
    );

    // 10. 监听工作区叶子变化，挂载工具栏与阅读/实时预览双模会话
    this.registerEvent(
      this.app.workspace.on("active-leaf-change", (leaf) => {
        if (
          leaf &&
          (leaf.view instanceof MarkdownView ||
            leaf.view instanceof InterlinearPdfReaderView)
        ) {
          this.lastActiveDocLeaf = leaf;
        }
        this.syncWorkspaceLeaves();
        this.refreshChatViews();
      }),
    );
    this.registerEvent(
      this.app.workspace.on("layout-change", () => {
        this.syncWorkspaceLeaves();
        this.refreshToolbarSnapshots();
      }),
    );
    this.registerEvent(
      this.app.workspace.on("file-open", () => {
        setTimeout(() => this.syncWorkspaceLeaves(), 120);
      }),
    );

    this.app.workspace.onLayoutReady(() => {
      applyDynamicStyles(document);
      this.syncWorkspaceLeaves();
    });
  }

  async onunload(): Promise<void> {
    setLivePreviewWidgetCallbacks(null);
    for (const [, cleanup] of this.nativePdfButtons.entries()) {
      cleanup();
    }
    this.nativePdfButtons.clear();
    for (const [, state] of this.managedByLeaf.entries()) {
      state.inlineSplit?.dispose();
      state.toolbar?.dispose();
      state.liveSession?.dispose();
      state.session.dispose();
    }
    this.managedByLeaf.clear();
    for (const handle of this.tabSyncHandles.values()) {
      handle.dispose();
    }
    this.tabSyncHandles.clear();
    setMathRenderer(null);
    destroySharedSdtEngine();
    document.getElementById(STYLE_ELEMENT_ID)?.remove();
    await flushStorage();
    await flushTranslationCache();
  }

  private findLiveSessionByCm(cmView: EditorView): LivePreviewSession | null {
    for (const state of this.managedByLeaf.values()) {
      if (state.liveSession && state.liveSession.getEditorView() === cmView) {
        return state.liveSession;
      }
    }
    return null;
  }

  private isLeafInLivePreview(leaf: WorkspaceLeaf): boolean {
    return leaf.view instanceof MarkdownView && leaf.view.getMode() === "source";
  }

  private getSessionForLeaf(leaf: WorkspaceLeaf): DocumentSession | LivePreviewSession | null {
    const managed = this.managedByLeaf.get(leaf);
    if (!managed) return null;
    if (this.isLeafInLivePreview(leaf) && managed.liveSession) {
      return managed.liveSession;
    }
    return managed.session;
  }

  private refreshToolbarSnapshots(): void {
    for (const [leaf, managed] of this.managedByLeaf.entries()) {
      const active = this.getSessionForLeaf(leaf);
      if (active) managed.toolbar?.update(active.getSnapshot());
    }
  }

  private registerCommands(): void {
    this.addCommand({
      id: "toggle-translation",
      name: getString("obsidian-command-toggle"),
      callback: () => void this.toggleActiveTranslation(),
    });
    this.addCommand({
      id: "paragraph-mode",
      name: getString("obsidian-command-paragraph-mode"),
      callback: () => void this.enterParagraphModeActive(),
    });
    this.addCommand({
      id: "retranslate-document",
      name: getString("obsidian-command-retranslate"),
      callback: () => void this.retranslateActive(),
    });
    this.addCommand({
      id: "cancel-translation",
      name: getString("obsidian-command-cancel"),
      callback: () => this.cancelActive(),
    });
    this.addCommand({
      id: "cycle-display-mode",
      name: getString("obsidian-command-cycle-display"),
      callback: () => {
        const session = this.getActiveModeSession();
        if (session) session.cycleDisplayMode();
      },
    });
    this.addCommand({
      id: "toggle-split-view",
      name: getString("obsidian-command-toggle-split"),
      callback: () => void this.toggleSplitForActive(),
    });
    this.addCommand({
      id: "export-bilingual",
      name: getString("obsidian-command-export"),
      callback: () => this.exportActive(),
    });
    this.addCommand({
      id: "open-reading-assistant",
      name: getString("obsidian-command-chat"),
      callback: () => void this.activateChatView(),
    });
    this.addCommand({
      id: "open-pdf-interlinear-mode",
      name: getString("obsidian-command-pdf-mode"),
      callback: () => {
        const file = this.app.workspace.getActiveFile();
        if (file && file.extension.toLowerCase() === "pdf") {
          void this.openPdfInInterlinearMode(file);
        } else {
          new Notice(getString("obsidian-no-active-doc"), 3000);
        }
      },
    });
    this.addCommand({
      id: "translate-active-paragraph",
      name: getString("obsidian-command-translate-paragraph"),
      callback: () => void this.translateCurrentSelectionOrParagraph(),
    });
  }

  private openSettings(): void {
    const settingApi = (this.app as any).setting;
    if (settingApi?.open) {
      settingApi.open();
      settingApi.openTabById?.(this.manifest.id);
    } else {
      new Notice(getString("settings-open-failed"), 4000);
    }
  }

  private async activateChatView(): Promise<void> {
    const { workspace } = this.app;
    let leaf = workspace.getLeavesOfType(INTERLINEAR_CHAT_VIEW_TYPE)[0];
    if (!leaf) {
      const rightLeaf = workspace.getRightLeaf(false);
      if (!rightLeaf) return;
      await rightLeaf.setViewState({
        type: INTERLINEAR_CHAT_VIEW_TYPE,
        active: true,
      });
      leaf = rightLeaf;
    }
    workspace.revealLeaf(leaf);
    if (leaf.view instanceof InterlinearChatView) {
      leaf.view.refreshUI();
    }
  }

  private async openPdfInInterlinearMode(
    file: TFile,
    targetLeaf?: WorkspaceLeaf | null,
  ): Promise<void> {
    // 优先复用当前 PDF 所在的原窗口（原地切换，不新开标签页）
    let leaf = targetLeaf ?? null;
    if (!leaf) {
      const active = this.app.workspace.activeLeaf;
      const activeFile = (active?.view as any)?.file;
      if (active && activeFile instanceof TFile && activeFile.path === file.path) {
        leaf = active;
      } else {
        const existingPdfLeaf = this.app.workspace
          .getLeavesOfType("pdf")
          .find((l) => (l.view as any)?.file?.path === file.path);
        leaf = existingPdfLeaf ?? this.app.workspace.getLeaf(false);
      }
    }
    await leaf.setViewState({
      type: INTERLINEAR_PDF_VIEW_TYPE,
      active: true,
      state: { filePath: file.path },
    });
    this.app.workspace.revealLeaf(leaf);
  }

  private async exitPdfInterlinearMode(leaf: WorkspaceLeaf, filePath: string): Promise<void> {
    const abstract = this.app.vault.getAbstractFileByPath(filePath);
    if (!(abstract instanceof TFile)) return;
    await leaf.setViewState({
      type: "pdf",
      active: true,
      state: { file: abstract.path },
    });
    this.app.workspace.revealLeaf(leaf);
  }

  private resolveTargetDocLeaf(): WorkspaceLeaf | null {
    const active = this.app.workspace.activeLeaf;
    if (
      active &&
      (active.view instanceof MarkdownView ||
        active.view instanceof InterlinearPdfReaderView)
    ) {
      return active;
    }
    if (this.lastActiveDocLeaf && this.managedByLeaf.has(this.lastActiveDocLeaf)) {
      return this.lastActiveDocLeaf;
    }
    const mdLeaf = this.app.workspace.getLeavesOfType("markdown")[0];
    if (mdLeaf) return mdLeaf;
    const pdfLeaf = this.app.workspace.getLeavesOfType(INTERLINEAR_PDF_VIEW_TYPE)[0];
    return pdfLeaf || null;
  }

  private getActiveModeSession(): DocumentSession | LivePreviewSession | null {
    const leaf = this.resolveTargetDocLeaf();
    if (!leaf) return null;
    this.syncWorkspaceLeaves();
    return this.getSessionForLeaf(leaf);
  }

  private getActiveDocumentInfo(): {
    docKey: string;
    title: string;
    root: HTMLElement | null;
    scroller: HTMLElement | null;
    fallbackText?: string;
  } | null {
    const leaf = this.resolveTargetDocLeaf();
    if (!leaf) return null;
    if (leaf.view instanceof MarkdownView && leaf.view.file) {
      const managed = this.managedByLeaf.get(leaf);
      const isLive = leaf.view.getMode() === "source";
      const cmSelection = isLive ? leaf.view.editor.getSelection() : "";
      return {
        docKey: leaf.view.file.path,
        title: leaf.view.file.basename,
        root: isLive ? null : managed?.session.host.contentRoot ?? null,
        scroller: isLive ? null : managed?.session.host.scroller ?? null,
        fallbackText: cmSelection || leaf.view.data || "",
      };
    }
    if (leaf.view instanceof InterlinearPdfReaderView && leaf.view.getFilePath()) {
      return {
        docKey: leaf.view.getFilePath(),
        title: leaf.view.getDisplayText(),
        root: leaf.view.getContentRoot(),
        scroller: leaf.view.getScroller(),
      };
    }
    return null;
  }

  private syncWorkspaceLeaves(): void {
    const liveLeaves = new Set<WorkspaceLeaf>();
    const mdLeaves = this.app.workspace.getLeavesOfType("markdown");
    const pdfLeaves = this.app.workspace.getLeavesOfType(INTERLINEAR_PDF_VIEW_TYPE);

    for (const leaf of [...mdLeaves, ...pdfLeaves]) {
      liveLeaves.add(leaf);
    }

    // 清理已关闭或已切换文件的旧会话
    for (const [leaf, managed] of Array.from(this.managedByLeaf.entries())) {
      if (!liveLeaves.has(leaf)) {
        managed.inlineSplit?.dispose();
        managed.toolbar?.dispose();
        managed.liveSession?.dispose();
        managed.session.dispose();
        this.managedByLeaf.delete(leaf);
        continue;
      }
      if (leaf.view instanceof MarkdownView) {
        const currentKey = leaf.view.file?.path || "";
        const contentRoot = leaf.view.containerEl.querySelector(
          ".markdown-preview-view .markdown-preview-sizer",
        ) as HTMLElement | null;
        if (
          !currentKey ||
          managed.session.host.docKey !== currentKey ||
          (contentRoot && managed.session.host.contentRoot !== contentRoot)
        ) {
          managed.inlineSplit?.dispose();
          managed.toolbar?.dispose();
          managed.liveSession?.dispose();
          managed.session.dispose();
          this.managedByLeaf.delete(leaf);
        }
      }
    }

    // 为所有已打开的 MarkdownView 挂载双模会话（阅读视图 + 实时预览）与工具栏
    for (const leaf of mdLeaves) {
      if (!(leaf.view instanceof MarkdownView) || !leaf.view.file) continue;
      if (this.managedByLeaf.has(leaf)) continue;
      this.attachMarkdownSession(leaf, leaf.view);
    }

    // 为所有原生 PDF 视图在右上角「三个点」旁边挂载一键进入 Interlinear 阅读模式按钮
    const nativePdfLeaves = this.app.workspace.getLeavesOfType("pdf");
    const liveNativePdfSet = new Set<WorkspaceLeaf>(nativePdfLeaves);
    for (const [leaf, cleanup] of Array.from(this.nativePdfButtons.entries())) {
      if (!liveNativePdfSet.has(leaf)) {
        cleanup();
        this.nativePdfButtons.delete(leaf);
      }
    }
    for (const leaf of nativePdfLeaves) {
      const containerEl = leaf.view?.containerEl;
      if (!containerEl) continue;
      if (
        this.nativePdfButtons.has(leaf) &&
        containerEl.querySelector(".interlinear-pdf-entry-btn")
      ) {
        continue;
      }
      const cleanup = mountNativePdfEntryButton(containerEl, () => {
        const file = (leaf.view as any)?.file;
        if (file instanceof TFile && file.extension.toLowerCase() === "pdf") {
          void this.openPdfInInterlinearMode(file, leaf);
        }
      });
      if (cleanup) {
        this.nativePdfButtons.set(leaf, cleanup);
      }
    }

    this.rebuildTabScrollSync();
  }

  private attachMarkdownSession(leaf: WorkspaceLeaf, view: MarkdownView): void {
    const file = view.file;
    if (!file) return;
    const scroller = view.containerEl.querySelector(".markdown-preview-view") as HTMLElement | null;
    const contentRoot = view.containerEl.querySelector(
      ".markdown-preview-view .markdown-preview-sizer",
    ) as HTMLElement | null;
    if (!scroller || !contentRoot) return;

    const managedRef: { current: ManagedLeafState | null } = { current: null };

    const session = new DocumentSession({
      docKey: file.path,
      title: file.basename,
      contentRoot,
      scroller,
      isPdfMode: false,
      getExtraRoots: () => {
        const mirrorRoot = managedRef.current?.inlineSplit?.getMirrorRoot();
        return mirrorRoot ? [mirrorRoot] : [];
      },
      getExtraScrollers: () => {
        const sc = managedRef.current?.inlineSplit?.getScroller();
        return sc ? [sc] : [];
      },
      onStateChange: (snapshot) => {
        if (!this.isLeafInLivePreview(leaf)) {
          managedRef.current?.toolbar?.update(snapshot);
        }
        this.refreshChatViews();
      },
      onMirrorDirty: () => {
        managedRef.current?.inlineSplit?.syncFromSource();
      },
    });

    const liveSession = new LivePreviewSession({
      docKey: file.path,
      title: file.basename,
      markdownView: view,
      onStateChange: (snapshot) => {
        if (this.isLeafInLivePreview(leaf)) {
          managedRef.current?.toolbar?.update(snapshot);
        }
        this.refreshChatViews();
      },
      onMirrorDirty: () => {
        managedRef.current?.inlineSplit?.syncFromSource();
      },
    });

    const toolbar = mountViewToolbar(view.containerEl, {
      onToggle: () => void this.toggleLeafTranslation(leaf),
      onParagraphMode: () => void this.enterParagraphModeLeaf(leaf),
      onRetranslate: () => void this.retranslateLeaf(leaf),
      onCancel: () => this.getSessionForLeaf(leaf)?.cancelByUser(),
      onCycleDisplay: () => this.getSessionForLeaf(leaf)?.cycleDisplayMode(),
      onToggleSplit: () => void this.toggleSplitForLeaf(leaf),
      onExport: () => {
        const active = this.getSessionForLeaf(leaf);
        if (active) openExportDialog(this.app, active);
      },
      onOpenSettings: () => this.openSettings(),
    });

    const state: ManagedLeafState = {
      session,
      liveSession,
      toolbar,
      inlineSplit: null,
    };
    managedRef.current = state;
    this.managedByLeaf.set(leaf, state);

    const active = this.getSessionForLeaf(leaf);
    if (active) toolbar?.update(active.getSnapshot());

    if (view.getMode() === "preview") {
      void session.runAutoTranslateIfConfigured();
    } else {
      void liveSession.runAutoTranslateIfConfigured();
    }
  }

  private attachPdfReaderSession(pdfView: InterlinearPdfReaderView): void {
    const leaf = pdfView.leaf;
    const old = this.managedByLeaf.get(leaf);
    if (old) {
      old.inlineSplit?.dispose();
      old.toolbar?.dispose();
      old.liveSession?.dispose();
      old.session.dispose();
      this.managedByLeaf.delete(leaf);
    }

    const scroller = pdfView.getScroller();
    const contentRoot = pdfView.getContentRoot();
    if (!scroller || !contentRoot) return;

    const managedRef: { current: ManagedLeafState | null } = { current: null };
    const session = new DocumentSession({
      docKey: pdfView.getFilePath(),
      title: pdfView.getDisplayText(),
      contentRoot,
      scroller,
      isPdfMode: true,
      totalPages: pdfView.getTotalPages(),
      getExtraRoots: () => {
        const mirrorRoot = managedRef.current?.inlineSplit?.getMirrorRoot();
        return mirrorRoot ? [mirrorRoot] : [];
      },
      getExtraScrollers: () => {
        const sc = managedRef.current?.inlineSplit?.getScroller();
        return sc ? [sc] : [];
      },
      onStateChange: (snapshot) => {
        managedRef.current?.toolbar?.update(snapshot);
        this.refreshChatViews();
      },
      onMirrorDirty: () => {
        managedRef.current?.inlineSplit?.syncFromSource();
      },
    });
    pdfView.session = session;

    const toolbar = mountViewToolbar(pdfView.containerEl, {
      onToggle: () => void session.handleToggleClick(),
      onParagraphMode: () => session.enterParagraphMode(),
      onRetranslate: () => void session.retranslateAll(false),
      onCancel: () => session.cancelByUser(),
      onCycleDisplay: () => session.cycleDisplayMode(),
      onToggleSplit: () => void this.toggleSplitForLeaf(leaf),
      onExport: () => openExportDialog(this.app, session),
      onOpenSettings: () => this.openSettings(),
      onExitPdfMode: () => void this.exitPdfInterlinearMode(leaf, pdfView.getFilePath()),
    });

    const state: ManagedLeafState = {
      session,
      liveSession: null,
      toolbar,
      inlineSplit: null,
    };
    managedRef.current = state;
    this.managedByLeaf.set(leaf, state);
    toolbar?.update(session.getSnapshot());
    // 进入 PDF Interlinear 阅读模式后自动启动全文翻译（已缓存段落瞬时回填）
    void session.startFullTranslation(false);
  }

  private async toggleLeafTranslation(leaf: WorkspaceLeaf): Promise<void> {
    this.syncWorkspaceLeaves();
    const active = this.getSessionForLeaf(leaf);
    if (!active) {
      new Notice(getString("obsidian-no-active-doc"), 3000);
      return;
    }
    await active.handleToggleClick();
  }

  private async enterParagraphModeLeaf(leaf: WorkspaceLeaf): Promise<void> {
    this.syncWorkspaceLeaves();
    this.getSessionForLeaf(leaf)?.enterParagraphMode();
  }

  private async retranslateLeaf(leaf: WorkspaceLeaf): Promise<void> {
    this.syncWorkspaceLeaves();
    const active = this.getSessionForLeaf(leaf);
    if (active) await active.retranslateAll(false);
  }

  private async toggleActiveTranslation(): Promise<void> {
    const leaf = this.resolveTargetDocLeaf();
    if (!leaf) {
      const file = this.app.workspace.getActiveFile();
      if (file && file.extension.toLowerCase() === "pdf") {
        await this.openPdfInInterlinearMode(file);
        return;
      }
      new Notice(getString("obsidian-no-active-doc"), 3000);
      return;
    }
    await this.toggleLeafTranslation(leaf);
  }

  private async enterParagraphModeActive(): Promise<void> {
    const leaf = this.resolveTargetDocLeaf();
    if (leaf) await this.enterParagraphModeLeaf(leaf);
  }

  private async retranslateActive(): Promise<void> {
    const leaf = this.resolveTargetDocLeaf();
    if (leaf) await this.retranslateLeaf(leaf);
  }

  private cancelActive(): void {
    this.getActiveModeSession()?.cancelByUser();
  }

  private exportActive(): void {
    const session = this.getActiveModeSession();
    if (!session) {
      new Notice(getString("export-error-not-active"), 3000);
      return;
    }
    openExportDialog(this.app, session);
  }

  private async translateCurrentSelectionOrParagraph(): Promise<void> {
    const leaf = this.resolveTargetDocLeaf();
    if (!leaf) return;
    this.syncWorkspaceLeaves();
    const active = this.getSessionForLeaf(leaf);
    if (!active) return;

    if (active instanceof LivePreviewSession) {
      await active.translateCursorParagraph(true);
      return;
    }

    const sel = document.getSelection();
    const anchor = sel?.anchorNode;
    const el =
      anchor instanceof HTMLElement ? anchor : anchor?.parentElement ?? null;
    const sourceEl = el?.closest("[data-ref-path]") as HTMLElement | null;
    if (sourceEl) {
      await active.translateSingleParagraph(sourceEl, { toggle: true });
    } else {
      active.enterParagraphMode();
    }
  }

  private async toggleSplitForActive(): Promise<void> {
    const leaf = this.resolveTargetDocLeaf();
    if (!leaf) {
      new Notice(getString("obsidian-no-active-doc"), 3000);
      return;
    }
    await this.toggleSplitForLeaf(leaf);
  }

  private async toggleSplitForLeaf(leaf: WorkspaceLeaf): Promise<void> {
    this.syncWorkspaceLeaves();
    const managed = this.managedByLeaf.get(leaf);
    const active = this.getSessionForLeaf(leaf);
    if (!managed || !active) return;

    // 已经处于原窗口内嵌双栏模式 -> 关闭内嵌右栏
    if (managed.inlineSplit) {
      managed.inlineSplit.dispose();
      managed.inlineSplit = null;
      active.setSplitActive(false);
      return;
    }

    // 在当前标签页的 .view-content 内部原地挂载左右双栏（绝不新开标签页或拆分 Obsidian 窗口）
    const viewContentEl = leaf.view.containerEl.querySelector(".view-content") as HTMLElement | null;
    if (!viewContentEl) return;

    const inlineSplit = new InlineSplitPane(viewContentEl);
    managed.inlineSplit = inlineSplit;
    active.setSplitActive(true);

    if (active instanceof LivePreviewSession) {
      inlineSplit.bindLiveSession(active);
    } else {
      inlineSplit.bindSession(active);
    }
  }

  private rebuildTabScrollSync(): void {
    for (const handle of this.tabSyncHandles.values()) {
      handle.dispose();
    }
    this.tabSyncHandles.clear();
    if (!getSyncReaderTabsEnabled()) return;

    const groups = new Map<string, DocumentSession[]>();
    for (const managed of this.managedByLeaf.values()) {
      const key = managed.session.host.docKey;
      const list = groups.get(key) || [];
      list.push(managed.session);
      groups.set(key, list);
    }

    for (const [docKey, sessions] of groups.entries()) {
      if (sessions.length < 2) continue;
      const sync = createScrollSync(
        sessions.map((s) => ({
          scroller: s.host.scroller,
          content: s.host.contentRoot,
        })),
      );
      sync.start();
      this.tabSyncHandles.set(docKey, sync);
    }
  }

  private refreshAllAppearances(): void {
    applyDynamicStyles(document);
    for (const managed of this.managedByLeaf.values()) {
      managed.session.refreshAppearance();
      managed.inlineSplit?.syncFromSource();
    }
    this.rebuildTabScrollSync();
    this.refreshChatViews();
  }

  private refreshChatViews(): void {
    for (const leaf of this.app.workspace.getLeavesOfType(INTERLINEAR_CHAT_VIEW_TYPE)) {
      if (leaf.view instanceof InterlinearChatView) {
        leaf.view.refreshUI();
      }
    }
  }
}
