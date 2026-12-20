import assert from "node:assert/strict";
import { test } from "node:test";
import { JSDOM } from "jsdom";
import {
  LARGE_IMAGE_THRESHOLD_BYTES,
  isCompressiblePastedImage,
  startLargeImagePaste,
} from "../src/image-copy/large-image-paste.ts";

function createFile(size, name = "image.png", type = "image/png") {
  return {
    name,
    type,
    size,
  };
}

function createPasteEvent(files) {
  let defaultPrevented = false;
  let propagationStopped = false;
  return {
    clipboardData: { files },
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

test("large image paste detection ignores small images and animated or mixed-file pastes", () => {
  assert.equal(LARGE_IMAGE_THRESHOLD_BYTES, 30 * 1024 * 1024);
  assert.equal(isCompressiblePastedImage(createFile(10, "photo.PNG")), true);
  assert.equal(isCompressiblePastedImage(createFile(10, "animation.gif", "image/gif")), false);

  const handled = [];
  const host = {
    compressImage: async (file) => {
      handled.push(file);
      return createFile(1024, "compressed.webp", "image/webp");
    },
    saveAttachment: async () => "![[image]]",
    insertMarkdown: () => {},
    notifyError: () => {},
  };

  const small = createPasteEvent([createFile(LARGE_IMAGE_THRESHOLD_BYTES)]);
  assert.equal(startLargeImagePaste(small, host), null);
  assert.equal(small.defaultPrevented, false);

  const mixed = createPasteEvent([
    createFile(LARGE_IMAGE_THRESHOLD_BYTES + 1),
    createFile(100, "archive.zip", "application/zip"),
  ]);
  assert.equal(startLargeImagePaste(mixed, host), null);
  assert.equal(mixed.defaultPrevented, false);
});

test("startLargeImagePaste honors a configured threshold, including a 63 MiB source", async () => {
  const source = createFile(63 * 1024 * 1024, "large.png");
  const event = createPasteEvent([source]);
  const compressed = [];

  const promise = startLargeImagePaste(event, {
    thresholdBytes: 30 * 1024 * 1024,
    compressImage: async (file) => {
      compressed.push(file);
      return new Blob([new Uint8Array(1024)], { type: "image/webp" });
    },
    saveAttachment: async () => "![[large.webp]]",
    insertMarkdown: () => {},
    notifyError: () => {},
  });

  assert.ok(promise);
  await promise;
  assert.deepEqual(compressed, [source]);
});

test("startLargeImagePaste shrinks only oversized images and inserts saved attachments", async () => {
  const large = createFile(LARGE_IMAGE_THRESHOLD_BYTES + 1, "huge.png");
  const small = createFile(200, "small.jpg", "image/jpeg");
  const event = createPasteEvent([large, small]);
  const compressed = [];
  const saved = [];
  const inserted = [];
  const errors = [];
  const now = new Date(2026, 11, 20, 21, 13, 42);

  const promise = startLargeImagePaste(event, {
    compressImage: async (file) => {
      compressed.push(file);
      return new Blob([new Uint8Array(2048)], { type: "image/webp" });
    },
    saveAttachment: async (filename, blob) => {
      saved.push({ filename, size: blob.size, type: blob.type });
      return `![[${filename}]]`;
    },
    insertMarkdown: (markdown) => inserted.push(markdown),
    notifyError: (message) => errors.push(message),
    now: () => now,
  });

  assert.ok(promise);
  assert.equal(event.defaultPrevented, true);
  assert.equal(event.propagationStopped, true);
  await promise;

  assert.deepEqual(compressed, [large]);
  assert.deepEqual(saved, [
    {
      filename: "Pasted image 20261220211342-01.webp",
      size: 2048,
      type: "image/webp",
    },
    {
      filename: "Pasted image 20261220211342-02.jpg",
      size: 200,
      type: "image/jpeg",
    },
  ]);
  assert.deepEqual(inserted, [
    "![[Pasted image 20261220211342-01.webp]]\n![[Pasted image 20261220211342-02.jpg]]",
  ]);
  assert.deepEqual(errors, []);
});

test("startLargeImagePaste reports failures explicitly without inserting a partial link set", async () => {
  const event = createPasteEvent([createFile(LARGE_IMAGE_THRESHOLD_BYTES + 1)]);
  const errors = [];
  const inserted = [];

  const promise = startLargeImagePaste(event, {
    compressImage: async () => {
      throw new Error("decoder failed");
    },
    saveAttachment: async () => "![[unreachable]]",
    insertMarkdown: (markdown) => inserted.push(markdown),
    notifyError: (message) => errors.push(message),
  });

  assert.ok(promise);
  await promise;
  assert.deepEqual(inserted, []);
  assert.deepEqual(errors, ["Failed to shrink and paste image: decoder failed"]);
});

test("browser File values are recognized without relying on object identity", () => {
  const dom = new JSDOM();
  const file = new dom.window.File([new Uint8Array(12)], "capture.webp", { type: "image/webp" });
  assert.equal(isCompressiblePastedImage(file), true);
  dom.window.close();
});
