import assert from "node:assert/strict";
import { test } from "node:test";
import { JSDOM } from "jsdom";
import {
  clearPendingCopiedImage,
  findImageEmbedInLine,
  handleCopiedImagePaste,
  handleImageSourceCopy,
  isImageExtension,
  parseImageEmbedSelection,
  parseSingleImageEmbed,
} from "../src/image-copy/copy-image-source.ts";

function createCopyEvent(target, type = "copy") {
  let defaultPrevented = false;
  let propagationStopped = false;
  return {
    type,
    target,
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

function createPasteEvent(target, clipboardText = "") {
  let defaultPrevented = false;
  let propagationStopped = false;
  return {
    target,
    clipboardData: {
      getData: (type) => (type === "text/plain" ? clipboardText : ""),
    },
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

test("parseSingleImageEmbed and findImageEmbedInLine recognize wiki and Markdown image embeds", () => {
  assert.deepEqual(parseSingleImageEmbed("  ![[Pasted image 20261216231720.png|362]]  \n"), {
    rawMarkdown: "![[Pasted image 20261216231720.png|362]]",
    linkpath: "Pasted image 20261216231720.png",
    isRemoteUrl: false,
  });

  assert.deepEqual(parseSingleImageEmbed('![Galatea](<folder/statue 1.jpg> "caption")'), {
    rawMarkdown: '![Galatea](<folder/statue 1.jpg> "caption")',
    linkpath: "folder/statue 1.jpg",
    isRemoteUrl: false,
  });

  assert.equal(parseSingleImageEmbed("![[img1.png]] and text"), null);
  assert.equal(parseSingleImageEmbed("![[img1.png]]\n![[img2.png]]"), null);
  assert.equal(isImageExtension("webp"), true);
  assert.equal(isImageExtension("md"), false);

  const line = "See ![[Pasted image 1.png]] here";
  assert.equal(findImageEmbedInLine(line, 10)?.linkpath, "Pasted image 1.png");
  assert.equal(findImageEmbedInLine(line, 0), null);
});

test("handleImageSourceCopy writes PNG to clipboard for single image selection and restores link on internal paste", async () => {
  const dom = new JSDOM(`
    <!doctype html>
    <html>
      <body>
        <div class="view"><div class="cm-content"></div></div>
      </body>
    </html>
  `);

  const doc = dom.window.document;
  const containerEl = doc.querySelector(".view");
  const cmContent = doc.querySelector(".cm-content");
  const writtenItems = [];

  class MockClipboardItem {
    constructor(data) {
      this.data = data;
    }
  }

  dom.window.ClipboardItem = MockClipboardItem;
  Object.defineProperty(dom.window.navigator, "clipboard", {
    configurable: true,
    value: {
      write: async (items) => {
        writtenItems.push(...items);
      },
    },
  });

  const pasted = [];
  let selection = "![[Pasted image 20261216231720.png]]";
  const markdownView = {
    containerEl,
    file: { path: "Notes/dream.md" },
    editor: {
      getSelection: () => selection,
      replaceSelection: (text) => pasted.push(text),
    },
  };

  const pngBytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]).buffer;
  const host = {
    resolveVaultImage: (linkpath) => (
      linkpath === "Pasted image 20261216231720.png"
        ? { path: "Attachments/Pasted image 20261216231720.png", extension: "png" }
        : null
    ),
    readVaultBinary: async () => pngBytes,
    getSourcePath: () => "Notes/dream.md",
  };

  // Multi-word mixed selection should NOT be intercepted
  selection = "好像做了一个怪梦\n![[Pasted image 20261216231720.png]]";
  const mixedCopy = createCopyEvent(cmContent);
  assert.equal(handleImageSourceCopy(mixedCopy, doc, markdownView, undefined, null, host), false);
  assert.equal(mixedCopy.defaultPrevented, false);

  // Single image embed selection -> writes image/png to clipboard and prevents default text copy
  selection = "![[Pasted image 20261216231720.png]]\n";
  const imageCopy = createCopyEvent(cmContent);
  assert.equal(handleImageSourceCopy(imageCopy, doc, markdownView, undefined, null, host), true);
  assert.equal(imageCopy.defaultPrevented, true);
  assert.equal(writtenItems.length, 1);
  const blob = await writtenItems[0].data["image/png"];
  assert.equal(blob.type, "image/png");
  assert.equal(blob.size, 8);

  // Pasting inside Obsidian restores the original ![[...]] link instead of duplicating the PNG
  const internalPaste = createPasteEvent(cmContent, "");
  assert.equal(handleCopiedImagePaste(internalPaste, doc, markdownView, undefined, null), true);
  assert.equal(internalPaste.defaultPrevented, true);
  assert.deepEqual(pasted, ["![[Pasted image 20261216231720.png]]"]);

  // After blur, external screenshots are NOT replaced by stale pending image markdown
  assert.equal(handleImageSourceCopy(createCopyEvent(cmContent), doc, markdownView, undefined, null, host), true);
  clearPendingCopiedImage(doc);
  const externalImagePaste = createPasteEvent(cmContent, "");
  assert.equal(handleCopiedImagePaste(externalImagePaste, doc, markdownView, undefined, null), false);
  assert.equal(externalImagePaste.defaultPrevented, false);

  dom.window.close();
});

test("handleImageSourceCopy handles Reading View DOM image selections", async () => {
  const dom = new JSDOM(`
    <!doctype html>
    <html>
      <body>
        <div class="markdown-preview-view">
          <p><span class="internal-embed image-embed" src="Pasted image 1.png" alt="Pasted image 1.png"><img src="app://local/Pasted%20image%201.png" alt="Pasted image 1.png"></span></p>
        </div>
      </body>
    </html>
  `);

  const doc = dom.window.document;
  const preview = doc.querySelector(".markdown-preview-view");
  const embed = doc.querySelector(".image-embed");
  const writtenItems = [];

  class MockClipboardItem {
    constructor(data) {
      this.data = data;
    }
  }
  dom.window.ClipboardItem = MockClipboardItem;
  Object.defineProperty(dom.window.navigator, "clipboard", {
    configurable: true,
    value: {
      write: async (items) => {
        writtenItems.push(...items);
      },
    },
  });

  const range = doc.createRange();
  range.selectNode(embed);
  const sel = doc.getSelection();
  sel.removeAllRanges();
  sel.addRange(range);

  const pngBytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]).buffer;
  const host = {
    resolveVaultImage: (linkpath) => (linkpath === "Pasted image 1.png" ? { path: linkpath, extension: "png" } : null),
    readVaultBinary: async () => pngBytes,
    getSourcePath: () => "",
  };

  const copyEvent = createCopyEvent(embed);
  assert.equal(handleImageSourceCopy(copyEvent, doc, null, undefined, null, host), true);
  assert.equal(copyEvent.defaultPrevented, true);
  assert.equal(writtenItems.length, 1);
  const blob = await writtenItems[0].data["image/png"];
  assert.equal(blob.type, "image/png");

  clearPendingCopiedImage(doc);
  dom.window.close();
});

