import { defaults, Axis, normalizedSettings } from "./runtime/src/model.js";
import { TapTempo } from "./runtime/src/random-tempo.js";
import { RandomSettingsStore } from "./runtime/src/random-settings-store.js";
import { VideoEffectPlan, VideoRecipeMode, selectPreset } from "./plan.js";
import { VideoEditorUI } from "./ui.js";
import { inspectClip, exportClip } from "./export.js";
import { Phase, VideoPolicy, seedString } from "./policy.js";
import { MediaKind, MediaMessage } from "./media-policy.js";

const $ = id => document.getElementById(id);
const video = $("source");
const canvas = $("preview");
const context = canvas.getContext("2d", { alpha: false, colorSpace: "srgb" });
const scratch = new OffscreenCanvas(2, 2);
const reader = scratch.getContext("2d", { willReadFrequently: true, colorSpace: "srgb" });
let randomStore;
try { randomStore = new RandomSettingsStore(window.localStorage); }
catch { randomStore = new RandomSettingsStore(null); }
const savedRandom = randomStore.load();
const tapTempo = new TapTempo();
const state = { phase: Phase.EMPTY, ready: false, clip: null, seed: seedString(), loops: 0,
  frame: null, exportProgress: 0, retainedDownload: false, rendered: 0,
  settings: {}, preset: null, recipeMode: VideoRecipeMode.RANDOM, preferences: savedRandom.preferences, tempo: savedRandom.tempo,
  speed: 80, exposure: 0, axis: Axis.VERTICAL, rotation: 0, original: false, meltLineHeight: null };
let controls, presets, build, worker, plan, ui, clipUrl, downloadUrl, abortExport;
let epoch = 0, importSerial = 0, frameId = 0, generation = 0, pendingRender = null, frameCallback = null;
let resetNext = true, lastTime = -1, sourceId = null, disposed = false;
let compositionTimer = null;
let overlay = null;
let bridgeState = null;
let bridgeImportSerial = 0;
const rotationSource = new OffscreenCanvas(2, 2);
const rotationSourceContext = rotationSource.getContext("2d", { willReadFrequently: true });
const rotationOutput = new OffscreenCanvas(2, 2);
const rotationOutputContext = rotationOutput.getContext("2d", { willReadFrequently: true });

function mediaPost(kind, payload = {}) {
  if (window.parent !== window) window.parent.postMessage({ kind, media: MediaKind.VIDEO, ...payload }, location.origin);
}

function mediaCanOpen() {
  return state.ready && !disposed && ![Phase.LOADING, Phase.EXPORTING].includes(state.phase);
}

function requestMediaPicker() {
  if (!mediaCanOpen()) return;
  if (window.parent === window) $("file").click();
  else mediaPost(MediaMessage.REQUEST_OPEN);
}

function routeMediaFile(file) {
  if (!file || !mediaCanOpen()) return;
  if (window.parent === window) void openFile(file);
  else mediaPost(MediaMessage.DROP, { file });
}

function tell(message, error = false) {
  $("status").textContent = message;
  $("status").classList.toggle("error", error);
}

function diagnosticSnapshot() {
  const clip = state.clip;
  return { phase: state.phase, ready: state.ready,
    clip: clip ? { duration: clip.duration, width: clip.width, height: clip.height, hasAudio: clip.hasAudio } : null,
    seed: state.seed, loops: state.loops, frame: state.frame, exportProgress: state.exportProgress,
    retainedDownload: state.retainedDownload, rendered: state.rendered,
    recipeMode: state.recipeMode, preset: state.preset, settings: state.settings,
    speed: state.speed, tempo: state.tempo, exposure: state.exposure, axis: state.axis, rotation: state.rotation,
    original: state.original, textLabels: overlay?.labels.length ?? 0,
    version: build?.version, baseBuild: build?.parentBuildId };
}

