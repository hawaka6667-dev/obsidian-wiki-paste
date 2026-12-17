// @machine:
// Toggles LaTeX formulas between inline ($...$) and display ($$...$$) delimiters.
// Provides pure span lookup/conversion helpers, Command Palette cursor toggle, and Live Preview hover UI.

import type { Editor } from "obsidian";
import {
  findClosingBlockDollar,
  findClosingInlineDollar,
  isEscapedByBackslash,
  splitCodeAndTextSegments,
} from "../latex-paste/latex-paste";

export type MathSpanKind = "inline" | "display";

export interface MathSpan {
  kind: MathSpanKind;
  start: number;
  end: number;
  body: string;
}

export interface MathToggleEdit {
  from: number;
  to: number;
  replacement: string;
  cursorOffset: number;
  nextKind: MathSpanKind;
}

export type ToggleableEditor = Pick<Editor, "getValue" | "getCursor" | "posToOffset" | "offsetToPos" | "replaceRange" | "setCursor"> & {
  cm?: {
    posAtDOM?: (node: Node, offset?: number) => number;
    posAtCoords?: (coords: { x: number; y: number }) => number | null;
    contentDOM?: HTMLElement;
  };
};

export interface ToggleButtonCreateOptions {
  cls: string;
  text: string;
  title: string;
}

export type ToggleButtonFactory = (parent: HTMLElement, options: ToggleButtonCreateOptions) => HTMLButtonElement;

export interface LatexToggleHost {
  isEnabled: () => boolean;
  resolveEditorForTarget: (target: Element) => ToggleableEditor | null;
  createButton: ToggleButtonFactory;
}

/** Finds all $...$ and $$...$$ math spans outside fenced and inline code segments. */
export function findMathSpans(text: string): MathSpan[] {
  const spans: MathSpan[] = [];
  let globalOffset = 0;

  for (const segment of splitCodeAndTextSegments(text)) {
    if (segment.type === "code") {
      globalOffset += segment.value.length;
      continue;
    }

    const chunk = segment.value;
    let index = 0;

    while (index < chunk.length) {
      if (chunk[index] === "$" && !isEscapedByBackslash(chunk, index)) {
        if (chunk[index + 1] === "$" && chunk[index + 2] !== "$") {
          const closeIndex = findClosingBlockDollar(chunk, index);
          if (closeIndex !== -1) {
            spans.push({
              kind: "display",
              start: globalOffset + index,
              end: globalOffset + closeIndex + 2,
              body: chunk.slice(index + 2, closeIndex),
            });
            index = closeIndex + 2;
            continue;
          }
        } else if (chunk[index + 1] !== "$" && chunk[index + 1] !== undefined && !/\s/.test(chunk[index + 1])) {
          const closeIndex = findClosingInlineDollar(chunk, index);
          if (closeIndex !== -1) {
            spans.push({
              kind: "inline",
              start: globalOffset + index,
              end: globalOffset + closeIndex + 1,
              body: chunk.slice(index + 1, closeIndex),
            });
            index = closeIndex + 1;
            continue;
          }
        }
      }
      index += 1;
    }

    globalOffset += chunk.length;
  }

  return spans;
}

/** Finds the math span matching a document offset, optionally filtered by inline/display kind. */
export function findMathSpanAtOffset(
  text: string,
  offset: number,
  expectedKind?: MathSpanKind,
): MathSpan | null {
  const spans = findMathSpans(text).filter((span) => !expectedKind || span.kind === expectedKind);
  if (spans.length === 0) {
    return null;
  }

  const strictMatches = spans.filter((span) => span.start < offset && offset < span.end);
  if (strictMatches.length > 0) {
    return strictMatches[0];
  }

  const boundaryMatches = spans.filter((span) => span.start <= offset && offset <= span.end);
  if (boundaryMatches.length > 0) {
    boundaryMatches.sort((a, b) => Math.abs(offset - a.start) - Math.abs(offset - b.start));
    return boundaryMatches[0];
  }

  // Allow small whitespace/indentation offset (e.g. posAtDOM on an indented $$ block)
  let bestNear: MathSpan | null = null;
  let bestDistance = Number.POSITIVE_INFINITY;
  for (const span of spans) {
    const gap = offset < span.start ? span.start - offset : offset - span.end;
    if (gap <= 4) {
      const between = offset < span.start
        ? text.slice(offset, span.start)
        : text.slice(span.end, offset);
      if (between.trim() === "" && gap < bestDistance) {
        bestDistance = gap;
        bestNear = span;
      }
    }
  }
  return bestNear;
}

