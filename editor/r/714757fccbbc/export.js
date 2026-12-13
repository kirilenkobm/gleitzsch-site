import {
  Input, BlobSource, MP4, QTFF, WEBM, MATROSKA, CanvasSink, CanvasSource,
  Output, Mp4OutputFormat, StreamTarget, Quality, canEncodeVideo,
  EncodedPacketSink, EncodedAudioPacketSource, AudioSampleSink, AudioSampleSource,
  canEncodeAudio,
} from "./vendor/mediabunny.mjs";
import { VideoPolicy, validateDuration, workingSize } from "./policy.js";

const OutputPolicy = Object.freeze({ AUDIO_BITRATE: 128_000, BLOCK_BYTES: 64 * 1024 });

function checkAbort(signal) {
  if (signal?.aborted) throw new DOMException("Export cancelled.", "AbortError");
}

function openInput(file) {
  if (!(file instanceof Blob) || !file.size || file.size > VideoPolicy.MAX_INPUT_BYTES) {
    throw new Error("Choose a video file smaller than 2 GiB.");
  }
  // Deliberately exclude remote/HLS/playlist sources. Only this local Blob is read.
  return new Input({ source: new BlobSource(file), formats: [MP4, QTFF, WEBM, MATROSKA] });
}

async function readInfo(input) {
  const video = await input.getPrimaryVideoTrack();
  if (!video) throw new Error("This file has no video track.");
  const metadataDuration = await input.getDurationFromMetadata();
  if (metadataDuration !== null) validateDuration(metadataDuration);
  const duration = await input.computeDuration();
  validateDuration(duration);
  const originalWidth = await video.getDisplayWidth();
  const originalHeight = await video.getDisplayHeight();
  if (!Number.isFinite(originalWidth) || !Number.isFinite(originalHeight)
    || originalWidth < 2 || originalHeight < 2 || Math.max(originalWidth, originalHeight) > 16384) {
    throw new Error("This video's frame dimensions are not supported.");
  }
  if (!await video.canDecode()) throw new Error("This browser cannot decode this video's codec. Try an H.264 MP4.");
  const audioTracks = await input.getAudioTracks();
  const audioCodec = audioTracks.length ? await audioTracks[0].getCodec() : null;
  return {
    video, audioTracks,
    info: Object.freeze({ duration, originalWidth, originalHeight,
      ...workingSize(originalWidth, originalHeight), hasAudio: audioTracks.length > 0,
      audioTracks: audioTracks.length, audioCodec }),
  };
}

export async function inspectClip(file) {
  const input = openInput(file);
  try {
    return (await readInfo(input)).info;
  } finally {
    input.dispose();
  }
}

// A seekable target with a hard retained-byte bound, including late MP4 headers.
// Blocks avoid keeping duplicate full encoded buffers or accumulating unbounded
// write objects. This does not bound browser decoder/encoder/GPU allocations.
class BoundedTarget {
  constructor(limit) {
    this.limit = limit;
    this.blocks = [];
    this.length = 0;
    this.target = new StreamTarget(new WritableStream({
      write: ({ data, position }) => this.write(data, position),
    }), { chunked: true, chunkSize: 1024 * 1024 });
  }

  write(data, position) {
    if (!Number.isSafeInteger(position) || position < 0 || position + data.byteLength > this.limit) {
      throw new Error("The processed video exceeds 256 MiB. Choose a shorter or smaller source.");
    }
    const requiredBlocks = Math.ceil((position + data.byteLength) / OutputPolicy.BLOCK_BYTES);
    while (this.blocks.length < requiredBlocks) this.blocks.push(new Uint8Array(OutputPolicy.BLOCK_BYTES));
    let offset = 0;
    while (offset < data.byteLength) {
      const cursor = position + offset;
      const blockIndex = Math.floor(cursor / OutputPolicy.BLOCK_BYTES);
      const blockOffset = cursor % OutputPolicy.BLOCK_BYTES;
      const count = Math.min(data.byteLength - offset, OutputPolicy.BLOCK_BYTES - blockOffset);
      this.blocks[blockIndex].set(data.subarray(offset, offset + count), blockOffset);
      offset += count;
    }
    this.length = Math.max(this.length, position + data.byteLength);
  }

  blob() {
    const parts = this.blocks.map((block, index) => block.subarray(0,
      Math.min(OutputPolicy.BLOCK_BYTES, this.length - index * OutputPolicy.BLOCK_BYTES)));
    return new Blob(parts, { type: "video/mp4" });
  }

  clear() {
    this.blocks = [];
    this.length = 0;
  }
}

async function prepareAudio(input, tracks, muted) {
  if (muted || !tracks.length) return null;
  if (tracks.length !== 1) throw new Error("This trial supports one soundtrack. Choose Export without sound for this file.");
  const track = tracks[0];
  const codec = await track.getCodec();
  if (codec === "aac") {
    const config = await track.getDecoderConfig();
    if (!config) throw new Error("The original AAC soundtrack could not be read. Choose Export without sound.");
    return { source: new EncodedAudioPacketSource("aac"),
      iterator: new EncodedPacketSink(track).packets(), config, passthrough: true };
  }
  const channels = await track.getNumberOfChannels();
  const sampleRate = await track.getSampleRate();
  if (!await track.canDecode() || !await canEncodeAudio("aac", { numberOfChannels: channels,
    sampleRate, quality: new Quality({ bitrate: OutputPolicy.AUDIO_BITRATE }) })) {
    throw new Error("This browser cannot preserve this soundtrack as AAC. Choose Export without sound.");
  }
  return { source: new AudioSampleSource({ codec: "aac",
    quality: new Quality({ bitrate: OutputPolicy.AUDIO_BITRATE }) }),
    iterator: new AudioSampleSink(track).samples(), passthrough: false };
}

