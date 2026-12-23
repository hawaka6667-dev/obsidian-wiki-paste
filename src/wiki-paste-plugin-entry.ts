// @machine:
// Plugin entry point: loads/normalizes settings, registers clipboard/keyboard listeners, and delegates to feature modules.

import { htmlToMarkdown, MarkdownView, Menu, Notice, Platform, Plugin, requestUrl, TFile, type Editor, type View } from "obsidian";
import { autoExpandCanvasNode, type CanvasAutoExpandNode } from "./auto-expand-canvas/canvas-auto-expand";
import { handleCanvasMarkdownPaste } from "./auto-expand-canvas/canvas-markdown-escape";
import { handleCanvasPaste } from "./auto-expand-canvas/canvas-paste";
import { handleCanvasSplitPaste } from "./auto-expand-canvas/canvas-split-paste";
import {
  clearPendingCanvasMarkdown,
  handleCanvasCardClipboardEvent,
  handleCardMarkdownPaste,
} from "./card-copy-to-markdown/card-copy-to-markdown";
import {
  clearPendingCopiedImage,
  copyParsedImageEmbedToClipboard,
  copyVaultImageFileToClipboard,
  findImageEmbedInLine,
  handleCopiedImagePaste,
  handleImageSourceCopy,
  isImageExtension,
  parseSingleImageEmbed,
  type CopyImageSourceHost,
  type ImageFileLike,
} from "./image-copy/copy-image-source";
import { compressPastedImage, startLargeImagePaste } from "./image-copy/large-image-paste";
import { handleCommentAutoPairKeydown } from "./editor-actions/comment-auto-pair";
import { handleMoveSelectedLinesKeydown } from "./editor-actions/move-selected-lines";
import { handleSelectLineThenAllKeydown } from "./editor-actions/select-line-then-all";
import {
  clearRecentInternalMarkdownCopy,
  handleEditorChange,
  handleEditorCut,
  handleEditorPaste,
  handleObsidianCopy,
} from "./escape-markdown-syntax/md-editor-paste-handler";
import {
  LatexDelimiterToggleController,
  toggleLatexDelimiterAtCursor,
  type ToggleableEditor,
} from "./latex-toggle/latex-delimiter-toggle";
import { closePasteOptionsPopup, showPasteOptionsPopup } from "./paste-options/paste-options-popup";
import {
  clearRecentInternalHtmlCopy,
  pasteClipboardHtml,
  rememberInternalHtmlCopy,
} from "./paste-to-html/paste-to-html";
import {
  normalizeSettings,
  WikiPasteSettingTab,
  type StoredWikiPasteSettings,
  type WikiPasteSettings,
} from "./settings";
import { containerContainsTarget, resolveActiveCmEditor } from "./shared/editor-target";
import { openIssueReport } from "./shared/issue-report";
import { checkForPluginUpdate, type UpdateCheckResult } from "./shared/update-check";

export default class WikiPastePlugin extends Plugin {
  settings!: WikiPasteSettings;
  lastUpdateCheck: UpdateCheckResult | null = null;
  private readonly observedDocuments = new WeakSet<Document>();
  private readonly attachedDocuments = new Set<Document>();
  private iframeObserver: MutationObserver | null = null;
  private readonly latexToggleController = new LatexDelimiterToggleController({
    isEnabled: () => this.settings.toggleLatexDelimiterButton,
    resolveEditorForTarget: (target) => {
      const markdownView = this.app.workspace.getActiveViewOfType(MarkdownView);
      const activeView = markdownView ? undefined : this.getCanvasViewForNode(target);
      const fallbackEditor = this.app.workspace.activeEditor?.editor ?? null;
      const editor = resolveActiveCmEditor(target, markdownView, activeView, fallbackEditor);
      if (
        editor
        && typeof editor.getValue === "function"
        && typeof editor.getCursor === "function"
        && typeof editor.posToOffset === "function"
        && typeof editor.offsetToPos === "function"
        && typeof editor.replaceRange === "function"
      ) {
        return editor as ToggleableEditor;
      }
      return null;
    },
    createButton: (parent, options) => parent.createEl("button", {
      cls: options.cls,
      text: options.text,
      attr: {
        type: "button",
        "aria-label": options.title,
        title: options.title,
      },
    }),
  });

