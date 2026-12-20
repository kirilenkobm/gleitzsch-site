export const ImportLimits = Object.freeze({ BYTES: 128 * 1024 * 1024, PIXELS: 120_000_000, EDGE: 65_536, HEADER: 4 * 1024 * 1024 });

export function workingSize(width, height) {
  if (!Number.isInteger(width) || !Number.isInteger(height) || Math.min(width, height) < 2
    || Math.max(width, height) > ImportLimits.EDGE || width > ImportLimits.PIXELS / height) {
    throw new Error("This photo is too large. Choose a smaller copy (up to 120 megapixels).");
  }
  const scale = Math.min(1, 720 / Math.min(width, height), 2048 / Math.max(width, height));
  const size = { width: Math.floor(width * scale), height: Math.floor(height * scale) };
  if (Math.min(size.width, size.height) < 2) throw new Error("This photo is too narrow. Choose another crop.");
  return size;
}
