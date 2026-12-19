// @machine:
// Handles paste events inside the active Obsidian Markdown editor.
// Tracks in-editor copies and cuts so matching Markdown pastes bypass webpage transformations.
// Converts web/AI LaTeX formulas, snapshots native rich pastes, and applies optional syntax escaping.
import type { Editor, MarkdownView } from "obsidian";
import { convertLatexDelimiters, convertWebHtmlWithLatex } from "../latex-paste/latex-paste";
import type { AfterPasteCursorMode } from "../settings";
import {
  escapeMarkdownLinkLabelBrackets,
  escapeMarkdownSyntax,
  escapeObsidianSyntax,
} from "./md-syntax-escaping";

export interface EditorPasteOptions {
  escapeMarkdownSyntax?: boolean;
  convertLatexOnPaste?: boolean;
  afterPasteCursorMode?: AfterPasteCursorMode;
  htmlToMarkdown?: (element: HTMLElement) => string;
}

interface PendingHtmlPaste {
  value: string;
  selectionFrom: number;
  selectionTo: number;
  escapeMarkdownSyntax: boolean;
  convertLatexOnPaste: boolean;
}

const pendingHtmlPastes = new WeakMap<Editor, PendingHtmlPaste>();
const recentInternalMarkdownCopies = new WeakMap<Document, { text: string }>();

export function handleEditorCopy(event: ClipboardEvent, view: MarkdownView): boolean {
  return handleObsidianCopy(event, view.containerEl.ownerDocument, view);
}

export function handleEditorCut(event: ClipboardEvent, view?: MarkdownView): boolean {
  const target = event.target as Element | null;
  if (!view || !target?.closest?.(".cm-content") || !view.containerEl.contains(target)) {
    return false;
  }

  return handleObsidianCopy(event, view.containerEl.ownerDocument, view);
}

export function handleObsidianCopy(event: ClipboardEvent, document: Document, view?: MarkdownView): boolean {
  recentInternalMarkdownCopies.delete(document);
  const target = event.target as Element | null;
  const clipboardText = event.clipboardData?.getData("text/plain") ?? "";
  const copiedText = clipboardText || (view && target?.closest?.(".cm-content") && view.containerEl.contains(target)
    ? view.editor.getSelection()
    : "");
  if (!copiedText) {
    return false;
  }

  recentInternalMarkdownCopies.set(document, { text: copiedText });
  return true;
}

export function clearRecentInternalMarkdownCopy(document: Document): void {
  recentInternalMarkdownCopies.delete(document);
}

export function consumeRecentInternalMarkdownCopy(document: Document, clipboardText: string | undefined): boolean {
  const recentCopy = recentInternalMarkdownCopies.get(document);
  if (!recentCopy) {
    return false;
  }

  recentInternalMarkdownCopies.delete(document);
  return clipboardText === recentCopy.text;
}

function hasTrailingLivePreviewToken(
  markdown: string,
  meta: { hasMath?: boolean; hasCitations?: boolean; hasLinks?: boolean },
): boolean {
  const lastNonEmptyLine = markdown
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
    .pop() ?? "";
  if (!lastNonEmptyLine) {
    return false;
  }
  if (meta.hasMath && /\$$/.test(lastNonEmptyLine)) {
    return true;
  }
  if (meta.hasCitations && /<sup\b/i.test(lastNonEmptyLine)) {
    return true;
  }
  if (meta.hasLinks && /\]\([^)\r\n]+\)$/.test(lastNonEmptyLine)) {
    return true;
  }
  return false;
}

function blurEditorAfterHtmlPaste(view: MarkdownView): void {
  const editorWithCm = view.editor as Editor & { blur?: () => void; cm?: { contentDOM?: HTMLElement } };
  const doc = view.containerEl.ownerDocument;
  const blurNow = () => {
    editorWithCm.blur?.();
    editorWithCm.cm?.contentDOM?.blur?.();
    const activeEl = doc.activeElement as HTMLElement | null;
    if (activeEl && typeof activeEl.blur === "function" && activeEl.closest(".cm-editor, .cm-content")) {
      activeEl.blur();
    }
  };
  blurNow();
  const hostWindow = doc.defaultView;
  if (hostWindow) {
    if (typeof hostWindow.requestAnimationFrame === "function") {
      hostWindow.requestAnimationFrame(blurNow);
    }
    if (typeof hostWindow.setTimeout === "function") {
      hostWindow.setTimeout(blurNow, 0);
    }
  }
}

function moveCursorToNextLineAfterPaste(view: MarkdownView): void {
  const editor = view.editor;
  if (
    typeof editor.getCursor !== "function"
    || typeof editor.lineCount !== "function"
    || typeof editor.setCursor !== "function"
  ) {
    return;
  }

  const cursor = editor.getCursor("to");
  const nextLine = cursor.line + 1;
  if (nextLine < editor.lineCount()) {
    editor.setCursor({ line: nextLine, ch: 0 });
    return;
  }

  if (typeof editor.getLine === "function" && typeof editor.replaceRange === "function") {
    const lineText = editor.getLine(cursor.line);
    editor.replaceRange("\n", { line: cursor.line, ch: lineText.length });
    editor.setCursor({ line: nextLine, ch: 0 });
  }
}