  async onload(): Promise<void> {
    const savedSettings = await this.loadData() as StoredWikiPasteSettings | null;
    this.settings = normalizeSettings(savedSettings);
    this.addSettingTab(new WikiPasteSettingTab(this.app, this));

    this.addCommand({
      id: "toggle-latex-delimiters",
      name: "Toggle inline $...$ / display $$...$$ math",
      checkCallback: (checking) => {
        const editor = this.app.workspace.activeEditor?.editor
          ?? this.app.workspace.getActiveViewOfType(MarkdownView)?.editor
          ?? null;
        if (!editor) {
          return false;
        }
        if (checking) {
          return true;
        }
        toggleLatexDelimiterAtCursor(editor as ToggleableEditor);
        return true;
      },
    });

    this.addCommand({
      id: "copy-image-source",
      name: "Copy image under cursor",
      checkCallback: (checking) => {
        const markdownView = this.app.workspace.getActiveViewOfType(MarkdownView);
        const editor = this.app.workspace.activeEditor?.editor ?? markdownView?.editor ?? null;
        if (!editor) {
          return false;
        }
        const sourcePath = markdownView?.file?.path ?? this.app.workspace.getActiveFile()?.path ?? "";
        const resolved = this.resolveCopyableEditorImage(editor, sourcePath);
        if (!resolved) {
          return false;
        }
        if (checking) {
          return true;
        }
        this.runImageCopyAction(copyParsedImageEmbedToClipboard(resolved.parsed, sourcePath, document, resolved.host));
        return true;
      },
    });

    this.addCommand({
      id: "check-for-updates",
      name: "Check for updates",
      callback: () => {
        void this.checkForUpdates().catch(() => {
          new Notice("Failed to check for Wiki Paste updates.");
        });
      },
    });

    this.addCommand({
      id: "submit-issue",
      name: "Submit issue / feedback on GitHub",
      callback: () => this.openIssueReportPage(),
    });

    this.attachDocumentListeners(document);
    this.observeCanvasIframes();

    this.registerDomEvent(window, "blur", () => {
      clearRecentInternalMarkdownCopy(document);
      clearRecentInternalHtmlCopy(document);
      clearPendingCanvasMarkdown(document);
      clearPendingCopiedImage(document);
      for (const doc of this.attachedDocuments) {
        this.latexToggleController.hideAll(doc);
      }
    });

    this.registerEvent(this.app.workspace.on("editor-change", (editor) => {
      handleEditorChange(editor);
    }));

    this.registerEvent(this.app.workspace.on("editor-menu", (menu, editor, info) => {
      if (!this.settings.copyImageSource) {
        return;
      }
      const sourcePath = info.file?.path ?? this.app.workspace.getActiveFile()?.path ?? "";
      const resolved = this.resolveCopyableEditorImage(editor, sourcePath);
      if (!resolved) {
        return;
      }
      menu.addItem((item) => {
        item
          .setTitle("Copy image")
          .setIcon("image")
          .onClick(() => {
            this.runImageCopyAction(copyParsedImageEmbedToClipboard(resolved.parsed, sourcePath, document, resolved.host));
          });
      });
    }));

    this.registerEvent(this.app.workspace.on("file-menu", (menu, file) => {
      if (!this.settings.copyImageSource || !(file instanceof TFile) || !isImageExtension(file.extension)) {
        return;
      }
      const host = this.createImageCopyHost();
      menu.addItem((item) => {
        item
          .setTitle("Copy image")
          .setIcon("image")
          .onClick(() => {
            this.runImageCopyAction(copyVaultImageFileToClipboard(file, document, host));
          });
      });
    }));
  }

