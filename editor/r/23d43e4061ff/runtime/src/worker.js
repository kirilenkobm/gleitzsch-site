import createDsp from "../wasm/dsp.mjs";
import { GpuRenderer } from "./gpu.js";
import { Axis, SpectralKeys, CodecTapeDefaults, CodecTapeKeys, SpatialKeys, GradeKeys, PhosphorKeys, PhosphorDefaults, PhosphorPolicy, phosphorSize, crtLineSize, RawDamageKeys, rasterBloomSnapshot, rawDamageSnapshot, hasRawDamage, TransmissionKeys, hasTransmission, signalDimensions } from "./model.js";
import { StartupCode, StartupError, checkWorkerCanvas } from "./startup-support.js";
import { normalizedMeltHeight } from "./melt-line.js";
import { PhosphorGpu, phosphorShaderUrl } from "./phosphor-gpu.js";
import { loadAsset } from "./startup-support.js";

let gpu;
let dsp;
let currentSource = null;
let generation = -1;
let staticKey = null;
let spectralKey = null;
let spectralPixels = null;
let spectralOriginal = null;
let spectralMaterialPlan = null;
let spectralProjectedPlan = null;
let projectedKey = null;
let phosphorPrefix = null;
let phosphorGpu = null;
let phosphorGpuFailure = null;
let latestGeneration = -1;
let busy = false;
let pending = null;
let queuedSource = null;
let frozen = null;
let pixelSize = 0;
let pixelPalette = 0;
let meltAmount = null;
let meltHeight = null;
let rawControls = null;
let readoutAmount = null;
let colorBlocksAmount = null;
let tapeActive = false;
let preprocessedPixels = null;

function check(result) {
  if (!result) throw new Error(dsp.UTF8ToString(dsp._web_error()));
}

function parameters(settings) {
  const values = [...SpectralKeys.map((key) => settings[key]), ...TransmissionKeys.map((key) => settings[key])];
  dsp.HEAPF32.set(values, dsp._web_parameters() / 4);
  dsp.HEAPF32.set(PhosphorKeys.map((key) => settings[key] ?? PhosphorDefaults[key]), dsp._web_phosphor_parameters() / 4);
}

function output() {
  const pointer = dsp._web_output();
  return dsp.HEAPU8.subarray(pointer, pointer + currentSource.width * currentSource.height * 4);
}

async function replaceSource(message) {
  const { width, height, pixels, sourceId } = message;
  check(dsp._web_create(width, height, Math.min(width, height)));
  dsp.HEAPU8.set(new Uint8Array(pixels), dsp._web_input());
  if (message.overlay) dsp.HEAPU8.set(new Uint8Array(message.overlay), dsp._web_overlay());
  check(dsp._web_compose(message.exposure ?? 0, message.overlay ? 1 : 0));
  const composed = Uint8Array.from(dsp.HEAPU8.subarray(dsp._web_input(), dsp._web_input() + width * height * 4));
  const resized = !currentSource || currentSource.width !== width || currentSource.height !== height;
  if (resized) await gpu.resize(width, height);
  else { gpu.resetHistory(); gpu.frames = []; gpu.frameCursor = 0; }
  gpu.upload(gpu.original, new Uint8Array(pixels));
  gpu.upload(gpu.composedSource, composed);
  if (resized) gpu.present(gpu.composedSource);
  await gpu.device.queue.onSubmittedWorkDone();
  phosphorGpu?.reset();
  currentSource = { width, height, sourceId, pixels: composed, exposure: message.exposure ?? 0, textLabels: message.textLabels ?? 0 };
  pixelSize = 0;
  meltAmount = null;
  meltHeight = null;
  rawControls = null;
  readoutAmount = null;
  colorBlocksAmount = null;
  tapeActive = false;
  preprocessedPixels = composed;
  staticKey = null;
  spectralKey = null;
  spectralPixels = null;
  spectralOriginal = null;
  spectralMaterialPlan = null;
  spectralProjectedPlan = null;
  projectedKey = null;
  phosphorPrefix = null;
  generation = -1;
  frozen = null;
  postMessage({ kind: "source-ready", sourceId, width, height });
}

