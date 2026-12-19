import assert from "node:assert/strict";
import { test } from "node:test";
import { JSDOM } from "jsdom";
import {
  convertLatexDelimiters,
  convertWebHtmlWithLatex,
  protectLatexSpans,
} from "../src/latex-paste/latex-paste.ts";
import { escapeMarkdownSyntax, escapeObsidianSyntax } from "../src/escape-markdown-syntax/md-syntax-escaping.ts";
import {
  clearRecentInternalMarkdownCopy,
  handleEditorCopy,
  handleEditorPaste,
} from "../src/escape-markdown-syntax/md-editor-paste-handler.ts";

function createEvent(target, values = {}) {
  let defaultPrevented = false;
  let propagationStopped = false;
  return {
    target,
    clipboardData: { getData: (type) => values[type] ?? "" },
    preventDefault() {
      defaultPrevented = true;
    },
    stopPropagation() {
      propagationStopped = true;
    },
    get defaultPrevented() {
      return defaultPrevented;
    },
    get propagationStopped() {
      return propagationStopped;
    },
  };
}

test("converts AI chat \\(...\\) and \\[...\\] delimiters while skipping code and bracket false positives", () => {
  const input = [
    "Inline \\( E = mc^2 \\) and multiline:",
    "\\[",
    "  \\int_0^\\infty e^{-x^2}\\,dx = \\frac{\\sqrt{\\pi}}{2}",
    "\\]",
    "Keep code `\\(a + b\\)` and fenced:",
    "```tex",
    "\\[ x^2 \\]",
    "```",
    "Keep regex [\\[41\\]](https://example.com) and escaped \\\\(not math\\\\).",
  ].join("\n");

  const expected = [
    "Inline $E = mc^2$ and multiline:",
    "$$",
    "\\int_0^\\infty e^{-x^2}\\,dx = \\frac{\\sqrt{\\pi}}{2}",
    "$$",
    "Keep code `\\(a + b\\)` and fenced:",
    "```tex",
    "\\[ x^2 \\]",
    "```",
    "Keep regex [\\[41\\]](https://example.com) and escaped \\\\(not math\\\\).",
  ].join("\n");

  assert.equal(convertLatexDelimiters(input), expected);
});

test("preserves LaTeX formulas when escaping Markdown and Obsidian syntax with preserveLatex", () => {
  const input = "Formula $x_1^2 + y_2^2 = |z|$ and [^ref] #tag ~~strike~~.";
  assert.equal(
    escapeMarkdownSyntax(input, { preserveLatex: true }),
    String.raw`Formula $x_1^2 + y_2^2 = |z|$ and \[^ref] \#tag \~~strike\~~.`,
  );
  assert.equal(
    escapeObsidianSyntax("Block:\n$$\na_1 &= b_2 \\\\\nc &= d\n$$\nRef [^1].", { preserveLatex: true }),
    "Block:\n$$\na_1 &= b_2 \\\\\nc &= d\n$$\nRef \\[^1].",
  );
});

test("does not treat currency spans like $5-$10 as LaTeX", () => {
  const protectedCurrency = protectLatexSpans("Price $5-$10 or $5 and $10.");
  assert.equal(protectedCurrency.text, "Price $5-$10 or $5 and $10.");
});

