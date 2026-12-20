import createTiff from "../wasm/tiff.mjs";
import { workingSize } from "./photo-size.js";

// Only compiled code survives a request. Each file gets a fresh bounded heap.
const program = fetch(new URL("../wasm/tiff.wasm", import.meta.url))
  .then(async response => response.ok ? WebAssembly.compile(await response.arrayBuffer()) : null)
  .catch(() => null);

async function decode(file) {
  const module = await program;
  if (!module) return {};
  const wasm = await createTiff({
    instantiateWasm(imports, ready) { ready(new WebAssembly.Instance(module, imports)); },
  });
  const input = wasm._malloc(file.size);
  if (!input) return {};
  const reader = file.stream().getReader();
  let offset = 0;
  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    if (value.byteLength > file.size - offset) return {};
    wasm.HEAPU8.set(value, input + offset);
    offset += value.byteLength;
  }
  if (offset !== file.size) return {};
  const header = wasm._tiff_open(input, offset);
  if (!header) return {};
  const originalWidth = wasm.HEAPU32[header / 4], originalHeight = wasm.HEAPU32[header / 4 + 1];
  let size;
  try {
    size = workingSize(originalWidth, originalHeight);
  } catch (error) {
    return { error: error.message };
  }
  const output = wasm._tiff_decode(size.width, size.height);
  if (!output) return {};
  const pixels = new Uint8ClampedArray(wasm.HEAPU8.buffer, output, size.width * size.height * 4).slice();
  return { photo: { ...size, pixels, originalWidth, originalHeight, format: "TIFF" } };
}

self.onmessage = async ({ data, ports: [reply] }) => {
  try {
    const result = await decode(data);
    reply.postMessage(result, result.photo ? [result.photo.pixels.buffer] : []);
  } catch {
    reply.postMessage({});
  } finally {
    reply.close();
  }
};