test("parseImageEmbedSelection parses 1+ image embeds and rejects mixed text", () => {
  const stacked = [
    "![[Pasted image 20261223112248.png|313]]",
    "",
    "![[Pasted image 20261223112307.png|435]]",
    "![[Pasted image 20261223112330.png|473]]",
  ].join("\n");

  const parsed = parseImageEmbedSelection(`  ${stacked}\n`);
  assert.ok(parsed);
  assert.equal(parsed.rawMarkdown, stacked);
  assert.equal(parsed.embeds.length, 3);
  assert.equal(parsed.embeds[0].linkpath, "Pasted image 20261223112248.png");
  assert.equal(parsed.embeds[1].linkpath, "Pasted image 20261223112307.png");
  assert.equal(parsed.embeds[2].linkpath, "Pasted image 20261223112330.png");

  assert.equal(parseImageEmbedSelection("![[a.png]]\nhello\n![[b.png]]"), null);
  assert.equal(parseImageEmbedSelection("just text"), null);
  assert.equal(parseImageEmbedSelection("   \n  "), null);
});

test("handleImageSourceCopy vertically stitches multi-image selections and restores all original links on internal paste", async () => {
  const dom = new JSDOM(`
    <!doctype html>
    <html>
      <body>
        <div class="view"><div class="cm-content"></div></div>
      </body>
    </html>
  `);

  const doc = dom.window.document;
  const containerEl = doc.querySelector(".view");
  const cmContent = doc.querySelector(".cm-content");
  const writtenItems = [];
  const pasted = [];
  const stitchedInputs = [];

  class MockClipboardItem {
    constructor(data) {
      this.data = data;
    }
  }
  dom.window.ClipboardItem = MockClipboardItem;
  Object.defineProperty(dom.window.navigator, "clipboard", {
    configurable: true,
    value: {
      write: async (items) => {
        writtenItems.push(...items);
      },
    },
  });

  const selection = [
    "![[Pasted image 20261223112248.png|313]]",
    "![[Pasted image 20261223112307.png|435]]",
    "![[Pasted image 20261223112330.png|473]]",
  ].join("\n");

  const markdownView = {
    containerEl,
    file: { path: "Notes/physics.md" },
    editor: {
      getSelection: () => selection,
      replaceSelection: (text) => pasted.push(text),
    },
  };

  const files = new Map([
    ["Pasted image 20261223112248.png", new Uint8Array([1, 2, 3, 4]).buffer],
    ["Pasted image 20261223112307.png", new Uint8Array([5, 6, 7, 8, 9]).buffer],
    ["Pasted image 20261223112330.png", new Uint8Array([10, 11]).buffer],
  ]);

  const stitchedBlob = new Blob([new Uint8Array([137, 80, 78, 71, 99, 99])], { type: "image/png" });
  const host = {
    resolveVaultImage: (linkpath) => (files.has(linkpath) ? { path: linkpath, extension: "png" } : null),
    readVaultBinary: async (file) => files.get(file.path),
    stitchBlobsToPng: async (blobs) => {
      stitchedInputs.push(blobs.map((b) => b.size));
      return stitchedBlob;
    },
    getSourcePath: () => "Notes/physics.md",
  };

  const copyEvent = createCopyEvent(cmContent);
  assert.equal(handleImageSourceCopy(copyEvent, doc, markdownView, undefined, null, host), true);
  assert.equal(copyEvent.defaultPrevented, true);
  assert.equal(writtenItems.length, 1);

  const outputBlob = await writtenItems[0].data["image/png"];
  assert.equal(outputBlob.type, "image/png");
  assert.equal(outputBlob.size, 6);
  assert.deepEqual(stitchedInputs, [[4, 5, 2]]);

  const internalPaste = createPasteEvent(cmContent, "");
  assert.equal(handleCopiedImagePaste(internalPaste, doc, markdownView, undefined, null), true);
  assert.equal(internalPaste.defaultPrevented, true);
  assert.deepEqual(pasted, [selection]);

  dom.window.close();
});

