// @machine:
// Defines plugin settings schema, migration defaults, and the Obsidian PluginSettingTab UI.
// Separates stable features from [Hack] legacy/experimental toggles (which default to false).

import { PluginSettingTab, Setting, type App, type Plugin } from "obsidian";
import type { UpdateCheckResult } from "./shared/update-check";

export type AfterPasteCursorMode = "next-line" | "trailing-space" | "blur" | "none";

export interface WikiPasteSettings {
  escapeMarkdownSyntax: boolean;
  convertLatexOnPaste: boolean;
  afterPasteCursorMode: AfterPasteCursorMode;
  toggleLatexDelimiterButton: boolean;
  copyImageSource: boolean;
  compressLargePastedImages: boolean;
  largePastedImageSizeLimitMb: number;
  autoExpandCanvasCards: boolean;
  canvasCardCopyToMarkdown: boolean;
  splitMarkdownPasteIntoCanvasCards: boolean;
  selectLineBeforeAll: boolean;
  moveLinesWithAltArrows: boolean;
  autoPairComments: boolean;
  showPasteOptionsPopup: boolean;
  pasteWebContentAsHtml: boolean;
}

export interface StoredWikiPasteSettings extends Partial<WikiPasteSettings> {
  escapeFootnoteReferences?: boolean;
}

export const DEFAULT_SETTINGS: WikiPasteSettings = {
  escapeMarkdownSyntax: false,
  convertLatexOnPaste: true,
  afterPasteCursorMode: "next-line",
  toggleLatexDelimiterButton: true,
  copyImageSource: true,
  compressLargePastedImages: true,
  largePastedImageSizeLimitMb: 30,
  autoExpandCanvasCards: true,
  canvasCardCopyToMarkdown: true,
  splitMarkdownPasteIntoCanvasCards: false,
  selectLineBeforeAll: true,
  moveLinesWithAltArrows: true,
  autoPairComments: true,
  showPasteOptionsPopup: false,
  pasteWebContentAsHtml: false,
};

function normalizeAfterPasteCursorMode(value: unknown): AfterPasteCursorMode {
  if (value === "next-line" || value === "trailing-space" || value === "blur" || value === "none") {
    return value;
  }
  return DEFAULT_SETTINGS.afterPasteCursorMode;
}

function normalizeImageSizeLimit(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    return DEFAULT_SETTINGS.largePastedImageSizeLimitMb;
  }
  return Math.min(200, Math.max(1, Math.round(value)));
}

export function normalizeSettings(saved: StoredWikiPasteSettings | null): WikiPasteSettings {
  return {
    escapeMarkdownSyntax: saved?.escapeMarkdownSyntax
      ?? saved?.escapeFootnoteReferences
      ?? DEFAULT_SETTINGS.escapeMarkdownSyntax,
    convertLatexOnPaste: saved?.convertLatexOnPaste ?? DEFAULT_SETTINGS.convertLatexOnPaste,
    afterPasteCursorMode: normalizeAfterPasteCursorMode(saved?.afterPasteCursorMode),
    toggleLatexDelimiterButton: saved?.toggleLatexDelimiterButton ?? DEFAULT_SETTINGS.toggleLatexDelimiterButton,
    copyImageSource: saved?.copyImageSource ?? DEFAULT_SETTINGS.copyImageSource,
    compressLargePastedImages:
      saved?.compressLargePastedImages ?? DEFAULT_SETTINGS.compressLargePastedImages,
    largePastedImageSizeLimitMb: normalizeImageSizeLimit(saved?.largePastedImageSizeLimitMb),
    autoExpandCanvasCards: saved?.autoExpandCanvasCards ?? DEFAULT_SETTINGS.autoExpandCanvasCards,
    canvasCardCopyToMarkdown: saved?.canvasCardCopyToMarkdown ?? DEFAULT_SETTINGS.canvasCardCopyToMarkdown,
    splitMarkdownPasteIntoCanvasCards:
      saved?.splitMarkdownPasteIntoCanvasCards ?? DEFAULT_SETTINGS.splitMarkdownPasteIntoCanvasCards,
    selectLineBeforeAll: saved?.selectLineBeforeAll ?? DEFAULT_SETTINGS.selectLineBeforeAll,
    moveLinesWithAltArrows: saved?.moveLinesWithAltArrows ?? DEFAULT_SETTINGS.moveLinesWithAltArrows,
    autoPairComments: saved?.autoPairComments ?? DEFAULT_SETTINGS.autoPairComments,
    showPasteOptionsPopup: saved?.showPasteOptionsPopup ?? DEFAULT_SETTINGS.showPasteOptionsPopup,
    pasteWebContentAsHtml: saved?.pasteWebContentAsHtml ?? DEFAULT_SETTINGS.pasteWebContentAsHtml,
  };
}

