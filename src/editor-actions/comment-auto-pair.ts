// @machine:
// Auto-completes Obsidian %% comment markers into %%%% with the cursor placed in the middle on typing the second %.
// Skips fenced code blocks, inline code, LaTeX math, escaped \%, and closing %% markers; cleans empty pairs on Backspace.

import type { Editor, MarkdownView } from "obsidian";
import { resolveActiveCmEditor } from "../shared/editor-target";

type CommentEditableEditor = Pick<
  Editor,
  "getCursor" | "getLine" | "replaceRange" | "setSelection"
> & Partial<Pick<Editor, "setCursor">>;

const justAutoPaired = new WeakMap<object, { line: number; ch: number }>();

function isEscapedByBackslash(line: string, index: number): boolean {
  let slashes = 0;
  for (let pos = index - 1; pos >= 0 && line[pos] === "\\"; pos -= 1) {
    slashes += 1;
  }
  return slashes % 2 === 1;
}

function scanContextBeforeCursor(
  editor: CommentEditableEditor,
  targetLine: number,
  targetCh: number,
): { insideProtected: boolean; unclosedCommentMarkers: number } {
  let activeFence: { marker: string; length: number } | null = null;
  let insideBlockMath = false;
  let commentMarkerCount = 0;

  for (let lineIdx = 0; lineIdx <= targetLine; lineIdx += 1) {
    const rawLine = editor.getLine(lineIdx);
    const limit = lineIdx === targetLine ? targetCh : rawLine.length;
    const segment = rawLine.slice(0, limit);

    if (activeFence) {
      if (lineIdx < targetLine) {
        const closePattern = new RegExp(`^ {0,3}${activeFence.marker}{${activeFence.length},}\\s*$`);
        if (closePattern.test(rawLine)) {
          activeFence = null;
        }
      }
      continue;
    }

    if (lineIdx < targetLine) {
      const fenceMatch = /^ {0,3}(`{3,}|~{3,})/.exec(rawLine);
      if (fenceMatch) {
        activeFence = { marker: fenceMatch[1][0], length: fenceMatch[1].length };
        continue;
      }
    } else if (/^ {0,3}(`{3,}|~{3,})/.test(segment)) {
      return { insideProtected: true, unclosedCommentMarkers: commentMarkerCount };
    }

    let inlineCodeLen = 0;
    let insideInlineMath = false;

    for (let ch = 0; ch < segment.length; ch += 1) {
      const char = segment[ch];

      if (inlineCodeLen > 0) {
        if (char === "`") {
          let runEnd = ch + 1;
          while (runEnd < segment.length && segment[runEnd] === "`") {
            runEnd += 1;
          }
          if (runEnd - ch === inlineCodeLen) {
            inlineCodeLen = 0;
          }
          ch = runEnd - 1;
        }
        continue;
      }

      if (insideBlockMath) {
        if (char === "$" && segment[ch + 1] === "$" && !isEscapedByBackslash(segment, ch)) {
          insideBlockMath = false;
          ch += 1;
        }
        continue;
      }

      if (insideInlineMath) {
        if (char === "$" && segment[ch + 1] !== "$" && !isEscapedByBackslash(segment, ch)) {
          insideInlineMath = false;
        }
        continue;
      }

      if (char === "`" && !isEscapedByBackslash(segment, ch)) {
        let runEnd = ch + 1;
        while (runEnd < segment.length && segment[runEnd] === "`") {
          runEnd += 1;
        }
        inlineCodeLen = runEnd - ch;
        ch = runEnd - 1;
        continue;
      }

      if (char === "$" && !isEscapedByBackslash(segment, ch)) {
        if (segment[ch + 1] === "$") {
          insideBlockMath = true;
          ch += 1;
        } else if (rawLine[ch + 1] !== undefined && !/\s/.test(rawLine[ch + 1])) {
          insideInlineMath = true;
        }
        continue;
      }

      if (char === "%" && segment[ch + 1] === "%" && !isEscapedByBackslash(segment, ch)) {
        commentMarkerCount += 1;
        ch += 1;
      }
    }

    if (lineIdx === targetLine && (inlineCodeLen > 0 || insideInlineMath || insideBlockMath)) {
      return { insideProtected: true, unclosedCommentMarkers: commentMarkerCount };
    }
  }

  return {
    insideProtected: Boolean(activeFence) || insideBlockMath,
    unclosedCommentMarkers: commentMarkerCount,
  };
}