test("extracts KaTeX, Wikipedia, MathJax v2/v3, and Zhihu web math HTML", () => {
  const dom = new JSDOM("<!doctype html><html><body></body></html>");
  const doc = dom.window.document;
  const mockHtmlToMarkdown = (el) => (el.textContent ?? "").replace(/\s+/g, " ").trim();

  // KaTeX inline + display
  const katexHtml = `
    <p>Energy <span class="katex"><span class="katex-mathml"><math><semantics><mrow></mrow><annotation encoding="application/x-tex">E = mc^2</annotation></semantics></math></span><span class="katex-html">Emc2</span></span>.</p>
    <span class="katex-display"><span class="katex"><span class="katex-mathml"><math><semantics><mrow></mrow><annotation encoding="application/x-tex">\\frac{a}{b}</annotation></semantics></math></span><span class="katex-html">a/b</span></span></span>
  `;
  const katexResult = convertWebHtmlWithLatex(katexHtml, doc, (el) =>
    Array.from(el.children).map((child) => child.textContent?.trim()).filter(Boolean).join("\n\n"),
  );
  assert.equal(katexResult.hasMath, true);
  assert.equal(katexResult.markdown, "Energy $E = mc^2$.\n\n$$\n\\frac{a}{b}\n$$");

  // Wikipedia <dl><dd><span class="mwe-math-element"> with {\displaystyle ...}
  const wikiHtml = `<dl><dd><span class="mwe-math-element"><math alttext="{\\displaystyle \\sum_{i=1}^n i}"><semantics><mrow></mrow><annotation encoding="application/x-tex">{\\displaystyle \\sum_{i=1}^n i}</annotation></semantics></math><img class="mwe-math-fallback-image-inline" alt="{\\displaystyle \\sum_{i=1}^n i}"></span></dd></dl>`;
  const wikiResult = convertWebHtmlWithLatex(wikiHtml, doc, mockHtmlToMarkdown);
  assert.equal(wikiResult.hasMath, true);
  assert.equal(wikiResult.markdown, "$$\n\\sum_{i=1}^n i\n$$");

  // MathJax v3 pure MathML without annotation
  const mjx3Html = `<p>Root: <mjx-container class="MathJax"><mjx-assistive-mml><math><msqrt><mfrac><mi>x</mi><mi>y</mi></mfrac></msqrt><mo>+</mo><msup><mi>z</mi><mn>2</mn></msup></math></mjx-assistive-mml></mjx-container></p>`;
  const mjx3Result = convertWebHtmlWithLatex(mjx3Html, doc, mockHtmlToMarkdown);
  assert.equal(mjx3Result.hasMath, true);
  assert.equal(mjx3Result.markdown, "Root: $\\sqrt{\\frac{x}{y}} + z^2$");

  // MathJax v2 script + Zhihu data-tex
  const mjx2AndZhihu = `<span class="MathJax_Preview"></span><span class="MathJax">x</span><script type="math/tex">\\alpha + \\beta</script> and <img class="ztext-math" eeimg="2" data-tex="a^2 + b^2 = c^2 \\\\">`;
  const mjx2Result = convertWebHtmlWithLatex(mjx2AndZhihu, doc, mockHtmlToMarkdown);
  assert.equal(mjx2Result.hasMath, true);
  assert.equal(mjx2Result.markdown, "$\\alpha + \\beta$ and \n$$\na^2 + b^2 = c^2\n$$\n");

  // Ignore inside <pre><code>
  const codeHtml = `<pre><code><span data-tex="x^2">x^2</span></code></pre>`;
  const codeResult = convertWebHtmlWithLatex(codeHtml, doc, mockHtmlToMarkdown);
  assert.equal(codeResult.hasMath, false);

  dom.window.close();
});

test("handleEditorPaste converts external LaTeX even when escapeMarkdownSyntax is false and skips internal copies", () => {
  const dom = new JSDOM("<div class='view'><div class='cm-content'></div></div>");
  const containerEl = dom.window.document.querySelector(".view");
  const editorContent = containerEl.querySelector(".cm-content");
  const replacements = [];
  const editor = {
    getSelection: () => "\\(a_1\\)",
    replaceSelection: (text) => replacements.push(text),
    getValue: () => "",
  };
  const view = { containerEl, editor };

  // Internal copy is preserved
  assert.equal(handleEditorCopy(createEvent(editorContent), view), true);
  const internalPaste = createEvent(editorContent, { "text/plain": "\\(a_1\\)" });
  assert.equal(
    handleEditorPaste(internalPaste, view, { escapeMarkdownSyntax: false, convertLatexOnPaste: true }),
    false,
  );
  assert.deepEqual(replacements, []);

  // External plain-text AI chat paste
  const externalPlain = createEvent(editorContent, { "text/plain": "Compute \\( x_1^2 \\) here." });
  assert.equal(
    handleEditorPaste(externalPlain, view, { escapeMarkdownSyntax: false, convertLatexOnPaste: true }),
    true,
  );
  assert.deepEqual(replacements, ["Compute $x_1^2$ here."]);

  // External HTML KaTeX paste with escaping enabled
  const externalHtml = createEvent(editorContent, {
    "text/plain": "x^2",
    "text/html": '<p>See [^1] and <span class="katex"><annotation encoding="application/x-tex">x_1^2</annotation></span></p>',
  });
  assert.equal(
    handleEditorPaste(externalHtml, view, {
      escapeMarkdownSyntax: true,
      convertLatexOnPaste: true,
      htmlToMarkdown: (el) => el.textContent ?? "",
    }),
    true,
  );
  assert.equal(replacements[1], String.raw`See \[^1] and $x_1^2$`);

  clearRecentInternalMarkdownCopy(dom.window.document);
  dom.window.close();
});

