// @machine:
// Extracts web and AI-chat math formulas from clipboard HTML and converts \(...\) / \[...\] delimiters to Obsidian $/$$ syntax.
// Provides collision-free placeholder protection so Markdown syntax escaping never corrupts LaTeX formulas.

import {
  hasStrongKatexStructure,
  isKatexAtomElement,
  katexHtmlToLatex,
  katexNodesToLatex,
} from "./katex-html-to-latex";
import { mathMlToLatex } from "./mathml-to-latex";

interface ExtractedMath {
  token: string;
  tex: string;
  display: boolean;
  fromKatexFallback?: boolean;
  hasOpLimits?: boolean;
}

interface ExtractedLink {
  token: string;
  label: string;
  uri: string;
}

interface ExtractedCitation {
  token: string;
  html: string;
}

interface TextSegment {
  type: "code" | "text";
  value: string;
}

const MATH_SIGNAL_PATTERN = /\\[A-Za-z{}\\,;:!]|[\^_=+<>*/{}]/;

export function isEscapedByBackslash(text: string, index: number): boolean {
  let slashes = 0;
  for (let pos = index - 1; pos >= 0 && text[pos] === "\\"; pos -= 1) {
    slashes += 1;
  }
  return slashes % 2 === 1;
}

function createTokenGenerator(source: string): (prefix: string) => string {
  let counter = 0;
  return (prefix: string) => {
    let token = `${prefix}${counter}END`;
    while (source.includes(token)) {
      counter += 1;
      token = `${prefix}${counter}END`;
    }
    counter += 1;
    return token;
  };
}