  private attachDocumentListeners(targetDoc: Document): void {
    if (this.observedDocuments.has(targetDoc)) {
      return;
    }
    this.observedDocuments.add(targetDoc);
    this.attachedDocuments.add(targetDoc);

    this.latexToggleController.attachToDocument(targetDoc, (el, type, callback, options) => {
      this.registerDomEvent(el, type, callback, options);
    });

    this.registerDomEvent(targetDoc, "copy", (event: ClipboardEvent) => {
      if (this.settings.canvasCardCopyToMarkdown) {
        handleCanvasCardClipboardEvent(event, document, this.getCanvasView(event));
      }
      if (this.settings.copyImageSource) {
        const markdownView = this.app.workspace.getActiveViewOfType(MarkdownView);
        const activeView = markdownView ? undefined : this.getCanvasView(event);
        const fallbackEditor = this.app.workspace.activeEditor?.editor ?? null;
        handleImageSourceCopy(
          event,
          document,
          markdownView,
          activeView,
          fallbackEditor,
          this.createImageCopyHost(),
        );
      } else {
        clearPendingCopiedImage(document);
      }
    }, { capture: true });

    this.registerDomEvent(targetDoc, "copy", (event: ClipboardEvent) => {
      const markdownView = this.app.workspace.getActiveViewOfType(MarkdownView);
      handleObsidianCopy(event, document, markdownView ?? undefined);
      rememberInternalHtmlCopy(event, markdownView ?? undefined);
    });

    this.registerDomEvent(targetDoc, "cut", (event: ClipboardEvent) => {
      if (this.settings.canvasCardCopyToMarkdown) {
        handleCanvasCardClipboardEvent(event, document, this.getCanvasView(event));
      }
      if (this.settings.copyImageSource) {
        const markdownView = this.app.workspace.getActiveViewOfType(MarkdownView);
        const activeView = markdownView ? undefined : this.getCanvasView(event);
        const fallbackEditor = this.app.workspace.activeEditor?.editor ?? null;
        handleImageSourceCopy(
          event,
          document,
          markdownView,
          activeView,
          fallbackEditor,
          this.createImageCopyHost(),
        );
      } else {
        clearPendingCopiedImage(document);
      }
    }, { capture: true });

    this.registerDomEvent(targetDoc, "cut", (event: ClipboardEvent) => {
      const markdownView = this.app.workspace.getActiveViewOfType(MarkdownView);
      handleEditorCut(event, markdownView ?? undefined);
      rememberInternalHtmlCopy(event, markdownView ?? undefined);
    });

    this.registerDomEvent(targetDoc, "keydown", (event: KeyboardEvent) => {
      if (!this.settings.selectLineBeforeAll && !this.settings.moveLinesWithAltArrows && !this.settings.autoPairComments) {
        return;
      }

      const markdownView = this.app.workspace.getActiveViewOfType(MarkdownView);
      const activeView = markdownView ? undefined : this.getCanvasView(event);
      const fallbackEditor = this.app.workspace.activeEditor?.editor ?? null;

      if (
        this.settings.autoPairComments
        && handleCommentAutoPairKeydown(event, markdownView, activeView, fallbackEditor)
      ) {
        return;
      }

      if (
        this.settings.selectLineBeforeAll
        && handleSelectLineThenAllKeydown(event, markdownView, activeView, {
          isMacOS: Platform.isMacOS,
          fallbackEditor,
        })
      ) {
        return;
      }

      if (this.settings.moveLinesWithAltArrows) {
        handleMoveSelectedLinesKeydown(event, markdownView, activeView, fallbackEditor);
      }
    }, { capture: true });

    this.registerDomEvent(targetDoc, "paste", (event: ClipboardEvent) => {
      const markdownView = this.app.workspace.getActiveViewOfType(MarkdownView);
      const activeView = markdownView ? undefined : this.getCanvasView(event);

      if (this.settings.showPasteOptionsPopup && markdownView) {
        this.schedulePasteOptionsPopup(markdownView, event);
      }

      if (this.settings.canvasCardCopyToMarkdown && handleCardMarkdownPaste(
        event,
        document,
        markdownView,
        activeView,
        (node) => {
          if (this.settings.autoExpandCanvasCards && node.nodeEl && node.canvas && node.getData && node.setData) {
            window.requestAnimationFrame(() => void autoExpandCanvasNode(node as CanvasAutoExpandNode));
          }
        },
      )) {
        return;
      }

      if (this.settings.copyImageSource && handleCopiedImagePaste(
        event,
        document,
        markdownView,
        activeView,
        this.app.workspace.activeEditor?.editor ?? null,
      )) {
        return;
      }

      const imagePasteEditor = resolveActiveCmEditor(
        event.target as Element | null,
        markdownView,
        activeView,
        this.app.workspace.activeEditor?.editor ?? null,
      );
      if (this.settings.compressLargePastedImages && imagePasteEditor?.replaceSelection) {
        const sourcePath = markdownView?.file?.path ?? this.app.workspace.getActiveFile()?.path ?? "";
        const imageSizeLimitBytes = this.settings.largePastedImageSizeLimitMb * 1024 * 1024;
        const paste = startLargeImagePaste(event, {
          compressImage: async (file) => await compressPastedImage(file, targetDoc, imageSizeLimitBytes),
          saveAttachment: async (filename, blob) => {
            const path = await this.app.fileManager.getAvailablePathForAttachment(filename, sourcePath);
            const attachment = await this.app.vault.createBinary(path, await blob.arrayBuffer());
            const link = this.app.fileManager.generateMarkdownLink(attachment, sourcePath);
            return link.startsWith("!") ? link : `!${link}`;
          },
          insertMarkdown: (markdown) => imagePasteEditor.replaceSelection?.(markdown),
          notifyError: (message) => new Notice(message),
          thresholdBytes: imageSizeLimitBytes,
        });
        if (paste) {
          void paste;
          return;
        }
      }

      if (this.settings.pasteWebContentAsHtml && markdownView && pasteClipboardHtml(event, markdownView)) {
        return;
      }

      if (
        this.settings.splitMarkdownPasteIntoCanvasCards
        && !markdownView
        && activeView
        && handleCanvasSplitPaste(event, activeView, {
          escapeMarkdownSyntax: this.settings.escapeMarkdownSyntax,
          convertLatexOnPaste: this.settings.convertLatexOnPaste,
          autoExpandCanvasCards: this.settings.autoExpandCanvasCards,
          htmlToMarkdown,
        })
      ) {
        return;
      }

      const pasteOptions = {
        escapeMarkdownSyntax: this.settings.escapeMarkdownSyntax,
        convertLatexOnPaste: this.settings.convertLatexOnPaste,
        afterPasteCursorMode: this.settings.afterPasteCursorMode,
        htmlToMarkdown,
      };
      if (markdownView) {
        handleEditorPaste(event, markdownView, pasteOptions);
      } else if (activeView) {
        handleCanvasMarkdownPaste(event, activeView, pasteOptions);
      }

      if (this.settings.autoExpandCanvasCards && activeView) {
        handleCanvasPaste(event, activeView);
      }
    }, { capture: true });
  }