function update() {
  const busy = state.phase === Phase.LOADING || state.phase === Phase.EXPORTING;
  const usable = state.ready && !!state.clip && !busy;
  document.querySelectorAll(".open-video").forEach(button => { button.disabled = !state.ready || busy; });
  $("file").disabled = !state.ready || busy;
  $("play").disabled = !usable;
  $("sound").disabled = !usable || !state.clip?.hasAudio;
  $("download").disabled = !usable || state.original;
  $("download").hidden = state.phase === Phase.EXPORTING;
  $("cancel").hidden = state.phase !== Phase.EXPORTING;
  $("cancel").disabled = state.phase !== Phase.EXPORTING;
  $("progress").hidden = state.phase !== Phase.EXPORTING;
  $("progress").value = state.exportProgress;
  $("play").textContent = state.phase === Phase.PLAYING ? "Ⅱ Pause" : "▷ Continue";
  $("play").setAttribute("aria-label", state.phase === Phase.PLAYING ? "Pause video" : "Play video");
  $("position").textContent = `${clock(state.frame?.time ?? 0)} / ${clock(state.clip?.duration ?? 0)}`;
  $("diagnostics").textContent = JSON.stringify(diagnosticSnapshot(), null, 2);
  $("version").textContent = `GLEITZSCH ${build?.version ?? ""} · VIDEO`;
  const size = outputSize();
  ui?.update({ ready: state.ready, busy, hasClip: !!state.clip, playing: state.phase === Phase.PLAYING,
    settings: state.settings, preset: state.preset, random: state.recipeMode === VideoRecipeMode.RANDOM,
    randomPreferences: state.preferences, tempo: state.tempo, speed: state.speed, exposure: state.exposure,
    width: size.width, height: size.height, frame: state.frame, original: state.original,
    exporting: state.phase === Phase.EXPORTING, hasAudio: state.clip?.hasAudio ?? false,
    loading: state.phase === Phase.LOADING, meltLineHeight: state.meltLineHeight ??
      (state.frame?.settings?.meltLineHeight >= 0 ? state.frame.settings.meltLineHeight : null), axis: state.axis });
  const bridge = { ready: state.ready, busy: busy || !state.ready };
  const key = JSON.stringify(bridge);
  if (key !== bridgeState) { bridgeState = key; mediaPost(MediaMessage.STATE, bridge); }
}

function clock(time) {
  const n = Math.max(0, Math.floor(time));
  return `${String(Math.floor(n / 60)).padStart(2, "0")}:${String(n % 60).padStart(2, "0")}`;
}

function clearDownload() {
  if (downloadUrl) URL.revokeObjectURL(downloadUrl);
  downloadUrl = null;
  state.retainedDownload = false;
  $("download-again").removeAttribute("href");
  $("download-again").hidden = true;
}

function buildPlan({ preserveTiming = false } = {}) {
  return new VideoEffectPlan({ controls, mode: state.recipeMode, settings: state.settings,
    seed: state.seed, preferences: state.preferences, tempo: state.tempo,
    timing: preserveTiming ? plan?.selection.timing : undefined, speed: state.speed,
    presetId: state.preset, axis: state.axis });
}

function outputSize(rotation = state.rotation) {
  if (!state.clip) return { width: 0, height: 0 };
  return rotation % 2 ? { width: state.clip.height, height: state.clip.width }
    : { width: state.clip.width, height: state.clip.height };
}

function compositionSnapshot(original = state.original) {
  return Object.freeze({ rotation: state.rotation, exposure: original ? 0 : state.exposure,
    overlay: original ? null : overlay, meltLineHeight: state.meltLineHeight, original });
}

function rotateFrame(snapshot, rotation) {
  if (!rotation) return snapshot;
  const sourceSize = { width: snapshot.width, height: snapshot.height };
  const size = rotation % 2 ? { width: snapshot.height, height: snapshot.width } : sourceSize;
  rotationSource.width = sourceSize.width;
  rotationSource.height = sourceSize.height;
  rotationSourceContext.putImageData(new ImageData(snapshot.pixels, sourceSize.width, sourceSize.height), 0, 0);
  rotationOutput.width = size.width;
  rotationOutput.height = size.height;
  rotationOutputContext.translate(size.width / 2, size.height / 2);
  rotationOutputContext.rotate(rotation * Math.PI / 2);
  rotationOutputContext.drawImage(rotationSource, -sourceSize.width / 2, -sourceSize.height / 2);
  return Object.freeze({ ...snapshot, ...size,
    pixels: rotationOutputContext.getImageData(0, 0, size.width, size.height).data });
}

function selectionEditable() {
  return state.ready && ![Phase.LOADING, Phase.EXPORTING].includes(state.phase) && !state.original;
}

function editable() {
  return selectionEditable() && !!state.clip;
}