test("reconstructs KaTeX .katex-html fragments when .katex-mathml is missing from partial selections", () => {
  const dom = new JSDOM("<!doctype html><html><body></body></html>");
  const doc = dom.window.document;
  const mockHtmlToMarkdown = (el) => (el.textContent ?? "").replace(/\s+/g, " ").trim();

  // Partial display selection inside .katex-html (no .katex-mathml)
  const partialKatexDisplay = `
    <span class="katex-display">
      <span class="katex">
        <span class="katex-html">
          <span class="base">
            <span class="strut" style="height:0.8641em;"></span>
            <span class="mord"><span>2</span><span class="msupsub"><span class="vlist-t"><span class="vlist-r"><span class="vlist" style="height:0.8641em;"><span style="top:-3.113em;margin-right:0.05em;"><span class="pstrut" style="height:2.7em;"></span><span class="mord mtight">1</span></span></span></span></span></span></span>
            <span class="mrel">=</span>
            <span class="mord"><span>2</span><span class="msupsub"><span class="vlist-t vlist-t2"><span class="vlist-r"><span class="vlist" style="height:0.3011em;"><span style="top:-2.55em;"><span class="pstrut" style="height:2.7em;"></span><span class="mord mtight">7</span></span></span><span class="vlist-s">\u200b</span></span><span class="vlist-r"><span class="vlist"><span></span></span></span></span></span></span>
            <span class="mpunct">,</span>
            <span class="mspace" style="margin-right:1em;"></span>
            <span class="mord"><span>8</span><span class="msupsub"><span class="vlist-t vlist-t2"><span class="vlist-r"><span class="vlist" style="height:0.3011em;"><span style="top:-2.55em;"><span class="pstrut" style="height:2.7em;"></span><span class="mord mtight"><span>1</span><span>0</span></span></span></span><span class="vlist-s">\u200b</span></span><span class="vlist-r"><span class="vlist"><span></span></span></span></span></span></span>
          </span>
        </span>
      </span>
    </span>
  `;
  const displayResult = convertWebHtmlWithLatex(partialKatexDisplay, doc, mockHtmlToMarkdown);
  assert.equal(displayResult.hasMath, true);
  assert.equal(displayResult.markdown, "$$\n2^1 = 2_7, \\quad 8_{10}\n$$");

  // Standalone .base + bare atom run without .katex wrapper, including combined sub/sup, mfrac, sqrt
  const bareAtoms = `
    <span class="mord">x</span><span class="msupsub"><span class="vlist-t vlist-t2"><span class="vlist-r"><span class="vlist"><span style="top:-2.45em;"><span class="pstrut" style="height:2.7em;"></span><span class="mord mtight">i</span></span><span style="top:-3.063em;"><span class="pstrut" style="height:2.7em;"></span><span class="mord mtight">2</span></span></span></span></span></span>
    <span class="mrel">=</span>
    <span class="mord"><span class="mfrac"><span class="vlist-t vlist-t2"><span class="vlist-r"><span class="vlist"><span style="top:-2.314em;"><span class="pstrut" style="height:3em;"></span><span class="mord">b</span></span><span style="top:-3.23em;"><span class="pstrut" style="height:3em;"></span><span class="frac-line"></span></span><span style="top:-3.677em;"><span class="pstrut" style="height:3em;"></span><span class="mord sqrt"><span class="vlist-t vlist-t2"><span class="vlist-r"><span class="vlist"><span><span class="pstrut" style="height:3em;"></span><span class="mord">a</span></span></span></span></span></span></span></span></span></span></span>
  `;
  const bareResult = convertWebHtmlWithLatex(bareAtoms, doc, mockHtmlToMarkdown);
  assert.equal(bareResult.hasMath, true);
  assert.equal(bareResult.markdown, "$x_i^2 = \\frac{\\sqrt{a}}{b}$");

  // Fragmented KaTeX spans across separate wrappers with .mspace operator padding & .op-limits
  const fragmentedDisplay = `
    <span><span class="mord"><span>e</span><span class="msupsub"><span class="vlist-t vlist-t2"><span class="vlist-r"><span class="vlist"><span style="top:-2.55em;"><span class="pstrut" style="height:2.7em;"></span><span class="mord mtight">k</span></span></span></span></span></span></span><span class="mspace" style="margin-right:0.2778em;"></span><span class="mrel">=</span><span class="mspace" style="margin-right:0.2778em;"></span></span><span><span class="mop op-limits"><span class="vlist-t vlist-t2"><span class="vlist-r"><span class="vlist"><span style="top:-2.0em;"><span class="pstrut" style="height:3em;"></span><span class="mord mtight">i</span></span><span style="top:-3.0em;"><span class="pstrut" style="height:3em;"></span><span class="mop">∑</span></span></span></span></span></span><span class="mspace" style="margin-right:0.1667em;"></span><span class="mord"><span>r</span><span class="msupsub"><span class="vlist-t vlist-t2"><span class="vlist-r"><span class="vlist"><span style="top:-2.55em;"><span class="pstrut" style="height:2.7em;"></span><span class="mord mtight">i</span></span></span></span></span></span></span><span class="mspace" style="margin-right:0.2778em;"></span><span class="mrel">=</span><span class="mspace" style="margin-right:0.2778em;"></span></span><span><span class="mopen">(</span><span class="mord">-</span><span class="mord">1</span><span class="mclose">)</span><span class="msupsub"><span class="vlist-t"><span class="vlist-r"><span class="vlist"><span style="top:-3.063em;"><span class="pstrut" style="height:2.7em;"></span><span class="mord mtight">k</span></span></span></span></span></span></span>
  `;
  const mergedResult = convertWebHtmlWithLatex(fragmentedDisplay, doc, mockHtmlToMarkdown);
  assert.equal(mergedResult.hasMath, true);
  assert.equal(mergedResult.markdown, "$$\ne_k = \\sum_i r_i = (-1)^k\n$$");

  dom.window.close();
});

