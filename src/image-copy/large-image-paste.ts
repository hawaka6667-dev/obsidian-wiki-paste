// @machine:
// Compresses oversized pasted raster images, saves them through a host-supplied attachment writer, and inserts their Markdown links.

export const LARGE_IMAGE_THRESHOLD_BYTES = 30 * 1024 * 1024;
const MAX_IMAGE_EDGE = 2560;
const MIN_IMAGE_EDGE = 640;

const COMPRESSIBLE_EXTENSIONS = new Set(["png", "jpg", "jpeg", "webp", "bmp", "avif"]);
const COMPRESSIBLE_MIME_TYPES = new Set([
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/bmp",
  "image/avif",
]);

export interface LargeImagePasteEvent {
  clipboardData: DataTransfer | null;
  defaultPrevented: boolean;
  preventDefault: () => void;
  stopPropagation: () => void;
}

export interface LargeImagePasteHost {
  compressImage: (file: File) => Promise<Blob>;
  saveAttachment: (filename: string, blob: Blob) => Promise<string>;
  insertMarkdown: (markdown: string) => void;
  notifyError: (message: string) => void;
  thresholdBytes?: number;
  now?: () => Date;
}

interface DecodedImage {
  width: number;
  height: number;
  source: CanvasImageSource;
  close?: () => void;
}

function extensionForFile(file: File): string {
  const dotIndex = file.name.lastIndexOf(".");
  return dotIndex === -1 ? "" : file.name.slice(dotIndex + 1).toLowerCase();
}

export function isCompressiblePastedImage(file: File): boolean {
  return COMPRESSIBLE_MIME_TYPES.has(file.type.toLowerCase())
    || COMPRESSIBLE_EXTENSIONS.has(extensionForFile(file));
}

export function pastedImageFiles(data: DataTransfer | null): File[] {
  if (!data?.files?.length) {
    return [];
  }
  return Array.from(data.files).filter(isCompressiblePastedImage);
}

function extensionForBlob(blob: Blob): string {
  switch (blob.type) {
    case "image/jpeg":
      return "jpg";
    case "image/webp":
      return "webp";
    case "image/avif":
      return "avif";
    default:
      return "png";
  }
}

function formatTimestamp(date: Date): string {
  const year = date.getFullYear().toString().padStart(4, "0");
  const month = (date.getMonth() + 1).toString().padStart(2, "0");
  const day = date.getDate().toString().padStart(2, "0");
  const hours = date.getHours().toString().padStart(2, "0");
  const minutes = date.getMinutes().toString().padStart(2, "0");
  const seconds = date.getSeconds().toString().padStart(2, "0");
  return `${year}${month}${day}${hours}${minutes}${seconds}`;
}

function attachmentName(blob: Blob, timestamp: string, index: number, count: number): string {
  const suffix = count > 1 ? `-${(index + 1).toString().padStart(2, "0")}` : "";
  return `Pasted image ${timestamp}${suffix}.${extensionForBlob(blob)}`;
}

export function startLargeImagePaste(
  event: LargeImagePasteEvent,
  host: LargeImagePasteHost,
): Promise<void> | null {
  if (event.defaultPrevented) {
    return null;
  }

  const allFiles = Array.from(event.clipboardData?.files ?? []);
  const thresholdBytes = host.thresholdBytes ?? LARGE_IMAGE_THRESHOLD_BYTES;
  const images = allFiles.filter(isCompressiblePastedImage);
  if (
    images.length === 0
    || images.length !== allFiles.length
    || !images.some((file) => file.size > thresholdBytes)
  ) {
    return null;
  }

  event.preventDefault();
  event.stopPropagation();

  return (async () => {
    try {
      const timestamp = formatTimestamp((host.now ?? (() => new Date()))());
      const markdownLinks: string[] = [];

      for (const [index, file] of images.entries()) {
        const output = file.size > thresholdBytes ? await host.compressImage(file) : file;
        const filename = attachmentName(output, timestamp, index, images.length);
        markdownLinks.push(await host.saveAttachment(filename, output));
      }

      host.insertMarkdown(markdownLinks.join("\n"));
    } catch (error) {
      const detail = error instanceof Error ? error.message : "Unknown image error";
      host.notifyError(`Failed to shrink and paste image: ${detail}`);
    }
  })();
}