function detectLineEol(text: string, pos: number): string {
  const nextNl = text.indexOf("\n", pos);
  if (nextNl > 0 && text[nextNl - 1] === "\r") {
    return "\r\n";
  }
  return "\n";
}

function stripBlockquotePrefix(line: string, hasBlockquotePrefix: boolean): string {
  if (!hasBlockquotePrefix) {
    return line;
  }
  return line.replace(/^ {0,3}(?:> ?)+/, "");
}

function convertDisplaySpanToInline(text: string, span: MathSpan): MathToggleEdit | null {
  const lineStart = text.lastIndexOf("\n", span.start - 1) + 1;
  const rawBefore = text.slice(lineStart, span.start);
  const hasBlockquote = /^ {0,3}(?:> ?)+/.test(rawBefore);

  const lines = span.body
    .split(/\r?\n/)
    .map((line) => stripBlockquotePrefix(line, hasBlockquote).trim())
    .filter((line) => line.length > 0);
  const inlineBody = lines.join(" ").replace(/\s{2,}/g, " ").trim();
  if (!inlineBody) {
    return null;
  }

  const replacement = `$${inlineBody}$`;
  return {
    from: span.start,
    to: span.end,
    replacement,
    cursorOffset: span.start + 1,
    nextKind: "inline",
  };
}

function convertInlineSpanToDisplay(text: string, span: MathSpan): MathToggleEdit | null {
  const inlineBody = span.body.trim();
  if (!inlineBody) {
    return null;
  }

  const lineStart = text.lastIndexOf("\n", span.start - 1) + 1;
  const lineEndRaw = text.indexOf("\n", span.end);
  const lineEnd = lineEndRaw === -1 ? text.length : lineEndRaw;
  const eol = detectLineEol(text, span.end);
  const lineEndWithoutCr = lineEnd > lineStart && text[lineEnd - 1] === "\r" ? lineEnd - 1 : lineEnd;

  const rawBefore = text.slice(lineStart, span.start);
  const rawAfter = text.slice(span.end, lineEndWithoutCr);

  const isPurePrefix = /^(?:[ \t]*| {0,3}(?:> ?)+[ \t]*)$/.test(rawBefore);
  const bqMatch = /^( {0,3}(?:> ?)+)/.exec(rawBefore);
  const blockPrefix = isPurePrefix ? rawBefore : (bqMatch ? bqMatch[1] : "");

  const beforeContent = rawBefore.trimEnd();
  const beforeHasContent = !isPurePrefix && beforeContent.length > 0;
  const afterContent = rawAfter.trimStart();
  const afterHasContent = afterContent.length > 0;

  const outputLines: string[] = [];
  if (beforeHasContent) {
    outputLines.push(beforeContent);
  }
  const openLine = `${blockPrefix}$$`;
  const bodyLine = `${blockPrefix}${inlineBody}`;
  const closeLine = `${blockPrefix}$$`;
  outputLines.push(openLine, bodyLine, closeLine);
  if (afterHasContent) {
    outputLines.push(`${blockPrefix}${afterContent}`);
  }

  const replacement = outputLines.join(eol);
  const prefixBytes = beforeHasContent ? beforeContent.length + eol.length : 0;
  const cursorOffset = lineStart + prefixBytes + openLine.length + eol.length + blockPrefix.length;

  return {
    from: lineStart,
    to: lineEndWithoutCr,
    replacement,
    cursorOffset,
    nextKind: "display",
  };
}

/** Computes the edit required to toggle a math span between $...$ and $$...$$. */
export function toggleMathSpanInText(text: string, span: MathSpan): MathToggleEdit | null {
  return span.kind === "display"
    ? convertDisplaySpanToInline(text, span)
    : convertInlineSpanToDisplay(text, span);
}

/** Toggles the math formula at a given document offset inside an Obsidian Editor. */
export function toggleLatexDelimiterAtOffset(
  editor: ToggleableEditor,
  offset: number,
  expectedKind?: MathSpanKind,
  options: { placeCursorInside?: boolean } = {},
): boolean {
  const text = editor.getValue();
  const span = findMathSpanAtOffset(text, offset, expectedKind);
  if (!span) {
    return false;
  }

  const edit = toggleMathSpanInText(text, span);
  if (!edit) {
    return false;
  }

  editor.replaceRange(
    edit.replacement,
    editor.offsetToPos(edit.from),
    editor.offsetToPos(edit.to),
  );
  if (typeof editor.setCursor === "function") {
    const nextOffset = options.placeCursorInside
      ? edit.cursorOffset
      : edit.from + edit.replacement.length;
    editor.setCursor(editor.offsetToPos(nextOffset));
  }
  return true;
}