/** Sequential, timestamped export. The renderer receives exactly one frame at
 * a time and returns its completed canvas. No real-time recorder is involved. */
export async function exportClip({ file, width, height, duration, renderFrame,
  signal, onProgress = () => {}, muted = false, rotation = 0 }) {
  checkAbort(signal);
  const input = openInput(file);
  const target = new BoundedTarget(VideoPolicy.MAX_OUTPUT_BYTES);
  let output = null;
  let audio = null;
  let audioNext = null;
  let frameIterator = null;
  let finalized = false;
  const cancel = () => {
    input.dispose();
    if (output && output.state !== "finalized") output.cancel().catch(() => {});
  };
  signal?.addEventListener("abort", cancel, { once: true });

  try {
    const metadata = await readInfo(input);
    checkAbort(signal);
    validateDuration(duration);
    if (Math.abs(duration - metadata.info.duration) > 0.001 || width !== metadata.info.width
      || height !== metadata.info.height) throw new Error("The video changed. Open it again before exporting.");
    if (!Number.isInteger(rotation) || rotation < 0 || rotation > 3) throw new Error("Invalid video rotation.");
    const outputGeometry = Object.freeze(rotation % 2 ? { width: height, height: width } : { width, height });
    if (!await canEncodeVideo("avc", { ...outputGeometry, frameRate: VideoPolicy.FPS,
      quality: new Quality({ bitrate: VideoPolicy.BITRATE }) })) {
      throw new Error("H.264 MP4 export is unavailable in this browser.");
    }
    audio = await prepareAudio(input, metadata.audioTracks, muted);
    checkAbort(signal);
    const canvas = document.createElement("canvas");
    canvas.width = outputGeometry.width;
    canvas.height = outputGeometry.height;
    const context = canvas.getContext("2d", { alpha: false });
    if (!context) throw new Error("The export canvas could not be created.");
    const decodedCanvas = document.createElement("canvas");
    decodedCanvas.width = width;
    decodedCanvas.height = height;
    const decodedContext = decodedCanvas.getContext("2d", { alpha: false, willReadFrequently: true });
    if (!decodedContext) throw new Error("The video input canvas could not be created.");
    const videoSource = new CanvasSource(canvas, { codec: "avc",
      quality: new Quality({ bitrate: VideoPolicy.BITRATE }), keyFrameInterval: 2 });
    output = new Output({ target: target.target, format: new Mp4OutputFormat({ fastStart: false }) });
    // No source metadata tags, names, locations, artwork or attachments are copied.
    output.addVideoTrack(videoSource);
    if (audio) output.addAudioTrack(audio.source);
    await output.start();
    const count = Math.ceil(duration * VideoPolicy.FPS);
    const times = (function* () {
      for (let frame = 0; frame < count; frame++) yield frame / VideoPolicy.FPS;
    })();
    const sink = new CanvasSink(metadata.video, { width, height, fit: "fill", poolSize: 1, alpha: false });
    frameIterator = sink.canvasesAtTimestamps(times);
    if (audio) audioNext = await audio.iterator.next();
    let audioConfigSent = false;

    const addAudioUntil = async until => {
      while (audio && audioNext && !audioNext.done && audioNext.value.timestamp < until) {
        checkAbort(signal);
        const sample = audioNext.value;
        try {
          if (sample.timestamp + sample.duration > 0) {
            if (audio.passthrough) {
              await audio.source.add(sample, audioConfigSent ? undefined : { decoderConfig: audio.config });
              audioConfigSent = true;
            } else await audio.source.add(sample);
          }
        } finally {
          if (!audio.passthrough) sample.close();
          audioNext = null;
        }
        checkAbort(signal);
        audioNext = await audio.iterator.next();
      }
    };

    onProgress(0);
    for (let frameIndex = 0; frameIndex < count; frameIndex++) {
      checkAbort(signal);
      const result = await frameIterator.next();
      if (result.done) throw new Error("The video decoder stopped before the final frame.");
      const wrapped = result.value;
      decodedContext.fillStyle = "black";
      decodedContext.fillRect(0, 0, width, height);
      if (wrapped) decodedContext.drawImage(wrapped.canvas, 0, 0, width, height);
      const time = frameIndex / VideoPolicy.FPS;
      const frameDuration = Math.min(1 / VideoPolicy.FPS, duration - time);
      const pixels = decodedContext.getImageData(0, 0, width, height).data;
      const rendered = await renderFrame(Object.freeze({ pixels, width, height, time,
        frameIndex, resetHistory: frameIndex === 0 }));
      checkAbort(signal);
      context.drawImage(rendered, 0, 0, outputGeometry.width, outputGeometry.height);
      await videoSource.add(time, frameDuration, { keyFrame: frameIndex % (VideoPolicy.FPS * 2) === 0 });
      await addAudioUntil(time + frameDuration);
      onProgress((frameIndex + 1) / count * 0.98);
    }
    videoSource.close();
    await addAudioUntil(duration + 0.000001);
    audio?.source.close();
    checkAbort(signal);
    await output.finalize();
    finalized = true;
    checkAbort(signal);
    if (!target.length) throw new Error("The encoder produced an empty video.");
    const blob = target.blob();
    onProgress(1);
    return blob;
  } catch (error) {
    checkAbort(signal);
    throw error;
  } finally {
    signal?.removeEventListener("abort", cancel);
    if (audioNext && !audioNext.done && audio && !audio.passthrough) audioNext.value.close();
    await frameIterator?.return().catch(() => {});
    await audio?.iterator.return().catch(() => {});
    input.dispose();
    if (output && !finalized) await output.cancel().catch(() => {});
    target.clear();
  }
}
