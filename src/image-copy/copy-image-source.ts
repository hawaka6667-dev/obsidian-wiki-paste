// @machine:
// Copies single or multiple Obsidian image embeds / rendered images as one PNG on the OS clipboard (vertical stitch for 2+).
// Preserves the original Markdown link(s) in a one-shot internal buffer for in-Obsidian paste without duplicating files.

import type { Editor, MarkdownView } from "obsidian";
import { resolveActiveCmEditor } from "../shared/editor-target";

const IMAGE_EXTENSIONS = new Set([
  "png",
  "jpg",
  "jpeg",
  "gif",
  "webp",
  "bmp",
  "svg",
  "avif",
  "ico",
]);

export interface ParsedImageEmbed {
  rawMarkdown: string;
  linkpath: string;
  isRemoteUrl: boolean;
}

export interface ParsedImageEmbedSelection {
  rawMarkdown: string;
  embeds: ParsedImageEmbed[];
}

export interface ImageFileLike {
  path: string;
  extension: string;
}

export interface CopyImageSourceHost {
  resolveVaultImage: (linkpath: string, sourcePath: string) => ImageFileLike | null;
  readVaultBinary: (file: ImageFileLike) => Promise<ArrayBuffer>;
  fetchRemoteBinary?: (url: string) => Promise<ArrayBuffer>;
  stitchBlobsToPng?: (blobs: Blob[], doc: Document) => Promise<Blob>;
  getSourcePath: (target: Element | null, markdownView: MarkdownView | null) => string;
  notifyError?: (message: string) => void;
}

interface PendingCopiedImage {
  markdown: string;
}

const pendingCopiedImages = new WeakMap<Document, PendingCopiedImage>();

export function isImageExtension(extOrPath: string): boolean {
  const cleaned = extOrPath.split("?")[0].split("#")[0];
  const dotIndex = cleaned.lastIndexOf(".");
  if (dotIndex === -1) {
    return IMAGE_EXTENSIONS.has(cleaned.toLowerCase());
  }
  return IMAGE_EXTENSIONS.has(cleaned.slice(dotIndex + 1).toLowerCase());
}

function safeDecodeUri(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

/** Parses a trimmed selection if it represents exactly one wiki or Markdown image embed. */
export function parseSingleImageEmbed(rawSelection: string): ParsedImageEmbed | null {
  const trimmed = rawSelection.trim();
  if (!trimmed || trimmed.includes("\n")) {
    return null;
  }

  const wikiMatch = /^!\[\[([^\[\]\r\n]+?)\]\]$/.exec(trimmed);
  if (wikiMatch) {
    const inner = wikiMatch[1];
    const pipeIndex = inner.indexOf("|");
    const targetWithSubpath = (pipeIndex === -1 ? inner : inner.slice(0, pipeIndex)).trim();
    const hashIndex = targetWithSubpath.indexOf("#");
    const linkpath = (hashIndex === -1 ? targetWithSubpath : targetWithSubpath.slice(0, hashIndex)).trim();
    if (!linkpath) {
      return null;
    }
    return {
      rawMarkdown: trimmed,
      linkpath,
      isRemoteUrl: /^https?:\/\//i.test(linkpath),
    };
  }

  const mdMatch = /^!\[([^\]\r\n]*)\]\(([^)\r\n]+)\)$/.exec(trimmed);
  if (mdMatch) {
    let target = mdMatch[2].trim();
    const titleMatch = /^(<[^>]+>|[^\s]+)\s+(?:"[^"]*"|'[^']*')\s*$/.exec(target);
    if (titleMatch) {
      target = titleMatch[1];
    }
    if (target.startsWith("<") && target.endsWith(">") && target.length >= 2) {
      target = target.slice(1, -1).trim();
    }
    if (!target) {
      return null;
    }
    const isRemoteUrl = /^https?:\/\//i.test(target);
    const linkpath = isRemoteUrl ? target : safeDecodeUri(target);
    return {
      rawMarkdown: trimmed,
      linkpath,
      isRemoteUrl,
    };
  }

  return null;
}