test("handleImageSourceCopy stitches multiple Reading View DOM images and rejects mixed text", async () => {
  const dom = new JSDOM(`
    <!doctype html>
    <html>
      <body>
        <div class="markdown-preview-view">
          <div class="multi-only">
            <span class="internal-embed image-embed" src="a.png" alt="a.png"><img src="app://local/a.png" alt="a.png"></span>
            <span class="internal-embed image-embed" src="b.png" alt="b.png" width="400"><img src="app://local/b.png" alt="b.png"></span>
          </div>
          <div class="mixed">
            Some prose
            <span class="internal-embed image-embed" src="c.png" alt="c.png"><img src="app://local/c.png" alt="c.png"></span>
          </div>
        </div>
      </body>
    </html>
  `);

  const doc = dom.window.document;
  const multiOnly = doc.querySelector(".multi-only");
  const mixed = doc.querySelector(".mixed");
  const writtenItems = [];
  const pasted = [];
  const stitchedInputs = [];

  class MockClipboardItem {
    constructor(data) {
      this.data = data;
    }
  }
  dom.window.ClipboardItem = MockClipboardItem;
  Object.defineProperty(dom.window.navigator, "clipboard", {
    configurable: true,
    value: {
      write: async (items) => {
        writtenItems.push(...items);
      },
    },
  });

  const host = {
    resolveVaultImage: (linkpath) => (
      linkpath === "a.png" || linkpath === "b.png" || linkpath === "c.png"
        ? { path: linkpath, extension: "png" }
        : null
    ),
    readVaultBinary: async (file) => new Uint8Array(file.path === "a.png" ? 3 : 7).buffer,
    stitchBlobsToPng: async (blobs) => {
      stitchedInputs.push(blobs.map((b) => b.size));
      return new Blob([new Uint8Array([1, 2, 3])], { type: "image/png" });
    },
    getSourcePath: () => "",
  };

  // Mixed DOM selection -> not intercepted
  const mixedRange = doc.createRange();
  mixedRange.selectNodeContents(mixed);
  const sel = doc.getSelection();
  sel.removeAllRanges();
  sel.addRange(mixedRange);
  const mixedEvent = createCopyEvent(mixed);
  assert.equal(handleImageSourceCopy(mixedEvent, doc, null, undefined, null, host), false);
  assert.equal(mixedEvent.defaultPrevented, false);

  // Multi-image-only DOM selection -> stitched into one PNG and restores both links
  const multiRange = doc.createRange();
  multiRange.selectNodeContents(multiOnly);
  sel.removeAllRanges();
  sel.addRange(multiRange);
  const multiEvent = createCopyEvent(multiOnly);
  assert.equal(handleImageSourceCopy(multiEvent, doc, null, undefined, null, host), true);
  assert.equal(multiEvent.defaultPrevented, true);
  assert.equal(writtenItems.length, 1);

  const blob = await writtenItems[0].data["image/png"];
  assert.equal(blob.type, "image/png");
  assert.deepEqual(stitchedInputs, [[3, 7]]);

  const targetEl = doc.createElement("div");
  targetEl.className = "cm-content";
  doc.body.appendChild(targetEl);
  const targetView = {
    containerEl: doc.body,
    editor: {
      replaceSelection: (text) => pasted.push(text),
    },
  };
  assert.equal(handleCopiedImagePaste(createPasteEvent(targetEl, ""), doc, targetView, undefined, null), true);
  assert.deepEqual(pasted, ["![[a.png]]\n![[b.png|400]]"]);

  clearPendingCopiedImage(doc);
  dom.window.close();
});