export function splitCodeAndTextSegments(input: string): TextSegment[] {
  const segments: TextSegment[] = [];
  let textStart = 0;
  let index = 0;

  while (index < input.length) {
    const atLineStart = index === 0 || input[index - 1] === "\n";
    if (atLineStart) {
      let lineEnd = input.indexOf("\n", index);
      if (lineEnd === -1) {
        lineEnd = input.length;
      }
      const line = input.slice(index, lineEnd).replace(/\r$/, "");
      const fenceMatch = /^ {0,3}(`{3,}|~{3,})/.exec(line);
      if (fenceMatch) {
        const fenceChar = fenceMatch[1][0];
        const fenceLen = fenceMatch[1].length;
        if (index > textStart) {
          segments.push({ type: "text", value: input.slice(textStart, index) });
        }

        let scan = lineEnd < input.length ? lineEnd + 1 : input.length;
        let blockEnd = input.length;
        while (scan < input.length) {
          let nextEnd = input.indexOf("\n", scan);
          if (nextEnd === -1) {
            nextEnd = input.length;
          }
          const candidate = input.slice(scan, nextEnd).replace(/\r$/, "");
          const closeMatch = new RegExp(`^ {0,3}${fenceChar}{${fenceLen},}\\s*$`);
          if (closeMatch.test(candidate)) {
            blockEnd = nextEnd < input.length ? nextEnd + 1 : input.length;
            break;
          }
          scan = nextEnd < input.length ? nextEnd + 1 : input.length;
        }
        segments.push({ type: "code", value: input.slice(index, blockEnd) });
        index = blockEnd;
        textStart = blockEnd;
        continue;
      }
    }

    if (input[index] === "`" && !isEscapedByBackslash(input, index)) {
      let tickEnd = index + 1;
      while (input[tickEnd] === "`") {
        tickEnd += 1;
      }
      const tickLen = tickEnd - index;
      const closingFence = "`".repeat(tickLen);
      let searchFrom = tickEnd;
      let closePos = -1;
      while (searchFrom < input.length) {
        const candidatePos = input.indexOf(closingFence, searchFrom);
        if (candidatePos === -1) {
          break;
        }
        const after = candidatePos + tickLen;
        if (input[candidatePos - 1] !== "`" && input[after] !== "`") {
          closePos = after;
          break;
        }
        searchFrom = candidatePos + 1;
      }
      if (closePos !== -1) {
        if (index > textStart) {
          segments.push({ type: "text", value: input.slice(textStart, index) });
        }
        segments.push({ type: "code", value: input.slice(index, closePos) });
        index = closePos;
        textStart = closePos;
        continue;
      }
      index = tickEnd;
      continue;
    }

    index += 1;
  }

  if (textStart < input.length) {
    segments.push({ type: "text", value: input.slice(textStart) });
  }
  return segments;
}

export function findClosingInlineDollar(text: string, openingIndex: number): number {
  for (let index = openingIndex + 1; index < text.length; index += 1) {
    const ch = text[index];
    if (ch === "\n" || ch === "\r") {
      return -1;
    }
    if (ch !== "$" || isEscapedByBackslash(text, index)) {
      continue;
    }
    if (text[index + 1] === "$") {
      return -1;
    }
    const prev = text[index - 1];
    if (/\s/.test(prev)) {
      return -1;
    }
    const body = text.slice(openingIndex + 1, index);
    if (!body.trim()) {
      return -1;
    }
    const next = text[index + 1];
    if (next !== undefined && /\d/.test(next) && !/[\\^_{}]/.test(body)) {
      return -1;
    }
    return index;
  }
  return -1;
}

export function findClosingBlockDollar(text: string, openingIndex: number): number {
  for (let index = openingIndex + 2; index + 1 < text.length; index += 1) {
    if (text[index] === "$" && text[index + 1] === "$" && !isEscapedByBackslash(text, index)) {
      const body = text.slice(openingIndex + 2, index);
      if (body.trim()) {
        return index;
      }
    }
  }
  return -1;
}

function findClosingParenDelimiter(text: string, openingIndex: number): number {
  for (let index = openingIndex + 2; index + 1 < text.length; index += 1) {
    if (text[index] === "\n" && text[index + 1] === "\n") {
      return -1;
    }
    if (text[index] === "\r" && text[index + 1] === "\n" && text[index + 2] === "\r" && text[index + 3] === "\n") {
      return -1;
    }
    if (text[index] === "\\" && text[index + 1] === ")" && !isEscapedByBackslash(text, index)) {
      return index;
    }
  }
  return -1;
}

function findClosingBracketDelimiter(text: string, openingIndex: number): number {
  for (let index = openingIndex + 2; index + 1 < text.length; index += 1) {
    if (text[index] === "\\" && text[index + 1] === "]" && !isEscapedByBackslash(text, index)) {
      return index;
    }
  }
  return -1;
}

function isInsideMarkdownLinkLabel(text: string, start: number, end: number): boolean {
  const lineStart = text.lastIndexOf("\n", start - 1) + 1;
  const lineEndIdx = text.indexOf("\n", end);
  const lineEnd = lineEndIdx === -1 ? text.length : lineEndIdx;
  const beforeOnLine = text.slice(lineStart, start);
  const afterOnLine = text.slice(end, lineEnd);
  return beforeOnLine.includes("[") && /\]\(/.test(afterOnLine);
}

function isLikelyDisplayMathBracket(text: string, openIndex: number, closeIndex: number, body: string): boolean {
  const trimmed = body.trim();
  if (!trimmed) {
    return false;
  }
  if (isInsideMarkdownLinkLabel(text, openIndex, closeIndex + 2)) {
    return false;
  }
  if (trimmed.includes("\n")) {
    return true;
  }
  const lineStart = text.lastIndexOf("\n", openIndex - 1) + 1;
  const lineEndIdx = text.indexOf("\n", closeIndex + 2);
  const lineEnd = lineEndIdx === -1 ? text.length : lineEndIdx;
  const before = text.slice(lineStart, openIndex).trim();
  const after = text.slice(closeIndex + 2, lineEnd).trim();
  if (before === "" && after === "") {
    return true;
  }
  return MATH_SIGNAL_PATTERN.test(trimmed);
}

function convertDelimitersInTextSegment(text: string): string {
  let out = "";
  let index = 0;

  while (index < text.length) {
    if (text[index] === "$" && !isEscapedByBackslash(text, index)) {
      if (text[index + 1] === "$" && text[index + 2] !== "$") {
        const closeIndex = findClosingBlockDollar(text, index);
        if (closeIndex !== -1) {
          out += text.slice(index, closeIndex + 2);
          index = closeIndex + 2;
          continue;
        }
      } else if (text[index + 1] !== "$" && text[index + 1] !== undefined && !/\s/.test(text[index + 1])) {
        const closeIndex = findClosingInlineDollar(text, index);
        if (closeIndex !== -1) {
          out += text.slice(index, closeIndex + 1);
          index = closeIndex + 1;
          continue;
        }
      }
    }

    if (text[index] === "\\" && !isEscapedByBackslash(text, index)) {
      if (text[index + 1] === "(") {
        const closeIndex = findClosingParenDelimiter(text, index);
        if (closeIndex !== -1) {
          const rawBody = text.slice(index + 2, closeIndex);
          const normalized = normalizeExtractedTex(rawBody, false);
          if (normalized) {
            out += `$${normalized}$`;
            index = closeIndex + 2;
            continue;
          }
        }
      }

      if (text[index + 1] === "[") {
        const closeIndex = findClosingBracketDelimiter(text, index);
        if (closeIndex !== -1) {
          const rawBody = text.slice(index + 2, closeIndex);
          if (isLikelyDisplayMathBracket(text, index, closeIndex, rawBody)) {
            const normalized = normalizeExtractedTex(rawBody, true);
            if (normalized) {
              const isMultiline = rawBody.includes("\n") || normalized.includes("\n");
              out += isMultiline ? `$$\n${normalized}\n$$` : `$$${normalized}$$`;
              index = closeIndex + 2;
              continue;
            }
          }
        }
      }
    }

    out += text[index];
    index += 1;
  }

  return out;
}

export function convertLatexDelimiters(text: string): string {
  if (!text.includes("\\(") && !text.includes("\\[")) {
    return text;
  }

  return splitCodeAndTextSegments(text)
    .map((segment) => (segment.type === "code" ? segment.value : convertDelimitersInTextSegment(segment.value)))
    .join("");
}

export function protectLatexSpans(text: string): { text: string; restore: (input: string) => string } {
  const nextToken = createTokenGenerator(text);
  const replacements: Array<{ token: string; value: string }> = [];

  const protectedText = splitCodeAndTextSegments(text)
    .map((segment) => {
      if (segment.type === "code") {
        return segment.value;
      }

      const chunk = segment.value;
      let out = "";
      let index = 0;

      while (index < chunk.length) {
        if (chunk[index] === "$" && !isEscapedByBackslash(chunk, index)) {
          if (chunk[index + 1] === "$" && chunk[index + 2] !== "$") {
            const closeIndex = findClosingBlockDollar(chunk, index);
            if (closeIndex !== -1) {
              const token = nextToken("WIKIPASTELATEX");
              replacements.push({ token, value: chunk.slice(index, closeIndex + 2) });
              out += token;
              index = closeIndex + 2;
              continue;
            }
          } else if (chunk[index + 1] !== "$" && chunk[index + 1] !== undefined && !/\s/.test(chunk[index + 1])) {
            const closeIndex = findClosingInlineDollar(chunk, index);
            if (closeIndex !== -1) {
              const token = nextToken("WIKIPASTELATEX");
              replacements.push({ token, value: chunk.slice(index, closeIndex + 1) });
              out += token;
              index = closeIndex + 1;
              continue;
            }
          }
        }

        out += chunk[index];
        index += 1;
      }

      return out;
    })
    .join("");

  return {
    text: protectedText,
    restore(input: string): string {
      let restored = input;
      for (const entry of replacements) {
        restored = restored.split(entry.token).join(entry.value);
      }
      return restored;
    },
  };
}

function unwrapOuterBracedStyle(tex: string): string {
  const match = /^\{\\(?:displaystyle|textstyle|scriptstyle|scriptscriptstyle)\s+([\s\S]*)\}$/.exec(tex);
  if (!match) {
    return tex;
  }

  let depth = 0;
  for (let index = 0; index < tex.length; index += 1) {
    const ch = tex[index];
    if (ch === "\\" && index + 1 < tex.length) {
      index += 1;
      continue;
    }
    if (ch === "{") {
      depth += 1;
    } else if (ch === "}") {
      depth -= 1;
      if (depth === 0) {
        return index === tex.length - 1 ? match[1].trim() : tex;
      }
    }
  }
  return tex;
}

function normalizeExtractedTex(raw: string, display: boolean): string {
  let tex = raw.replace(/\u00a0/g, " ").trim();
  if (!tex) {
    return "";
  }

  tex = unwrapOuterBracedStyle(tex);
  tex = tex.replace(/^\\(?:displaystyle|textstyle)\s+/, "").trim();

  if (tex.startsWith("$$") && tex.endsWith("$$") && tex.length >= 4) {
    tex = tex.slice(2, -2).trim();
  } else if (tex.startsWith("\\[") && tex.endsWith("\\]") && tex.length >= 4) {
    tex = tex.slice(2, -2).trim();
  } else if (tex.startsWith("\\(") && tex.endsWith("\\)") && tex.length >= 4) {
    tex = tex.slice(2, -2).trim();
  } else if (tex.startsWith("$") && tex.endsWith("$") && tex.length >= 2 && !tex.startsWith("$$")) {
    tex = tex.slice(1, -1).trim();
  }

  tex = unwrapOuterBracedStyle(tex);
  if (!display) {
    tex = tex.replace(/\r?\n\s*/g, " ").trim();
  }
  return tex;
}

function extractTexFromMathMlContainer(container: Element): string | null {
  const annotations = Array.from(container.querySelectorAll("annotation"));
  for (const annotation of annotations) {
    const encoding = (annotation.getAttribute("encoding") ?? "").toLowerCase();
    if ((!encoding || encoding.includes("tex") || encoding.includes("latex")) && annotation.textContent?.trim()) {
      return annotation.textContent;
    }
  }

  const mathEl = container.localName.toLowerCase() === "math"
    ? container
    : container.querySelector("math");
  if (mathEl) {
    const altText = mathEl.getAttribute("alttext");
    if (altText?.trim()) {
      return altText;
    }
    const converted = mathMlToLatex(mathEl);
    if (converted) {
      return converted;
    }
  }

  return null;
}

function isDisplayMathElement(element: Element): boolean {
  if (
    element.classList.contains("katex-display")
    || element.classList.contains("math-display")
    || element.classList.contains("math-block")
    || element.classList.contains("MathJax_Display")
    || element.classList.contains("mwe-math-mathml-display")
    || element.classList.contains("mwe-math-fallback-image-display")
    || element.classList.contains("js-display-math")
  ) {
    return true;
  }

  if (
    element.getAttribute("display") === "block"
    || element.getAttribute("display") === "true"
    || element.getAttribute("data-display") === "true"
    || element.getAttribute("eeimg") === "2"
    || element.getAttribute("data-eeimg") === "2"
  ) {
    return true;
  }

  if (element.localName.toLowerCase() === "script") {
    const type = (element.getAttribute("type") ?? "").toLowerCase();
    if (type.includes("mode=display")) {
      return true;
    }
  }

  if (element.closest(".katex-display, .math-display, .math-block, .MathJax_Display")) {
    return true;
  }

  const mathChild = element.querySelector("math");
  if (mathChild?.getAttribute("display") === "block") {
    return true;
  }

  return Boolean(element.querySelector(".mwe-math-mathml-display, .mwe-math-fallback-image-display"));
}

function isInsideCodeElement(element: Element): boolean {
  return Boolean(element.closest("pre, code, kbd, samp"));
}

function stripZhihuTrailingBreak(tex: string, element: Element): string {
  if (
    element.classList.contains("ztext-math")
    || element.hasAttribute("eeimg")
    || element.hasAttribute("data-eeimg")
  ) {
    return tex.replace(/\s*\\\\\s*$/, "").trim();
  }
  return tex;
}

function replaceMathElementWithPlaceholder(
  doc: Document,
  target: Element,
  tex: string,
  display: boolean,
  nextToken: (prefix: string) => string,
  extracted: ExtractedMath[],
  meta: { fromKatexFallback?: boolean; hasOpLimits?: boolean } = {},
): void {
  const cleanedTex = normalizeExtractedTex(stripZhihuTrailingBreak(tex, target), display);
  if (!cleanedTex) {
    return;
  }

  const token = nextToken("WIKIPASTEMATH");
  extracted.push({
    token,
    tex: cleanedTex,
    display,
    fromKatexFallback: meta.fromKatexFallback,
    hasOpLimits: meta.hasOpLimits,
  });

  if (display) {
    const block = doc.createElementNS("http://www.w3.org/1999/xhtml", "p");
    block.textContent = token;
    target.replaceWith(block);
  } else {
    target.replaceWith(doc.createTextNode(token));
  }
}

function extractMathNodesFromDom(doc: Document, root: Element): ExtractedMath[] {
  const nextToken = createTokenGenerator(root.innerHTML);
  const extracted: ExtractedMath[] = [];

  // 1. KaTeX display & inline containers
  for (const el of Array.from(root.querySelectorAll(".katex-display, .katex"))) {
    if (!el.isConnected || isInsideCodeElement(el)) {
      continue;
    }
    if (el.classList.contains("katex") && el.closest(".katex-display")) {
      continue;
    }
    const mathMlTex = extractTexFromMathMlContainer(el);
    const rawTex = mathMlTex ?? katexHtmlToLatex(el);
    if (rawTex) {
      replaceMathElementWithPlaceholder(doc, el, rawTex, isDisplayMathElement(el), nextToken, extracted, {
        fromKatexFallback: !mathMlTex,
        hasOpLimits: !mathMlTex && Boolean(el.querySelector(".op-limits")),
      });
    }
  }

  // 2. Wikipedia / MediaWiki .mwe-math-element
  for (const el of Array.from(root.querySelectorAll(".mwe-math-element"))) {
    if (!el.isConnected || isInsideCodeElement(el)) {
      continue;
    }
    const fallbackImg = el.querySelector("img.mwe-math-fallback-image-inline, img.mwe-math-fallback-image-display, img[alt]");
    const rawTex = extractTexFromMathMlContainer(el) ?? fallbackImg?.getAttribute("alt") ?? null;
    if (!rawTex) {
      continue;
    }

    const parentDd = el.parentElement?.localName.toLowerCase() === "dd" ? el.parentElement : null;
    const isSoleDdMath = Boolean(
      parentDd
      && Array.from(parentDd.childNodes).every(
        (node) => node === el || (node.nodeType === 3 && !(node.textContent ?? "").trim()),
      ),
    );
    const display = isDisplayMathElement(el) || isSoleDdMath;
    const targetToReplace = isSoleDdMath && parentDd ? parentDd : el;
    replaceMathElementWithPlaceholder(doc, targetToReplace, rawTex, display, nextToken, extracted);

    if (isSoleDdMath && parentDd?.parentElement?.localName.toLowerCase() === "dl") {
      const dl = parentDd.parentElement;
      const allParagraphs = Array.from(dl.children).every((child) => child.localName.toLowerCase() === "p");
      if (allParagraphs) {
        dl.replaceWith(...Array.from(dl.children));
      }
    }
  }

  // 3. MathJax v2 <script type="math/tex">
  for (const script of Array.from(root.querySelectorAll('script[type^="math/tex"]'))) {
    if (!script.isConnected || isInsideCodeElement(script)) {
      continue;
    }
    const rawTex = script.textContent ?? "";
    if (!rawTex.trim()) {
      continue;
    }
    const display = isDisplayMathElement(script);
    const displayWrapper = script.closest(".MathJax_Display, .MathJax_SVG_Display");
    if (displayWrapper) {
      replaceMathElementWithPlaceholder(doc, displayWrapper, rawTex, true, nextToken, extracted);
      continue;
    }
    const prev = script.previousElementSibling;
    if (prev && (prev.classList.contains("MathJax") || prev.classList.contains("MathJax_SVG"))) {
      const prevPreview = prev.previousElementSibling;
      if (prevPreview?.classList.contains("MathJax_Preview")) {
        prevPreview.remove();
      }
      prev.remove();
    }
    replaceMathElementWithPlaceholder(doc, script, rawTex, display, nextToken, extracted);
  }

  // 4. MathJax v3+ <mjx-container>
  for (const container of Array.from(root.querySelectorAll("mjx-container"))) {
    if (!container.isConnected || isInsideCodeElement(container)) {
      continue;
    }
    const rawTex = container.getAttribute("data-tex")
      ?? container.getAttribute("data-latex")
      ?? container.getAttribute("data-math")
      ?? extractTexFromMathMlContainer(container);
    if (rawTex) {
      replaceMathElementWithPlaceholder(doc, container, rawTex, isDisplayMathElement(container), nextToken, extracted);
    }
  }

  // 5. GitHub <math-renderer>
  for (const renderer of Array.from(root.querySelectorAll("math-renderer"))) {
    if (!renderer.isConnected || isInsideCodeElement(renderer)) {
      continue;
    }
    const rawTex = renderer.getAttribute("data-tex")
      ?? renderer.getAttribute("data-math")
      ?? extractTexFromMathMlContainer(renderer)
      ?? renderer.textContent;
    if (rawTex) {
      replaceMathElementWithPlaceholder(doc, renderer, rawTex, isDisplayMathElement(renderer), nextToken, extracted);
    }
  }

  // 6. Explicit data-* math attributes (Gemini, Zhihu, Notion, etc.)
  for (const el of Array.from(root.querySelectorAll("[data-tex], [data-latex], [data-math], [data-formula], [data-equation]"))) {
    if (!el.isConnected || isInsideCodeElement(el)) {
      continue;
    }
    const rawTex = el.getAttribute("data-tex")
      ?? el.getAttribute("data-latex")
      ?? el.getAttribute("data-math")
      ?? el.getAttribute("data-formula")
      ?? el.getAttribute("data-equation");
    if (rawTex?.trim()) {
      const hasEeimgBlock = el.getAttribute("eeimg") === "2" || el.getAttribute("data-eeimg") === "2";
      const hasTrailingZhihuBlock = (el.classList.contains("ztext-math") || el.hasAttribute("eeimg")) && /\\\\\s*$/.test(rawTex);
      replaceMathElementWithPlaceholder(
        doc,
        el,
        rawTex,
        isDisplayMathElement(el) || hasEeimgBlock || hasTrailingZhihuBlock,
        nextToken,
        extracted,
      );
    }
  }

  // 7. Standalone Wikipedia/Zhihu fallback math images
  for (const img of Array.from(root.querySelectorAll("img.mwe-math-fallback-image-inline, img.mwe-math-fallback-image-display, img.ztext-math"))) {
    if (!img.isConnected || isInsideCodeElement(img)) {
      continue;
    }
    const rawTex = img.getAttribute("alt");
    if (rawTex?.trim()) {
      replaceMathElementWithPlaceholder(doc, img, rawTex, isDisplayMathElement(img), nextToken, extracted);
    }
  }

  // 8. Any remaining standalone <math> (MathML)
  for (const mathEl of Array.from(root.querySelectorAll("math"))) {
    if (!mathEl.isConnected || isInsideCodeElement(mathEl)) {
      continue;
    }
    const rawTex = extractTexFromMathMlContainer(mathEl);
    if (rawTex) {
      replaceMathElementWithPlaceholder(doc, mathEl, rawTex, isDisplayMathElement(mathEl), nextToken, extracted);
    }
  }

  // 9. Standalone KaTeX .katex-html (when partial selection omitted .katex / .katex-mathml)
  for (const katexHtml of Array.from(root.querySelectorAll(".katex-html"))) {
    if (!katexHtml.isConnected || isInsideCodeElement(katexHtml)) {
      continue;
    }
    const rawTex = katexHtmlToLatex(katexHtml);
    if (rawTex) {
      const style = katexHtml.getAttribute("style") ?? "";
      const isDisplay = isDisplayMathElement(katexHtml)
        || /display\s*:\s*block/i.test(style)
        || /text-align\s*:\s*center/i.test(style);
      replaceMathElementWithPlaceholder(doc, katexHtml, rawTex, isDisplay, nextToken, extracted, {
        fromKatexFallback: true,
        hasOpLimits: Boolean(katexHtml.querySelector(".op-limits")),
      });
    }
  }

  // 10. Standalone KaTeX .base sibling groups (when selection omitted .katex-html)
  for (const baseEl of Array.from(root.querySelectorAll(".base"))) {
    if (!baseEl.isConnected || isInsideCodeElement(baseEl)) {
      continue;
    }
    if (!baseEl.querySelector(".mord, .mrel, .mbin, .mop, .msupsub, .vlist-t, .mfrac, .sqrt")) {
      continue;
    }

    const group: Element[] = [baseEl];
    let sibling = baseEl.nextSibling;
    while (sibling) {
      if (sibling.nodeType === 3 && !(sibling.textContent ?? "").trim()) {
        sibling = sibling.nextSibling;
        continue;
      }
      if (sibling.nodeType === 1) {
        const sibEl = sibling as Element;
        if (sibEl.classList.contains("base") && sibEl.querySelector(".mord, .mrel, .mbin, .mop, .msupsub, .vlist-t, .mfrac, .sqrt")) {
          group.push(sibEl);
          sibling = sibling.nextSibling;
          continue;
        }
        if (sibEl.classList.contains("strut") || sibEl.classList.contains("mspace") || sibEl.localName.toLowerCase() === "wbr") {
          group.push(sibEl);
          sibling = sibling.nextSibling;
          continue;
        }
      }
      break;
    }

    const rawTex = katexNodesToLatex(group);
    if (rawTex) {
      const hasOpLimits = group.some((el) => el.classList.contains("op-limits") || Boolean(el.querySelector(".op-limits")));
      replaceMathElementWithPlaceholder(doc, group[0], rawTex, isDisplayMathElement(group[0]), nextToken, extracted, {
        fromKatexFallback: true,
        hasOpLimits,
      });
      for (let i = 1; i < group.length; i += 1) {
        group[i].remove();
      }
    }
  }

  // 11. Bare KaTeX atom runs (when Chromium selection clipped inside .base)
  const strongParents = new Set<Element>();
  for (const strongEl of Array.from(root.querySelectorAll(".msupsub, .vlist-t, .mfrac, .sqrt"))) {
    if (!strongEl.isConnected || isInsideCodeElement(strongEl)) {
      continue;
    }
    let candidateParent = strongEl.parentElement;
    while (candidateParent && candidateParent !== root && isKatexAtomElement(candidateParent)) {
      candidateParent = candidateParent.parentElement;
    }
    if (candidateParent && !isInsideCodeElement(candidateParent)) {
      strongParents.add(candidateParent);
    }
  }

  for (const parent of strongParents) {
    if (!parent.isConnected) {
      continue;
    }
    const children = Array.from(parent.childNodes);
    let idx = 0;
    while (idx < children.length) {
      const node = children[idx];
      if (node.nodeType !== 1 || !isKatexAtomElement(node as Element)) {
        idx += 1;
        continue;
      }

      const runElements: Element[] = [];
      let endIdx = idx;
      while (endIdx < children.length) {
        const cur = children[endIdx];
        if (cur.nodeType === 3 && !(cur.textContent ?? "").trim()) {
          endIdx += 1;
          continue;
        }
        if (cur.nodeType === 1) {
          const curEl = cur as Element;
          if (isKatexAtomElement(curEl) || curEl.classList.contains("strut") || curEl.localName.toLowerCase() === "wbr") {
            runElements.push(curEl);
            endIdx += 1;
            continue;
          }
        }
        break;
      }

      if (runElements.some((el) => hasStrongKatexStructure(el))) {
        const rawTex = katexNodesToLatex(runElements);
        if (rawTex) {
          const hasOpLimits = runElements.some((el) => el.classList.contains("op-limits") || Boolean(el.querySelector(".op-limits")));
          replaceMathElementWithPlaceholder(doc, runElements[0], rawTex, false, nextToken, extracted, {
            fromKatexFallback: true,
            hasOpLimits,
          });
          for (let i = 1; i < runElements.length; i += 1) {
            runElements[i].remove();
          }
        }
      }
      idx = endIdx;
    }
  }

  // 12. Literal \(...\) and \[...\] delimiters inside DOM text nodes (so htmlToMarkdown never double-escapes them)
  extractTextDelimiterMathFromDom(doc, root, nextToken, extracted);

  return extracted;
}

function extractTextDelimiterMathFromDom(
  doc: Document,
  root: Element,
  nextToken: (prefix: string) => string,
  extracted: ExtractedMath[],
): void {
  const rawHtml = root.innerHTML;
  if (!rawHtml.includes("\\(") && !rawHtml.includes("\\[")) {
    return;
  }

  const textNodes: Text[] = [];
  const collectTextNodes = (node: Node): void => {
    if (node.nodeType === 3) {
      const parent = node.parentElement;
      if (parent && !isInsideCodeElement(parent)) {
        const val = node.textContent ?? "";
        if (val.includes("\\(") || val.includes("\\[")) {
          textNodes.push(node as Text);
        }
      }
      return;
    }
    if (node.nodeType === 1) {
      const el = node as Element;
      const tag = el.localName.toLowerCase();
      if (tag === "pre" || tag === "code" || tag === "kbd" || tag === "samp" || tag === "script" || tag === "style") {
        return;
      }
    }
    for (const child of Array.from(node.childNodes)) {
      collectTextNodes(child);
    }
  };
  collectTextNodes(root);

  for (const textNode of textNodes) {
    const text = textNode.textContent ?? "";
    const parts: Array<{ type: "text"; value: string } | { type: "math"; token: string; display: boolean }> = [];
    let cursor = 0;
    let index = 0;
    let changed = false;

    while (index < text.length) {
      if (text[index] === "\\" && !isEscapedByBackslash(text, index)) {
        if (text[index + 1] === "(") {
          const closeIndex = findClosingParenDelimiter(text, index);
          if (closeIndex !== -1) {
            const normalized = normalizeExtractedTex(text.slice(index + 2, closeIndex), false);
            if (normalized) {
              if (index > cursor) {
                parts.push({ type: "text", value: text.slice(cursor, index) });
              }
              const token = nextToken("WIKIPASTEMATH");
              extracted.push({ token, tex: normalized, display: false });
              parts.push({ type: "math", token, display: false });
              cursor = closeIndex + 2;
              index = closeIndex + 2;
              changed = true;
              continue;
            }
          }
        } else if (text[index + 1] === "[") {
          const closeIndex = findClosingBracketDelimiter(text, index);
          if (closeIndex !== -1) {
            const rawBody = text.slice(index + 2, closeIndex);
            if (isLikelyDisplayMathBracket(text, index, closeIndex, rawBody)) {
              const normalized = normalizeExtractedTex(rawBody, true);
              if (normalized) {
                if (index > cursor) {
                  parts.push({ type: "text", value: text.slice(cursor, index) });
                }
                const token = nextToken("WIKIPASTEMATH");
                extracted.push({ token, tex: normalized, display: true });
                parts.push({ type: "math", token, display: true });
                cursor = closeIndex + 2;
                index = closeIndex + 2;
                changed = true;
                continue;
              }
            }
          }
        }
      }
      index += 1;
    }

    if (!changed) {
      continue;
    }

    if (cursor < text.length) {
      parts.push({ type: "text", value: text.slice(cursor) });
    }

    const fragment = doc.createDocumentFragment();
    for (const part of parts) {
      if (part.type === "text") {
        fragment.appendChild(doc.createTextNode(part.value));
      } else if (part.display) {
        const block = doc.createElementNS("http://www.w3.org/1999/xhtml", "p");
        block.textContent = part.token;
        fragment.appendChild(block);
      } else {
        fragment.appendChild(doc.createTextNode(part.token));
      }
    }
    textNode.replaceWith(fragment);
  }
}

function normalizeFileLinkUri(rawValue: string, allowRawOsPath: boolean): string | null {
  const trimmed = rawValue.trim();
  if (!trimmed) {
    return null;
  }

  let uri = "";
  if (/^file:\/\//i.test(trimmed)) {
    uri = trimmed;
  } else if (/^vscode-file:\/\//i.test(trimmed)) {
    const withoutScheme = trimmed.replace(/^vscode-file:\/\/[^/]*/i, "");
    uri = `file://${withoutScheme.startsWith("/") ? withoutScheme : `/${withoutScheme}`}`;
  } else if (allowRawOsPath && /^[A-Za-z]:[/\\]/.test(trimmed)) {
    uri = `file:///${trimmed.replace(/\\/g, "/")}`;
  } else if (allowRawOsPath && /^\/[^/\s]/.test(trimmed)) {
    uri = `file://${trimmed}`;
  } else {
    return null;
  }

  return uri
    .replace(/ /g, "%20")
    .replace(/\t/g, "%09")
    .replace(/\(/g, "%28")
    .replace(/\)/g, "%29");
}

function extractCleanLinkLabel(element: Element, fallbackUri: string): string {
  const clone = element.cloneNode(true) as Element;
  for (const icon of Array.from(clone.querySelectorAll('svg, img, [aria-hidden="true"], .codicon, .icon'))) {
    icon.remove();
  }
  const text = (clone.textContent ?? "").replace(/\s+/g, " ").trim();
  if (text) {
    return text.replace(/([[\]])/g, "\\$1");
  }

  const lastSegment = fallbackUri.split("/").pop() ?? fallbackUri;
  try {
    return decodeURIComponent(lastSegment).replace(/([[\]])/g, "\\$1");
  } catch {
    return lastSegment.replace(/([[\]])/g, "\\$1");
  }
}

function resolveElementFileUri(el: Element): string | null {
  const tag = el.localName.toLowerCase();
  const isSemanticLink = tag === "a" || el.getAttribute("role") === "link";
  const href = el.getAttribute("href");
  if (href) {
    const normalized = normalizeFileLinkUri(href, false);
    if (normalized) {
      return normalized;
    }
  }

  const uriAttrs = ["data-href", "data-uri", "data-url", "data-file-path", "data-filepath", "data-path"];
  for (const attr of uriAttrs) {
    const val = el.getAttribute(attr);
    if (!val) {
      continue;
    }
    const allowOsPath = isSemanticLink || attr === "data-file-path" || attr === "data-filepath";
    const normalized = normalizeFileLinkUri(val, allowOsPath);
    if (normalized) {
      return normalized;
    }
  }

  return null;
}

function extractFileLinksFromDom(doc: Document, root: Element): ExtractedLink[] {
  const nextToken = createTokenGenerator(root.innerHTML);
  const extracted: ExtractedLink[] = [];
  const selector = [
    "a[href]",
    "[data-href]",
    "[data-uri]",
    "[data-url]",
    "[data-file-path]",
    "[data-filepath]",
    "[data-path]",
  ].join(", ");

  for (const el of Array.from(root.querySelectorAll(selector))) {
    if (!el.isConnected || isInsideCodeElement(el)) {
      continue;
    }
    const uri = resolveElementFileUri(el);
    if (!uri) {
      continue;
    }
    const label = extractCleanLinkLabel(el, uri);
    if (!label) {
      continue;
    }

    const token = nextToken("WIKIPASTELINK");
    extracted.push({ token, label, uri });
    el.replaceWith(doc.createTextNode(token));
  }

  return extracted;
}

function restoreFileLinkPlaceholders(markdown: string, extracted: ExtractedLink[]): string {
  let result = markdown;
  for (const item of extracted) {
    result = result.split(item.token).join(`[${item.label}](${item.uri})`);
  }
  return result;
}

function escapeHtmlAttr(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function escapeHtmlText(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function isCitationSuperscriptElement(sup: Element): boolean {
  if (sup.classList.contains("reference") || (sup.getAttribute("id") ?? "").startsWith("cite_ref-")) {
    return true;
  }
  const link = sup.querySelector("a[href]");
  if (!link) {
    return false;
  }
  const supText = (sup.textContent ?? "").replace(/\s+/g, " ").trim();
  const linkText = (link.textContent ?? "").replace(/\s+/g, " ").trim();
  return /^\[[^\]\r\n]{1,32}\]$/.test(supText) && supText === linkText;
}

function extractCitationSuperscriptsFromDom(doc: Document, root: Element): ExtractedCitation[] {
  const nextToken = createTokenGenerator(root.innerHTML);
  const extracted: ExtractedCitation[] = [];

  for (const sup of Array.from(root.querySelectorAll("sup"))) {
    if (!sup.isConnected || isInsideCodeElement(sup) || !isCitationSuperscriptElement(sup)) {
      continue;
    }

    const label = (sup.textContent ?? "").replace(/\s+/g, " ").trim();
    if (!label) {
      continue;
    }

    const href = (sup.querySelector("a[href]")?.getAttribute("href") ?? "").trim();
    const html = /^https?:\/\//i.test(href)
      ? `<sup><a href="${escapeHtmlAttr(href)}">${escapeHtmlText(label)}</a></sup>`
      : `<sup>${escapeHtmlText(label)}</sup>`;

    const token = nextToken("WIKIPASTECITE");
    extracted.push({ token, html });
    sup.replaceWith(doc.createTextNode(token));
  }

  return extracted;
}

function restoreCitationPlaceholders(markdown: string, extracted: ExtractedCitation[]): string {
  let result = markdown;
  for (const item of extracted) {
    result = result.split(item.token).join(item.html);
  }
  return result;
}

function mergeAdjacentKatexPlaceholders(markdown: string, extracted: ExtractedMath[]): ExtractedMath[] {
  const byToken = new Map(extracted.map((item) => [item.token, item]));
  const merged: ExtractedMath[] = [];
  const tokenPattern = /WIKIPASTEMATH\d+END/g;
  const matches = [...markdown.matchAll(tokenPattern)].filter((match) => byToken.has(match[0]));

  for (let i = 0; i < matches.length; i += 1) {
    const firstMatch = matches[i];
    const firstItem = byToken.get(firstMatch[0])!;
    if (!firstItem.fromKatexFallback || firstItem.display) {
      merged.push(firstItem);
      continue;
    }

    let combinedTex = firstItem.tex;
    let combinedHasOpLimits = Boolean(firstItem.hasOpLimits);
    let lastEnd = firstMatch.index + firstMatch[0].length;
    let groupEndIdx = i;

    while (groupEndIdx + 1 < matches.length) {
      const nextMatch = matches[groupEndIdx + 1];
      const gap = markdown.slice(lastEnd, nextMatch.index);
      const nextItem = byToken.get(nextMatch[0])!;
      if (!nextItem.fromKatexFallback || nextItem.display || !/^[ \t]*$/.test(gap)) {
        break;
      }
      combinedTex = `${combinedTex} ${nextItem.tex}`.replace(/\s{2,}/g, " ").trim();
      combinedHasOpLimits = combinedHasOpLimits || Boolean(nextItem.hasOpLimits);
      lastEnd = nextMatch.index + nextMatch[0].length;
      groupEndIdx += 1;
    }

    if (groupEndIdx > i) {
      const span = markdown.slice(firstMatch.index, lastEnd);
      const isSoleLineOrDoc = markdown.trim() === span;
      merged.push({
        token: span,
        tex: combinedTex,
        display: isSoleLineOrDoc && combinedHasOpLimits,
      });
      i = groupEndIdx;
    } else {
      const isSoleLineOrDoc = markdown.trim() === firstItem.token;
      merged.push({
        ...firstItem,
        display: firstItem.display || (isSoleLineOrDoc && Boolean(firstItem.hasOpLimits)),
      });
    }
  }

  for (const item of extracted) {
    if (!byToken.has(item.token)) {
      merged.push(item);
    }
  }
  return merged;
}

function restoreMathPlaceholders(markdown: string, extracted: ExtractedMath[]): string {
  const normalizedItems = mergeAdjacentKatexPlaceholders(markdown, extracted);
  let result = markdown;

  for (const item of normalizedItems) {
    if (!item.display) {
      result = result.split(item.token).join(`$${item.tex}$`);
      continue;
    }

    const lines = result.split("\n");
    result = lines.map((line) => {
      if (!line.includes(item.token)) {
        return line;
      }
      const trimmed = line.trim();
      if (trimmed === item.token) {
        return `$$\n${item.tex}\n$$`;
      }
      const isBlockquoteLine = /^\s*>/.test(line);
      const replacement = isBlockquoteLine && !item.tex.includes("\n")
        ? `$$${item.tex}$$`
        : `\n$$\n${item.tex}\n$$\n`;
      return line.split(item.token).join(replacement);
    }).join("\n");
  }

  return result;
}

export function convertWebHtmlWithLatex(
  html: string,
  doc: Document,
  htmlToMarkdown: (element: HTMLElement) => string,
  options: { convertLatex?: boolean } = {},
): { markdown: string; hasMath: boolean; hasLinks: boolean; hasCitations: boolean } {
  const Parser = doc.defaultView?.DOMParser ?? window.DOMParser;
  if (!Parser || !html) {
    return { markdown: "", hasMath: false, hasLinks: false, hasCitations: false };
  }

  const convertLatex = options.convertLatex ?? true;
  const parsed = new Parser().parseFromString(html, "text/html");
  const extractedMath = convertLatex ? extractMathNodesFromDom(parsed, parsed.body) : [];
  const extractedCitations = extractCitationSuperscriptsFromDom(parsed, parsed.body);
  const extractedLinks = extractFileLinksFromDom(parsed, parsed.body);
  if (extractedMath.length === 0 && extractedLinks.length === 0 && extractedCitations.length === 0) {
    if (convertLatex && (html.includes("\\(") || html.includes("\\["))) {
      const fallbackRaw = htmlToMarkdown(parsed.body);
      const fallbackConverted = convertLatexDelimiters(fallbackRaw);
      if (fallbackConverted !== fallbackRaw) {
        return {
          markdown: fallbackConverted,
          hasMath: true,
          hasLinks: false,
          hasCitations: false,
        };
      }
    }
    return { markdown: "", hasMath: false, hasLinks: false, hasCitations: false };
  }

  const rawMarkdown = htmlToMarkdown(parsed.body);
  const convertedDelimiters = convertLatex ? convertLatexDelimiters(rawMarkdown) : rawMarkdown;
  const restoredMath = restoreMathPlaceholders(convertedDelimiters, extractedMath);
  const restoredLinks = restoreFileLinkPlaceholders(restoredMath, extractedLinks);
  const restored = restoreCitationPlaceholders(restoredLinks, extractedCitations);
  return {
    markdown: restored,
    hasMath: extractedMath.length > 0,
    hasLinks: extractedLinks.length > 0,
    hasCitations: extractedCitations.length > 0,
  };
}