/** Parses a trimmed selection if it contains one or more image embeds separated only by whitespace/newlines. */
export function parseImageEmbedSelection(rawSelection: string): ParsedImageEmbedSelection | null {
  const trimmed = rawSelection.trim();
  if (!trimmed) {
    return null;
  }

  const embeds: ParsedImageEmbed[] = [];
  const pattern = /!\[\[[^\[\]\r\n]+?\]\]|!\[[^\]\r\n]*\]\([^)\r\n]+\)/g;
  let cursor = 0;

  for (const match of trimmed.matchAll(pattern)) {
    const gap = trimmed.slice(cursor, match.index);
    if (gap.trim().length > 0) {
      return null;
    }
    const parsed = parseSingleImageEmbed(match[0]);
    if (!parsed) {
      return null;
    }
    embeds.push(parsed);
    cursor = match.index + match[0].length;
  }

  if (embeds.length === 0 || trimmed.slice(cursor).trim().length > 0) {
    return null;
  }

  return {
    rawMarkdown: trimmed,
    embeds,
  };
}

/** Finds an image embed at or spanning a character column in a single line (for editor-menu / commands). */
export function findImageEmbedInLine(lineText: string, ch: number): ParsedImageEmbed | null {
  const matches: Array<{ start: number; end: number; parsed: ParsedImageEmbed }> = [];
  const pattern = /!\[\[[^\[\]\r\n]+?\]\]|!\[[^\]\r\n]*\]\([^)\r\n]+\)/g;

  for (const match of lineText.matchAll(pattern)) {
    const parsed = parseSingleImageEmbed(match[0]);
    if (!parsed) {
      continue;
    }
    matches.push({
      start: match.index,
      end: match.index + match[0].length,
      parsed,
    });
  }

  if (matches.length === 0) {
    return null;
  }

  const direct = matches.find((item) => ch >= item.start && ch <= item.end);
  if (direct) {
    return direct.parsed;
  }

  return matches.length === 1 && lineText.trim() === matches[0].parsed.rawMarkdown
    ? matches[0].parsed
    : null;
}

function resolveImageEmbedFromElement(el: Element): { linkpath?: string; imgEl?: HTMLImageElement; rawMarkdown?: string } | null {
  const embed = el.closest(".internal-embed.image-embed") ?? el.querySelector(".internal-embed.image-embed");
  const imgEl = (el.localName.toLowerCase() === "img" ? el : el.querySelector("img")) as HTMLImageElement | null;
  const embedSrc = embed?.getAttribute("src")?.trim();
  if (embedSrc) {
    const alt = embed?.getAttribute("alt")?.trim() ?? "";
    const width = embed?.getAttribute("width")?.trim() ?? "";
    const suffix = width ? `|${width}` : (alt && alt !== embedSrc ? `|${alt}` : "");
    return {
      linkpath: embedSrc,
      imgEl: imgEl ?? undefined,
      rawMarkdown: `![[${embedSrc}${suffix}]]`,
    };
  }

  if (imgEl) {
    const src = imgEl.getAttribute("src")?.trim() ?? "";
    if (!src) {
      return null;
    }
    const alt = imgEl.getAttribute("alt")?.trim() ?? "";
    return {
      linkpath: /^https?:\/\//i.test(src) ? src : undefined,
      imgEl,
      rawMarkdown: /^https?:\/\//i.test(src) ? `![${alt}](${src})` : undefined,
    };
  }

  return null;
}

interface ResolvedDomImage {
  linkpath?: string;
  imgEl?: HTMLImageElement;
  rawMarkdown?: string;
}

interface ImageBlobSource {
  vaultFile?: ImageFileLike | null;
  remoteUrl?: string;
  imgEl?: HTMLImageElement;
}

interface DecodedImageFrame {
  source: CanvasImageSource;
  width: number;
  height: number;
  cleanup: () => void;
}