test("handleImageSourceCopy handles Ctrl+X (cut) for single and multi-image editor selections", async () => {
  const dom = new JSDOM(`
    <!doctype html>
    <html>
      <body>
        <div class="view"><div class="cm-content"></div></div>
      </body>
    </html>
  `);

  const doc = dom.window.document;
  const containerEl = doc.querySelector(".view");
  const cmContent = doc.querySelector(".cm-content");
  const writtenItems = [];
  const replacements = [];

  class MockClipboardItem {
    constructor(data) {
      this.data = data;
    }
  }
  dom.window.ClipboardItem = MockClipboardItem;
  Object.defineProperty(dom.window.navigator, "clipboard", {
    configurable: true,
    value: {
      write: async (items) => {
        writtenItems.push(...items);
      },
    },
  });

  let selection = "![[a.png]]\n![[b.png|400]]";
  const markdownView = {
    containerEl,
    file: { path: "Notes/cut.md" },
    editor: {
      getSelection: () => selection,
      replaceSelection: (text) => replacements.push(text),
    },
  };

  const pngBytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]).buffer;
  const stitchedBlob = new Blob([new Uint8Array([137, 80, 78, 71, 1, 2])], { type: "image/png" });
  const host = {
    resolveVaultImage: (linkpath) => (linkpath === "a.png" || linkpath === "b.png" ? { path: linkpath, extension: "png" } : null),
    readVaultBinary: async () => pngBytes,
    stitchBlobsToPng: async () => stitchedBlob,
    getSourcePath: () => "Notes/cut.md",
  };

  // Multi-image cut -> deletes selection, writes stitched PNG, restores original links on paste
  const cutEvent = createCopyEvent(cmContent, "cut");
  assert.equal(handleImageSourceCopy(cutEvent, doc, markdownView, undefined, null, host), true);
  assert.equal(cutEvent.defaultPrevented, true);
  assert.equal(writtenItems.length, 1);
  assert.deepEqual(replacements, [""]);
  const blob = await writtenItems[0].data["image/png"];
  assert.equal(blob.type, "image/png");
  assert.equal(blob.size, 6);

  assert.equal(handleCopiedImagePaste(createPasteEvent(cmContent, ""), doc, markdownView, undefined, null), true);
  assert.deepEqual(replacements, ["", "![[a.png]]\n![[b.png|400]]"]);

  // Mixed text + image cut -> NOT intercepted
  selection = "hello\n![[a.png]]";
  const mixedCut = createCopyEvent(cmContent, "cut");
  assert.equal(handleImageSourceCopy(mixedCut, doc, markdownView, undefined, null, host), false);
  assert.equal(mixedCut.defaultPrevented, false);

  dom.window.close();
});