async function redrawCurrent({ rebuild = false, reset = true, preservePresentedFrame = false } = {}) {
  if (!state.clip || disposed || [Phase.LOADING, Phase.EXPORTING].includes(state.phase)) return;
  if (rebuild) plan = buildPlan({ preserveTiming: true });
  const autoplay = state.phase === Phase.PLAYING;
  stopPreview();
  const activeEpoch = epoch;
  await drainRender();
  if (activeEpoch !== epoch) return;
  const held = !autoplay && preservePresentedFrame ? state.frame : null;
  const time = held?.time ?? video.currentTime;
  if (held) {
    if (video.seeking) await mediaEvent("seeked", () => {});
    if (activeEpoch !== epoch) return;
    if (video.currentTime !== time) await mediaEvent("seeked", () => { video.currentTime = time; });
    if (activeEpoch !== epoch) return;
  }
  if (reset) { generation++; resetNext = true; }
  await presentPreview(time, activeEpoch, held?.frameId);
  if (activeEpoch !== epoch) return;
  state.phase = autoplay ? Phase.PLAYING : Phase.PAUSED;
  if (autoplay && !document.hidden) { await video.play(); schedulePreview(activeEpoch); }
  update();
}

function changeSettings(values, preset = null) {
  if (!selectionEditable()) return;
  state.settings = normalizedSettings(values, controls);
  state.preset = preset;
  state.recipeMode = preset ? VideoRecipeMode.PRESET : VideoRecipeMode.CUSTOM;
  if (state.clip) void redrawCurrent({ rebuild: true }).catch(failPreview);
  else update();
}

function changeEffectMix(value) {
  if (!selectionEditable()) return;
  state.settings = normalizedSettings({ ...state.settings, effectMix: value }, controls);
  if (plan) plan = plan.withEffectMix(state.settings.effectMix);
  if (state.clip) void redrawCurrent({ reset: false, preservePresentedFrame: true }).catch(failPreview);
  else update();
}

function choosePreset(id) {
  if (!selectionEditable()) return;
  const preset = id === "original" ? { id: "original" } : presets.find(value => value.id === id);
  const values = selectPreset({ preset, controls, current: state.frame?.settings ?? state.settings });
  changeSettings(values, id);
}

function chooseCustom() {
  if (!selectionEditable()) return;
  const values = state.frame?.settings ?? state.settings;
  changeSettings({ ...values, wander: 0 });
}

function chooseRandom() {
  if (!selectionEditable() || state.recipeMode === VideoRecipeMode.RANDOM) return;
  state.settings = { ...(state.frame?.settings ?? state.settings), pixelSize: 0, wander: 0 };
  state.preset = null;
  state.recipeMode = VideoRecipeMode.RANDOM;
  if (state.clip) void restart({ newPlan: true }).catch(failPreview);
  else update();
}

function reroll() {
  if (!editable() || state.recipeMode !== VideoRecipeMode.RANDOM) return;
  state.seed = seedString();
  state.loops = 0;
  plan = plan.reroll(state.seed);
  void restart().catch(failPreview);
}

function changeTempo(changes, synchronize = false) {
  if (!selectionEditable() || state.recipeMode !== VideoRecipeMode.RANDOM) return;
  const next = state.tempo.with(changes);
  const mediaTime = video.currentTime;
  if (plan) plan = plan.withTempo(next, mediaTime, synchronize);
  state.tempo = next;
  randomStore.save(state.preferences, state.tempo);
  if (state.clip) void redrawCurrent({ reset: false }).catch(failPreview);
  else update();
}

function tap() {
  if (!selectionEditable() || state.recipeMode !== VideoRecipeMode.RANDOM) return;
  const result = tapTempo.tap(performance.now() / 1000);
  if (!result.accepted) return;
  changeTempo(result.bpm === null ? {} : { bpm: result.bpm }, true);
}

function recompose() {
  if (!editable()) return;
  overlay = ui.overlaySnapshot();
  clearTimeout(compositionTimer);
  compositionTimer = setTimeout(() => void redrawCurrent().catch(failPreview), 100);
}

function stopPreview() {
  epoch++;
  video.pause();
  if (frameCallback !== null) {
    if (typeof video.cancelVideoFrameCallback === "function") video.cancelVideoFrameCallback(frameCallback);
    else cancelAnimationFrame(frameCallback);
  }
  frameCallback = null;
}