  private attachIframeDocument(iframe: HTMLIFrameElement): void {
    const attach = () => {
      try {
        if (iframe.contentDocument) {
          this.attachDocumentListeners(iframe.contentDocument);
        }
      } catch {
        // Ignore cross-origin iframes.
      }
    };

    attach();
    this.registerDomEvent(iframe, "load", attach);
  }

  private observeCanvasIframes(): void {
    for (const iframe of Array.from(document.querySelectorAll<HTMLIFrameElement>("iframe.embed-iframe"))) {
      this.attachIframeDocument(iframe);
    }

    this.iframeObserver = new MutationObserver((mutations) => {
      for (const mutation of mutations) {
        for (const node of Array.from(mutation.addedNodes)) {
          if (node instanceof HTMLIFrameElement && node.classList.contains("embed-iframe")) {
            this.attachIframeDocument(node);
          } else if (node instanceof HTMLElement) {
            for (const nested of Array.from(node.querySelectorAll<HTMLIFrameElement>("iframe.embed-iframe"))) {
              this.attachIframeDocument(nested);
            }
          }
        }
      }
    });
    this.iframeObserver.observe(document.body, { childList: true, subtree: true });
  }

  async checkForUpdates(options: { silent?: boolean } = {}): Promise<UpdateCheckResult> {
    const result = await checkForPluginUpdate(this.manifest.version, async (url) => {
      const response = await requestUrl({ url, throw: false });
      return {
        status: response.status,
        json: response.json,
      };
    });
    this.lastUpdateCheck = result;
    if (!options.silent) {
      if (result.status === "update-available") {
        new Notice(`Wiki Paste v${result.latestVersion} is available (current: v${result.currentVersion}).`);
      } else {
        new Notice(`Wiki Paste is up to date (v${result.currentVersion}).`);
      }
    }
    return result;
  }

  openIssueReportPage(): void {
    const platformLabel = Platform.isMacOS
      ? "macOS"
      : Platform.isWin
        ? "Windows"
        : Platform.isLinux
          ? "Linux"
          : Platform.isMobile
            ? "Mobile"
            : "Desktop";
    openIssueReport({
      pluginVersion: this.manifest.version,
      platformLabel,
      settings: this.settings,
    });
  }

