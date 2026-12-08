// @machine:
// Snapshots one selected Canvas text card on copy/cut and consumes its Markdown on the next editor or Canvas-card paste.

import type { MarkdownView } from "obsidian";
import { findCanvasNodeForTarget, isCanvasView, type CanvasNodeData, type CanvasNodeLike } from "../shared/editor-target";

const pendingCanvasMarkdown = new WeakMap<Document, string>();

function serializeCanvasNodeToMarkdown(data: CanvasNodeData | undefined): string | null {
  if (!data) {
    return null;
  }

  if (data.type === "text" && typeof data.text === "string" && data.text.length > 0) {
    return data.text;
  }

  if (data.type === "file" && typeof data.file === "string" && data.file.length > 0) {
    const subpath = typeof data.subpath === "string" ? data.subpath : "";
    return `![[${data.file}${subpath}]]`;
  }

  if (data.type === "link" && typeof data.url === "string" && data.url.length > 0) {
    return data.url;
  }

  return null;
}

export function handleCanvasCardClipboardEvent(event: ClipboardEvent, document: Document, view: unknown): boolean {
  pendingCanvasMarkdown.delete(document);
  if (event.defaultPrevented || !isCanvasView(view) || !view.containerEl) {
    return false;
  }

  const target = event.target as Element | null;
  if (!target || target.closest(".cm-content") || !view.containerEl.contains(target)) {
    return false;
  }

  const selection = view.canvas.selection;
  if (!selection || typeof selection[Symbol.iterator] !== "function") {
    return false;
  }

  const selectedNodes = Array.from(selection);
  const markdownEntries = selectedNodes
    .map((node, index) => {
      const data = node?.getData?.();
      const markdown = serializeCanvasNodeToMarkdown(data);
      if (markdown === null) {
        return null;
      }
      return {
        index,
        text: markdown,
        x: typeof data?.x === "number" ? data.x : (typeof node.x === "number" ? node.x : 0),
        y: typeof data?.y === "number" ? data.y : (typeof node.y === "number" ? node.y : 0),
      };
    })
    .filter((entry): entry is NonNullable<typeof entry> => entry !== null);

  if (markdownEntries.length === 0) {
    return false;
  }

  markdownEntries.sort((left, right) => (left.y - right.y) || (left.x - right.x) || (left.index - right.index));
  pendingCanvasMarkdown.set(document, markdownEntries.map((entry) => entry.text).join("\n\n"));
  return true;
}

export function clearPendingCanvasMarkdown(document: Document): void {
  pendingCanvasMarkdown.delete(document);
}

export function handleCardMarkdownPaste(
  event: ClipboardEvent,
  document: Document,
  view: MarkdownView | null,
  activeView?: unknown,
  onCanvasCardPasted?: (node: CanvasNodeLike) => void,
): boolean {
  const markdown = pendingCanvasMarkdown.get(document);
  if (markdown === undefined) {
    return false;
  }

  const target = event.target as Element | null;
  const resolved = resolvePasteTarget(target, view, activeView);
  if (!resolved) {
    pendingCanvasMarkdown.delete(document);
    return false;
  }

  pendingCanvasMarkdown.delete(document);
  event.preventDefault();
  event.stopPropagation();
  resolved.insert(markdown);
  if (resolved.canvasNode && onCanvasCardPasted) {
    onCanvasCardPasted(resolved.canvasNode);
  }
  return true;
}

function resolvePasteTarget(
  target: Element | null,
  markdownView: MarkdownView | null,
  activeView: unknown,
): { insert: (text: string) => void; canvasNode?: CanvasNodeLike } | null {
  if (!target?.closest?.(".cm-content")) {
    return null;
  }

  if (markdownView && markdownView.containerEl.contains(target)) {
    return { insert: (text) => markdownView.editor.replaceSelection(text) };
  }

  if (!isCanvasView(activeView) || !activeView.containerEl) {
    return null;
  }

  const canvasNode = findCanvasNodeForTarget(activeView, target);
  if (!canvasNode && !activeView.containerEl.contains(target)) {
    return null;
  }

  const cardEditor = canvasNode?.child?.editor;
  if (cardEditor && typeof cardEditor.replaceSelection === "function") {
    return {
      insert: (text) => cardEditor.replaceSelection(text),
      canvasNode,
    };
  }

  const targetDoc = target.ownerDocument;
  if (typeof targetDoc?.execCommand === "function") {
    return {
      insert: (text) => {
        targetDoc.execCommand("insertText", false, text);
      },
      canvasNode,
    };
  }

  return null;
}
