import assert from "node:assert/strict";
import { test } from "node:test";
import { JSDOM } from "jsdom";
import {
  LatexDelimiterToggleController,
  findMathSpanAtOffset,
  findMathSpans,
  toggleLatexDelimiterAtCursor,
  toggleMathSpanInText,
} from "../src/latex-toggle/latex-delimiter-toggle.ts";

function createMockEditor(initialValue, cursorOffset = 0, posMap = new Map(), contentDOM = undefined) {
  let value = initialValue;
  let currentOffset = cursorOffset;

  const offsetToPos = (offset) => {
    const clamped = Math.max(0, Math.min(offset, value.length));
    const before = value.slice(0, clamped);
    const lines = before.split("\n");
    return {
      line: lines.length - 1,
      ch: lines[lines.length - 1].length,
    };
  };

  const posToOffset = (pos) => {
    const lines = value.split("\n");
    let offset = 0;
    for (let i = 0; i < pos.line && i < lines.length; i += 1) {
      offset += lines[i].length + 1;
    }
    return offset + pos.ch;
  };

  return {
    getValue: () => value,
    getCursor: () => offsetToPos(currentOffset),
    getCursorOffset: () => currentOffset,
    setCursor: (pos) => {
      currentOffset = posToOffset(pos);
    },
    posToOffset,
    offsetToPos,
    replaceRange: (replacement, from, to) => {
      const start = posToOffset(from);
      const end = posToOffset(to);
      value = `${value.slice(0, start)}${replacement}${value.slice(end)}`;
    },
    cm: {
      posAtDOM: (node) => posMap.get(node) ?? 0,
      contentDOM,
    },
  };
}

test("findMathSpans finds inline and display math while ignoring code and currency", () => {
  const input = [
    "Price $5-$10 and inline $S = \\frac{1}{2}ab\\sin C$.",
    "Skip `$not_math$` and fenced:",
    "```md",
    "$$ignored$$",
    "```",
    "$$",
    "e_k = \\sum r_i",
    "$$",
  ].join("\n");

  const spans = findMathSpans(input);
  assert.equal(spans.length, 2);
  assert.equal(spans[0].kind, "inline");
  assert.equal(spans[0].body, "S = \\frac{1}{2}ab\\sin C");
  assert.equal(spans[1].kind, "display");
  assert.equal(spans[1].body.trim(), "e_k = \\sum r_i");
});

test("toggleMathSpanInText converts standalone, mid-sentence, and blockquoted formulas", () => {
  // Standalone inline -> display
  const standalone = "$S = \\frac{1}{2}ab\\sin C$";
  const standaloneSpan = findMathSpanAtOffset(standalone, 2);
  assert.ok(standaloneSpan);
  const toDisplay = toggleMathSpanInText(standalone, standaloneSpan);
  assert.equal(toDisplay?.replacement, "$$\nS = \\frac{1}{2}ab\\sin C\n$$");

  // Mid-sentence inline -> breaks onto its own display block
  const midSentence = "The formula $x^2 + y^2 = z^2$ holds here.";
  const midSpan = findMathSpanAtOffset(midSentence, 15);
  assert.ok(midSpan);
  const midToDisplay = toggleMathSpanInText(midSentence, midSpan);
  assert.equal(
    midToDisplay?.replacement,
    "The formula\n$$\nx^2 + y^2 = z^2\n$$\nholds here.",
  );

  // Blockquoted display -> single-line inline with blockquote preserved
  const quotedDisplay = "> $$\n> a + b\n> = c\n> $$";
  const quotedSpan = findMathSpanAtOffset(quotedDisplay, 8);
  assert.ok(quotedSpan);
  const toInline = toggleMathSpanInText(quotedDisplay, quotedSpan);
  assert.equal(
    `${quotedDisplay.slice(0, toInline.from)}${toInline.replacement}${quotedDisplay.slice(toInline.to)}`,
    "> $a + b = c$",
  );
});

test("toggleLatexDelimiterAtCursor round-trips between inline and display math", () => {
  const editor = createMockEditor("$a^2 + b^2 = c^2$", 3);
  assert.equal(toggleLatexDelimiterAtCursor(editor), true);
  assert.equal(editor.getValue(), "$$\na^2 + b^2 = c^2\n$$");

  assert.equal(toggleLatexDelimiterAtCursor(editor), true);
  assert.equal(editor.getValue(), "$a^2 + b^2 = c^2$");
});

