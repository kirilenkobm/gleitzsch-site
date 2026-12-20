export function isTiffHeader(bytes) {
  if (bytes.length < 4) return false;
  const little = bytes[0] === 0x49 && bytes[1] === 0x49;
  if (!little && !(bytes[0] === 0x4d && bytes[1] === 0x4d)) return false;
  const magic = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint16(2, little);
  return magic === 42 || magic === 43; // Classic TIFF or BigTIFF
}

const failure = "Cannot read this TIFF photo. Choose another photo or a JPEG or PNG copy.";

// Load with the application, so selecting a TIFF does not signal an import to
// the host. The unified editor validates in the parent, never in both panes.
function startDecoder() {
  try {
    const worker = new Worker(new URL("./tiff-worker.js", import.meta.url), { type: "module" });
    worker.onerror = () => {
      worker.terminate();
      if (decoder === worker) decoder = null;
    };
    return worker;
  } catch {
    return null;
  }
}

let decoder = typeof window !== "undefined" && window === window.top ? startDecoder() : null;

export function openTiff(file) {
  return new Promise((resolve, reject) => {
    const worker = decoder;
    if (!worker) return reject(new Error(failure));
    const { port1, port2 } = new MessageChannel();
    const finish = (photo, error) => {
      clearTimeout(timer);
      worker.removeEventListener("error", failed);
      port1.close();
      if (photo) resolve(photo);
      else reject(new Error(error || failure));
    };
    const failed = () => finish(null);
    const timer = setTimeout(() => {
      worker.terminate();
      if (worker === decoder) decoder = startDecoder();
      failed();
    }, 45000);
    worker.addEventListener("error", failed);
    port1.onmessage = ({ data }) => finish(data.photo, data.error);
    port1.onmessageerror = failed;
    worker.postMessage(file, [port2]);
  });
}