async function drainRender() {
  try { await pendingRender?.promise; } catch { /* The caller reports worker errors. */ }
}

function mediaEvent(name, action) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => finish(new Error("This video took too long to open or seek.")), 15000);
    const finish = error => {
      clearTimeout(timer);
      video.removeEventListener(name, done);
      video.removeEventListener("error", failed);
      if (error) reject(error); else resolve();
    };
    const done = () => finish();
    const failed = () => finish(new Error("This browser could not play that video. Try an MP4 with H.264 video."));
    video.addEventListener(name, done, { once: true });
    video.addEventListener("error", failed, { once: true });
    action();
  });
}

async function rewindSource() {
  if (video.currentTime !== 0) await mediaEvent("seeked", () => { video.currentTime = 0; });
  if (video.readyState < 2) await mediaEvent("loadeddata", () => { video.load(); });
}

function readVideoFrame() {
  const { width, height } = state.clip;
  if (scratch.width !== width || scratch.height !== height) { scratch.width = width; scratch.height = height; }
  reader.drawImage(video, 0, 0, width, height);
  return reader.getImageData(0, 0, width, height).data;
}

function renderMovie(snapshot, selectedPlan = plan, composition = compositionSnapshot()) {
  if (disposed) throw new Error("This preview has been closed.");
  if (pendingRender) throw new Error("A video frame is already being processed.");
  const effect = selectedPlan.sample(snapshot.time);
  const picture = rotateFrame(snapshot, composition.rotation);
  const id = ++frameId;
  let resolveFrame, rejectFrame;
  const promise = new Promise((resolve, reject) => { resolveFrame = resolve; rejectFrame = reject; });
  const timer = setTimeout(() => {
    if (pendingRender?.id !== id) return;
    pendingRender = null;
    rejectFrame(new Error("The renderer did not complete this frame. Reload the editor."));
  }, 60000);
  pendingRender = { id, promise, resolve: resolveFrame, reject: rejectFrame, timer,
    mediaTime: snapshot.time, original: composition.original };
  const pixels = picture.pixels;
  const bytes = pixels.byteOffset === 0 && pixels.byteLength === pixels.buffer.byteLength
    ? pixels.buffer : pixels.slice().buffer;
  const request = Object.freeze({ kind: "movie-frame", frameId: id, sourceId, generation,
    width: picture.width, height: picture.height, pixels: bytes,
    axis: selectedPlan.selection.axis, resetHistory: snapshot.resetHistory, remixFrameId: snapshot.remixFrameId, ...effect,
    settings: composition.original ? defaults(controls) : effect.settings,
    exposure: composition.exposure, overlay: composition.overlay?.pixels?.slice().buffer ?? null,
    textLabels: composition.overlay?.labels.length ?? 0, meltLineHeight: composition.meltLineHeight });
  const transfers = request.overlay ? [bytes, request.overlay] : [bytes];
  worker.postMessage(request, transfers);
  return promise;
}

async function presentPreview(time, activeEpoch, remixFrameId) {
  if (pendingRender || activeEpoch !== epoch || !state.clip) return;
  const resetHistory = resetNext || time < lastTime;
  resetNext = false;
  lastTime = time;
  await renderMovie(Object.freeze({ pixels: readVideoFrame(), width: state.clip.width,
    height: state.clip.height, time, resetHistory, remixFrameId }));
}

function schedulePreview(activeEpoch) {
  if (activeEpoch !== epoch || state.phase !== Phase.PLAYING || document.hidden) return;
  const tick = async (_now, metadata) => {
    frameCallback = null;
    if (activeEpoch !== epoch || state.phase !== Phase.PLAYING) return;
    try { await presentPreview(metadata?.mediaTime ?? video.currentTime, activeEpoch); }
    catch (error) { failPreview(error); return; }
    schedulePreview(activeEpoch);
  };
  frameCallback = typeof video.requestVideoFrameCallback === "function"
    ? video.requestVideoFrameCallback(tick) : requestAnimationFrame(tick);
}

function failPreview(error) {
  stopPreview();
  state.phase = Phase.ERROR;
  tell(error.message || String(error), true);
  update();
}

