import assert from "node:assert/strict";
import { test } from "node:test";
import { JSDOM } from "jsdom";
import {
	handleCanvasSplitPaste,
	splitMarkdownIntoCardBlocks,
} from "../src/auto-expand-canvas/canvas-split-paste.ts";

function createPasteEvent(target, values = {}) {
	let defaultPrevented = false;
	let propagationStopped = false;
	return {
		target,
		clipboardData: {
			files: [],
			getData: (type) => values[type] ?? "",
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

test("splitMarkdownIntoCardBlocks splits on blank lines while keeping code fences and $$ math blocks intact", () => {
	const input = [
		"First card",
		"",
		"```ts",
		"const a = 1;",
		"",
		"const b = 2;",
		"```",
		"",
		"$$",
		"a = 1",
		"",
		"b = 2",
		"$$",
		"",
		"",
		"Last card",
	].join("\n");

	assert.deepEqual(splitMarkdownIntoCardBlocks(input), [
		"First card",
		"```ts\nconst a = 1;\n\nconst b = 2;\n```",
		"$$\na = 1\n\nb = 2\n$$",
		"Last card",
	]);
});

test("handleCanvasSplitPaste creates multiple Canvas cards from blank-line-separated Markdown and converts LaTeX", () => {
	const dom = new JSDOM("<div class='canvas'><div class='cm-content'></div></div>");
	const containerEl = dom.window.document.querySelector(".canvas");
	const cmContent = containerEl.querySelector(".cm-content");
	const created = [];
	const selected = [];
	let saveCount = 0;

	const canvasView = {
		getViewType: () => "canvas",
		containerEl,
		canvas: {
			readonly: false,
			config: { defaultTextNodeDimensions: { width: 250, height: 60 } },
			posCenter: () => ({ x: 100, y: 200 }),
			createTextNode: (opts) => {
				const data = { id: `n${created.length}`, type: "text", text: opts.text, x: opts.pos.x, y: opts.pos.y, width: 250, height: 60 };
				const node = {
					getData: () => data,
					setData: (patch) => Object.assign(data, patch),
					attach: () => {},
					render: () => {},
				};
				created.push(node);
				return node;
			},
			deselectAll: () => {
				selected.length = 0;
			},
			select: (node) => selected.push(node),
			requestSave: () => {
				saveCount += 1;
			},
		},
	};

	const multiBlockEvent = createPasteEvent(containerEl, {
		"text/plain": "Alpha \\( x^2 \\)\n\nBeta block\n\nGamma block",
	});
	assert.equal(handleCanvasSplitPaste(multiBlockEvent, canvasView, { convertLatexOnPaste: true }), true);
	assert.equal(multiBlockEvent.defaultPrevented, true);
	assert.equal(multiBlockEvent.propagationStopped, true);
	assert.equal(created.length, 3);
	assert.deepEqual(created.map((n) => n.getData().text), ["Alpha $x^2$", "Beta block", "Gamma block"]);
	assert.equal(selected.length, 3);
	assert.equal(saveCount, 1);

	// Single block falls through to native Canvas paste
	const singleBlockEvent = createPasteEvent(containerEl, { "text/plain": "Only one card" });
	assert.equal(handleCanvasSplitPaste(singleBlockEvent, canvasView), false);
	assert.equal(singleBlockEvent.defaultPrevented, false);

	// Pasting inside an editing card (.cm-content) is never split
	const inEditorEvent = createPasteEvent(cmContent, { "text/plain": "One\n\nTwo" });
	assert.equal(handleCanvasSplitPaste(inEditorEvent, canvasView), false);

	// Native Canvas node duplication passes through
	const nativeCanvasCopy = createPasteEvent(containerEl, {
		"obsidian/canvas": '{"nodes":[]}',
		"text/plain": "One\n\nTwo",
	});
	assert.equal(handleCanvasSplitPaste(nativeCanvasCopy, canvasView), false);

	dom.window.close();
});
