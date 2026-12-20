import { isHeicHeader, isTiffHeader } from "./runtime/src/import.js";

export const MediaKind = Object.freeze({ PHOTO: "photo", VIDEO: "video" });

export const MediaMessage = Object.freeze({
  READY: "media-editor-ready",
  STATE: "media-editor-state",
  OPEN: "media-open-file",
  OPENED: "media-opened",
  ERROR: "media-error",
  REQUEST_OPEN: "media-request-open",
  DROP: "media-drop-file",
});

export const MediaImportPolicy = Object.freeze({ HEADER_BYTES: 4096 });

const pngSignature = Object.freeze([137, 80, 78, 71, 13, 10, 26, 10]);
const ebmlSignature = Object.freeze([0x1a, 0x45, 0xdf, 0xa3]);
const imageBrands = new Set(["avif", "avis", "heic", "heix", "hevc", "hevx", "heim", "heis", "hevm", "hevs", "mif1", "msf1"]);
const quickTimeBoxes = new Set(["moov", "mdat", "wide", "free", "skip", "pnot"]);
const unsupported = () => new Error("Choose a JPEG, PNG, HEIC or TIFF photo, or a supported MP4, MOV or WebM video.");
const matches = (bytes, signature) => bytes.length >= signature.length && signature.every((value, index) => bytes[index] === value);
const fourCC = (bytes, offset) => String.fromCharCode(...bytes.subarray(offset, offset + 4));

/** Identify a supported media family from bytes, never an extension/MIME claim.
 * The corresponding real importer still validates/decode-checks its contents. */
export function mediaKindFromHeader(header) {
  const bytes = header instanceof Uint8Array ? header : new Uint8Array(header);
  if (isTiffHeader(bytes) || matches(bytes, pngSignature) || bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return MediaKind.PHOTO;
  }
  if (matches(bytes, ebmlSignature)) return MediaKind.VIDEO;
  if (bytes.length >= 12) {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const size = view.getUint32(0);
    const type = fourCC(bytes, 4);
    if (type === "ftyp" && size >= 16) {
      if (isHeicHeader(bytes)) return MediaKind.PHOTO;
      if (!imageBrands.has(fourCC(bytes, 8))) return MediaKind.VIDEO;
    }
    // Legacy QuickTime can begin without an ftyp box; the demuxer performs the
    // full container check before any existing editor is replaced.
    if (quickTimeBoxes.has(type) && (size === 0 || size >= 8)) return MediaKind.VIDEO;
  }
  throw unsupported();
}

export async function classifyMediaFile(file) {
  if (!(file instanceof Blob) || !file.size) throw unsupported();
  return mediaKindFromHeader(new Uint8Array(await file.slice(0, MediaImportPolicy.HEADER_BYTES).arrayBuffer()));
}