function canvasDimensions(width: number, height: number, maxEdge: number): { width: number; height: number } {
  const longestEdge = Math.max(width, height);
  if (!longestEdge || longestEdge <= maxEdge) {
    return { width: Math.max(1, width), height: Math.max(1, height) };
  }
  const scale = maxEdge / longestEdge;
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  };
}

async function decodeImage(blob: Blob, doc: Document): Promise<DecodedImage> {
  const view = doc.defaultView;
  const createBitmap = view?.createImageBitmap;
  if (createBitmap) {
    const bitmap = await createBitmap(blob);
    return {
      width: bitmap.width,
      height: bitmap.height,
      source: bitmap,
      close: () => bitmap.close?.(),
    };
  }

  const ImageCtor = view?.Image;
  const objectUrlApi = view?.URL;
  if (!ImageCtor || !objectUrlApi?.createObjectURL) {
    throw new Error("Image decoding API unavailable");
  }

  const objectUrl = objectUrlApi.createObjectURL(blob);
  try {
    const image = await new Promise<HTMLImageElement>((resolve, reject) => {
      const candidate = new ImageCtor();
      candidate.onload = () => resolve(candidate);
      candidate.onerror = () => reject(new Error("Failed to decode pasted image"));
      candidate.src = objectUrl;
    });
    return {
      width: image.naturalWidth || image.width,
      height: image.naturalHeight || image.height,
      source: image,
    };
  } finally {
    objectUrlApi.revokeObjectURL(objectUrl);
  }
}

function createCanvas(doc: Document, width: number, height: number): OffscreenCanvas | HTMLCanvasElement {
  const OffscreenCtor = doc.defaultView?.OffscreenCanvas;
  if (OffscreenCtor) {
    return new OffscreenCtor(width, height);
  }

  const canvas = doc.body.createEl("canvas");
  canvas.width = width;
  canvas.height = height;
  return canvas;
}

async function encodeCanvas(
  canvas: OffscreenCanvas | HTMLCanvasElement,
  quality: number,
): Promise<Blob> {
  if ("convertToBlob" in canvas) {
    return await canvas.convertToBlob({ type: "image/webp", quality });
  }

  return await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (blob) {
        resolve(blob);
      } else {
        reject(new Error("Failed to encode shrunk image"));
      }
    }, "image/webp", quality);
  });
}

export async function compressPastedImage(
  sourceBlob: Blob,
  doc: Document,
  targetBytes = LARGE_IMAGE_THRESHOLD_BYTES,
): Promise<Blob> {
  const decoded = await decodeImage(sourceBlob, doc);
  try {
    let maxEdge = MAX_IMAGE_EDGE;
    let quality = 0.82;
    let best: Blob | null = null;

    for (let attempt = 0; attempt < 5; attempt += 1) {
      const dimensions = canvasDimensions(decoded.width, decoded.height, maxEdge);
      const canvas = createCanvas(doc, dimensions.width, dimensions.height);
      const context = canvas.getContext("2d");
      if (!context || !("drawImage" in context)) {
        throw new Error("2D canvas unavailable");
      }
      context.drawImage(decoded.source, 0, 0, dimensions.width, dimensions.height);
      const encoded = await encodeCanvas(canvas, quality);
      if (!best || encoded.size < best.size) {
        best = encoded;
      }
      canvas.width = 0;
      canvas.height = 0;
      if (encoded.size <= targetBytes) {
        return encoded;
      }

      const nextEdge = Math.floor(maxEdge * Math.sqrt(targetBytes / encoded.size) * 0.9);
      maxEdge = Math.max(MIN_IMAGE_EDGE, Math.min(maxEdge - 128, nextEdge));
      quality = Math.max(0.5, quality - 0.08);
    }

    if (!best || best.size > targetBytes || best.size >= sourceBlob.size) {
      throw new Error(`Unable to shrink image below ${Math.ceil(targetBytes / 1024 / 1024)} MiB`);
    }
    return best;
  } finally {
    decoded.close?.();
  }
}