// Research-only hook inserted into a hash-verified copy of the editor worker.
// A clip keeps its pipeline between sequential frames. Pixels still invalidate
// every source-derived cache, independently of whether settings have changed.
async function updateMovieSource(message) {
  const { width, height, pixels, sourceId } = message;
  if (!Number.isInteger(width) || !Number.isInteger(height)
    || width < 2 || height < 2 || width > 2048 || height > 2048
    || !(pixels instanceof ArrayBuffer) || pixels.byteLength !== width * height * 4) {
    throw new Error("Invalid moving-video frame.");
  }
  const resized = !currentSource || currentSource.width !== width || currentSource.height !== height;
  const restart = resized || currentSource.sourceId !== sourceId
    || message.resetHistory === true || generation !== message.generation;
  if (restart) {
    check(dsp._web_create(width, height, Math.min(width, height)));
    if (resized) {
      await gpu.resize(width, height);
      // Rotation and another clip can retain the same cell counts while the
      // native response dimensions change. Rebuild copied plans and uploads.
      phosphorGpu?.reset();
      spectralProjectedPlan = null;
      projectedKey = null;
    }
    else {
      gpu.resetHistory();
      gpu.frames = [];
      gpu.frameCursor = 0;
    }
  }
  dsp.HEAPU8.set(new Uint8Array(pixels), dsp._web_input());
  if (message.overlay) {
    if (!(message.overlay instanceof ArrayBuffer) || message.overlay.byteLength !== width * height * 4) {
      throw new Error("Invalid video text overlay.");
    }
    dsp.HEAPU8.set(new Uint8Array(message.overlay), dsp._web_overlay());
  }
  check(dsp._web_compose(message.exposure ?? 0, message.overlay ? 1 : 0));
  const composed = Uint8Array.from(dsp.HEAPU8.subarray(
    dsp._web_input(), dsp._web_input() + width * height * 4));
  gpu.upload(gpu.original, new Uint8Array(pixels));
  gpu.upload(gpu.composedSource, composed);
  currentSource = {
    width, height, sourceId, pixels: composed,
    exposure: message.exposure ?? 0, textLabels: message.textLabels ?? 0,
  };
  pixelSize = -1;
  pixelPalette = -1;
  meltAmount = null;
  meltHeight = null;
  rawControls = null;
  // Keep the previous Readout amount so a moving-frame transition to Off
  // releases its native plan. rawControls=null already invalidates the prefix.
  preprocessedPixels = composed;
  staticKey = null;
  spectralKey = null;
  spectralPixels = null;
  spectralOriginal = null;
  phosphorPrefix = null;
  frozen = null;
  generation = message.generation;
}