function resolveCommentEditor(
  target: Element | null,
  markdownView: MarkdownView | null,
  activeView?: unknown,
  fallbackEditor?: Editor | null,
): CommentEditableEditor | null {
  const editor = resolveActiveCmEditor(target, markdownView, activeView, fallbackEditor);
  if (
    editor
    && typeof editor.getCursor === "function"
    && typeof editor.getLine === "function"
    && typeof editor.replaceRange === "function"
    && typeof editor.setSelection === "function"
  ) {
    return editor as CommentEditableEditor;
  }

  return null;
}

function setEditorCursor(editor: CommentEditableEditor, pos: { line: number; ch: number }): void {
  if (typeof editor.setCursor === "function") {
    editor.setCursor(pos);
  } else {
    editor.setSelection(pos, pos);
  }
}

export function handleCommentAutoPairKeydown(
  event: KeyboardEvent,
  markdownView: MarkdownView | null,
  activeView?: unknown,
  fallbackEditor?: Editor | null,
): boolean {
  if (event.defaultPrevented || event.isComposing || event.ctrlKey || event.metaKey || event.altKey) {
    return false;
  }

  if (event.key !== "%" && event.key !== "Backspace") {
    return false;
  }

  const editor = resolveCommentEditor(
    event.target as Element | null,
    markdownView,
    activeView,
    fallbackEditor,
  );
  if (!editor) {
    return false;
  }

  const from = editor.getCursor("from");
  const to = editor.getCursor("to");
  if (from.line !== to.line || from.ch !== to.ch) {
    justAutoPaired.delete(editor);
    return false;
  }

  if (event.key === "Backspace") {
    const paired = justAutoPaired.get(editor);
    justAutoPaired.delete(editor);
    if (!paired || paired.line !== from.line || paired.ch !== from.ch || from.ch < 2) {
      return false;
    }

    const lineText = editor.getLine(from.line);
    if (lineText.slice(from.ch - 2, from.ch + 2) !== "%%%%") {
      return false;
    }

    event.preventDefault();
    event.stopPropagation();
    editor.replaceRange("", { line: from.line, ch: from.ch - 2 }, { line: from.line, ch: from.ch + 2 });
    setEditorCursor(editor, { line: from.line, ch: from.ch - 2 });
    return true;
  }

  justAutoPaired.delete(editor);
  const lineText = editor.getLine(from.line);
  const beforeCursor = lineText.slice(0, from.ch);
  const afterCursor = lineText.slice(from.ch);

  if (!beforeCursor.endsWith("%")) {
    return false;
  }

  const firstPercentIndex = beforeCursor.length - 1;
  if (firstPercentIndex > 0 && beforeCursor[firstPercentIndex - 1] === "%") {
    return false;
  }
  if (isEscapedByBackslash(beforeCursor, firstPercentIndex)) {
    return false;
  }
  if (afterCursor.startsWith("%%")) {
    return false;
  }

  const context = scanContextBeforeCursor(editor, from.line, firstPercentIndex);
  if (context.insideProtected || context.unclosedCommentMarkers % 2 === 1) {
    return false;
  }

  event.preventDefault();
  event.stopPropagation();
  editor.replaceRange("%%%", from, from);
  const middlePos = { line: from.line, ch: from.ch + 1 };
  setEditorCursor(editor, middlePos);
  justAutoPaired.set(editor, middlePos);
  return true;
}