/** Toggles the math formula under the active cursor (for Command Palette execution). */
export function toggleLatexDelimiterAtCursor(editor: ToggleableEditor): boolean {
  const offset = editor.posToOffset(editor.getCursor("from"));
  return toggleLatexDelimiterAtOffset(editor, offset, undefined, { placeCursorInside: true });
}

function setFloatingCoords(el: HTMLElement, left: number, top: number): void {
  const maybeSetCssProps = (el as HTMLElement & { setCssProps?: (props: Record<string, string>) => void }).setCssProps;
  if (typeof maybeSetCssProps === "function") {
    maybeSetCssProps.call(el, { left: `${left}px`, top: `${top}px` });
    return;
  }
  el.style.left = `${left}px`;
  el.style.top = `${top}px`;
}

function resolveInlineMathElement(target: Element): HTMLElement | null {
  if (!target.closest(".cm-content") || target.closest(".cm-embed-block.math-block")) {
    return null;
  }
  const mjx = target.closest<HTMLElement>("mjx-container");
  if (mjx && mjx.closest(".cm-line")) {
    return mjx;
  }
  const inlineWrapper = target.closest<HTMLElement>(".math.math-inline");
  if (inlineWrapper && inlineWrapper.closest(".cm-line") && inlineWrapper.querySelector("mjx-container")) {
    return inlineWrapper;
  }
  return null;
}

/** Manages Live Preview hover toggle buttons for block $$...$$ and inline $...$ formulas. */
export class LatexDelimiterToggleController {
  private readonly host: LatexToggleHost;
  private readonly inlinePills = new WeakMap<Document, HTMLButtonElement>();
  private readonly hideTimers = new WeakMap<Document, number>();
  private activeInlineTarget: {
    doc: Document;
    mathEl: HTMLElement;
    editor: ToggleableEditor;
  } | null = null;

  constructor(host: LatexToggleHost) {
    this.host = host;
  }

  attachToDocument(
    doc: Document,
    registerDomEvent: <K extends keyof DocumentEventMap>(
      el: Document,
      type: K,
      callback: (ev: DocumentEventMap[K]) => void,
      options?: AddEventListenerOptions,
    ) => void,
  ): void {
    registerDomEvent(doc, "mouseover", (event: MouseEvent) => {
      this.handleMouseOver(doc, event.target as Element | null);
    });

    registerDomEvent(doc, "mousedown", (event: MouseEvent) => {
      const target = event.target as Element | null;
      if (!target?.closest(".wiki-paste-math-toggle")) {
        this.hideInlinePill(doc);
      }
    }, { capture: true });

    registerDomEvent(doc, "scroll", () => {
      this.hideInlinePill(doc);
    }, { capture: true, passive: true });

    registerDomEvent(doc, "keydown", () => {
      this.hideInlinePill(doc);
    }, { capture: true });
  }

  hideAll(doc: Document): void {
    this.hideInlinePill(doc);
    for (const btn of Array.from(doc.querySelectorAll(".wiki-paste-math-toggle-block"))) {
      btn.remove();
    }
  }

  private handleMouseOver(doc: Document, target: Element | null): void {
    if (!this.host.isEnabled() || !target) {
      return;
    }

    if (target.closest(".wiki-paste-math-toggle-inline")) {
      this.clearHideTimer(doc);
      return;
    }

    const mathBlock = target.closest<HTMLElement>(".cm-embed-block.math-block");
    if (mathBlock && mathBlock.closest(".cm-content")) {
      this.hideInlinePill(doc);
      this.ensureBlockToggleButton(mathBlock);
      return;
    }

    const inlineMath = resolveInlineMathElement(target);
    if (inlineMath) {
      const editor = this.host.resolveEditorForTarget(inlineMath);
      if (editor) {
        this.showInlinePill(doc, inlineMath, editor);
        return;
      }
    }

    this.scheduleHideInlinePill(doc);
  }