async function render(request) {
  if (!currentSource || request.sourceId !== currentSource.sourceId) return;
  const started = performance.now();
  const raw = rawDamageSnapshot(request.settings);
  const colorBlocks = Number.isFinite(request.settings.rawColorBlocks) ? Math.max(0, Math.min(1, request.settings.rawColorBlocks)) : 0;
  const readout = Number.isFinite(request.settings.rawReadout) ? Math.max(0, Math.min(1, request.settings.rawReadout)) : 0;
  const settings = { ...request.settings, ...raw, ...rasterBloomSnapshot(request.settings), rawReadout: readout, rawColorBlocks: colorBlocks, crtLineSize:crtLineSize(request.settings.crtLineSize), phosphorSize:phosphorSize(request.settings.phosphorSize),
    phosphorDrive:PhosphorPolicy.DRIVE, phosphorSoftness:PhosphorPolicy.SOFTNESS,
    screenNoiseVariation:PhosphorPolicy.VARIATION };
  for (const key of CodecTapeKeys) {
    settings[key] = Number.isFinite(settings[key]) ? Math.max(0, Math.min(1, settings[key])) : CodecTapeDefaults[key];
  }
  const moving = request.kind === "movie-frame";
  const tape = [settings.codecRipple, moving && settings.codecRipple > 0 ? settings.codecStability : 0,
    settings.codecImprint, settings.codecOverflow];
  request = { ...request, settings };
  const { axis } = request;
  const artisticPhase = Number.isFinite(request.artisticPhase) ? request.artisticPhase : 0;
  let pixelateMs = 0;
  const amount = settings.melt ?? 0;
  const height = normalizedMeltHeight(request.meltLineHeight ?? settings.meltLineHeight);
  settings.meltLineHeight = height ?? -1;
  if (meltAmount !== amount || meltHeight !== height || readoutAmount !== readout || colorBlocksAmount !== colorBlocks || !rawControls || RawDamageKeys.some(key => rawControls[key] !== raw[key])) {
    if (meltHeight !== height) check(dsp._web_melt_line(height ?? -1));
    check(dsp._web_melt(amount));
    // Restore composed/Melt pixels before every degree edit. RAW zero never
    // enters the processor or allocates its scratch and adds no GPU readback.
    if (colorBlocks > 0 || colorBlocksAmount > 0) check(dsp._web_color_blocks(colorBlocks, request.kind === "movie-frame" ? 1 : 0));
    if (hasRawDamage(raw)) {
      dsp.HEAPF32.set(RawDamageKeys.map(key => raw[key]), dsp._web_raw_parameters() / 4);
      check(dsp._web_raw_process());
    }
    if (readout > 0 || readoutAmount > 0) check(dsp._web_readout(readout, request.kind === "movie-frame" ? 1 : 0));
    const size = currentSource.width * currentSource.height * 4;
    preprocessedPixels = Uint8Array.from(dsp.HEAPU8.subarray(dsp._web_input(), dsp._web_input() + size));
    gpu.upload(gpu.composedSource, preprocessedPixels);
    meltAmount = amount;
    meltHeight = height;
    rawControls = raw;
    readoutAmount = readout;
    colorBlocksAmount = colorBlocks;
    pixelSize = -1;
    staticKey = null;
    spectralKey = null;
  }
  if (pixelSize !== settings.pixelSize || pixelPalette !== (settings.pixelPalette ?? 0)) {
    const pixelateStarted = performance.now();
    const pixels = settings.pixelSize > 0 ? await gpu.read(gpu.pixelate.process(gpu.composedSource, settings.pixelSize, settings.pixelPalette)) : preprocessedPixels;
    dsp.HEAPU8.set(pixels, dsp._web_input());
    check(dsp._web_commit_source());
    pixelSize = settings.pixelSize;
    pixelPalette = settings.pixelPalette ?? 0;
    staticKey = null;
    spectralKey = null;
    pixelateMs = performance.now() - pixelateStarted;
  }
  if (generation !== request.generation) {
    gpu.resetHistory();
    generation = request.generation;
  }
  parameters(settings);
  const transmission = hasTransmission(settings);
  const hasPhosphor = settings.surfaceStructure > 0 || settings.phosphorAmount > 0 || settings.screenNoise > 0;
  let hybridPhosphor = hasPhosphor && phosphorGpu !== null;
  const size = transmission ? signalDimensions(currentSource.width, currentSource.height, settings) : currentSource;
  const key = JSON.stringify([axis, artisticPhase, tape, [...SpectralKeys, ...SpatialKeys, ...GradeKeys, ...PhosphorKeys].map((name) => settings[name]),
    transmission, size.width, size.height]);
  let staticMs = 0;
  if (key !== staticKey) {
    const staticStarted = performance.now();
    // Wrangling supplies the native camera's quiet-SIGNAL FFT motion. Zero
    // Wrangling and legacy fixture requests retain the frozen phase=0 path.
    const cpuKey = JSON.stringify([axis, artisticPhase, tape, hybridPhosphor,
      hybridPhosphor && settings.surfaceStructure > 0,
      [...SpectralKeys, ...(hybridPhosphor ? [] : PhosphorKeys)].map((name) => settings[name])]);
    if (cpuKey !== spectralKey) {
      const active = settings.codecRipple > 0 || settings.codecImprint > 0 || settings.codecOverflow > 0;
      if (active || tapeActive) check(dsp._web_codec_tape(...tape, moving ? 1 : 0));
      tapeActive = active;
      try {
        check((hybridPhosphor ? dsp._web_spectral_gpu : dsp._web_spectral)(axis === Axis.VERTICAL ? 1 : 0, artisticPhase));
      } catch(error) {
        if(!hybridPhosphor)throw error;
        phosphorGpuFailure=String(error.message??error);
        phosphorGpu.destroy();phosphorGpu=null;hybridPhosphor=false;
        spectralMaterialPlan=null;
        phosphorPrefix=null;
        check(dsp._web_spectral(axis===Axis.VERTICAL?1:0,artisticPhase));
      }
      // SIGNAL writes the Wasm output buffer later. Retain only the current
      // CPU result so downstream GPU edits never read that overwritten buffer.
      spectralPixels = Uint8Array.from(output());
      if (hybridPhosphor) {
        spectralOriginal = spectralPixels;
        // Retain immutable copies before later SIGNAL/noise calls can grow or
        // reuse Wasm memory. Strength/optics edits then reuse these exact nodes.
        spectralMaterialPlan = settings.surfaceStructure > 0 ? {
          nodes:dsp.HEAPF32.slice(dsp._web_phosphor_material_nodes()/4,
            dsp._web_phosphor_material_nodes()/4+dsp._web_phosphor_material_node_count()*16),
          offsets:new Uint32Array(dsp.HEAPU8.buffer,dsp._web_phosphor_material_offsets(),
            dsp._web_phosphor_material_offset_count()).slice(),
          indices:new Uint32Array(dsp.HEAPU8.buffer,dsp._web_phosphor_material_indices(),
            dsp._web_phosphor_material_index_count()).slice(),
          tileSize:dsp._web_phosphor_material_tile_size(),
          tileColumns:dsp._web_phosphor_material_tile_columns(),
        } : null;
      }
      spectralKey = cpuKey;
    }
    let phosphorTexture = null;
    if (hybridPhosphor) {
      try {
        const controlsKey = JSON.stringify(PhosphorKeys.map(name => settings[name] ?? PhosphorDefaults[name]));
        if (phosphorPrefix?.source === spectralOriginal && phosphorPrefix.controlsKey === controlsKey) {
          phosphorTexture = phosphorPrefix.texture;
        } else {
          if(settings.phosphorAmount>0){
            const key=Math.fround(settings.phosphorSize);
            if(projectedKey!==key){
              check(dsp._web_phosphor_prepare_regions(key));
              const words=(pointer,count)=>new Uint32Array(dsp.HEAPU8.buffer,pointer,count).slice();
              const coreInfo=words(dsp._web_phosphor_region_info(0),6);
              if(!spectralProjectedPlan||spectralProjectedPlan.columns!==coreInfo[2]||spectralProjectedPlan.rows!==coreInfo[3]){
                const region=index=>{
                  const info=words(dsp._web_phosphor_region_info(index),6);
                  const axis=direction=>({
                    offsets:words(dsp._web_phosphor_region_offsets(index,direction),dsp._web_phosphor_region_offset_count(index,direction)),
                    entries:words(dsp._web_phosphor_region_entries(index,direction),dsp._web_phosphor_region_entry_count(index,direction)),
                  });
                  return {width:info[0],height:info[1],columns:info[2],rows:info[3],firstSpread:info[4],spreadCount:info[5],x:axis(0),y:axis(1)};
                };
                const recipe=(stage,axis)=>{
                  const info=words(dsp._web_phosphor_soft_recipe(stage,axis),5);
                  const pointer=dsp._web_phosphor_soft_weights(stage,axis),count=dsp._web_phosphor_soft_weight_count(stage,axis);
                  return {kind:info[0]===0?'fir':'box3',radius:info[1],radii:Array.from(info.slice(2)),
                    weights:dsp.HEAPF32.slice(pointer/4,pointer/4+count)};
                };
                spectralProjectedPlan={columns:coreInfo[2],rows:coreInfo[3],core:region(0),broad:region(1),
                  softness:{tight:{x:recipe(0,0),y:recipe(0,1)},broad:{x:recipe(1,0),y:recipe(1,1)}},
                  gains:dsp.HEAPF32.slice(dsp._web_phosphor_projected_gains()/4,dsp._web_phosphor_projected_gains()/4+4)};
              }
              projectedKey=key;
            }
          }
          if(settings.screenNoise>0)check(dsp._web_phosphor_prepare_noise());
          const count = currentSource.width * currentSource.height;
          const floats = (pointer, length) => dsp.HEAPF32.subarray(pointer / 4, pointer / 4 + length);
          const noiseFloats=(pointer,length)=>settings.screenNoise>0?floats(pointer,length):new Float32Array();
          const rendered = await phosphorGpu.process({
            width:currentSource.width, height:currentSource.height,
            original:spectralOriginal, materialPlan:spectralMaterialPlan,projectedPlan:settings.phosphorAmount>0?spectralProjectedPlan:null,
            sourceRevision:spectralOriginal,
            controls:settings,
            noise:{ envelope:noiseFloats(dsp._web_phosphor_noise_envelope(), count),
              fine:noiseFloats(dsp._web_phosphor_noise_fine(), count), chroma:noiseFloats(dsp._web_phosphor_noise_chroma(), count * 3) },
            transfer:{ linear:floats(dsp._web_phosphor_linear(), 256), encoded:floats(dsp._web_phosphor_encoded(), 65536) },
          });
          phosphorTexture = rendered.texture;
          // The downstream spatial/grade stages read this texture without
          // modifying it. Keep only the latest source/controls prefix; changing
          // pixels, Phosphor controls or resetting the source replaces it.
          phosphorPrefix = Object.freeze({ source:spectralOriginal, controlsKey, texture:phosphorTexture });
        }
      } catch (error) {
        phosphorGpuFailure = String(error.message ?? error);
        phosphorGpu.destroy();
        phosphorGpu = null;
        hybridPhosphor = false;
        spectralKey = null;
        spectralMaterialPlan = null;
        phosphorPrefix = null;
        check(dsp._web_spectral(axis === Axis.VERTICAL ? 1 : 0, artisticPhase));
        spectralPixels = Uint8Array.from(output());
      }
    } else phosphorPrefix = null;
    const spatial = await gpu.prepareSpatial(phosphorTexture ? null : spectralPixels, settings, size,
      { axis, sourceTexture:phosphorTexture, readback:transmission });
    if (transmission) {
      check(dsp._web_prepare_signal(size.width, size.height));
      dsp.HEAPU8.set(spatial, dsp._web_signal_input());
      check(dsp._web_commit_signal());
    }
    staticKey = key;
    staticMs = performance.now() - staticStarted;
  }
  const signalStarted = performance.now();
  if (transmission) check(dsp._web_signal(request.time, 1337));
  const signalMs = performance.now() - signalStarted;
  // A new import/settings generation can arrive while the spatial readback awaits.
  if (request.generation !== latestGeneration || queuedSource) return;
  frozen = null;
  const frame = gpu.render(transmission ? output() : null, settings, request);
  await gpu.device.queue.onSubmittedWorkDone();
  if (request.generation !== latestGeneration || queuedSource) return;
  const moviePixels = request.kind === "movie-frame" ? await gpu.read(frame.texture) : null;
  if (request.generation !== latestGeneration || queuedSource) return;
  postMessage({ kind: moviePixels ? "movie-presented" : "presented",
    pixels: moviePixels?.buffer, width: currentSource.width, height: currentSource.height,
    sourceId: frame.sourceId, frameId: frame.frameId,
    generation: frame.generation, time: frame.time, settings: frame.settings,
    recipe: frame.recipe,
    wanderTime: frame.wanderTime, playbackSpeed: frame.playbackSpeed, pixelateMs,
    artisticPhase,
    composition: { exposure: currentSource.exposure, textLabels: currentSource.textLabels, meltLineHeight: height },
    totalMs: performance.now() - started, signalMs, staticMs,
    phosphorBackend:hasPhosphor ? (hybridPhosphor ? "gpu" : "cpu") : "off", phosphorGpuFailure,
    phosphorOptics:hybridPhosphor?phosphorGpu.lastOptics:null,
    // WASM heap plus bounded Corona/Raster Bloom scratch; other GPU resources are not included.
    memoryBytes: dsp.HEAPU8.byteLength + (gpu.corona?.allocatedBytes ?? 0) + (gpu.rasterBloom?.allocatedBytes ?? 0) }, moviePixels ? [moviePixels.buffer] : []);
}