test("preserves file:// and Antigravity file links before htmlToMarkdown strips them", () => {
  const dom = new JSDOM("<div class='view'><div class='cm-content'></div></div>");
  const containerEl = dom.window.document.querySelector(".view");
  const editorContent = containerEl.querySelector(".cm-content");
  const replacements = [];
  let blurCount = 0;
  editorContent.blur = () => {
    blurCount += 1;
  };
  const editor = {
    getSelection: () => "",
    replaceSelection: (text) => replacements.push(text),
    getValue: () => "",
    cm: { contentDOM: editorContent },
  };
  const view = { containerEl, editor };
  // Simulate Obsidian htmlToMarkdown stripping file:// hrefs and rendering link text only
  const strippingHtmlToMarkdown = (el) => (el.textContent ?? "").replace(/\s+/g, " ").trim();

  const htmlWithMathAndLink = `
    <p>Saved in <a href="file:///C:/Users/PC/My Notes/preferences.md"><svg></svg><span>preferences.md</span></a> for <span class="katex"><annotation encoding="application/x-tex">n</annotation></span>.</p>
  `;
  const res = convertWebHtmlWithLatex(htmlWithMathAndLink, dom.window.document, strippingHtmlToMarkdown);
  assert.equal(res.hasMath, true);
  assert.equal(res.hasLinks, true);
  assert.equal(res.markdown, "Saved in [preferences.md](file:///C:/Users/PC/My%20Notes/preferences.md) for $n$.");

  // Link-only HTML without math should still preserve the link via handleEditorPaste
  const linkOnlyEvent = createEvent(editorContent, {
    "text/plain": "Open preferences.md.",
    "text/html": '<p>Open <span role="link" data-path="C:\\Users\\PC\\preferences.md"><svg>M</svg>preferences.md</span>.</p>',
  });
  assert.equal(
    handleEditorPaste(linkOnlyEvent, view, {
      escapeMarkdownSyntax: true,
      convertLatexOnPaste: true,
      htmlToMarkdown: strippingHtmlToMarkdown,
    }),
    true,
  );
  assert.equal(replacements[0], "Open [preferences.md](file:///C:/Users/PC/preferences.md).");

  dom.window.close();
});