  async updateSetting<K extends keyof WikiPasteSettings>(key: K, value: WikiPasteSettings[K]): Promise<void> {
    this.settings[key] = value;
    if (key === "canvasCardCopyToMarkdown" && !value) {
      clearPendingCanvasMarkdown(document);
    }
    if (key === "showPasteOptionsPopup" && !value) {
      closePasteOptionsPopup(document);
    }
    if (key === "toggleLatexDelimiterButton" && !value) {
      for (const doc of this.attachedDocuments) {
        this.latexToggleController.hideAll(doc);
      }
    }
    if (key === "copyImageSource" && !value) {
      clearPendingCopiedImage(document);
    }
    await this.saveData(this.settings);
  }

  private createImageCopyHost(): CopyImageSourceHost {
    return {
      resolveVaultImage: (linkpath, sourcePath) => {
        const linked = this.app.metadataCache.getFirstLinkpathDest(linkpath, sourcePath);
        if (linked && isImageExtension(linked.extension)) {
          return linked;
        }
        const byPath = this.app.vault.getAbstractFileByPath(linkpath);
        if (byPath instanceof TFile && isImageExtension(byPath.extension)) {
          return byPath;
        }
        return null;
      },
      readVaultBinary: async (file: ImageFileLike) => {
        const abstract = this.app.vault.getAbstractFileByPath(file.path);
        if (!(abstract instanceof TFile)) {
          throw new Error(`Image file not found: ${file.path}`);
        }
        return await this.app.vault.readBinary(abstract);
      },
      fetchRemoteBinary: async (url: string) => {
        const response = await requestUrl({ url });
        return response.arrayBuffer;
      },
      getSourcePath: (_target, markdownView) => {
        if (markdownView?.file?.path) {
          return markdownView.file.path;
        }
        return this.app.workspace.getActiveFile()?.path ?? "";
      },
      notifyError: (message) => {
        new Notice(message);
      },
    };
  }

  private resolveCopyableEditorImage(editor: Editor, sourcePath: string) {
    const cursor = editor.getCursor();
    const selection = editor.getSelection();
    const parsed = (selection ? parseSingleImageEmbed(selection) : null)
      ?? findImageEmbedInLine(editor.getLine(cursor.line), cursor.ch);
    if (!parsed) {
      return null;
    }
    const host = this.createImageCopyHost();
    if (!parsed.isRemoteUrl && !host.resolveVaultImage(parsed.linkpath, sourcePath)) {
      return null;
    }
    return { parsed, host };
  }

  private runImageCopyAction(promise: Promise<boolean>): void {
    void promise
      .then((copied) => {
        if (copied) {
          new Notice("Image copied to clipboard.");
        }
      })
      .catch(() => {
        new Notice("Failed to copy image to clipboard.");
      });
  }

  private getCanvasViewForNode(target: Node | null): View | undefined {
    const canvasLeaves = this.app.workspace.getLeavesOfType("canvas");
    if (target) {
      const matchingLeaf = canvasLeaves.find((leaf) => containerContainsTarget(leaf.view.containerEl, target));
      if (matchingLeaf) {
        return matchingLeaf.view;
      }
    }

    const recentLeaf = this.app.workspace.getMostRecentLeaf();
    return recentLeaf?.view?.getViewType() === "canvas" ? recentLeaf.view : undefined;
  }

  private getCanvasView(event: Event): View | undefined {
    return this.getCanvasViewForNode(event.target as Node | null);
  }

  private schedulePasteOptionsPopup(view: MarkdownView, event: ClipboardEvent): void {
    const target = event.target as Element | null;
    if (!target?.closest?.(".cm-content") || !view.containerEl.contains(target)) {
      return;
    }

    window.requestAnimationFrame(() => showPasteOptionsPopup(view.containerEl, Menu));
  }

  onunload(): void {
    this.iframeObserver?.disconnect();
    this.iframeObserver = null;
    for (const doc of this.attachedDocuments) {
      this.latexToggleController.hideAll(doc);
    }
    this.attachedDocuments.clear();
    clearRecentInternalHtmlCopy(document);
    clearPendingCanvasMarkdown(document);
    clearPendingCopiedImage(document);
    closePasteOptionsPopup(document);
  }
}