export interface WikiPastePluginHost extends Plugin {
  settings: WikiPasteSettings;
  lastUpdateCheck: UpdateCheckResult | null;
  updateSetting<K extends keyof WikiPasteSettings>(key: K, value: WikiPasteSettings[K]): Promise<void>;
  checkForUpdates(options?: { silent?: boolean }): Promise<UpdateCheckResult>;
  openIssueReportPage(): void;
}

export class WikiPasteSettingTab extends PluginSettingTab {
  private readonly plugin: WikiPastePluginHost;
  private isCheckingUpdate = false;
  private updateError: string | null = null;

  constructor(app: App, plugin: WikiPastePluginHost) {
    super(app, plugin);
    this.plugin = plugin;
  }

  display(): void {
    const { containerEl } = this;
    containerEl.empty();

    const { manifest } = this.plugin;
    new Setting(containerEl).setName(manifest.name).setHeading();
    containerEl.createEl("p", { text: manifest.description });
    containerEl.createEl("p", {
      text: `Version ${manifest.version} | Plugin ID: ${manifest.id} | Requires Obsidian ${manifest.minAppVersion}+ | By ${manifest.author}`,
    });
    this.renderUpdateSetting();

    this.addToggle(
      "Convert and preserve pasted LaTeX",
      "Convert copied web/AI math formulas and \\(...\\) / \\[...\\] delimiters to $...$ and $$...$$, and keep LaTeX unescaped.",
      "convertLatexOnPaste",
    );
    this.addToggle(
      "Toggle $ / $$ LaTeX delimiter button",
      "Show a hover button on rendered math in Live Preview (next to </> on $$ blocks and beside inline $...$) to switch between single $ and double $$ rendering.",
      "toggleLatexDelimiterButton",
    );
    this.addToggle(
      "Copy image source instead of filename",
      "When copying image embed(s) or rendered image(s) (Ctrl+C or context menu), write the actual PNG image to the clipboard (vertically stitching multiple images) while keeping the original ![[...]] link(s) for in-Obsidian paste.",
      "copyImageSource",
    );
    this.addToggle(
      "Auto-expand pasted Canvas cards",
      "Resize text cards after pasting so their content is visible.",
      "autoExpandCanvasCards",
    );
    this.addToggle(
      "Paste copied or cut Canvas cards to Markdown / Canvas card",
      "Paste copied or cut Canvas text, image/file, or link cards (separated by blank lines) into the editor or another Canvas card.",
      "canvasCardCopyToMarkdown",
    );
    this.addToggle(
      "Split pasted Markdown into multiple Canvas cards",
      "When pasting into Canvas, split blocks separated by blank lines into multiple text cards (off by default).",
      "splitMarkdownPasteIntoCanvasCards",
    );
    this.addToggle(
      "OneNote-style Ctrl+A (select line, then all)",
      "First Ctrl+A selects the current line in the editor; pressing Ctrl+A again selects the entire note.",
      "selectLineBeforeAll",
    );
    this.addToggle(
      "Move selected lines with Alt+Up/Down",
      "Move and swap the current line or selected lines up or down using Alt+ArrowUp and Alt+ArrowDown.",
      "moveLinesWithAltArrows",
    );
    this.addToggle(
      "Auto-complete %% comments (%% → %%%%)",
      "Automatically insert closing %% when typing %% outside code and math blocks, placing the cursor in the middle.",
      "autoPairComments",
    );
    this.addToggle(
      "[Hack] Escape pasted Markdown syntax",
      "Legacy / incomplete: prevent Markdown and Obsidian syntax in plain-text pastes from being rendered as formatting.",
      "escapeMarkdownSyntax",
    );
    this.addToggle(
      "[Hack] Show paste options popup",
      "Incomplete prototype: show a Word-style paste options menu after pasting in the Markdown editor. Options are visual only.",
      "showPasteOptionsPopup",
    );
    this.addToggle(
      "[Hack] Paste web content as raw HTML",
      "Experimental / incomplete: insert webpage HTML unchanged in the Markdown editor instead of using Obsidian's conversion.",
      "pasteWebContentAsHtml",
    );
    new Setting(containerEl)
      .setName("Cursor after trailing math / citation / link paste")
      .setDesc("Prevent Obsidian Live Preview from leaving the pasted closing $, </sup>, or link in raw source mode.")
      .addDropdown((dropdown) => dropdown
        .addOption("next-line", "Move to next line (auto-newline at end)")
        .addOption("trailing-space", "Append trailing space (stay on line)")
        .addOption("blur", "Blur editor (remove focus)")
        .addOption("none", "Do nothing")
        .setValue(this.plugin.settings.afterPasteCursorMode)
        .onChange((value) => this.plugin.updateSetting("afterPasteCursorMode", value as AfterPasteCursorMode)));

    this.addToggle(
      "Shrink oversized pasted images",
      "Automatically recompress pasted raster images above the configured size limit, with a maximum edge of 2560 px, before saving them as attachments. Smaller images keep Obsidian's native paste behavior.",
      "compressLargePastedImages",
    );
    new Setting(containerEl)
      .setName("Pasted image size limit (MiB)")
      .setDesc("Images above this size are recompressed to stay at or below this limit. Allowed range: 1-200 MiB. Default: 30 MiB.")
      .addText((text) => {
        text.inputEl.type = "number";
        text.inputEl.min = "1";
        text.inputEl.max = "200";
        text.inputEl.step = "1";
        text
          .setValue(this.plugin.settings.largePastedImageSizeLimitMb.toString())
          .onChange((value) => {
            const parsed = Number(value);
            if (Number.isFinite(parsed)) {
              void this.plugin.updateSetting(
                "largePastedImageSizeLimitMb",
                normalizeImageSizeLimit(parsed),
              );
            }
          });
      });

    new Setting(containerEl).setName("Support & feedback").setHeading();
    new Setting(containerEl)
      .setName("Submit an issue")
      .setDesc("Open GitHub Issues with your plugin version and enabled options pre-filled.")
      .addButton((button) => button
        .setButtonText("Report issue")
        .onClick(() => this.plugin.openIssueReportPage()));
  }

