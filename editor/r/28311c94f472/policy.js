export const VideoPolicy = Object.freeze({
  MAX_SECONDS: 600,
  MAX_INPUT_BYTES: 2 * 1024 ** 3,
  SHORT_EDGE: 720,
  LONG_EDGE: 2048,
  FPS: 30,
  BITRATE: 3_000_000,
  MAX_OUTPUT_BYTES: 256 * 1024 ** 2,
});

export const Phase = Object.freeze({
  EMPTY: "empty", LOADING: "loading", PLAYING: "playing", PAUSED: "paused",
  EXPORTING: "exporting", ERROR: "error",
});

export function validateDuration(duration) {
  if (!Number.isFinite(duration) || duration <= 0 || duration > VideoPolicy.MAX_SECONDS) {
    throw new Error("Choose a video up to 10 minutes long with a readable duration.");
  }
  return duration;
}

export function workingSize(width, height) {
  if (!Number.isFinite(width) || !Number.isFinite(height) || width < 2 || height < 2) {
    throw new Error("This video has no usable picture size.");
  }
  const scale = Math.min(1, VideoPolicy.SHORT_EDGE / Math.min(width, height),
    VideoPolicy.LONG_EDGE / Math.max(width, height));
  if (Math.min(width, height) * scale < 2) {
    throw new Error("This video's picture size is too narrow to process.");
  }
  // Even dimensions for H.264 4:2:0, without enlarging the input.
  return Object.freeze({ width: Math.max(2, Math.floor(width * scale / 2) * 2),
    height: Math.max(2, Math.floor(height * scale / 2) * 2) });
}

export function frameTime(index) { return index / VideoPolicy.FPS; }

export function seedString() {
  const words = crypto.getRandomValues(new Uint32Array(2));
  return ((BigInt(words[0]) << 32n) | BigInt(words[1])).toString();
}