async function restart({ autoplay = true, newPlan = false, loop = false } = {}) {
  if (newPlan && state.clip) plan = buildPlan();
  stopPreview();
  const activeEpoch = epoch;
  await drainRender();
  if (activeEpoch !== epoch || !state.clip) return;
  generation++;
  resetNext = true;
  lastTime = -1;
  if (loop) state.loops++;
  await rewindSource();
  if (activeEpoch !== epoch) return;
  state.phase = Phase.PAUSED;
  await presentPreview(0, activeEpoch);
  if (activeEpoch !== epoch) return;
  if (autoplay && !document.hidden) {
    state.phase = Phase.PLAYING;
    await video.play();
    schedulePreview(activeEpoch);
  }
  update();
}

async function openFile(file) {
  if (!file || !mediaCanOpen()) return false;
  const thisImport = ++importSerial;
  stopPreview();
  const activeEpoch = epoch;
  state.phase = Phase.LOADING;
  tell("Opening video…");
  update();
  try {
    await drainRender();
    if (activeEpoch !== epoch) return;
    const metadata = await inspectClip(file);
    if (activeEpoch !== epoch) return;
    clearDownload();
    state.clip = null;
    plan = null;
    video.removeAttribute("src");
    video.load();
    if (clipUrl) URL.revokeObjectURL(clipUrl);
    clipUrl = URL.createObjectURL(file);
    await mediaEvent("loadeddata", () => { video.src = clipUrl; video.load(); });
    if (activeEpoch !== epoch) return;
    state.clip = Object.freeze({ ...metadata, file });
    state.loops = 0;
    state.frame = null;
    state.exposure = 0;
    state.rotation = 0;
    state.original = false;
    state.meltLineHeight = null;
    state.settings = { ...state.settings, meltLineHeight: -1 };
    state.axis = metadata.width > metadata.height ? Axis.HORIZONTAL : Axis.VERTICAL;
    overlay = null;
    ui.setImage({ width: metadata.width, height: metadata.height }, { clearText: true });
    sourceId = crypto.randomUUID();
    canvas.width = metadata.width;
    canvas.height = metadata.height;
    canvas.hidden = false;
    $("empty").hidden = true;
    $("clip-name").textContent = file.name;
    $("sound").checked = metadata.hasAudio;
    state.phase = Phase.PAUSED;
    await restart({ newPlan: true });
    tell(metadata.hasAudio ? "Looping preview · source sound will be kept in Download." : "Looping preview · this video has no sound.");
    return true;
  } catch (error) {
    if (thisImport !== importSerial || disposed) return;
    state.phase = state.clip ? Phase.PAUSED : Phase.EMPTY;
    if (!state.clip) {
      video.removeAttribute("src");
      video.load();
      if (clipUrl) URL.revokeObjectURL(clipUrl);
      clipUrl = null;
      state.frame = null;
      canvas.hidden = true;
      $("empty").hidden = false;
      $("clip-name").textContent = "NO VIDEO SELECTED";
    }
    tell(error.message || String(error), true);
    update();
    return false;
  } finally { if (thisImport === importSerial) $("file").value = ""; }
}

async function download() {
  if (!state.clip || state.phase === Phase.EXPORTING || state.phase === Phase.LOADING || state.original) return;
  stopPreview();
  clearTimeout(compositionTimer);
  const selectedClip = state.clip;
  const selectedPlan = plan.copy();
  const composition = compositionSnapshot(false);
  const controller = new AbortController();
  clearDownload();
  abortExport = controller;
  state.phase = Phase.EXPORTING;
  state.exportProgress = 0;
  tell("Preparing your MP4…");
  update();
  try {
    await drainRender();
    if (disposed || controller.signal.aborted) throw new DOMException("Cancelled", "AbortError");
    generation++;
    const result = await exportClip({ file: selectedClip.file, width: selectedClip.width,
      height: selectedClip.height, duration: selectedClip.duration,
      rotation: composition.rotation,
      muted: !$("sound").checked, signal: controller.signal,
      renderFrame: async snapshot => { await renderMovie(snapshot, selectedPlan, composition); return canvas; },
      onProgress: progress => {
        state.exportProgress = progress;
        tell(`Preparing your MP4 · ${Math.round(progress * 100)}%`);
        update();
      } });
    if (controller.signal.aborted) throw new DOMException("Cancelled", "AbortError");
    downloadUrl = URL.createObjectURL(result);
    const link = $("download-again");
    link.href = downloadUrl;
    link.download = `gleitzsch-video-${build.version}-${Date.now()}.mp4`;
    link.hidden = false;
    state.retainedDownload = true;
    state.exportProgress = 1;
    link.click();
    tell("Your MP4 is ready. Download it again if needed.");
  } catch (error) {
    tell(error.name === "AbortError" ? "Download cancelled. Your video is still here." : error.message || String(error), error.name !== "AbortError");
  } finally {
    if (abortExport === controller) abortExport = null;
    state.phase = Phase.PAUSED;
    // Restore preview at the beginning without generating a new recipe/seed.
    if (!disposed) { try { await restart({ autoplay: false }); } catch (error) { failPreview(error); } }
    update();
  }
}

