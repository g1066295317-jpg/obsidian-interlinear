// SPDX-License-Identifier: AGPL-3.0-or-later
// Interlinear for Obsidian — 左右分屏对照镜像视图（兼容阅读视图、PDF 模式与实时预览编辑模式）

import { ItemView, type WorkspaceLeaf } from "obsidian";
import { SOURCE_CLASS, TRANSLATION_CLASS } from "../readerHighlight";
import { createScrollSync, type ScrollSyncHandle } from "../readerScrollSync";
import { renderTranslationFragment } from "../translationFormat";
import { getString } from "../utils/locale";
import { applyDynamicStyles, type DocumentSession } from "./documentSession";
import type { LivePreviewSession } from "./livePreviewSession";

export const INTERLINEAR_MIRROR_VIEW_TYPE = "interlinear-mirror-view";

export class InterlinearMirrorView extends ItemView {
  private sourceSession: DocumentSession | null = null;
  private liveSession: LivePreviewSession | null = null;
  private scrollerEl: HTMLElement | null = null;
  private mirrorRootEl: HTMLElement | null = null;
  private scrollSync: ScrollSyncHandle | null = null;
  private liveScrollCleanup: (() => void) | null = null;
  private onCloseCallback: (() => void) | null = null;

  constructor(leaf: WorkspaceLeaf) {
    super(leaf);
  }

  getViewType(): string {
    return INTERLINEAR_MIRROR_VIEW_TYPE;
  }

  getDisplayText(): string {
    const title = this.sourceSession?.host.title || this.liveSession?.host.title;
    return title
      ? `${getString("obsidian-split-title")} — ${title}`
      : getString("obsidian-split-title");
  }

  getIcon(): string {
    return "columns-2";
  }

  async onOpen(): Promise<void> {
    const container = this.containerEl.children[1] as HTMLElement;
    container.empty();
    container.addClass("interlinear-mirror-container");

    this.scrollerEl = container.createDiv({ cls: "interlinear-mirror-scroller" });
    this.mirrorRootEl = this.scrollerEl.createDiv({
      cls: "interlinear-root interlinear-mirror-root markdown-preview-section",
    });
    this.mirrorRootEl.setAttribute("data-interlinear-display", "target-only");
    applyDynamicStyles(container.ownerDocument);

    this.renderEmptyHint();
  }

  async onClose(): Promise<void> {
    this.detachSession();
    this.onCloseCallback?.();
    this.onCloseCallback = null;
  }

  getMirrorRoot(): HTMLElement | null {
    return this.mirrorRootEl;
  }

  bindSession(session: DocumentSession, onClose: () => void): void {
    this.detachSession();
    this.sourceSession = session;
    this.onCloseCallback = onClose;
    this.syncFromSource();

    if (this.scrollerEl && this.mirrorRootEl) {
      this.scrollSync = createScrollSync([
        { scroller: session.host.scroller, content: session.host.contentRoot },
        { scroller: this.scrollerEl, content: this.mirrorRootEl },
      ]);
      this.scrollSync.start();
    }
  }

  bindLiveSession(session: LivePreviewSession, onClose: () => void): void {
    this.detachSession();
    this.liveSession = session;
    this.onCloseCallback = onClose;
    this.syncFromSource();

    // Live Preview 编辑器滚动与镜像窗格按百分比双向同步
    const cmScroller = session.host.markdownView.containerEl.querySelector(
      ".cm-scroller",
    ) as HTMLElement | null;
    if (cmScroller && this.scrollerEl) {
      let suppressUntil = 0;
      const syncRatio = (from: HTMLElement, to: HTMLElement) => {
        if (Date.now() < suppressUntil) return;
        const maxFrom = Math.max(1, from.scrollHeight - from.clientHeight);
        const maxTo = Math.max(0, to.scrollHeight - to.clientHeight);
        const ratio = Math.min(1, Math.max(0, from.scrollTop / maxFrom));
        suppressUntil = Date.now() + 80;
        to.scrollTop = Math.round(ratio * maxTo);
      };
      const mirrorScroller = this.scrollerEl;
      const onLeft = () => syncRatio(cmScroller, mirrorScroller);
      const onRight = () => syncRatio(mirrorScroller, cmScroller);
      cmScroller.addEventListener("scroll", onLeft, { passive: true });
      mirrorScroller.addEventListener("scroll", onRight, { passive: true });
      this.liveScrollCleanup = () => {
        cmScroller.removeEventListener("scroll", onLeft);
        mirrorScroller.removeEventListener("scroll", onRight);
      };
    }
  }

