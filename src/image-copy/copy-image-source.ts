// @machine:
// Copies single Obsidian image embeds or rendered images as PNG image data on the OS clipboard.
// Preserves the original Markdown link in a one-shot internal buffer for in-Obsidian paste without duplicating files.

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

export interface ImageFileLike {
  path: string;
  extension: string;
}

export interface CopyImageSourceHost {
  resolveVaultImage: (linkpath: string, sourcePath: string) => ImageFileLike | null;
  readVaultBinary: (file: ImageFileLike) => Promise<ArrayBuffer>;
  fetchRemoteBinary?: (url: string) => Promise<ArrayBuffer>;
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

function findDomSelectedImage(doc: Document, rootContainer: Element | null): { linkpath?: string; imgEl?: HTMLImageElement; rawMarkdown?: string } | null {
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
  if (imgs.length !== 1) {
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
    return resolveImageEmbedFromElement(commonAncestor);
  }

  const liveImgs = Array.from(commonAncestor.querySelectorAll("img"))
    .filter((img) => {
      try {
        return selection.containsNode(img, true);
      } catch {
        return false;
      }
    });
  const targetNode = liveImgs.length === 1
    ? (liveImgs[0].closest(".internal-embed.image-embed") ?? liveImgs[0])
    : commonAncestor;

  return resolveImageEmbedFromElement(targetNode);
}

function findFocusedImageViewElement(doc: Document, target: Element | null): { linkpath?: string; imgEl?: HTMLImageElement; rawMarkdown?: string } | null {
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

async function convertBlobToPng(sourceBlob: Blob, doc: Document): Promise<Blob> {
  if (sourceBlob.type === "image/png") {
    return sourceBlob;
  }

  const view = doc.defaultView;
  const createBitmap = view?.createImageBitmap ?? (typeof createImageBitmap === "function" ? createImageBitmap : null);
  const OffscreenCtor = view?.OffscreenCanvas ?? (typeof OffscreenCanvas !== "undefined" ? OffscreenCanvas : null);

  if (createBitmap && OffscreenCtor && sourceBlob.type !== "image/svg+xml") {
    const bitmap = await createBitmap(sourceBlob);
    try {
      const canvas = new OffscreenCtor(bitmap.width, bitmap.height);
      const ctx = canvas.getContext("2d");
      if (ctx) {
        ctx.drawImage(bitmap, 0, 0);
        return await canvas.convertToBlob({ type: "image/png" });
      }
    } finally {
      bitmap.close?.();
    }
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

    const width = img.naturalWidth || img.width || 1;
    const height = img.naturalHeight || img.height || 1;
    if (OffscreenCtor) {
      const canvas = new OffscreenCtor(width, height);
      const ctx = canvas.getContext("2d");
      if (ctx) {
        ctx.drawImage(img, 0, 0, width, height);
        return await canvas.convertToBlob({ type: "image/png" });
      }
    }

    const canvas = (doc.body as HTMLElement & { createEl?: (tag: string) => HTMLCanvasElement }).createEl?.("canvas");
    if (!canvas) {
      throw new Error("Canvas unavailable");
    }
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d");
    if (!ctx) {
      throw new Error("2D context unavailable");
    }
    ctx.drawImage(img, 0, 0, width, height);
    return await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob((blob) => {
        if (blob) {
          resolve(blob);
        } else {
          reject(new Error("Failed to encode PNG"));
        }
      }, "image/png");
    });
  } finally {
    URL.revokeObjectURL(objectUrl);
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

function buildPngBlobPromise(
  doc: Document,
  host: CopyImageSourceHost,
  options: {
    vaultFile?: ImageFileLike | null;
    remoteUrl?: string;
    imgEl?: HTMLImageElement;
  },
): Promise<Blob> {
  return (async () => {
    let sourceBlob: Blob;
    if (options.vaultFile) {
      const bytes = await host.readVaultBinary(options.vaultFile);
      sourceBlob = new Blob([bytes], { type: mimeTypeForExtension(options.vaultFile.extension) });
    } else if (options.remoteUrl && host.fetchRemoteBinary) {
      const bytes = await host.fetchRemoteBinary(options.remoteUrl);
      sourceBlob = new Blob([bytes]);
    } else if (options.imgEl) {
      sourceBlob = await loadBlobFromImageElement(options.imgEl, host);
    } else {
      throw new Error("No resolvable image source");
    }

    return await convertBlobToPng(sourceBlob, doc);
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
 * Handles Ctrl+C / copy events when a single image embed or rendered image is selected.
 * Writes PNG pixels to the OS clipboard and stores the original Markdown link for in-Obsidian paste.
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

  const target = event.target as Element | null;
  const cmEditor = resolveActiveCmEditor(target, markdownView, activeView, fallbackEditor);
  const sourcePath = host.getSourcePath(target, markdownView);

  if (cmEditor && typeof cmEditor.getSelection === "function") {
    const selectionText = cmEditor.getSelection();
    if (selectionText) {
      const parsed = parseSingleImageEmbed(selectionText);
      if (!parsed) {
        return false;
      }

      const vaultFile = parsed.isRemoteUrl ? null : host.resolveVaultImage(parsed.linkpath, sourcePath);
      if (!vaultFile && !parsed.isRemoteUrl) {
        return false;
      }
      if (vaultFile && !isImageExtension(vaultFile.extension)) {
        return false;
      }

      event.preventDefault();
      event.stopPropagation();
      pendingCopiedImages.set(doc, { markdown: parsed.rawMarkdown });

      const pngPromise = buildPngBlobPromise(doc, host, {
        vaultFile,
        remoteUrl: parsed.isRemoteUrl ? parsed.linkpath : undefined,
      });
      void writePngBlobToClipboard(doc, pngPromise).catch(() => {
        host.notifyError?.("Failed to copy image to clipboard.");
      });
      return true;
    }
  }

  const rootContainer = target?.closest(".cm-content, .markdown-preview-view, .view-content") ?? null;
  const domImage = findDomSelectedImage(doc, rootContainer) ?? findFocusedImageViewElement(doc, target);
  if (!domImage) {
    return false;
  }

  const vaultFile = domImage.linkpath && !/^https?:\/\//i.test(domImage.linkpath)
    ? host.resolveVaultImage(domImage.linkpath, sourcePath)
    : null;
  if (!vaultFile && !domImage.imgEl && !(domImage.linkpath && /^https?:\/\//i.test(domImage.linkpath))) {
    return false;
  }
  if (vaultFile && !isImageExtension(vaultFile.extension)) {
    return false;
  }

  event.preventDefault();
  event.stopPropagation();
  if (domImage.rawMarkdown) {
    pendingCopiedImages.set(doc, { markdown: domImage.rawMarkdown });
  }

  const pngPromise = buildPngBlobPromise(doc, host, {
    vaultFile,
    remoteUrl: domImage.linkpath && /^https?:\/\//i.test(domImage.linkpath) ? domImage.linkpath : undefined,
    imgEl: domImage.imgEl,
  });
  void writePngBlobToClipboard(doc, pngPromise).catch(() => {
    host.notifyError?.("Failed to copy image to clipboard.");
  });
  return true;
}

/**
 * Restores the original ![[...]] link when pasting inside Obsidian after copying a single image.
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