function insertWithCursorMode(
  view: MarkdownView,
  markdown: string,
  meta: { hasMath?: boolean; hasCitations?: boolean; hasLinks?: boolean },
  mode: AfterPasteCursorMode,
): void {
  const shouldAdjust = mode !== "none" && hasTrailingLivePreviewToken(markdown, meta);
  const alreadyEndsWithNewline = /\r?\n$/.test(markdown);
  const alreadyEndsWithWhitespace = /\s$/.test(markdown);

  if (shouldAdjust && mode === "trailing-space" && !alreadyEndsWithWhitespace) {
    view.editor.replaceSelection(`${markdown} `);
    return;
  }

  view.editor.replaceSelection(markdown);
  if (!shouldAdjust) {
    return;
  }

  if (mode === "next-line" && !alreadyEndsWithNewline) {
    moveCursorToNextLineAfterPaste(view);
  } else if (mode === "blur") {
    blurEditorAfterHtmlPaste(view);
  }
}

export function handleEditorPaste(
  event: ClipboardEvent,
  view: MarkdownView,
  options: EditorPasteOptions = {},
): boolean {
  const target = event.target as Element | null;

  if (!target?.closest?.(".cm-content") || !view.containerEl.contains(target)) {
    return false;
  }

  const shouldEscape = options.escapeMarkdownSyntax ?? true;
  const shouldConvertLatex = options.convertLatexOnPaste ?? false;
  const cursorMode: AfterPasteCursorMode = options.afterPasteCursorMode ?? "next-line";

  const clipboardData = event.clipboardData;
  const clipboardText = clipboardData?.getData("text/plain");
  if (consumeRecentInternalMarkdownCopy(view.containerEl.ownerDocument, clipboardText)) {
    return false;
  }

  const clipboardHtml = clipboardData?.getData("text/html");

  if (clipboardHtml) {
    if (options.htmlToMarkdown) {
      const converted = convertWebHtmlWithLatex(
        clipboardHtml,
        view.containerEl.ownerDocument,
        options.htmlToMarkdown,
        { convertLatex: shouldConvertLatex },
      );
      if (converted.hasMath || converted.hasLinks || converted.hasCitations) {
        const finalMarkdown = shouldEscape
          ? escapeObsidianSyntax(converted.markdown, { preserveLatex: shouldConvertLatex })
          : escapeMarkdownLinkLabelBrackets(converted.markdown, { preserveLatex: shouldConvertLatex });
        event.preventDefault();
        event.stopPropagation();
        insertWithCursorMode(view, finalMarkdown, converted, cursorMode);
        return true;
      }
    }

    const editor = view.editor;
    const pendingPaste: PendingHtmlPaste = {
      value: editor.getValue(),
      selectionFrom: editor.posToOffset(editor.getCursor("from")),
      selectionTo: editor.posToOffset(editor.getCursor("to")),
      escapeMarkdownSyntax: shouldEscape,
      convertLatexOnPaste: shouldConvertLatex,
    };
    pendingHtmlPastes.set(editor, pendingPaste);
    const hostWindow = view.containerEl.ownerDocument.defaultView ?? window;
    hostWindow.setTimeout(() => {
      if (pendingHtmlPastes.get(editor) === pendingPaste) {
        pendingHtmlPastes.delete(editor);
      }
    }, 0);
    return false;
  }

  if (!shouldEscape && !shouldConvertLatex) {
    return false;
  }

  if (typeof clipboardText !== "string") {
    return false;
  }

  let convertedText = shouldConvertLatex ? convertLatexDelimiters(clipboardText) : clipboardText;
  if (shouldEscape) {
    convertedText = escapeMarkdownSyntax(convertedText, { preserveLatex: shouldConvertLatex });
  }

  if (convertedText === clipboardText) {
    return false;
  }

  event.preventDefault();
  event.stopPropagation();
  insertWithCursorMode(view, convertedText, { hasMath: shouldConvertLatex }, cursorMode);
  return true;
}

export function handleEditorChange(editor: Editor): boolean {
  const pendingPaste = pendingHtmlPastes.get(editor);
  if (!pendingPaste) {
    return false;
  }
  pendingHtmlPastes.delete(editor);

  const currentValue = editor.getValue();
  if (currentValue === pendingPaste.value) {
    return false;
  }

  const changeStart = pendingPaste.selectionFrom;
  const insertedEnd = editor.posToOffset(editor.getCursor("head"));
  if (
    insertedEnd < changeStart
    || currentValue.slice(0, changeStart) !== pendingPaste.value.slice(0, changeStart)
    || currentValue.slice(insertedEnd) !== pendingPaste.value.slice(pendingPaste.selectionTo)
  ) {
    return false;
  }

  const insertedText = currentValue.slice(changeStart, insertedEnd);
  let convertedText = pendingPaste.convertLatexOnPaste ? convertLatexDelimiters(insertedText) : insertedText;
  convertedText = pendingPaste.escapeMarkdownSyntax
    ? escapeObsidianSyntax(convertedText, { preserveLatex: pendingPaste.convertLatexOnPaste })
    : escapeMarkdownLinkLabelBrackets(convertedText, { preserveLatex: pendingPaste.convertLatexOnPaste });
  if (convertedText === insertedText) {
    return false;
  }

  editor.replaceRange(convertedText, editor.offsetToPos(changeStart), editor.offsetToPos(insertedEnd));
  return true;
}