test("preserves Wikipedia citation superscripts as HTML <sup><a href>...</a></sup> while ignoring math <sup>", () => {
  const dom = new JSDOM("<div class='view'><div class='cm-content'></div></div>");
  const containerEl = dom.window.document.querySelector(".view");
  const editorContent = containerEl.querySelector(".cm-content");
  const replacements = [];
  let blurCount = 0;
  editorContent.blur = () => {
    blurCount += 1;
  };
  const editor = {
    getSelection: () => "",
    replaceSelection: (text) => replacements.push(text),
    getValue: () => "",
    cm: { contentDOM: editorContent },
  };
  const view = { containerEl, editor };
  const mockHtmlToMarkdown = (el) => (el.textContent ?? "").replace(/\s+/g, " ").trim();

  const wikiPasteEvent = createEvent(editorContent, {
    "text/plain": "宇宙學常數。[15]宇宙膨脹",
    "text/html": '<p>宇宙學常數。<sup id="cite_ref-15" class="reference"><a href="https://zh.wikipedia.org/w/index.php?title=Foo#cite_note-15"><span class="cite-bracket">[</span>15<span class="cite-bracket">]</span></a></sup>宇宙膨脹</p>',
  });

  assert.equal(
    handleEditorPaste(wikiPasteEvent, view, {
      escapeMarkdownSyntax: false,
      convertLatexOnPaste: true,
      afterPasteCursorMode: "blur",
      htmlToMarkdown: mockHtmlToMarkdown,
    }),
    true,
  );
  assert.equal(
    replacements[0],
    '宇宙學常數。<sup><a href="https://zh.wikipedia.org/w/index.php?title=Foo#cite_note-15">[15]</a></sup>宇宙膨脹',
  );
  assert.equal(blurCount, 1);

  // Relative #cite_note fallback omits dead relative anchor; regular 10<sup>6</sup> is untouched
  const relativeCite = convertWebHtmlWithLatex(
    '<p>Ref<sup class="reference"><a href="#cite_note-2">[2]</a></sup></p>',
    dom.window.document,
    mockHtmlToMarkdown,
  );
  assert.equal(relativeCite.hasCitations, true);
  assert.equal(relativeCite.markdown, "Ref<sup>[2]</sup>");

  const mathSup = convertWebHtmlWithLatex("<p>10<sup>6</sup></p>", dom.window.document, mockHtmlToMarkdown);
  assert.equal(mathSup.hasCitations, false);

  dom.window.close();
});

test("extracts literal \\(...\\) and \\[...\\] from clipboard HTML synchronously even when htmlToMarkdown escapes backslashes", () => {
  const dom = new JSDOM("<!doctype html><html><body></body></html>");
  const doc = dom.window.document;
  // Simulate htmlToMarkdown aggressively escaping backslashes and underscores
  const escapingHtmlToMarkdown = (el) =>
    (el.textContent ?? "")
      .replace(/\\/g, "\\\\")
      .replace(/_/g, "\\_")
      .replace(/\s+/g, " ")
      .trim();

  const html = `
    <ol>
      <li><strong>定义式：</strong> \\(Av=\\lambda v\\quad (v\\ne 0)\\)</li>
      <li><strong>特征方程（求特征值 \\(\\lambda \\)）：</strong> \\(\\det (A-\\lambda I)=0\\)</li>
      <li><strong>验算：</strong> \\(\\sum \\lambda _{i}=\\text{tr}(A)\\)</li>
    </ol>
    <p><code>\\(keep_in_code\\)</code></p>
  `;
  const result = convertWebHtmlWithLatex(html, doc, escapingHtmlToMarkdown);
  assert.equal(result.hasMath, true);
  assert.equal(result.markdown.includes("$Av=\\lambda v\\quad (v\\ne 0)$"), true);
  assert.equal(result.markdown.includes("$\\lambda$"), true);
  assert.equal(result.markdown.includes("$\\det (A-\\lambda I)=0$"), true);
  assert.equal(result.markdown.includes("$\\sum \\lambda _{i}=\\text{tr}(A)$"), true);
  assert.equal(result.markdown.includes("$keep_in_code$"), false);

  dom.window.close();
});