  private ensureBlockToggleButton(mathBlock: HTMLElement): void {
    if (mathBlock.querySelector(".wiki-paste-math-toggle-block")) {
      return;
    }

    const btn = this.host.createButton(mathBlock, {
      cls: "wiki-paste-math-toggle wiki-paste-math-toggle-block",
      text: "$",
      title: "Convert to inline math ($...$)",
    });

    const editButton = mathBlock.querySelector(".edit-block-button");
    if (editButton && editButton.parentElement === mathBlock) {
      mathBlock.insertBefore(btn, editButton);
    }

    btn.addEventListener("mousedown", (event) => {
      event.preventDefault();
      event.stopPropagation();
    });

    btn.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      const editor = this.host.resolveEditorForTarget(mathBlock);
      if (!editor) {
        return;
      }
      this.toggleFromDomElement(editor, mathBlock, "display", mathBlock.ownerDocument);
    });
  }

  private getOrCreateInlinePill(doc: Document): HTMLButtonElement {
    const existing = this.inlinePills.get(doc);
    if (existing && existing.isConnected) {
      return existing;
    }

    const pill = this.host.createButton(doc.body, {
      cls: "wiki-paste-math-toggle wiki-paste-math-toggle-inline",
      text: "$$",
      title: "Convert to display math ($$...$$)",
    });
    pill.hidden = true;

    pill.addEventListener("mouseenter", () => {
      this.clearHideTimer(doc);
    });
    pill.addEventListener("mouseleave", () => {
      this.scheduleHideInlinePill(doc);
    });
    pill.addEventListener("mousedown", (event) => {
      event.preventDefault();
      event.stopPropagation();
    });
    pill.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      const active = this.activeInlineTarget;
      if (!active || active.doc !== doc) {
        return;
      }
      this.toggleFromDomElement(active.editor, active.mathEl, "inline", doc);
      this.hideInlinePill(doc);
    });

    this.inlinePills.set(doc, pill);
    return pill;
  }

  private showInlinePill(doc: Document, mathEl: HTMLElement, editor: ToggleableEditor): void {
    this.clearHideTimer(doc);
    const pill = this.getOrCreateInlinePill(doc);
    if (this.activeInlineTarget?.doc === doc && this.activeInlineTarget.mathEl === mathEl && !pill.hidden) {
      this.activeInlineTarget = { doc, mathEl, editor };
      return;
    }

    this.activeInlineTarget = { doc, mathEl, editor };
    pill.hidden = false;

    const rect = mathEl.getBoundingClientRect();
    const pillRect = pill.getBoundingClientRect();
    const pillWidth = pillRect.width || 28;
    const pillHeight = pillRect.height || 22;
    const viewportWidth = doc.defaultView?.innerWidth ?? 1200;
    const viewportHeight = doc.defaultView?.innerHeight ?? 800;

    const rightLeft = rect.right + 4;
    const fitsRight = rightLeft + pillWidth <= viewportWidth - 6;
    const left = fitsRight
      ? rightLeft
      : Math.max(6, Math.min(rect.right - pillWidth, viewportWidth - pillWidth - 6));
    const centeredTop = rect.top + (rect.height - pillHeight) / 2;
    const fallbackTop = rect.top - pillHeight - 2 >= 6 ? rect.top - pillHeight - 2 : rect.bottom + 2;
    const preferredTop = fitsRight ? centeredTop : fallbackTop;
    const top = Math.max(6, Math.min(preferredTop, viewportHeight - pillHeight - 6));
    setFloatingCoords(pill, Math.round(left), Math.round(top));
  }

  private clearHideTimer(doc: Document): void {
    const timer = this.hideTimers.get(doc);
    if (timer !== undefined) {
      window.clearTimeout(timer);
      this.hideTimers.delete(doc);
    }
  }

  private scheduleHideInlinePill(doc: Document): void {
    this.clearHideTimer(doc);
    const timer = window.setTimeout(() => {
      this.hideTimers.delete(doc);
      this.hideInlinePill(doc);
    }, 320);
    this.hideTimers.set(doc, timer);
  }

  private hideInlinePill(doc: Document): void {
    this.clearHideTimer(doc);
    if (this.activeInlineTarget?.doc === doc) {
      this.activeInlineTarget = null;
    }
    const pill = this.inlinePills.get(doc);
    if (pill) {
      pill.hidden = true;
    }
  }

  private blurAfterButtonToggle(editor: ToggleableEditor, doc: Document): void {
    const blurNow = () => {
      editor.cm?.contentDOM?.blur?.();
      const activeEl = doc.activeElement as HTMLElement | null;
      if (activeEl && typeof activeEl.blur === "function" && activeEl.closest(".cm-editor, .cm-content")) {
        activeEl.blur();
      }
    };
    blurNow();
    const raf = doc.defaultView?.requestAnimationFrame ?? window.requestAnimationFrame;
    if (typeof raf === "function") {
      raf(blurNow);
    }
  }

  private tryPosAtDom(editor: ToggleableEditor, node: Node | null | undefined): number | null {
    const posAtDom = editor.cm?.posAtDOM;
    if (!node || typeof posAtDom !== "function") {
      return null;
    }
    try {
      const offset = posAtDom.call(editor.cm, node, 0);
      return typeof offset === "number" && Number.isFinite(offset) ? offset : null;
    } catch {
      return null;
    }
  }

  private tryToggleByLineIndex(
    editor: ToggleableEditor,
    domEl: HTMLElement,
    expectedKind: MathSpanKind,
  ): boolean {
    if (expectedKind !== "inline") {
      return false;
    }
    const lineEl = domEl.closest(".cm-line");
    if (!lineEl) {
      return false;
    }
    const lineOffset = this.tryPosAtDom(editor, lineEl);
    if (lineOffset === null) {
      return false;
    }

    const lineContainers = Array.from(lineEl.querySelectorAll<HTMLElement>("mjx-container"))
      .filter((el) => !el.closest(".cm-embed-block.math-block"));
    const targetMjx = domEl.localName.toLowerCase() === "mjx-container"
      ? domEl
      : domEl.querySelector<HTMLElement>("mjx-container");
    const domIndex = targetMjx ? lineContainers.indexOf(targetMjx) : -1;
    if (domIndex === -1) {
      return false;
    }

    const text = editor.getValue();
    const lineStart = text.lastIndexOf("\n", Math.max(0, lineOffset - 1)) + 1;
    const lineEndRaw = text.indexOf("\n", lineStart);
    const lineEnd = lineEndRaw === -1 ? text.length : lineEndRaw;
    const inlineSpansOnLine = findMathSpans(text).filter(
      (span) => span.kind === "inline" && span.start >= lineStart && span.end <= lineEnd,
    );
    const matched = inlineSpansOnLine[domIndex];
    if (!matched) {
      return false;
    }

    return toggleLatexDelimiterAtOffset(editor, matched.start, "inline", { placeCursorInside: false });
  }

  private toggleFromDomElement(
    editor: ToggleableEditor,
    domEl: HTMLElement,
    expectedKind: MathSpanKind,
    doc: Document,
  ): boolean {
    const candidateNodes: Array<Node | null | undefined> = [
      domEl,
      domEl.closest(".math.math-inline"),
      domEl.parentElement,
    ];

    let approxOffset: number | null = null;
    for (const node of candidateNodes) {
      const offset = this.tryPosAtDom(editor, node);
      if (offset !== null) {
        if (approxOffset === null) {
          approxOffset = offset;
        }
        if (toggleLatexDelimiterAtOffset(editor, offset, expectedKind, { placeCursorInside: false })) {
          this.blurAfterButtonToggle(editor, doc);
          return true;
        }
      }
    }

    const posAtCoords = editor.cm?.posAtCoords;
    if (typeof posAtCoords === "function") {
      try {
        const rect = domEl.getBoundingClientRect();
        const coordsOffset = posAtCoords.call(editor.cm, {
          x: rect.left + Math.min(4, rect.width / 2),
          y: rect.top + rect.height / 2,
        });
        if (typeof coordsOffset === "number" && Number.isFinite(coordsOffset)) {
          if (approxOffset === null) {
            approxOffset = coordsOffset;
          }
          if (toggleLatexDelimiterAtOffset(editor, coordsOffset, expectedKind, { placeCursorInside: false })) {
            this.blurAfterButtonToggle(editor, doc);
            return true;
          }
        }
      } catch {
        // Fall through
      }
    }

    if (this.tryToggleByLineIndex(editor, domEl, expectedKind)) {
      this.blurAfterButtonToggle(editor, doc);
      return true;
    }

    if (expectedKind === "display" && approxOffset !== null) {
      const text = editor.getValue();
      const displaySpans = findMathSpans(text).filter((span) => span.kind === "display");
      let nearest: MathSpan | null = null;
      let nearestDist = 16;
      for (const span of displaySpans) {
        const dist = approxOffset < span.start
          ? span.start - approxOffset
          : approxOffset > span.end
            ? approxOffset - span.end
            : 0;
        if (dist <= nearestDist) {
          nearestDist = dist;
          nearest = span;
        }
      }
      if (nearest && toggleLatexDelimiterAtOffset(editor, nearest.start, "display", { placeCursorInside: false })) {
        this.blurAfterButtonToggle(editor, doc);
        return true;
      }
    }

    const annotationTex = domEl.querySelector('mjx-assistive-mml annotation[encoding*="tex"]')?.textContent?.trim();
    if (annotationTex) {
      const text = editor.getValue();
      const match = findMathSpans(text).find(
        (span) => span.kind === expectedKind && span.body.trim() === annotationTex,
      );
      if (match && toggleLatexDelimiterAtOffset(editor, match.start, expectedKind, { placeCursorInside: false })) {
        this.blurAfterButtonToggle(editor, doc);
        return true;
      }
    }

    return false;
  }
}