function findDomSelectedImages(doc: Document, rootContainer: Element | null): ResolvedDomImage[] | null {
  if (!rootContainer) {
    return null;
  }

  const selection = doc.getSelection();
  if (!selection || selection.rangeCount === 0 || selection.isCollapsed) {
    return null;
  }

  if (
    !selection.anchorNode
    || !selection.focusNode
    || !rootContainer.contains(selection.anchorNode)
    || !rootContainer.contains(selection.focusNode)
  ) {
    return null;
  }

  const range = selection.getRangeAt(0);
  const fragment = range.cloneContents();
  const imgs = Array.from(fragment.querySelectorAll("img"));
  if (imgs.length === 0) {
    return null;
  }

  for (const node of Array.from(fragment.querySelectorAll(".internal-embed.image-embed, img"))) {
    node.remove();
  }
  if ((fragment.textContent ?? "").trim().length > 0) {
    return null;
  }

  const commonAncestor = range.commonAncestorContainer.nodeType === 1
    ? range.commonAncestorContainer as Element
    : range.commonAncestorContainer.parentElement;
  if (!commonAncestor) {
    return null;
  }

  if (commonAncestor.localName.toLowerCase() === "img") {
    const single = resolveImageEmbedFromElement(commonAncestor);
    return single ? [single] : null;
  }

  const liveImgs = Array.from(commonAncestor.querySelectorAll("img"))
    .filter((img) => {
      try {
        return selection.containsNode(img, true);
      } catch {
        return false;
      }
    });
  if (liveImgs.length === 0) {
    return null;
  }

  const resolved: ResolvedDomImage[] = [];
  const seenNodes = new Set<Element>();
  for (const img of liveImgs) {
    const targetNode = img.closest(".internal-embed.image-embed") ?? img;
    if (seenNodes.has(targetNode)) {
      continue;
    }
    seenNodes.add(targetNode);
    const item = resolveImageEmbedFromElement(targetNode);
    if (!item) {
      return null;
    }
    resolved.push(item);
  }

  return resolved.length > 0 ? resolved : null;
}

function findFocusedImageViewElement(doc: Document, target: Element | null): ResolvedDomImage | null {
  const imageContainer = target?.closest(".view-content")?.querySelector(".image-container");
  if (!imageContainer) {
    return null;
  }
  const selection = doc.getSelection();
  if (selection && !selection.isCollapsed) {
    return null;
  }
  const img = imageContainer.querySelector("img");
  if (!img) {
    return null;
  }
  return resolveImageEmbedFromElement(img);
}

function mimeTypeForExtension(ext: string): string {
  switch (ext.toLowerCase()) {
    case "png":
      return "image/png";
    case "jpg":
    case "jpeg":
      return "image/jpeg";
    case "gif":
      return "image/gif";
    case "webp":
      return "image/webp";
    case "bmp":
      return "image/bmp";
    case "svg":
      return "image/svg+xml";
    case "avif":
      return "image/avif";
    case "ico":
      return "image/x-icon";
    default:
      return "application/octet-stream";
  }
}

async function decodeImageFrame(sourceBlob: Blob, doc: Document): Promise<DecodedImageFrame> {
  const view = doc.defaultView;
  const createBitmap = view?.createImageBitmap ?? (typeof createImageBitmap === "function" ? createImageBitmap : null);

  if (createBitmap && sourceBlob.type !== "image/svg+xml") {
    const bitmap = await createBitmap(sourceBlob);
    return {
      source: bitmap,
      width: Math.max(1, bitmap.width),
      height: Math.max(1, bitmap.height),
      cleanup: () => bitmap.close?.(),
    };
  }

  const ImageCtor = view?.Image ?? (typeof Image !== "undefined" ? Image : null);
  if (!ImageCtor || !doc.body || typeof URL?.createObjectURL !== "function") {
    throw new Error("Image conversion API unavailable");
  }

  const objectUrl = URL.createObjectURL(sourceBlob);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new ImageCtor();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error("Failed to decode image"));
      el.src = objectUrl;
    });
    return {
      source: img,
      width: Math.max(1, img.naturalWidth || img.width || 1),
      height: Math.max(1, img.naturalHeight || img.height || 1),
      cleanup: () => URL.revokeObjectURL(objectUrl),
    };
  } catch (error) {
    URL.revokeObjectURL(objectUrl);
    throw error;
  }
}