test("supports all afterPasteCursorMode options (next-line, trailing-space, blur, none)", () => {
  const createEditorFixture = (initialText = "", initialCursor = { line: 0, ch: 0 }) => {
    const dom = new JSDOM("<div class='view'><div class='cm-content'></div></div>");
    const containerEl = dom.window.document.querySelector(".view");
    const editorContent = containerEl.querySelector(".cm-content");
    let docText = initialText;
    let cursor = { ...initialCursor };
    let blurCount = 0;
    editorContent.blur = () => {
      blurCount += 1;
    };
    const editor = {
      getSelection: () => "",
      replaceSelection: (text) => {
        const lines = docText.split("\n");
        const beforeLines = lines.slice(0, cursor.line);
        const afterLines = lines.slice(cursor.line + 1);
        const currentLine = lines[cursor.line] ?? "";
        const head = [...beforeLines, `${currentLine.slice(0, cursor.ch)}${text}`].join("\n");
        const tail = `${currentLine.slice(cursor.ch)}${afterLines.length > 0 ? `\n${afterLines.join("\n")}` : ""}`;
        docText = `${head}${tail}`;
        const headLines = head.split("\n");
        cursor = { line: headLines.length - 1, ch: headLines[headLines.length - 1].length };
      },
      getValue: () => docText,
      getCursor: () => cursor,
      lineCount: () => docText.split("\n").length,
      getLine: (line) => docText.split("\n")[line] ?? "",
      replaceRange: (text, from) => {
        const lines = docText.split("\n");
        const line = lines[from.line] ?? "";
        lines[from.line] = `${line.slice(0, from.ch)}${text}${line.slice(from.ch)}`;
        docText = lines.join("\n");
      },
      setCursor: (pos) => {
        cursor = { ...pos };
      },
      cm: { contentDOM: editorContent },
    };
    const view = { containerEl, editor };
    return {
      dom,
      editorContent,
      view,
      getState: () => ({ docText, cursor, blurCount }),
    };
  };

  // next-line at end of doc
  const nextLineEnd = createEditorFixture();
  assert.equal(
    handleEditorPaste(createEvent(nextLineEnd.editorContent, { "text/plain": "Sum: \\(a + b\\)" }), nextLineEnd.view, {
      escapeMarkdownSyntax: false,
      convertLatexOnPaste: true,
      afterPasteCursorMode: "next-line",
    }),
    true,
  );
  assert.deepEqual(nextLineEnd.getState(), { docText: "Sum: $a + b$\n", cursor: { line: 1, ch: 0 }, blurCount: 0 });
  nextLineEnd.dom.window.close();

  // next-line with existing next line
  const nextLineMid = createEditorFixture("Header\nExisting", { line: 0, ch: 6 });
  assert.equal(
    handleEditorPaste(createEvent(nextLineMid.editorContent, { "text/plain": " \\(x^2\\)" }), nextLineMid.view, {
      escapeMarkdownSyntax: false,
      convertLatexOnPaste: true,
      afterPasteCursorMode: "next-line",
    }),
    true,
  );
  assert.deepEqual(nextLineMid.getState(), { docText: "Header $x^2$\nExisting", cursor: { line: 1, ch: 0 }, blurCount: 0 });
  nextLineMid.dom.window.close();

  // trailing-space
  const trailingSpace = createEditorFixture();
  assert.equal(
    handleEditorPaste(createEvent(trailingSpace.editorContent, { "text/plain": "Sum: \\(a + b\\)" }), trailingSpace.view, {
      escapeMarkdownSyntax: false,
      convertLatexOnPaste: true,
      afterPasteCursorMode: "trailing-space",
    }),
    true,
  );
  assert.deepEqual(trailingSpace.getState(), { docText: "Sum: $a + b$ ", cursor: { line: 0, ch: 13 }, blurCount: 0 });
  trailingSpace.dom.window.close();

  // blur
  const blurMode = createEditorFixture();
  assert.equal(
    handleEditorPaste(createEvent(blurMode.editorContent, { "text/plain": "Sum: \\(a + b\\)" }), blurMode.view, {
      escapeMarkdownSyntax: false,
      convertLatexOnPaste: true,
      afterPasteCursorMode: "blur",
    }),
    true,
  );
  assert.equal(blurMode.getState().docText, "Sum: $a + b$");
  assert.equal(blurMode.getState().blurCount, 1);
  blurMode.dom.window.close();

  // none
  const noneMode = createEditorFixture();
  assert.equal(
    handleEditorPaste(createEvent(noneMode.editorContent, { "text/plain": "Sum: \\(a + b\\)" }), noneMode.view, {
      escapeMarkdownSyntax: false,
      convertLatexOnPaste: true,
      afterPasteCursorMode: "none",
    }),
    true,
  );
  assert.deepEqual(noneMode.getState(), { docText: "Sum: $a + b$", cursor: { line: 0, ch: 12 }, blurCount: 0 });
  noneMode.dom.window.close();
});
