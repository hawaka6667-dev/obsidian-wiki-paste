import assert from "node:assert/strict";
import { test } from "node:test";
import { JSDOM } from "jsdom";
import {
  clearRecentInternalMarkdownCopy,
  handleEditorChange,
  handleEditorCopy,
  handleEditorCut,
  handleEditorPaste,
} from "../src/escape-markdown-syntax/md-editor-paste-handler.ts";
import {
  escapeMarkdownLinkLabelBrackets,
  escapeMarkdownSyntax,
  escapeObsidianSyntax,
} from "../src/escape-markdown-syntax/md-syntax-escaping.ts";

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

test("escapes Markdown/Obsidian syntax in plain-text and table-cell post-processing", () => {
  assert.equal(escapeMarkdownSyntax("[^abc]"), String.raw`\[^abc]`);
  assert.equal(escapeMarkdownSyntax("~~strike~~ and ==mark=="), String.raw`\~~strike\~~ and \==mark\==`);
  assert.equal(escapeMarkdownSyntax("text #tag/sub-tag"), String.raw`text \#tag/sub-tag`);
  assert.equal(escapeObsidianSyntax("[^ref29]: Footnote source."), String.raw`\[^ref29]: Footnote source.`);
  assert.equal(
    escapeObsidianSyntax("| [[^abc]](https://example.com) | [\\.](https://example.com) |"),
    "| [\\[^abc\\]](https://example.com) | [\\\\.](https://example.com) |",
  );
});

test("bypasses escaping for internal Obsidian copy/cut while escaping external plain-text paste", () => {
  const dom = new JSDOM("<div class='view'><div class='cm-content'></div></div>");
  const containerEl = dom.window.document.querySelector(".view");
  const editorContent = containerEl.querySelector(".cm-content");
  const copiedText = "![[Pasted image.png|362]]";
  const replacements = [];
  const editor = {
    getSelection: () => copiedText,
    replaceSelection: (text) => replacements.push(text),
    getValue: () => "",
  };
  const view = { containerEl, editor };

  assert.equal(handleEditorCopy(createEvent(editorContent), view), true);
  assert.equal(handleEditorPaste(createEvent(editorContent, { "text/plain": copiedText }), view), false);
  assert.equal(handleEditorCut(createEvent(editorContent), view), true);
  assert.equal(handleEditorPaste(createEvent(editorContent, { "text/plain": copiedText, "text/html": "<img src='x'>" }), view), false);
  assert.equal(handleEditorChange(editor), false);
  assert.deepEqual(replacements, []);

  const external = createEvent(editorContent, { "text/plain": "[^ref29]: Footnote source." });
  assert.equal(handleEditorPaste(external, view), true);
  assert.deepEqual(replacements, [String.raw`\[^ref29]: Footnote source.`]);
  assert.equal(external.defaultPrevented, true);

  clearRecentInternalMarkdownCopy(dom.window.document);
  dom.window.close();
});

test("escapes Wikipedia [[15]](url) link labels on HTML paste even when escapeMarkdownSyntax is false", () => {
  assert.equal(
    escapeMarkdownLinkLabelBrackets(
      "這才有了宇宙學常數。[[15]](https://zh.wikipedia.org/w/index.php?title=%E5%A4%A7%E6%93%A0%E5%A3%93#cite_note-15)宇宙膨脹",
    ),
    String.raw`這才有了宇宙學常數。[\[15\]](https://zh.wikipedia.org/w/index.php?title=%E5%A4%A7%E6%93%A0%E5%A3%93#cite_note-15)宇宙膨脹`,
  );

  // Preserves wikilinks, already-escaped brackets, code spans, and non-URL parenthetical text
  assert.equal(escapeMarkdownLinkLabelBrackets("[[Note]] and [[Word]](not a url)"), "[[Note]] and [[Word]](not a url)");
  assert.equal(escapeMarkdownLinkLabelBrackets("`[[15]](https://example.com)`"), "`[[15]](https://example.com)`");
  assert.equal(
    escapeMarkdownLinkLabelBrackets(String.raw`[\[41\]](https://example.com)`),
    String.raw`[\[41\]](https://example.com)`,
  );

  const dom = new JSDOM("<div class='view'><div class='cm-content'></div></div>");
  const containerEl = dom.window.document.querySelector(".view");
  const editorContent = containerEl.querySelector(".cm-content");
  let value = "前文 ";
  let cursorOffset = value.length;
  const offsetToPos = (offset) => ({ line: 0, ch: offset });
  const posToOffset = (pos) => pos.ch;
  const editor = {
    getValue: () => value,
    getCursor: () => offsetToPos(cursorOffset),
    posToOffset,
    offsetToPos,
    replaceRange: (replacement, from, to) => {
      value = `${value.slice(0, from.ch)}${replacement}${value.slice(to.ch)}`;
      cursorOffset = from.ch + replacement.length;
    },
  };
  const view = { containerEl, editor };

  const wikiHtmlEvent = createEvent(editorContent, {
    "text/plain": "宇宙模型。[15]",
    "text/html": '<p>宇宙模型。<sup><a href="https://zh.wikipedia.org/wiki/Foo#cite_note-15">[15]</a></sup></p>',
  });
  assert.equal(
    handleEditorPaste(wikiHtmlEvent, view, { escapeMarkdownSyntax: false, convertLatexOnPaste: true }),
    false,
  );

  // Simulate Obsidian native htmlToMarkdown inserting [[15]](url)
  const inserted = "宇宙模型。[[15]](https://zh.wikipedia.org/wiki/Foo#cite_note-15)";
  value = `${value}${inserted}`;
  cursorOffset = value.length;

  assert.equal(handleEditorChange(editor), true);
  assert.equal(value, String.raw`前文 宇宙模型。[\[15\]](https://zh.wikipedia.org/wiki/Foo#cite_note-15)`);

  clearRecentInternalMarkdownCopy(dom.window.document);
  dom.window.close();
});