async function renderFramesToPngBlob(
  frames: DecodedImageFrame[],
  canvasWidth: number,
  canvasHeight: number,
  doc: Document,
): Promise<Blob> {
  const view = doc.defaultView;
  const OffscreenCtor = view?.OffscreenCanvas ?? (typeof OffscreenCanvas !== "undefined" ? OffscreenCanvas : null);

  if (OffscreenCtor) {
    const canvas = new OffscreenCtor(canvasWidth, canvasHeight);
    const ctx = canvas.getContext("2d");
    if (ctx) {
      let y = 0;
      for (const frame of frames) {
        ctx.drawImage(frame.source, 0, y, frame.width, frame.height);
        y += frame.height;
      }
      return await canvas.convertToBlob({ type: "image/png" });
    }
  }

  const canvas = (doc.body as HTMLElement & { createEl?: (tag: string) => HTMLCanvasElement })?.createEl?.("canvas");
  if (!canvas) {
    throw new Error("Canvas unavailable");
  }
  canvas.width = canvasWidth;
  canvas.height = canvasHeight;
  const ctx = canvas.getContext("2d");
  if (!ctx) {
    throw new Error("2D context unavailable");
  }
  let y = 0;
  for (const frame of frames) {
    ctx.drawImage(frame.source, 0, y, frame.width, frame.height);
    y += frame.height;
  }
  return await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (blob) {
        resolve(blob);
      } else {
        reject(new Error("Failed to encode PNG"));
      }
    }, "image/png");
  });
}

async function convertBlobToPng(sourceBlob: Blob, doc: Document): Promise<Blob> {
  if (sourceBlob.type === "image/png") {
    return sourceBlob;
  }

  const frame = await decodeImageFrame(sourceBlob, doc);
  try {
    return await renderFramesToPngBlob([frame], frame.width, frame.height, doc);
  } finally {
    frame.cleanup();
  }
}

/** Stitches one or more image blobs vertically into a single PNG blob. */
export async function stitchImageBlobsToPng(blobs: Blob[], doc: Document): Promise<Blob> {
  if (blobs.length === 0) {
    throw new Error("No images to stitch");
  }
  if (blobs.length === 1) {
    return await convertBlobToPng(blobs[0], doc);
  }

  const frames: DecodedImageFrame[] = [];
  try {
    for (const blob of blobs) {
      frames.push(await decodeImageFrame(blob, doc));
    }
    const canvasWidth = Math.max(...frames.map((frame) => frame.width));
    const canvasHeight = frames.reduce((sum, frame) => sum + frame.height, 0);
    return await renderFramesToPngBlob(frames, canvasWidth, canvasHeight, doc);
  } finally {
    for (const frame of frames) {
      frame.cleanup();
    }
  }
}

async function loadBlobFromImageElement(imgEl: HTMLImageElement, host: CopyImageSourceHost): Promise<Blob> {
  const src = imgEl.currentSrc || imgEl.src;
  if (!src) {
    throw new Error("Image has no source URL");
  }

  if (/^https?:\/\//i.test(src) && host.fetchRemoteBinary) {
    const bytes = await host.fetchRemoteBinary(src);
    return new Blob([bytes]);
  }

  const response = await fetch(src);
  if (!response.ok) {
    throw new Error(`Image fetch failed (${response.status})`);
  }
  return await response.blob();
}

export async function writePngBlobToClipboard(doc: Document, pngBlobPromise: Promise<Blob>): Promise<void> {
  const view = doc.defaultView;
  const clipboard = view?.navigator?.clipboard ?? navigator.clipboard;
  const ClipboardItemCtor = (view as (Window & typeof globalThis) | null)?.ClipboardItem ?? ClipboardItem;
  if (!clipboard?.write || typeof ClipboardItemCtor !== "function") {
    throw new Error("ClipboardItem API unavailable");
  }

  const item = new ClipboardItemCtor({ "image/png": pngBlobPromise });
  await clipboard.write([item]);
}