document.querySelectorAll(".open-video").forEach(button => button.addEventListener("click", requestMediaPicker));
$("file").addEventListener("change", () => {
  const file = $("file").files[0];
  $("file").value = "";
  routeMediaFile(file);
});
$("play").addEventListener("click", async () => {
  if (!state.clip || state.phase === Phase.EXPORTING) return;
  if (state.phase === Phase.PLAYING) { stopPreview(); state.phase = Phase.PAUSED; update(); }
  else {
    try {
      if (video.ended) { await restart(); return; }
      state.phase = Phase.PLAYING;
      await video.play();
      schedulePreview(epoch);
      update();
    } catch (error) { failPreview(error); }
  }
});
$("download").addEventListener("click", () => void download());
$("cancel").addEventListener("click", () => { abortExport?.abort(); tell("Cancelling…"); });
video.addEventListener("ended", () => {
  if (state.phase === Phase.PLAYING) void restart({ loop: true }).catch(failPreview);
});
for (const kind of ["dragenter", "dragover"]) $("stage").addEventListener(kind, event => {
  event.preventDefault(); $("stage").classList.add("dragover");
});
for (const kind of ["dragleave", "drop"]) $("stage").addEventListener(kind, event => {
  event.preventDefault(); $("stage").classList.remove("dragover");
});
document.addEventListener("dragover", event => event.preventDefault());
document.addEventListener("drop", event => { event.preventDefault(); routeMediaFile(event.dataTransfer.files[0]); });
$("stage").addEventListener("click", event => {
  if (!state.clip && event.target === $("stage") && !$("open").disabled) requestMediaPicker();
});
window.addEventListener("message", async event => {
  if (event.origin !== location.origin || event.source !== window.parent || event.data?.media !== MediaKind.VIDEO
    || event.data?.kind !== MediaMessage.OPEN) return;
  const serial = ++bridgeImportSerial;
  const requestId = event.data.requestId;
  const opened = await openFile(event.data.file);
  if (disposed || serial !== bridgeImportSerial) return;
  if (opened) mediaPost(MediaMessage.OPENED, { requestId });
  else mediaPost(MediaMessage.ERROR, { requestId, message: $("status").textContent || "This video could not be opened." });
});
document.addEventListener("visibilitychange", () => {
  if (document.hidden && state.phase === Phase.PLAYING) { stopPreview(); state.phase = Phase.PAUSED; update(); }
});
window.addEventListener("pagehide", () => {
  disposed = true;
  bridgeImportSerial++;
  clearTimeout(compositionTimer);
  stopPreview();
  abortExport?.abort();
  clearDownload();
  video.removeAttribute("src"); video.load();
  if (clipUrl) URL.revokeObjectURL(clipUrl);
  worker?.terminate();
  if (pendingRender) { clearTimeout(pendingRender.timer); pendingRender.reject(new DOMException("Closed", "AbortError")); pendingRender = null; }
  state.clip = null;
  plan = null;
});