test("LatexDelimiterToggleController injects block $ button and shows inline $$ hover pill", () => {
  const dom = new JSDOM(`
    <!doctype html>
    <html>
      <body>
        <div class="cm-content">
          <div class="cm-line">
            <span class="math math-inline"><mjx-container class="MathJax">x^2</mjx-container></span>
            <span class="cm-math">r_{i_k}</span>
          </div>
          <div class="cm-embed-block math-block">
            <mjx-container class="MathJax" display="true">e_k</mjx-container>
            <div class="edit-block-button"></div>
          </div>
        </div>
      </body>
    </html>
  `);

  const doc = dom.window.document;
  const originalWindow = globalThis.window;
  globalThis.window = dom.window;

  try {
    const cmContent = doc.querySelector(".cm-content");
    let blurCount = 0;
    cmContent.blur = () => {
      blurCount += 1;
    };
    const inlineMath = doc.querySelector(".cm-line mjx-container");
    const rawMathToken = doc.querySelector(".cm-line .cm-math");
    const blockMath = doc.querySelector(".cm-embed-block.math-block");
    const initialDoc = "$x^2$\n$$\ne_k = \\sum r_i\n$$";
    const posMap = new Map([
      [inlineMath, 0],
      [blockMath, 6],
    ]);
    const editor = createMockEditor(initialDoc, 0, posMap, cmContent);

    let enabled = true;
    const controller = new LatexDelimiterToggleController({
      isEnabled: () => enabled,
      resolveEditorForTarget: () => editor,
      createButton: (parent, opts) => {
        const btn = doc.createElement("button");
        btn.className = opts.cls;
        btn.textContent = opts.text;
        btn.title = opts.title;
        btn.type = "button";
        parent.appendChild(btn);
        return btn;
      },
    });

    controller.attachToDocument(doc, (el, type, cb, opts) => el.addEventListener(type, cb, opts));

    // Hover raw .cm-math source token (being edited) -> must NOT show floating $$ pill
    rawMathToken.dispatchEvent(new dom.window.MouseEvent("mouseover", { bubbles: true }));
    assert.equal(doc.body.querySelector(".wiki-paste-math-toggle-inline"), null);

    // Hover display math block -> inserts $ button before .edit-block-button
    blockMath.dispatchEvent(new dom.window.MouseEvent("mouseover", { bubbles: true }));
    const blockBtn = blockMath.querySelector(".wiki-paste-math-toggle-block");
    assert.ok(blockBtn);
    assert.equal(blockBtn.nextElementSibling?.classList.contains("edit-block-button"), true);

    // Click block $ button -> converts $$...$$ to $...$ and blurs editor so Live Preview renders immediately
    blockBtn.dispatchEvent(new dom.window.MouseEvent("click", { bubbles: true }));
    assert.equal(editor.getValue(), "$x^2$\n$e_k = \\sum r_i$");
    assert.equal(blurCount, 1);

    // Hover inline math -> shows floating $$ pill outside .cm-content
    inlineMath.dispatchEvent(new dom.window.MouseEvent("mouseover", { bubbles: true }));
    const inlinePill = doc.body.querySelector(".wiki-paste-math-toggle-inline");
    assert.ok(inlinePill);
    assert.equal(inlinePill.hidden, false);

    // Click inline $$ pill -> converts $x^2$ to $$\nx^2\n$$, blurs editor, and hides pill
    inlinePill.dispatchEvent(new dom.window.MouseEvent("click", { bubbles: true }));
    assert.equal(editor.getValue(), "$$\nx^2\n$$\n$e_k = \\sum r_i$");
    assert.equal(inlinePill.hidden, true);
    assert.equal(blurCount, 2);

    // Disabling hides buttons
    enabled = false;
    controller.hideAll(doc);
    assert.equal(doc.querySelectorAll(".wiki-paste-math-toggle-block").length, 0);
  } finally {
    globalThis.window = originalWindow;
    dom.window.close();
  }
});

test("LatexDelimiterToggleController resolves MathJax v3 inline formulas via .cm-line index when posAtDOM misses widget", () => {
  const dom = new JSDOM(`
    <!doctype html>
    <html>
      <body>
        <div class="cm-content">
          <div class="cm-line" id="line-1">
            <span class="math math-inline"><mjx-container class="MathJax" id="mjx-1"></mjx-container></span>
            <span> and </span>
            <span class="math math-inline"><mjx-container class="MathJax" id="mjx-2"></mjx-container></span>
          </div>
        </div>
      </body>
    </html>
  `);

  const doc = dom.window.document;
  const originalWindow = globalThis.window;
  globalThis.window = dom.window;

  try {
    const line1 = doc.querySelector("#line-1");
    const mjx2 = doc.querySelector("#mjx-2");
    const initialDoc = "First line\n$a + b$ and $C_n^k = \\frac{n!}{k!(n-k)!}$";
    const line1Start = initialDoc.indexOf("$a + b$");
    // Simulate CM6 posAtDOM throwing/missing on inner widget nodes while succeeding on .cm-line
    const posMap = new Map([
      [line1, line1Start],
      [mjx2, Number.NaN],
    ]);
    const editor = createMockEditor(initialDoc, 0, posMap, doc.querySelector(".cm-content"));

    const controller = new LatexDelimiterToggleController({
      isEnabled: () => true,
      resolveEditorForTarget: () => editor,
      createButton: (parent, opts) => {
        const btn = doc.createElement("button");
        btn.className = opts.cls;
        btn.textContent = opts.text;
        btn.title = opts.title;
        btn.type = "button";
        parent.appendChild(btn);
        return btn;
      },
    });
    controller.attachToDocument(doc, (el, type, cb, opts) => el.addEventListener(type, cb, opts));

    mjx2.dispatchEvent(new dom.window.MouseEvent("mouseover", { bubbles: true }));
    const pill = doc.body.querySelector(".wiki-paste-math-toggle-inline");
    assert.ok(pill);
    assert.equal(pill.hidden, false);

    pill.dispatchEvent(new dom.window.MouseEvent("click", { bubbles: true }));
    assert.equal(
      editor.getValue(),
      "First line\n$a + b$ and\n$$\nC_n^k = \\frac{n!}{k!(n-k)!}\n$$",
    );
  } finally {
    globalThis.window = originalWindow;
    dom.window.close();
  }
});