async function loadSourceBlob(host: CopyImageSourceHost, options: ImageBlobSource): Promise<Blob> {
  if (options.vaultFile) {
    const bytes = await host.readVaultBinary(options.vaultFile);
    return new Blob([bytes], { type: mimeTypeForExtension(options.vaultFile.extension) });
  }
  if (options.remoteUrl && host.fetchRemoteBinary) {
    const bytes = await host.fetchRemoteBinary(options.remoteUrl);
    return new Blob([bytes]);
  }
  if (options.imgEl) {
    return await loadBlobFromImageElement(options.imgEl, host);
  }
  throw new Error("No resolvable image source");
}

function buildPngBlobPromise(
  doc: Document,
  host: CopyImageSourceHost,
  options: ImageBlobSource,
): Promise<Blob> {
  return (async () => {
    const sourceBlob = await loadSourceBlob(host, options);
    return await convertBlobToPng(sourceBlob, doc);
  })();
}

function buildCombinedPngBlobPromise(
  doc: Document,
  host: CopyImageSourceHost,
  sources: ImageBlobSource[],
): Promise<Blob> {
  if (sources.length === 1) {
    return buildPngBlobPromise(doc, host, sources[0]);
  }
  return (async () => {
    const blobs = await Promise.all(sources.map((source) => loadSourceBlob(host, source)));
    const stitcher = host.stitchBlobsToPng ?? stitchImageBlobsToPng;
    return await stitcher(blobs, doc);
  })();
}

/** Copies a resolved vault image file as PNG to the OS clipboard. */
export async function copyVaultImageFileToClipboard(
  file: ImageFileLike,
  doc: Document,
  host: CopyImageSourceHost,
): Promise<boolean> {
  if (!isImageExtension(file.extension)) {
    return false;
  }

  const pngPromise = buildPngBlobPromise(doc, host, { vaultFile: file });
  await writePngBlobToClipboard(doc, pngPromise);
  return true;
}

/** Copies a single ParsedImageEmbed as PNG to the OS clipboard. */
export async function copyParsedImageEmbedToClipboard(
  parsed: ParsedImageEmbed,
  sourcePath: string,
  doc: Document,
  host: CopyImageSourceHost,
): Promise<boolean> {
  const vaultFile = parsed.isRemoteUrl ? null : host.resolveVaultImage(parsed.linkpath, sourcePath);
  if (!vaultFile && !parsed.isRemoteUrl) {
    return false;
  }
  if (vaultFile && !isImageExtension(vaultFile.extension)) {
    return false;
  }

  const pngPromise = buildPngBlobPromise(doc, host, {
    vaultFile,
    remoteUrl: parsed.isRemoteUrl ? parsed.linkpath : undefined,
  });
  await writePngBlobToClipboard(doc, pngPromise);
  return true;
}

export function clearPendingCopiedImage(doc: Document): void {
  pendingCopiedImages.delete(doc);
}

/**
 * Handles Ctrl+C / Ctrl+X (copy/cut) events when one or more image embeds / rendered images are selected.
 * Writes a single PNG (vertically stitched for 2+ images) to the OS clipboard and stores the
 * original Markdown link(s) for in-Obsidian paste. For cut events in an editor, removes the selection.
 */