  private renderUpdateSetting(): void {
    const { manifest, lastUpdateCheck } = this.plugin;
    let desc = `Installed: v${manifest.version}. Check GitHub Releases for a newer version.`;
    if (this.isCheckingUpdate) {
      desc = "Checking GitHub Releases for updates...";
    } else if (this.updateError) {
      desc = `Update check failed: ${this.updateError}`;
    } else if (lastUpdateCheck?.status === "update-available") {
      desc = `Update available: v${lastUpdateCheck.latestVersion} (installed: v${lastUpdateCheck.currentVersion}).`;
    } else if (lastUpdateCheck?.status === "up-to-date") {
      desc = `Up to date (v${lastUpdateCheck.currentVersion}).`;
    }

    const updateSetting = new Setting(this.containerEl)
      .setName("Updates")
      .setDesc(desc);

    if (lastUpdateCheck?.status === "update-available" && !this.isCheckingUpdate) {
      updateSetting.addButton((button) => button
        .setButtonText("Open in Community Plugins")
        .setCta()
        .onClick(() => {
          window.open(`obsidian://show-plugin?id=${encodeURIComponent(manifest.id)}`);
        }));
      updateSetting.addButton((button) => button
        .setButtonText("View release")
        .onClick(() => {
          window.open(lastUpdateCheck.releaseUrl, "_blank", "noopener,noreferrer");
        }));
    }

    updateSetting.addButton((button) => {
      button
        .setButtonText(this.isCheckingUpdate ? "Checking..." : "Check for updates")
        .setDisabled(this.isCheckingUpdate)
        .onClick(async () => {
          this.isCheckingUpdate = true;
          this.updateError = null;
          this.display();
          try {
            await this.plugin.checkForUpdates();
          } catch (error) {
            this.updateError = error instanceof Error ? error.message : "Network error";
          } finally {
            this.isCheckingUpdate = false;
            this.display();
          }
        });
    });
  }

  private addToggle(
    name: string,
    desc: string,
    key: { [K in keyof WikiPasteSettings]: WikiPasteSettings[K] extends boolean ? K : never }[keyof WikiPasteSettings],
  ): void {
    new Setting(this.containerEl)
      .setName(name)
      .setDesc(desc)
      .addToggle((toggle) => toggle
        .setValue(this.plugin.settings[key])
        .onChange((enabled) => this.plugin.updateSetting(key, enabled)));
  }
}
