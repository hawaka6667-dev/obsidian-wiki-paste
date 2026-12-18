// @machine:
// Splits blank-line-separated Markdown pastes into multiple Canvas text cards when enabled.
// Preserves fenced code blocks and $$...$$ display math blocks as atomic cards and skips in-card editing pastes.

import { consumeRecentInternalMarkdownCopy, type EditorPasteOptions } from "../escape-markdown-syntax/md-editor-paste-handler";
import {
  escapeMarkdownLinkLabelBrackets,
  escapeMarkdownSyntax,
  escapeObsidianSyntax,
} from "../escape-markdown-syntax/md-syntax-escaping";
import { convertLatexDelimiters, convertWebHtmlWithLatex } from "../latex-paste/latex-paste";
import { isCanvasView, type CanvasNodeLike } from "../shared/editor-target";
import { autoExpandCanvasNode, type CanvasAutoExpandNode } from "./canvas-auto-expand";
import { waitForCanvasNodeContent } from "./canvas-paste";

const CARD_VERTICAL_GAP = 24;

export interface CanvasSplitPasteOptions extends EditorPasteOptions {
  autoExpandCanvasCards?: boolean;
}

function isFencedLine(line: string): { marker: string; length: number } | null {
  const match = /^ {0,3}(`{3,}|~{3,})/.exec(line);
  return match ? { marker: match[1][0], length: match[1].length } : null;
}

export function splitMarkdownIntoCardBlocks(markdown: string): string[] {
  const normalized = markdown.replace(/\r\n/g, "\n");
  const lines = normalized.split("\n");
  const blocks: string[] = [];
  let currentLines: string[] = [];
  let activeFence: { marker: string; length: number } | null = null;
  let insideBlockMath = false;

  const flush = (): void => {
    const joined = currentLines.join("\n").trim();
    if (joined.length > 0) {
      blocks.push(joined);
    }
    currentLines = [];
  };

  for (const line of lines) {
    if (activeFence) {
      currentLines.push(line);
      const closePattern = new RegExp(`^ {0,3}${activeFence.marker}{${activeFence.length},}\\s*$`);
      if (closePattern.test(line)) {
        activeFence = null;
      }
      continue;
    }

    if (insideBlockMath) {
      currentLines.push(line);
      if (/^\s*\$\$\s*$/.test(line) || (line.trim().endsWith("$$") && !line.trim().startsWith("$$"))) {
        insideBlockMath = false;
      }
      continue;
    }

    const fence = isFencedLine(line);
    if (fence) {
      activeFence = fence;
      currentLines.push(line);
      continue;
    }

    const trimmed = line.trim();
    if (trimmed === "$$" || (trimmed.startsWith("$$") && !trimmed.slice(2).includes("$$"))) {
      insideBlockMath = true;
      currentLines.push(line);
      continue;
    }

    if (trimmed === "") {
      flush();
      continue;
    }

    currentLines.push(line);
  }

  flush();
  return blocks;
}

function resolvePastedMarkdown(
  clipboardText: string,
  clipboardHtml: string,
  doc: Document,
  options: CanvasSplitPasteOptions,
): string {
  const shouldEscape = options.escapeMarkdownSyntax ?? false;
  const shouldConvertLatex = options.convertLatexOnPaste ?? false;

  if (clipboardHtml && options.htmlToMarkdown) {
    const converted = convertWebHtmlWithLatex(clipboardHtml, doc, options.htmlToMarkdown, {
      convertLatex: shouldConvertLatex,
    });
    if (converted.hasMath || converted.hasLinks || converted.hasCitations) {
      return shouldEscape
        ? escapeObsidianSyntax(converted.markdown, { preserveLatex: shouldConvertLatex })
        : escapeMarkdownLinkLabelBrackets(converted.markdown, { preserveLatex: shouldConvertLatex });
    }

    const Parser = doc.defaultView?.DOMParser ?? window.DOMParser;
    if (Parser) {
      const parsed = new Parser().parseFromString(clipboardHtml, "text/html");
      const rawMarkdown = options.htmlToMarkdown(parsed.body);
      const withLatex = shouldConvertLatex ? convertLatexDelimiters(rawMarkdown) : rawMarkdown;
      return shouldEscape
        ? escapeObsidianSyntax(withLatex, { preserveLatex: shouldConvertLatex })
        : escapeMarkdownLinkLabelBrackets(withLatex, { preserveLatex: shouldConvertLatex });
    }
  }

  const withLatex = shouldConvertLatex ? convertLatexDelimiters(clipboardText) : clipboardText;
  return shouldEscape
    ? escapeMarkdownSyntax(withLatex, { preserveLatex: shouldConvertLatex })
    : withLatex;
}

async function layoutExpandedSplitCards(
  nodes: CanvasNodeLike[],
  defaultHeight: number,
  autoExpand: boolean,
  requestSave?: () => void,
): Promise<void> {
  if (nodes.length === 0) {
    return;
  }

  let nextY = nodes[0]?.getData?.()?.y ?? 0;
  let movedOrResized = false;

  for (let index = 0; index < nodes.length; index += 1) {
    const node = nodes[index];
    const data = node.getData?.();
    if (!data || !node.setData) {
      continue;
    }

    if (index > 0 && data.y !== nextY) {
      node.setData({ y: nextY });
      movedOrResized = true;
    }

    if (autoExpand && node.nodeEl && node.canvas) {
      const expandTarget = node as CanvasAutoExpandNode;
      if (await waitForCanvasNodeContent(expandTarget)) {
        await autoExpandCanvasNode(expandTarget);
        movedOrResized = true;
      }
    }

    const updatedHeight = node.getData?.()?.height ?? defaultHeight;
    nextY = (node.getData?.()?.y ?? nextY) + updatedHeight + CARD_VERTICAL_GAP;
  }

  if (movedOrResized) {
    requestSave?.();
  }
}

export function handleCanvasSplitPaste(
  event: ClipboardEvent,
  view: unknown,
  options: CanvasSplitPasteOptions = {},
): boolean {
  if (!isCanvasView(view) || view.canvas.readonly || typeof view.canvas.createTextNode !== "function") {
    return false;
  }

  const target = event.target as Element | null;
  if (target?.closest?.(".cm-content")) {
    return false;
  }

  const clipboard = event.clipboardData;
  if (!clipboard) {
    return false;
  }
  if (clipboard.getData("obsidian/canvas") || (clipboard.files && clipboard.files.length > 0)) {
    return false;
  }

  const clipboardText = clipboard.getData("text/plain") ?? "";
  const clipboardHtml = clipboard.getData("text/html") ?? "";
  if (!clipboardText && !clipboardHtml) {
    return false;
  }

  const doc = view.containerEl?.ownerDocument ?? document;
  if (consumeRecentInternalMarkdownCopy(doc, clipboardText)) {
    return false;
  }

  const markdown = resolvePastedMarkdown(clipboardText, clipboardHtml, doc, options);
  const blocks = splitMarkdownIntoCardBlocks(markdown);
  if (blocks.length < 2) {
    return false;
  }

  event.preventDefault();
  event.stopPropagation();

  const center = view.canvas.posCenter?.() ?? { x: 0, y: 0 };
  const defaultDims = view.canvas.config?.defaultTextNodeDimensions ?? { width: 250, height: 60 };
  const createdNodes: CanvasNodeLike[] = [];

  for (let index = 0; index < blocks.length; index += 1) {
    const node = view.canvas.createTextNode({
      pos: { x: center.x, y: center.y + index * (defaultDims.height + CARD_VERTICAL_GAP) },
      position: "center",
      text: blocks[index],
      save: false,
      focus: false,
    });
    node.attach?.();
    node.render?.();
    createdNodes.push(node);
  }

  view.canvas.deselectAll?.();
  for (const node of createdNodes) {
    view.canvas.select?.(node);
  }
  view.canvas.requestSave?.();

  const shouldExpand = options.autoExpandCanvasCards ?? true;
  if (typeof window !== "undefined" && typeof window.requestAnimationFrame === "function") {
    window.requestAnimationFrame(() => {
      void layoutExpandedSplitCards(createdNodes, defaultDims.height, shouldExpand, () => view.canvas.requestSave?.());
    });
  }

  return true;
}