try {
  if (!navigator.gpu || typeof VideoEncoder !== "function") throw new Error("Open this editor in a browser with WebGPU and WebCodecs, such as Chrome or Edge.");
  const loaded = await Promise.all(["controls.json", "presets.json"].map(async name => {
    const response = await fetch(`./runtime/assets/${name}`);
    if (!response.ok) throw new Error("The local effects could not be loaded.");
    return response.json();
  }));
  controls = loaded[0].controls;
  presets = [...loaded[1].presets, { id: "pixelate", name: "Pixelate", settings: {}, signal: {}, pixelSize: 8 }];
  state.settings = defaults(controls);
  build = await (await fetch("./build.json")).json();
  ui = await VideoEditorUI.create({ catalog: { controls }, presets,
    onChange: changeSettings, onEffectMix: changeEffectMix, onPreset: choosePreset, onRandom: chooseRandom, onDice: reroll,
    onCustom: chooseCustom, onReset() {
      if (!editable()) return;
      state.meltLineHeight = null;
      changeSettings(defaults(controls), "original");
    },
    onPreferences(preferences) {
      if (!editable()) return;
      state.preferences = preferences;
      randomStore.save(state.preferences, state.tempo);
      if (state.recipeMode === VideoRecipeMode.RANDOM) void restart({ newPlan: true }).catch(failPreview);
      else update();
    },
    onExposure(value) { state.exposure = value; recompose(); }, onText: recompose,
    onMeltLine(height) {
      if (!editable()) return;
      state.meltLineHeight = height;
      changeSettings({ ...(state.frame?.settings ?? state.settings), meltLineHeight: height ?? -1, wander: 0 });
    },
    onTempo(changes) { tapTempo.reset(); changeTempo(changes); },
    onTap: tap,
    onSync() { tapTempo.reset(); changeTempo({}, true); },
    onSpeed(value) {
      if (!editable()) return;
      state.speed = value;
      const autoplay = state.phase === Phase.PLAYING;
      void restart({ newPlan: true, autoplay }).catch(failPreview);
    },
    onAxis() {
      if (!editable()) return;
      state.axis = state.axis === Axis.VERTICAL ? Axis.HORIZONTAL : Axis.VERTICAL;
      void redrawCurrent({ rebuild: true }).catch(failPreview);
    },
    onRotate() {
      if (!editable()) return;
      state.rotation = (state.rotation + 1) % 4;
      const size = outputSize();
      state.axis = size.width > size.height ? Axis.HORIZONTAL : Axis.VERTICAL;
      ui.setImage(size, { clearText: false });
      overlay = ui.overlaySnapshot();
      void redrawCurrent({ rebuild: true }).catch(failPreview);
    },
    onOriginal(value) {
      if (!state.clip || [Phase.LOADING, Phase.EXPORTING].includes(state.phase)) return;
      state.original = value;
      void redrawCurrent().catch(failPreview);
    },
    onError(message) { tell(message, true); },
  });
  worker = new Worker("./runtime/src/worker.js", { type: "module" });
  const ready = new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("The graphics engine took too long to start.")), 60000);
    worker.onmessage = ({ data }) => {
      if (data.kind === "ready") { clearTimeout(timer); resolve(); }
      if (data.kind === "error") {
        const error = new Error(data.message);
        clearTimeout(timer);
        reject(error);
        if (pendingRender) { clearTimeout(pendingRender.timer); pendingRender.reject(error); pendingRender = null; }
        else if (state.ready) failPreview(error);
      }
      if (data.kind === "movie-presented" && data.frameId === pendingRender?.id) {
        const pending = pendingRender; pendingRender = null; clearTimeout(pending.timer);
        try {
          if (canvas.width !== data.width || canvas.height !== data.height) {
            canvas.width = data.width; canvas.height = data.height;
          }
          context.putImageData(new ImageData(new Uint8ClampedArray(data.pixels), data.width, data.height), 0, 0);
          const { pixels, ...metadata } = data;
          state.frame = { ...metadata, effectTime: metadata.time, time: pending.mediaTime,
            original: pending.original };
          state.rendered++;
          update();
          pending.resolve(canvas);
        } catch (error) { pending.reject(error); }
      }
    };
    worker.onerror = event => {
      const error = new Error(event.message || "The processing worker stopped.");
      clearTimeout(timer); reject(error);
      if (pendingRender) { clearTimeout(pendingRender.timer); pendingRender.reject(error); pendingRender = null; }
      else if (state.ready) failPreview(error);
    };
  });
  const surface = new OffscreenCanvas(2, 2);
  worker.postMessage({ kind: "init", canvas: surface }, [surface]);
  await ready;
  state.ready = true;
  tell("Choose a video up to 10 minutes long.");
  update();
  mediaPost(MediaMessage.READY, { version: build.version });
} catch (error) {
  state.phase = Phase.ERROR;
  tell(error.message || String(error), true);
  update();
  mediaPost(MediaMessage.ERROR, { message: error.message || String(error) });
}

window.videoStudy = Object.freeze({ diagnostics: diagnosticSnapshot });