async function drain() {
  if (busy || !gpu || !dsp) return;
  busy = true;
  let activeMessage = null;
  try {
    if (queuedSource) {
      const source = queuedSource;
      activeMessage = source;
      queuedSource = null;
      await replaceSource(source);
    } else if (pending) {
      const message = pending;
      activeMessage = message;
      pending = null;
      if (message.kind === "render" || message.kind === "movie-frame") {
        if (message.kind === "movie-frame") await updateMovieSource(message);
        await render(message);
      }
      else if (message.kind === "original") {
        gpu.present(gpu.original);
        await gpu.device.queue.onSubmittedWorkDone();
        postMessage({ kind: "original", commandId: message.commandId });
      } else if (message.kind === "freeze" || message.kind === "save") {
        frozen = gpu.freeze(message.frameId);
        if (message.effectMix !== undefined && message.effectMix !== frozen.settings.effectMix) {
          const settings = { ...frozen.settings, effectMix: message.effectMix };
          frozen = gpu.remix(frozen.frameId, settings, { ...frozen, settings,
            generation: message.generation, frameId: message.mixedFrameId });
        }
        await gpu.device.queue.onSubmittedWorkDone();
        postMessage({ kind: "frozen", frameId: frozen.frameId, commandId: message.commandId,
          time: frozen.time, settings: frozen.settings, recipe: frozen.recipe, artisticPhase: frozen.artisticPhase ?? 0 });
        if (message.kind === "save") {
          const pixels = await gpu.read(frozen.texture);
          const canvas = new OffscreenCanvas(currentSource.width, currentSource.height);
          canvas.getContext("2d").putImageData(new ImageData(
            new Uint8ClampedArray(pixels.buffer), currentSource.width, currentSource.height), 0, 0);
          const blob = await canvas.convertToBlob({ type: "image/png" });
          const digest = await crypto.subtle.digest("SHA-256", pixels);
          const pixelHash = [...new Uint8Array(digest)].map((v) => v.toString(16).padStart(2, "0")).join("");
          postMessage({ kind: "saved", commandId: message.commandId, blob, frameId: frozen.frameId,
            width: currentSource.width, height: currentSource.height, pixelHash });
        }
      }
    }
  } catch (error) {
    pending = null;
    postMessage({ kind: "error", message: error.message ?? String(error), fatal: !!gpu?.lost,
      frameId: activeMessage?.frameId, sourceId: activeMessage?.sourceId ?? currentSource?.sourceId, generation: activeMessage?.generation });
  } finally {
    busy = false;
    postMessage({ kind: "idle" });
    if (queuedSource || pending) void drain();
  }
}