  detachSession(): void {
    this.scrollSync?.dispose();
    this.scrollSync = null;
    this.liveScrollCleanup?.();
    this.liveScrollCleanup = null;
    if (this.sourceSession) {
      this.sourceSession.setSplitActive(false);
      this.sourceSession = null;
    }
    if (this.liveSession) {
      this.liveSession.setSplitActive(false);
      this.liveSession = null;
    }
  }

  private renderEmptyHint(): void {
    if (!this.mirrorRootEl) return;
    this.mirrorRootEl.empty();
    this.mirrorRootEl.createDiv({
      cls: "interlinear-mirror-empty",
      text: getString("obsidian-mirror-waiting"),
    });
  }

  syncFromSource(): void {
    if (!this.mirrorRootEl) return;
    const doc = this.mirrorRootEl.ownerDocument;
    applyDynamicStyles(doc);

    if (this.liveSession) {
      const pairs = this.liveSession.collectPairsForExport();
      const translated = pairs.filter((p) => !!p.translation);
      this.mirrorRootEl.empty();
      if (!translated.length) {
        this.renderEmptyHint();
        return;
      }
      const fragment = doc.createDocumentFragment();
      for (const pair of translated) {
        const block = doc.createElement("div");
        block.className = `${TRANSLATION_CLASS} is-done`;
        block.dataset.sourceRefPath = pair.refPath;
        block.dataset.translationText = pair.translation;
        block.append(renderTranslationFragment(doc, pair.translation));
        fragment.appendChild(block);
      }
      this.mirrorRootEl.appendChild(fragment);
      return;
    }

    if (!this.sourceSession) return;
    const srcRoot = this.sourceSession.host.contentRoot;
    const blocks = Array.from(
      srcRoot.querySelectorAll(
        `.${TRANSLATION_CLASS}, .${SOURCE_CLASS}, figure.sdt-source-crop, .interlinear-pdf-crop`
      ),
    ) as HTMLElement[];

    if (!blocks.length) {
      this.renderEmptyHint();
      return;
    }

    const fragment = doc.createDocumentFragment();
    let mirroredCount = 0;

    for (const el of blocks) {
      if (el.classList.contains(TRANSLATION_CLASS)) {
        const cloned = doc.importNode(el, true) as HTMLElement;
        fragment.appendChild(cloned);
        mirroredCount++;
      } else if (
        el.classList.contains("sdt-source-crop") ||
        el.classList.contains("interlinear-pdf-crop")
      ) {
        const cloned = doc.importNode(el, true) as HTMLElement;
        fragment.appendChild(cloned);
        mirroredCount++;
      } else if (
        el.classList.contains(SOURCE_CLASS) &&
        !el.classList.contains("interlinear-pdf-slice") &&
        el.querySelector("figure, table, img, svg, canvas, video, .math-block")
      ) {
        const cloned = doc.importNode(el, true) as HTMLElement;
        fragment.appendChild(cloned);
        mirroredCount++;
      }
    }

    const prevRightScrollTop = this.scrollerEl ? this.scrollerEl.scrollTop : 0;
    this.mirrorRootEl.empty();
    if (mirroredCount === 0) {
      this.renderEmptyHint();
      return;
    }
    this.mirrorRootEl.appendChild(fragment);
    if (this.scrollerEl && prevRightScrollTop > 0 && this.scrollerEl.scrollTop === 0) {
      this.scrollerEl.scrollTop = prevRightScrollTop;
    }
    this.scrollSync?.resync();
  }
}