export function handleImageSourceCopy(
  event: ClipboardEvent,
  doc: Document,
  markdownView: MarkdownView | null,
  activeView: unknown,
  fallbackEditor: Editor | null,
  host: CopyImageSourceHost,
): boolean {
  pendingCopiedImages.delete(doc);
  if (event.defaultPrevented) {
    return false;
  }

  const isCut = event.type === "cut";
  const target = event.target as Element | null;
  const cmEditor = resolveActiveCmEditor(target, markdownView, activeView, fallbackEditor);
  const sourcePath = host.getSourcePath(target, markdownView);

  if (cmEditor && typeof cmEditor.getSelection === "function") {
    const selectionText = cmEditor.getSelection();
    if (selectionText) {
      if (isCut && typeof cmEditor.replaceSelection !== "function") {
        return false;
      }

      const parsedSelection = parseImageEmbedSelection(selectionText);
      if (!parsedSelection) {
        return false;
      }

      const sources: ImageBlobSource[] = [];
      for (const parsed of parsedSelection.embeds) {
        const vaultFile = parsed.isRemoteUrl ? null : host.resolveVaultImage(parsed.linkpath, sourcePath);
        if (!vaultFile && !parsed.isRemoteUrl) {
          return false;
        }
        if (vaultFile && !isImageExtension(vaultFile.extension)) {
          return false;
        }
        sources.push({
          vaultFile,
          remoteUrl: parsed.isRemoteUrl ? parsed.linkpath : undefined,
        });
      }

      event.preventDefault();
      event.stopPropagation();
      pendingCopiedImages.set(doc, { markdown: parsedSelection.rawMarkdown });
      if (isCut) {
        cmEditor.replaceSelection?.("");
      }

      const pngPromise = buildCombinedPngBlobPromise(doc, host, sources);
      void writePngBlobToClipboard(doc, pngPromise).catch(() => {
        host.notifyError?.("Failed to copy image to clipboard.");
      });
      return true;
    }
  }

  if (isCut) {
    return false;
  }

  const rootContainer = target?.closest(".cm-content, .markdown-preview-view, .view-content") ?? null;
  const focusedImage = findFocusedImageViewElement(doc, target);
  const domImages = findDomSelectedImages(doc, rootContainer) ?? (focusedImage ? [focusedImage] : null);
  if (!domImages || domImages.length === 0) {
    return false;
  }

  const sources: ImageBlobSource[] = [];
  for (const domImage of domImages) {
    const isRemote = Boolean(domImage.linkpath && /^https?:\/\//i.test(domImage.linkpath));
    const vaultFile = domImage.linkpath && !isRemote
      ? host.resolveVaultImage(domImage.linkpath, sourcePath)
      : null;
    if (!vaultFile && !domImage.imgEl && !isRemote) {
      return false;
    }
    if (vaultFile && !isImageExtension(vaultFile.extension)) {
      return false;
    }
    sources.push({
      vaultFile,
      remoteUrl: isRemote ? domImage.linkpath : undefined,
      imgEl: domImage.imgEl,
    });
  }

  event.preventDefault();
  event.stopPropagation();
  const markdownParts = domImages.map((item) => item.rawMarkdown);
  if (markdownParts.every((part): part is string => Boolean(part))) {
    pendingCopiedImages.set(doc, { markdown: markdownParts.join("\n") });
  }

  const pngPromise = buildCombinedPngBlobPromise(doc, host, sources);
  void writePngBlobToClipboard(doc, pngPromise).catch(() => {
    host.notifyError?.("Failed to copy image to clipboard.");
  });
  return true;
}

/**
 * Restores the original ![[...]] link(s) when pasting inside Obsidian after copying image(s).
 * Leaves the OS clipboard untouched as image/png so external apps (e.g. Snipaste F3) receive the bitmap.
 */
export function handleCopiedImagePaste(
  event: ClipboardEvent,
  doc: Document,
  markdownView: MarkdownView | null,
  activeView: unknown,
  fallbackEditor: Editor | null,
): boolean {
  const pending = pendingCopiedImages.get(doc);
  if (!pending) {
    return false;
  }
  pendingCopiedImages.delete(doc);

  const clipboardText = event.clipboardData?.getData("text/plain") ?? "";
  if (clipboardText.length > 0) {
    return false;
  }

  const target = event.target as Element | null;
  const editor = resolveActiveCmEditor(target, markdownView, activeView, fallbackEditor);
  if (!editor || typeof editor.replaceSelection !== "function") {
    return false;
  }

  event.preventDefault();
  event.stopPropagation();
  editor.replaceSelection(pending.markdown);
  return true;
}