self.onmessage = async ({ data: message }) => {
  try {
    if (message.kind === "init") {
      await checkWorkerCanvas();
      [gpu, dsp] = await Promise.all([GpuRenderer.create(message.canvas), createDsp()]);
      if (gpu.lost) throw new StartupError(StartupCode.GRAPHICS, gpu.lost);
      try {
        const shader = await loadAsset(phosphorShaderUrl, "text");
        const policy=new Uint32Array(dsp.HEAPU8.buffer,dsp._web_phosphor_gpu_policy(),3);
        phosphorGpu = await PhosphorGpu.create(gpu.device, shader,{policy:{
          materialTileSize:policy[0],nodeFloatStride:policy[1],blurChunkLength:policy[2],
        }});
      } catch (error) {
        phosphorGpuFailure = String(error.message ?? error);
      }
      gpu.device.lost.then((info) => postMessage({ kind: "error", fatal: true,
        message: info.message || "The graphics device became unavailable. Reload the editor to restart." }));
      postMessage({ kind: "ready", adapter: gpu.adapter });
      void drain();
    } else if (message.kind === "movie-frame") {
      if (busy || pending || queuedSource) {
        throw new Error("Wait for the previous video frame before submitting another.");
      }
      latestGeneration = message.generation;
      pending = message;
      void drain();
    } else if (message.kind === "source") {
      latestGeneration = message.generation;
      pending = null;
      queuedSource = message;
      void drain();
    } else if (message.kind === "invalidate") {
      latestGeneration = message.generation;
      pending = null;
      // Wet/Dry invalidates stale presentation, not the underlying wet history.
      if (message.preserveHistory && generation >= 0) generation = message.generation;
    } else if (message.kind === "render") {
      latestGeneration = message.generation;
      pending = message;
      void drain();
    } else if (["freeze", "save", "original"].includes(message.kind)) {
      latestGeneration = message.generation;
      pending = message;
      void drain();
    }
  } catch (error) {
    postMessage({ kind: "error", message: error.message ?? String(error), code: error.code ?? StartupCode.ENGINE,
      frameId: message.frameId, generation: message.generation, sourceId: message.sourceId });
  }
};
