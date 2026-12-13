import { createPresetPicker } from "./preset-descriptions.js";
import { Axis, Mode, PixelatePolicy, PlaybackPolicy, WranglingPolicy, PhosphorControlKeys, RawDamageKeys, CoronaKeys, RasterBloomKeys, SupportedKeys, defaults, isAnimated, normalizedSettings, pixelIndex, pixelSizeFromIndex, playbackRate, presetSettings, testCard } from "./model.js";
import { PixelPalettes, pixelPalette } from "./pixel-palettes.js";
import { openPhoto, rotatePhoto } from "./import.js";
import { RecipeMode, RecipeSession } from "./recipe-session.js";
import { RandomSettingsPanel } from "./random-settings-panel.js";
import { RandomCycleLengths, TapTempo } from "./random-tempo.js";
import { RandomSettingsStore } from "./random-settings-store.js";
import { RewindPhase } from "./flow.js";
import { ParameterWander, WranglingPhase } from "./wander.js";
import { TapePainter, TextStyle, newTapeLabel } from "./tape.js";
import { TextEditor } from "./text-editor.js";
import { FrameLoop } from "./frame-loop.js";
import { FullscreenPreview } from "./fullscreen-preview.js";
import { bindHold } from "./hold-control.js";
import { meltLineControl } from "./melt-line.js";
import { VideoRecorder, RecordingPhase, RecordingPolicy, RecordingStop, recordingExtension, recordingTime } from "./video-recorder.js";
import { photoSignature, signedPng } from "./photo-export.js";
import { prefersFrameShare, sharePng, ShareResult } from "./frame-share.js";
import { StartupCode, StartupError, checkBrowserCapabilities, loadAsset, startupIssue } from "./startup-support.js";


// Local same-origin routing only; no file is sent to the HTTP server.
const MediaBridgeKind = Object.freeze({
  READY: "media-editor-ready", OPEN: "media-open-file", REQUEST: "media-request-open",
  DROP: "media-drop-file", OPENED: "media-opened", ERROR: "media-error", STATE: "media-editor-state",
});
let mediaImportSerial = 0;
let mediaAwaitedImport = null;
let mediaLastState = null;
let photoDisposed = false;

function mediaPost(kind, payload = {}) {
  if (window.parent !== window) window.parent.postMessage({ kind, media: "photo", ...payload }, location.origin);
}

function mediaCanOpen() {
  // Choosing a real file takes priority even during the demo's first decode.
  const loadingDemo = state.starter && !state.frame;
  return state.ready && (loadingDemo || (!state.loading && !state.importing))
    && !state.saving && !videoRecorder?.active && !photoDisposed;
}

function mediaBusyNotice(requestId) {
  const message = "Finish the current save or recording before opening another file.";
  notice(message, true);
  mediaPost(MediaBridgeKind.ERROR, { message, requestId });
}

function mediaRequestOpen() {
  if (!mediaCanOpen()) { mediaBusyNotice(); return; }
  if (window.parent === window) $("photo-input").click();
  else mediaPost(MediaBridgeKind.REQUEST);
}

function mediaRouteFile(file) {
  if (!(file instanceof File)) return;
  if (!mediaCanOpen()) { mediaBusyNotice(); return; }
  if (window.parent === window) void choosePhoto(file);
  else mediaPost(MediaBridgeKind.DROP, { file });
}

async function mediaAcceptPhoto(file, requestId) {
  if (!(file instanceof File)) return;
  if (!mediaCanOpen()) { mediaBusyNotice(requestId); return; }
  const serial = ++mediaImportSerial;
  const previousSource = state.sourceId;
  mediaAwaitedImport = { serial, sourceId: null, requestId };
  await choosePhoto(file);
  if (mediaAwaitedImport?.serial !== serial || photoDisposed) return;
  if (state.sourceId === previousSource) {
    mediaAwaitedImport = null;
    mediaPost(MediaBridgeKind.ERROR, { requestId,
      message: $("notice").textContent || "This photograph could not be opened." });
  } else mediaAwaitedImport.sourceId = state.sourceId;
}

function mediaReportState() {
  const snapshot = { ready: state.ready, busy: !mediaCanOpen() };
  const key = JSON.stringify(snapshot);
  if (key === mediaLastState) return;
  mediaLastState = key;
  mediaPost(MediaBridgeKind.STATE, snapshot);
}

window.addEventListener("message", event => {
  if (event.source !== window.parent || event.origin !== location.origin) return;
  if (event.data?.kind === MediaBridgeKind.OPEN && event.data.media === "photo")
    void mediaAcceptPhoto(event.data.file, event.data.requestId);
});

const $ = (id) => document.getElementById(id);
const state = {
  mode: Mode.EMPTY, ready: false, loading: false, importing: false, compositionPending: false, saving: false, busy: false,
  photo: null, starter: false, sourceId: null, generation: 0, frameId: 0, frame: null,
  settings: {}, axis: Axis.VERTICAL, time: 0, wanderTime: 0, speed: PlaybackPolicy.DEFAULT, dirty: false, preset: null,
  command: null, clockAt: null, requestAt: 0, importId: 0,
  presentedAt: [], frames: 0, adapter: null, lastSaved: null, errors: [],
  exposure: 0, holdAfterComposition: false, meltLineHeight: null, lastVideo: null,
};
const startup = window.GleitzschStartup;
let worker = null;
let tapePainter = null;
let textEditor = null;
let compositionTimer = null;
let releaseRewind = () => {};
let meltLine;
let videoRecorder = null;
let videoDownloadUrl = null;
let frameRetry = null;
startup.onFailure(() => {
  worker?.terminate();
  worker = null;
  state.ready = false;
  state.mode = Mode.ERROR;
});
let catalog, factory, build, exportSignature;
try {
  checkBrowserCapabilities(globalThis, $("preview"));
  startup.describe("Loading effects for your device…");
  [catalog, factory, build] = await Promise.all([
    loadAsset(new URL("../assets/controls.json", import.meta.url), "json"),
    loadAsset(new URL("../assets/presets.json", import.meta.url), "json"),
    loadAsset(new URL("../build.json", import.meta.url), "json"),
  ]);
  exportSignature = photoSignature(build.version, build.website);
} catch (error) {
  startup.fail(startupIssue(error));
  throw error;
}
if (!startup.pending()) throw new Error("Editor startup has stopped.");
const controls = [...catalog.controls.filter((control) => SupportedKeys.includes(control.key)),
  { key: "pixelSize", title: "Pixel size", min: 0, max: PixelatePolicy.MAX, step: PixelatePolicy.STEP, uiMax: PixelatePolicy.MAX_INDEX, uiStep: 1, default: 0, hint: "Off, then even pixel sizes from 4 to 48." },
  { key: "pixelPalette", title: "Palette", min: 0, max: PixelPalettes.length - 1, step: 1, default: 0, hint: "Classic, Arcade, Quest, Candy or Ember 32. Colors are chosen before the glitch effects." },
  { key: "wander", title: "Wrangling", min: 0, max: WranglingPolicy.MAX, step: 0.01, default: 0, hint: "Smooth drift around the base values. Zero ingredients stay off." },
];
const journey = new RecipeSession(catalog.controls, SupportedKeys);
let randomStorage;
try { randomStorage = window.localStorage; } catch { /* Browser storage can be disabled. */ }
const randomStore = new RandomSettingsStore(randomStorage);
const savedRandom = randomStore.load();
journey.preferences = savedRandom.preferences;
journey.setTempo(savedRandom.tempo);
const tapTempo = new TapTempo();
for (const length of RandomCycleLengths) {
  const button = document.createElement("button");
  button.type = "button";
  button.textContent = length.label;
  button.dataset.beats = String(length.value);
  button.setAttribute("aria-label", `${length.value} beats per transition`);
  button.addEventListener("click", () => changeRandomTempo({ beats: length.value }));
  $("random-beats").append(button);
}
const randomSettingsPanel = new RandomSettingsPanel({
  entry: $("random-settings-button"), container: $("random-settings"), controls: $("controls"),
  resetEffects: $("reset"), preferences: journey.preferences, onChange: updateRandomPreferences,
  onOpen: () => { if (textEditor?.editing) textEditor.toggle(false); },
});
const fullscreen = new FullscreenPreview({
  stage: $("drop-zone"), enter: $("fullscreen"), exit: $("exit-fullscreen"),
  onError: (message) => notice(message, true),
});
const wander = new ParameterWander(catalog.controls);
const wranglingPhase = new WranglingPhase();
const looks = [...factory.presets, { id: "pixelate", name: "Pixelate", settings: { pixelSize: PixelatePolicy.DEFAULT }, signal: {}, wander: 0 }];
state.settings = defaults(controls);
const frameLoop = new FrameLoop({ tick, active: () => state.ready && !!state.photo && !state.loading && !state.saving
  && !state.compositionPending && !textEditor?.dragging && state.mode === Mode.LIVE && !document.hidden
  && (state.dirty || (journey.rewinding ? journey.canRewind : journey.running || state.settings.wander > 0 || isAnimated(state.settings))) });
try {
  startup.describe("Preparing text and effects…");
  tapePainter = await TapePainter.create();
} catch (error) {
  startup.fail(startupIssue(new StartupError(StartupCode.DOWNLOAD, `The text font could not load: ${error.message}`)));
  throw error;
}
if (!startup.pending()) throw new Error("Editor startup has stopped.");

function notice(message = "", error = false) {
  $("notice").textContent = message;
  $("notice").classList.toggle("error", error);
}

function diagnostics() {
  return {
    productVersion: build.version, buildId: build.buildId, sourceRevision: build.revision,
    dirty: build.dirty, browser: navigator.userAgent, adapter: state.adapter,
    photo: state.photo ? { width: state.photo.width, height: state.photo.height } : null,
    settings: state.settings, recipeMode: journey.mode, randomRunning: journey.running, axis: state.axis, frame: state.frame,
    framesPresented: state.frames, randomTempo: journey.tempo, playbackSpeed: state.speed, lastSaved: state.lastSaved, errors: state.errors,
    composition: { exposure: state.exposure, textLabels: textEditor?.snapshot().length ?? 0, meltLineHeight: state.meltLineHeight },
    recording: videoRecorder?.status ?? null, lastVideo: state.lastVideo, mediaType: "photo",
    processing: "browser-local; no image upload API",
  };
}

function refresh() {
  if (photoDisposed) return;
  document.body.classList.toggle("has-photo", !!state.photo);
  const pendingComposition = state.compositionPending || !!textEditor?.dragging;
  const videoActive = videoRecorder?.active ?? false;
  const videoStarting = videoRecorder?.phase === RecordingPhase.STARTING;
  const editable = state.ready && !!state.photo && !state.loading && !state.saving && !pendingComposition && !journey.rewinding && !videoStarting && state.mode !== Mode.ERROR;
  fullscreen.update(editable && !!state.frame && !state.command && state.mode !== Mode.ORIGINAL);
  if (state.mode === Mode.ERROR) void fullscreen.leave();
  const compositionEditable = state.ready && !!state.photo && !state.importing && !state.saving && !state.command && !journey.rewinding && !videoStarting && state.mode !== Mode.ERROR && state.mode !== Mode.ORIGINAL;
  textEditor?.setEnabled(compositionEditable);
  $("text-toggle").disabled = !compositionEditable;
  $("text-toggle").setAttribute("aria-pressed", String(!!textEditor?.editing));
  $("photo-exposure").disabled = !compositionEditable;
  $("photo-exposure").value = String(state.exposure);
  $("exposure-value").textContent = `${state.exposure > 0 ? "+" : ""}${state.exposure.toFixed(1)} EV`;
  const paused = state.mode === Mode.PAUSED;
  const frameHeight = state.frame?.settings?.meltLineHeight;
  meltLine?.update(state.meltLineHeight ?? (frameHeight >= 0 ? frameHeight : null), editable && !state.command && state.mode !== Mode.ORIGINAL);
  $("pause").disabled = !editable || !state.frame || !!state.command || state.mode === Mode.ORIGINAL;
  $("pause-label").textContent = paused ? "Continue" : "Pause";
  $("pause-icon").textContent = paused ? "▷" : "Ⅱ";
  $("original").disabled = !editable || !state.frame || !!state.command || videoActive;
  $("rewind").disabled = !journey.rewinding && (!editable || !state.frame || !!state.command || state.mode !== Mode.LIVE || !journey.canRewind
    || state.frame.recipe?.seed !== journey.seed || !(state.frame.recipe?.elapsed > 0));
  $("rewind").setAttribute("aria-disabled", String($("rewind").disabled || !journey.canRewind));
  $("rewind").setAttribute("aria-pressed", String(journey.rewinding));
  const rewindPosition = journey.rewindPosition;
  $("rewind-feedback").hidden = !rewindPosition;
  if (rewindPosition) {
    $("rewind-step").textContent = `Previous mix ${rewindPosition.step} of ${rewindPosition.count}`;
    $("rewind-progress").value = rewindPosition.progress;
    $("rewind-hint").textContent = rewindPosition.phase === RewindPhase.EXHAUSTED ? "Oldest mix · release to keep" : "Release to keep in Custom";
  }
  $("original").setAttribute("aria-pressed", String(state.mode === Mode.ORIGINAL));
  $("axis").disabled = !editable || !!state.command;
  $("axis").textContent = state.axis === Axis.VERTICAL ? "Vertical" : "Horizontal";
  $("rotate").disabled = !editable || !!state.command || videoActive;
  $("reset").disabled = !editable || !!state.command;
  const randomSelected = journey.mode === RecipeMode.RANDOM;
  $("random-tempo").hidden = !randomSelected;
  $("rewind").hidden = !randomSelected;
  $("playback-speed").closest("label").hidden = randomSelected;
  $("random-bpm").value = String(journey.tempo.bpm);
  $("bpm-value").textContent = `${journey.tempo.bpm} BPM`;
  $("random-bpm").setAttribute("aria-valuetext", `${journey.tempo.bpm} BPM`);
  $("random-intensity").value = String(journey.preferences.intensityPercent);
  $("random-intensity-value").textContent = `${journey.preferences.intensityPercent}%`;
  $("random-intensity").setAttribute("aria-valuetext", `${journey.preferences.intensityPercent}%`);
  const tempoEnabled = randomSelected && state.ready && !state.loading && !state.saving && !pendingComposition && !state.command && !journey.rewinding && !videoStarting && state.mode !== Mode.ORIGINAL && state.mode !== Mode.ERROR;
  for (const control of $("random-tempo").querySelectorAll("input, button")) control.disabled = !tempoEnabled;
  for (const button of $("random-beats").children) button.setAttribute("aria-pressed", String(Number(button.dataset.beats) === journey.tempo.beats));
  $("playback-speed").disabled = !editable || !!state.command;
  $("playback-speed").value = String(state.speed);
  $("speed-value").textContent = `${state.speed}%`;
  $("random").disabled = !state.ready || state.loading || state.saving || pendingComposition || !!state.command || journey.rewinding || videoStarting;
  $("custom").disabled = $("random").disabled || state.mode === Mode.ORIGINAL;
  $("random").setAttribute("aria-pressed", String(journey.mode === RecipeMode.RANDOM));
  $("custom").setAttribute("aria-pressed", String(journey.mode === RecipeMode.CUSTOM));
  randomSettingsPanel.update(journey.preferences, {
    visible: journey.mode === RecipeMode.RANDOM,
    enabled: !$("random").disabled && state.mode !== Mode.ORIGINAL,
  });
  $("save").disabled = !editable || !state.frame || !!state.command || videoActive || state.mode === Mode.ORIGINAL
    || (!paused && state.frame.generation !== state.generation);
  if (frameRetry && (!paused || $("save").disabled || state.generation !== frameRetry.generation
    || state.frame?.frameId !== frameRetry.frameId)) clearFrameRetry();
  $("save").firstChild.textContent = state.saving ? "Saving… " : "Save frame ";
  $("preview").hidden = !state.photo;
  $("preview").classList.toggle("starter", state.starter && !textEditor?.editing && !state.saving && !videoActive);
  $("empty-state").hidden = !!state.photo;
  $("loading").hidden = !state.loading;
  $("view-mode").textContent = journey.rewinding ? "Rewinding"
    : state.mode === Mode.ORIGINAL ? "Original" : paused ? "Paused" : "";
  $("engine-state").textContent = state.mode === Mode.ERROR ? "Editor needs a reload"
    : !state.ready ? "Starting the editor…" : state.mode === Mode.EMPTY ? "On-device processing"
    : "";
  for (const control of controls) {
    const input = $("effect-" + control.key);
      if (!input) continue;
    const value = state.settings[control.key];
    input.value = String(control.key === "pixelSize" ? pixelIndex(value) : value);
    input.disabled = !editable || !!state.command || (control.key === "pixelPalette" && state.settings.pixelSize === 0)
      || (control.key === "crtLineSize" && state.settings.crtBeam === 0)
      || ((CoronaKeys.includes(control.key) || RasterBloomKeys.includes(control.key)) && control.requires.some(group =>
        !group.some(key => state.settings[key] !== controls.find(item => item.key === key).default)));
    $("value-" + control.key).textContent = control.key === "pixelSize" ? value > 0 ? `${value} px` : "Off"
      : control.key === "pixelPalette" ? PixelPalettes[pixelPalette(value)].name
      : RasterBloomKeys.includes(control.key) || control.key === "effectMix" || control.key === "wander" || (RawDamageKeys.includes(control.key) || control.key === "rawReadout" || control.key === "rawColorBlocks") ? `${(value * 100).toFixed(0)}%` : Number(value).toFixed(2);
    if (control.key === "pixelPalette") input.setAttribute("aria-valuetext", PixelPalettes[pixelPalette(value)].name);
    if ((RasterBloomKeys.includes(control.key) || RawDamageKeys.includes(control.key) || control.key === "rawReadout" || control.key === "rawColorBlocks")) input.setAttribute("aria-valuetext", `${(value * 100).toFixed(0)} percent ${control.title}`);
  }
  updatePresets(state.preset, !state.ready || state.loading || state.saving || pendingComposition || !!state.command || videoStarting);
  document.querySelectorAll(".open-photo").forEach((button) => { button.disabled = !mediaCanOpen(); });
  $("test-card").disabled = !state.ready || state.loading || state.saving || videoActive;
  const video = videoRecorder?.status;
  const finishingVideo = video?.phase === RecordingPhase.FINISHING;
  $("record").disabled = videoActive ? finishingVideo : !videoRecorder?.supported || !editable || !state.frame || !!state.command || state.mode === Mode.ORIGINAL;
  $("record").setAttribute("aria-pressed", String(videoActive));
  $("record-label").textContent = finishingVideo ? "Finishing video…" : videoStarting ? "Cancel" : videoActive ? "Stop & download" : "Record video";
  $("recording-time").hidden = !videoActive || videoStarting;
  $("recording-time").textContent = `${recordingTime(video?.seconds ?? 0)} / ${recordingTime(RecordingPolicy.MAX_SECONDS)}`;
  $("recording-help").textContent = !videoRecorder?.supported ? "MP4 recording is unavailable in this browser."
    : video?.mime ? `${recordingExtension(video.mime).toUpperCase()} · ${(video.bytes / 1024 / 1024).toFixed(1)} / ${RecordingPolicy.MAX_BYTES / 1024 / 1024} MB · silent`
    : `Up to ${RecordingPolicy.MAX_SECONDS / 60} min · ${RecordingPolicy.MAX_BYTES / 1024 / 1024} MB · silent`;
  $("version").textContent = `GLEITZSCH ${build.version}`;
  $("diagnostics").textContent = JSON.stringify(diagnostics(), null, 2);
  mediaReportState();
}

function schedule() {
  frameLoop.request();
}

function tick(now) {
  if (!state.ready || !state.photo || state.loading || state.saving || state.compositionPending || textEditor?.dragging || state.mode !== Mode.LIVE || document.hidden) return;
  const animated = journey.rewinding ? journey.canRewind : journey.running || state.settings.wander > 0 || isAnimated(state.settings);
  const delta = state.clockAt !== null && animated ? Math.max(0, (now - state.clockAt) / 1000) : 0;
  const rate = playbackRate(state.speed);
  const recipeDelta = journey.advance(delta);
  const effectDelta = journey.rewinding ? recipeDelta : Math.min(0.1, delta) * (journey.running ? 1 : rate);
  state.time = Math.max(0, state.time + effectDelta);
  state.wanderTime = Math.max(0, state.wanderTime + effectDelta);
  wranglingPhase.advance(effectDelta, state.settings);
  if (journey.rewinding && recipeDelta !== 0) state.dirty = true;
  state.clockAt = now;
  // Keep the effect/recipe clocks ticking while the worker is occupied. A slow
  // FFT must skip preview frames rather than turn Random into a frame counter.
  if (state.busy) return;
  if (!state.dirty && !animated) return;
  if (!state.dirty && now - state.requestAt < 1000 / 30) return;
  state.requestAt = now;
  state.busy = true;
  state.dirty = false;
  const recipe = journey.sample(state.settings);
  if (!journey.running) recipe.settings = wander.applying(state.settings, state.wanderTime);
  worker.postMessage({ kind: "render", sourceId: state.sourceId, generation: state.generation,
    frameId: ++state.frameId, time: state.time, wanderTime: state.wanderTime, artisticPhase: wranglingPhase.phase,
    playbackSpeed: state.speed, meltLineHeight: state.meltLineHeight, ...recipe, axis: state.axis });
}

function changeSettings(values, preset = null) {
  releaseRewind();
  journey.select(preset ? RecipeMode.PRESET : RecipeMode.CUSTOM);
  state.settings = normalizedSettings(values, controls);
  if (preset || state.settings.wander <= 0) wranglingPhase.reset();
  state.wanderTime = 0;
  state.preset = preset;
  state.generation++;
  state.command = null;
  state.mode = state.photo ? Mode.LIVE : Mode.EMPTY;
  state.clockAt = null;
  state.dirty = true;
  notice();
  refresh();
  schedule();
}

function changeEffectMix(value) {
  if (state.loading || state.saving || state.command || state.mode === Mode.ORIGINAL) return;
  state.settings = normalizedSettings({ ...state.settings, effectMix: value }, controls);
  state.generation++;
  worker.postMessage({ kind: "invalidate", generation: state.generation, preserveHistory: true });
  if (state.mode === Mode.PAUSED && state.frame) {
    // Re-render the held recipe without starting its clocks or a new journey.
    state.busy = true;
    worker.postMessage({ kind: "render", sourceId: state.sourceId, generation: state.generation,
      frameId: ++state.frameId, remixFrameId: state.frame.frameId,
      time: state.frame.time, wanderTime: state.frame.wanderTime ?? state.wanderTime,
      artisticPhase: state.frame.artisticPhase ?? 0, playbackSpeed: state.speed,
      meltLineHeight: state.meltLineHeight, axis: state.axis,
      settings: { ...state.frame.settings, effectMix: state.settings.effectMix }, recipe: state.frame.recipe });
  } else {
    state.dirty = true;
    schedule();
  }
  notice();
  refresh();
}

function randomSeed() {
  const words = crypto.getRandomValues(new Uint32Array(2));
  return (BigInt(words[0]) << 32n) | BigInt(words[1]);
}

function startRandom() {
  releaseRewind();
  if (!state.ready || state.loading || state.saving || state.command) return;
  const settings = { ...(state.frame?.settings ?? state.settings), effectMix: state.settings.effectMix };
  state.settings = { ...settings, pixelSize: 0, wander: 0 };
  state.time = state.frame?.time ?? state.time;
  state.preset = null;
  journey.start(settings, randomSeed());
  restartRendering({ resetWrangling: true });
}

function updateRandomPreferences(preferences) {
  if ($("random").disabled || state.mode === Mode.ORIGINAL) return;
  const frame = state.frame ? { ...state.frame, settings: { ...state.frame.settings, effectMix: state.settings.effectMix } }
    : { settings: state.settings, time: state.time };
  if (journey.setPreferences(preferences, frame, randomSeed())) {
    state.settings = { ...frame.settings };
    state.time = frame.time;
    restartRendering();
  } else {
    const filtered = preferences.applyingVerticalJumpPolicy(frame.settings);
    if (journey.mode === RecipeMode.RANDOM && state.mode === Mode.PAUSED
      && filtered.syncLoss !== frame.settings.syncLoss) {
      state.settings = { ...filtered };
      state.generation++;
      state.busy = true;
      worker.postMessage({ kind: "invalidate", generation: state.generation });
      worker.postMessage({ kind: "render", sourceId: state.sourceId, generation: state.generation,
        frameId: ++state.frameId, time: frame.time, wanderTime: frame.wanderTime ?? state.wanderTime,
        artisticPhase: frame.artisticPhase ?? 0, playbackSpeed: state.speed,
        meltLineHeight: state.meltLineHeight, axis: state.axis,
        settings: filtered, recipe: frame.recipe });
    }
    refresh();
  }
  randomStore.save(journey.preferences, journey.tempo);
}

function enterCustom() {
  if (state.loading || state.saving || state.command || state.mode === Mode.ORIGINAL) return;
  journey.select(RecipeMode.CUSTOM);
  state.preset = null;
  if (state.frame) {
    state.settings = { ...state.frame.settings, effectMix: state.settings.effectMix, wander: 0 };
    pause();
  } else refresh();
}

function restartRendering({ resetWrangling = false } = {}) {
  if (resetWrangling) { state.wanderTime = 0; wranglingPhase.reset(); }
  if (journey.mode === RecipeMode.RANDOM && !journey.running) journey.start(state.settings, randomSeed());
  state.generation++;
  state.command = null;
  state.mode = state.photo ? Mode.LIVE : Mode.EMPTY;
  state.clockAt = null;
  state.dirty = true;
  notice();
  refresh();
  schedule();
}

function scheduleComposition() {
  clearTimeout(compositionTimer);
  state.compositionPending = true;
  state.clockAt = null;
  refresh();
  compositionTimer = setTimeout(() => {
    if (!state.photo || state.importing || state.saving) return;
    sendSource(state.photo, $("photo-name").textContent, { preserveTime: true, keepText: true, keepPause: true });
  }, 120);
}

function sendSource(photo, name, { preserveTime = false, keepText = false, keepPause = false } = {}) {
  releaseRewind();
  clearTimeout(compositionTimer);
  state.compositionPending = false;
  state.holdAfterComposition = keepPause && (state.mode === Mode.PAUSED || state.holdAfterComposition);
  if (!keepText) { state.starter = false; textEditor?.clear(); state.exposure = 0; state.meltLineHeight = null; state.settings = { ...state.settings, meltLineHeight: -1 }; }
  state.photo = photo;
  textEditor?.setImage(photo);
  state.sourceId = crypto.randomUUID();
  state.generation++;
  state.frame = null;
  state.command = null;
  state.mode = Mode.LIVE;
  state.time = preserveTime ? state.time : 0;
  if (!preserveTime) { state.wanderTime = 0; wranglingPhase.reset(); }
  if (journey.mode === RecipeMode.RANDOM && !state.holdAfterComposition && (!preserveTime || !journey.running)) journey.start(state.settings, randomSeed());
  state.clockAt = null;
  state.loading = true;
  $("loading").textContent = keepText ? "Updating image…" : "Opening photo…";
  state.busy = true;
  state.presentedAt = [];
  $("photo-name").textContent = name;
  $("dimensions").textContent = `${photo.width} × ${photo.height} · PNG EXPORT`;
  const pixels = photo.pixels.slice().buffer;
  const labels = textEditor?.snapshot() ?? [];
  const overlay = labels.length ? tapePainter.raster(labels, photo.width, photo.height).buffer : null;
  worker.postMessage({ kind: "source", sourceId: state.sourceId, generation: state.generation,
    width: photo.width, height: photo.height, pixels, overlay, exposure: state.exposure, textLabels: labels.length }, overlay ? [pixels, overlay] : [pixels]);
  refresh();
}

async function choosePhoto(file, { starter = false } = {}) {
  if (videoRecorder?.active) { notice("Stop recording before opening another photo."); return; }
  if (!file || state.saving) return;
  releaseRewind();
  if (!state.ready) {
    if (startup.pending()) startup.describe("The editor is still loading. Open your photo when it’s ready.");
    else notice("The editor is not ready. Reload this page to restart.", true);
    return;
  }
  const importId = ++state.importId;
  const previousStarter = state.starter;
  state.starter = starter;
  const reconcileComposition = state.compositionPending;
  clearTimeout(compositionTimer);
  state.compositionPending = false;
  state.importing = true;
  $("loading").textContent = "Opening photo…";
  state.loading = true;
  state.generation++;
  state.command = null;
  notice();
  refresh();
  try {
    const photo = await openPhoto(file, () => importId === state.importId);
    if (!photo || importId !== state.importId) return;
    state.importing = false;
    state.axis = photo.width > photo.height ? Axis.HORIZONTAL : Axis.VERTICAL;
    if (starter) {
      const touch = matchMedia("(pointer: coarse)").matches;
      const media = $("photo-input").accept.includes("video/") ? "a photo or video" : "a photo";
      const title = touch ? "TAP TO OPEN" : "DROP " + media.toUpperCase();
      const hint = touch ? media : "or click here to open";
      textEditor.clear();
      textEditor.labels = [
        { ...newTapeLabel(), text: title, style: TextStyle.PLAIN, x: 0.5, y: 0.30, size: 0.075 },
        { ...newTapeLabel(), text: hint, style: TextStyle.PLAIN, x: 0.5, y: 0.40, size: touch ? 0.045 : 0.032 },
      ];
      textEditor.selected = textEditor.labels[0].id;
    }
    sendSource(photo, file.name, { keepText: starter });
  } catch (error) {
    if (importId !== state.importId) return;
    state.starter = previousStarter;
    state.importing = false;
    state.loading = false;
    state.dirty = true;
    notice(error.message, true);
    if (reconcileComposition && state.photo) scheduleComposition();
    refresh();
    schedule();
  }
}

async function openStarterPhoto() {
  const importId = state.importId;
  try {
    const response = await fetch(new URL("../assets/nocturne-palms.jpg", import.meta.url));
    if (!response.ok) throw new Error("Sample photo unavailable");
    const blob = await response.blob();
    // An explicit import or the test card always wins over this startup request.
    if (state.importId !== importId || state.photo) return;
    await choosePhoto(new File([blob], "Nocturne palms.jpg", { type: "image/jpeg" }), { starter: true });
  } catch {
    if (state.importId === importId && !state.photo)
      notice("The sample photo could not load. You can still open your own file.", true);
  }
}

function pause(save = false) {
  if (!state.frame || state.loading || state.compositionPending || textEditor?.dragging || state.saving || state.command || state.mode === Mode.ORIGINAL) return;
  state.mode = Mode.PAUSED;
  if (journey.mode === RecipeMode.RANDOM) state.settings = { ...state.frame.settings, effectMix: state.settings.effectMix };
  journey.hold();
  state.time = state.frame.time;
  state.wanderTime = state.frame.wanderTime ?? state.wanderTime;
  wranglingPhase.anchor(state.frame.artisticPhase ?? 0, state.settings);
  state.clockAt = null;
  state.generation++;
  state.saving = save;
  state.command = crypto.randomUUID();
  worker.postMessage({ kind: save ? "save" : "freeze", generation: state.generation,
    frameId: state.frame.frameId, effectMix: state.settings.effectMix, mixedFrameId: ++state.frameId,
    commandId: state.command });
  refresh();
}

function resume({ resetWander = true } = {}) {
  if (journey.mode === RecipeMode.RANDOM && !journey.running) { startRandom(); return; }
  state.mode = Mode.LIVE;
  if (resetWander) state.wanderTime = 0;
  state.generation++;
  state.clockAt = null;
  state.dirty = true;
  notice();
  refresh();
  schedule();
}

function download(blob, name) {
  if (photoDisposed) return;
  const anchor = document.createElement("a");
  anchor.href = downloadUrl(blob);
  anchor.download = name;
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
}

const photoDownloadUrls = new Set();
function downloadUrl(blob) {
  const url = URL.createObjectURL(blob);
  photoDownloadUrls.add(url);
  setTimeout(() => {
    URL.revokeObjectURL(url);
    photoDownloadUrls.delete(url);
  }, 30_000);
  return url;
}

function clearFrameRetry() {
  if (!frameRetry) return;
  const image = $("frame-for-saving");
  image.hidden = true;
  image.removeAttribute("src");
  URL.revokeObjectURL(frameRetry.url);
  if ($("notice").textContent === frameRetry.hint) notice();
  frameRetry = null;
}

function offerFrameRetry({ frameId, width, height, pixelHash }, blob, result) {
  const hint = result === ShareResult.BLOCKED
    ? "Tap Save frame again, or touch and hold the image to save it."
    : "Touch and hold the image to save it.";
  const url = URL.createObjectURL(blob);
  frameRetry = Object.freeze({ frameId, width, height, pixelHash, generation: state.generation, blob, url, hint });
  const image = $("frame-for-saving");
  image.src = url;
  image.hidden = false;
  notice(hint);
}

function savePresentedFrame() {
  if (!frameRetry) return pause(true);
  // A slow encode can outlast the first tap. Reuse the exact paused PNG
  // synchronously on the next tap, before any worker round trip or await.
  const retry = frameRetry;
  state.command = crypto.randomUUID();
  state.saving = true;
  refresh();
  void saveFrame({ ...retry, commandId: state.command }, retry.blob);
}

async function saveFrame(message, prepared = null) {
  try {
    const blob = prepared ?? await signedPng(message.blob, exportSignature);
    if (state.command !== message.commandId) return;
    const name = `gleitzsch-${new Date().toISOString().replace(/[:.]/g, "-")}.png`;
    if (prefersFrameShare(navigator, "download" in HTMLAnchorElement.prototype)) {
      notice();
      const result = await sharePng({ blob, name });
      if (state.command !== message.commandId || result === ShareResult.CANCELLED) return;
      if (result !== ShareResult.SENT) {
        offerFrameRetry(message, blob, result);
        return;
      }
    } else {
      download(blob, name);
      notice("PNG download requested. Check your downloads.");
    }
    // Diagnostics identify the frame handed off to the browser. The browser
    // does not tell us whether the user kept the file.
    state.lastSaved = { frameId: message.frameId, width: message.width, height: message.height, pixelHash: message.pixelHash };
  } catch (error) {
    if (state.command === message.commandId) notice(error.message || "The frame could not be saved. Try again.", true);
  } finally {
    if (state.command === message.commandId) {
      state.saving = false;
      state.command = null;
      refresh();
    }
  }
}

function handleWorkerMessage({ data: message }) {
  if (photoDisposed) return;
  if (message.kind === "ready") {
    if (!startup.pending()) return;
    state.ready = true;
    state.adapter = message.adapter;
    refresh();
    startup.ready();
    mediaPost(MediaBridgeKind.READY);
    // Only the initial iframe requests a demo. A return from video has a queued file.
    if (window.parent === window || location.hash === "#starter") void openStarterPhoto();
  } else if (message.kind === "source-ready" && message.sourceId === state.sourceId && !state.importing) {
    state.loading = false;
    state.dirty = true;
    refresh();
  } else if (message.kind === "idle") {
    state.busy = false;
    schedule();
  } else if (message.kind === "presented" && message.generation === state.generation
    && message.sourceId === state.sourceId) {
    state.frame = message;
    if (mediaAwaitedImport?.sourceId === message.sourceId) {
      const requestId = mediaAwaitedImport.requestId;
      mediaAwaitedImport = null;
      mediaPost(MediaBridgeKind.OPENED, { requestId,
        width: state.photo.width, height: state.photo.height });
    }
    if (journey.running) state.settings = { ...message.settings };
    state.frames++;
    if (state.holdAfterComposition && !state.compositionPending) {
      state.holdAfterComposition = false;
      pause();
    }
    const now = performance.now();
    state.presentedAt.push(now);
    state.presentedAt = state.presentedAt.filter((time) => now - time < 2000);
    const first = state.presentedAt[0];
    $("fps").textContent = (journey.running || state.settings.wander > 0 || isAnimated(state.settings)) && state.presentedAt.length > 2
      ? `${((state.presentedAt.length - 1) * 1000 / (now - first)).toFixed(1)} FPS` : "— FPS";
    refresh();
  } else if (message.kind === "frozen" && message.commandId === state.command) {
    state.frame = { ...state.frame, frameId: message.frameId, settings: message.settings, recipe: message.recipe, time: message.time,
      artisticPhase: message.artisticPhase ?? state.frame.artisticPhase, generation: state.generation };
    state.time = message.time;
    if (!state.saving) state.command = null;
    refresh();
  } else if (message.kind === "original" && message.commandId === state.command) {
    state.command = null;
    refresh();
  } else if (message.kind === "saved" && message.commandId === state.command) {
    void saveFrame(message);
  } else if (message.kind === "error") {
    if (!state.ready && startup.pending()) {
      startup.fail(startupIssue(message));
      return;
    }
    if (!message.fatal && ((message.generation !== undefined && message.generation !== state.generation)
      || (message.sourceId && message.sourceId !== state.sourceId))) return;
    releaseRewind();
    videoRecorder?.stop(RecordingStop.ERROR);
    if (message.fatal) {
      clearTimeout(compositionTimer);
      state.compositionPending = false;
      state.ready = false;
    }
    state.errors.push(message.message);
    state.mode = !message.fatal && state.photo && state.frame ? Mode.PAUSED : Mode.ERROR;
    state.loading = false;
    state.saving = false;
    state.busy = false;
    state.command = null;
    notice(message.message, true);
    refresh();
  }
}
function handleWorkerFailure(event) {
  event.preventDefault();
  const message = event.message || "The processing engine could not load or start.";
  if (startup.pending()) {
    startup.fail(startupIssue(new StartupError(StartupCode.ENGINE, message)));
    return;
  }
  releaseRewind();
  videoRecorder?.stop(RecordingStop.ERROR);
  state.errors.push(message);
  clearTimeout(compositionTimer);
  state.compositionPending = false;
  state.ready = false;
  state.mode = Mode.ERROR;
  state.loading = false;
  state.saving = false;
  state.busy = false;
  state.command = null;
  worker?.terminate();
  notice("The editor stopped. Reload this page to restart. " + message, true);
  refresh();
}

const updatePresets = createPresetPicker(looks, preset => {
  const values = preset.id === "original" ? defaults(controls) : presetSettings(preset, controls);
  if (preset.id === "pixelate") {
    values.pixelSize = state.settings.pixelSize > 0 ? state.settings.pixelSize : PixelatePolicy.DEFAULT;
    values.pixelPalette = state.settings.pixelSize > 0 ? state.settings.pixelPalette : 0;
  }
  changeSettings(values, preset.id);
});

const groups = [
  { title: "Mix", open: true, keys: ["effectMix"] },
  { title: "Pixels & variation", open: true, keys: ["pixelSize", "pixelPalette", "wander"] },
  { title: "Fractals", open: true, keys: ["selfsimilarity", "fractalDetail"] },
  { title: "Phosphor", open: true, keys: PhosphorControlKeys },
  { title: "Tape & transmission", open: true, keys: ["tracking", "syncLoss", "headSwitch", "headEQ", "bearding", "chromaSmear", "chromaLoss", "crossColor", "interference", "interferenceFrequency", "interferenceAngle", "signalNoise"] },
  { title: "Raster Bloom", open: true, keys: RasterBloomKeys },
    { title: "Screen & memory", open: true, keys: ["crtBeam", "crtLineSize", "crtMask", "crtGlow", "persistence", "barrel", "signalSoftness"] },
  { title: "Color damage", open: false, keys: ["colorDrive", "phaseWarp", "colorPhase", "colorLeak", "palMismatch", "colorUnlock", "lineJitter", "colorStreaks", "blackPoint", "signalContrast"] },
  { title: "Tearing", open: false, keys: ["tear", "tearRainbow", "tearPosition", "tearSpread", "tearDrift"] },
  { title: "Bending & echo", open: false, keys: ["displacement", "bendShape", "comb", "combSpacing", "echoTrain", "scatter", "scatterDetail"] },
  { title: "Color & spectrum", open: false, keys: ["radialRGB", "rainbow", "rainbowRadius", "rainbowSpread", "dispersion", "spectralGain", "frequency", "bandwidth", "codecQuality"] },
  { title: "Corona", open: false, keys: CoronaKeys },
  { title: "Stripes", open: false, keys: ["stripes", "stripeDensity"] },
  { title: "Melt", open: false, keys: ["melt"] },
  { title: "RAW damage", open: false, keys: [...RawDamageKeys, "rawReadout", "rawColorBlocks"] },
];
for (const group of groups) {
  const section = document.createElement("details");
  section.className = "control-group";
  section.open = group.open;
  const summary = document.createElement("summary");
  summary.textContent = group.title;
  section.append(summary);
  for (const key of group.keys) {
    const control = controls.find((item) => item.key === key);
    if (!control) continue;
    const row = document.createElement("div");
    row.className = "control";
    const label = document.createElement("label");
    label.htmlFor = "effect-" + key;
    label.title = control.hint;
    label.append(document.createTextNode(control.title));
    const value = document.createElement("output");
    value.id = "value-" + key;
    value.htmlFor = "effect-" + key;
    label.append(value);
    const input = document.createElement("input");
    Object.assign(input, { type: "range", id: "effect-" + key, min: control.min, max: control.uiMax ?? control.max, step: control.uiStep ?? control.step, disabled: true });
    input.title = control.hint;
    input.addEventListener("pointerdown", () => {
      if (journey.running && key !== "effectMix") changeSettings(state.settings);
    });
    input.addEventListener("input", () => {
      const value = Number(input.value);
      if (key === "effectMix" && journey.mode === RecipeMode.RANDOM) changeEffectMix(value);
      else changeSettings({ ...state.settings, [key]: key === "pixelSize" ? pixelSizeFromIndex(value) : value });
    });
    row.append(label, input);
    section.append(row);
  }
  if (group.title === "Melt") {
    meltLine = meltLineControl((height) => {
      state.meltLineHeight = height;
      changeSettings({ ...(journey.running ? state.frame?.settings ?? state.settings : state.settings), meltLineHeight: height ?? -1 });
    });
    section.append(meltLine.element);
  }
  $("controls").append(section);
}

document.querySelectorAll(".open-photo").forEach((button) => button.addEventListener("click", () => { releaseRewind(); mediaRequestOpen(); }));
$("preview").addEventListener("click", () => {
  if ($("preview").classList.contains("starter") && !fullscreen.active && !fullscreen.pending) {
    document.querySelector(".viewer-heading .open-photo").click();
  }
});
$("photo-input").addEventListener("change", () => {
  const file = $("photo-input").files[0];
  $("photo-input").value = "";
  mediaRouteFile(file);
});
$("test-card").addEventListener("click", () => {
  state.importId++;
  state.importing = false;
  state.axis = Axis.VERTICAL;
  sendSource(testCard(), "Test card");
});
$("random").addEventListener("click", startRandom);
$("custom").addEventListener("click", enterCustom);
$("pause").addEventListener("click", () => state.mode === Mode.PAUSED ? resume() : pause());
$("save").addEventListener("click", savePresentedFrame);
function changeRandomTempo(values, synchronize = false, tapped = false) {
  if ($("random-bpm").disabled) return;
  // Settle all monotonic elapsed time at the old tempo before changing slope.
  const now = performance.now();
  if (state.mode === Mode.LIVE && state.clockAt !== null) tick(now);
  journey.setTempo(journey.tempo.with(values));
  if (synchronize) {
    journey.sync();
    // Invalidate the worker too: its async readback may still be in flight.
    state.generation++;
    worker?.postMessage({ kind: "invalidate", generation: state.generation });
    state.dirty = true;
  }
  if (!tapped) tapTempo.reset();
  randomStore.save(journey.preferences, journey.tempo);
  refresh();
  schedule();
}
$("random-bpm").addEventListener("input", () => changeRandomTempo({ bpm: Number($("random-bpm").value) }));
$("random-intensity").addEventListener("input", () => {
  if (!$("random-intensity").disabled) updateRandomPreferences(journey.preferences.withIntensity(Number($("random-intensity").value)));
});
$("random-sync").addEventListener("click", () => changeRandomTempo({}, true));
$("random-tap").addEventListener("click", () => {
  const result = tapTempo.tap(performance.now() / 1000);
  if (result.accepted) changeRandomTempo(result.bpm === null ? {} : { bpm: result.bpm }, true, true);
});
$("playback-speed").addEventListener("input", () => {
  state.speed = Number($("playback-speed").value);
  state.clockAt = null;
  refresh();
  schedule();
});
textEditor = new TextEditor({ painter: tapePainter, stage: $("drop-zone"), panel: $("tape-panel"), overlay: $("tape-overlay"),
  onChange: scheduleComposition, onState: refresh });
$("text-toggle").addEventListener("click", () => {
  randomSettingsPanel.setOpen(false);
  textEditor.toggle();
});
$("photo-exposure").addEventListener("input", () => {
  state.exposure = Number($("photo-exposure").value);
  scheduleComposition();
});
$("photo-exposure").addEventListener("dblclick", () => {
  state.exposure = 0;
  scheduleComposition();
});
$("reset").addEventListener("click", () => {
  state.meltLineHeight = null;
  changeSettings(defaults(controls), "original");
});
$("axis").addEventListener("click", () => {
  state.axis = state.axis === Axis.VERTICAL ? Axis.HORIZONTAL : Axis.VERTICAL;
  restartRendering();
});
$("rotate").addEventListener("click", () => {
  state.importId++;
  const photo = rotatePhoto(state.photo);
  state.axis = photo.width > photo.height ? Axis.HORIZONTAL : Axis.VERTICAL;
  sendSource(photo, $("photo-name").textContent, { preserveTime: true, keepText: true, keepPause: true });
});
function beginRewind() {
  if ($("rewind").disabled || !journey.beginRewind(state.frame)) return false;
  state.time = state.frame.time;
  state.wanderTime = state.frame.wanderTime ?? state.wanderTime;
  wranglingPhase.anchor(state.frame.artisticPhase ?? 0, state.frame.settings);
  state.generation++;
  state.clockAt = null;
  state.dirty = true;
  worker.postMessage({ kind: "invalidate", generation: state.generation });
  refresh();
  schedule();
  return true;
}

function endRewind() {
  if (!journey.rewinding) return;
  // Worker throughput may lag the rewind clock. Commit the frame the user saw,
  // never a more recent request that has not reached the display.
  const frame = state.frame;
  journey.select(RecipeMode.CUSTOM);
  state.settings = { ...frame.settings, effectMix: state.settings.effectMix, wander: 0 };
  state.preset = null;
  state.dirty = false;
  pause();
}

releaseRewind = bindHold($("rewind"), beginRewind, endRewind);

function clearVideoDownload() {
  if (videoDownloadUrl) URL.revokeObjectURL(videoDownloadUrl);
  videoDownloadUrl = null;
  $("download-video").hidden = true;
  $("download-video").removeAttribute("href");
}

videoRecorder = new VideoRecorder({
  onChange() { refresh(); },
  onComplete(result) {
    clearVideoDownload();
    videoDownloadUrl = URL.createObjectURL(result.blob);
    const link = $("download-video");
    link.href = videoDownloadUrl;
    link.download = `gleitzsch-${build.version}-${new Date().toISOString().replace(/[:.]/g, "-")}.${recordingExtension(result.mime)}`;
    link.hidden = false;
    state.lastVideo = { mime: result.mime, bytes: result.blob.size, seconds: result.seconds,
      width: result.width, height: result.height, reason: result.reason };
    link.click();
    if (result.reason === RecordingStop.ERROR) notice($("notice").textContent + " Video is ready to download.", true);
    else notice(result.reason === RecordingStop.TIME ? `${RecordingPolicy.MAX_SECONDS / 60}-minute limit reached. Video ready.`
      : result.reason === RecordingStop.HIDDEN ? "Recording stopped when the tab was hidden. Video ready."
      : result.reason === RecordingStop.SIZE ? "Video size limit reached. Video ready." : "Video ready.");
    refresh();
  },
  onError(message) { notice(message, true); refresh(); },
});

$("record").addEventListener("click", () => {
  if (videoRecorder.active) { videoRecorder.stop(); return; }
  if ($("record").disabled) return;
  try {
    const id = videoRecorder.start({ source: $("preview"), width: state.photo.width, height: state.photo.height });
    if (id === null) return;
    clearVideoDownload(); state.lastVideo = null;
    notice();
    if (state.mode === Mode.PAUSED) resume({ resetWander: false });
  } catch (error) { videoRecorder.fail(error.message); notice(error.message, true); }
});

let comparisonWasPaused = false;
$("original").addEventListener("click", () => {
  if (state.mode === Mode.ORIGINAL) {
    if (comparisonWasPaused) { state.mode = Mode.PAUSED; pause(); }
    else resume({ resetWander: false });
  } else {
    comparisonWasPaused = state.mode === Mode.PAUSED;
    state.mode = Mode.ORIGINAL;
    state.time = state.frame.time;
    state.wanderTime = state.frame.wanderTime ?? state.wanderTime;
    wranglingPhase.anchor(state.frame.artisticPhase ?? 0, state.settings);
    journey.seekPresented(state.frame);
    state.generation++;
    state.clockAt = null;
    state.command = crypto.randomUUID();
    worker.postMessage({ kind: "original", generation: state.generation, commandId: state.command });
    refresh();
  }
});
$("about-button").addEventListener("click", () => { releaseRewind(); refresh(); $("about").showModal(); });
document.querySelectorAll(".about-processing").forEach((button) => button.addEventListener("click", () => {
  releaseRewind(); refresh(); $("about").showModal();
}));
$("close-about").addEventListener("click", () => $("about").close());
$("download-report").addEventListener("click", () => download(
  new Blob([JSON.stringify(diagnostics(), null, 2)], { type: "application/json" }), "gleitzsch-local-diagnostics.json"));
document.addEventListener("visibilitychange", () => {
  if (document.hidden) { releaseRewind(); videoRecorder?.stop(RecordingStop.HIDDEN); }
  state.clockAt = null;
  schedule();
});
function clearPhotoDownloads() {
  clearFrameRetry();
  if (state.saving) {
    state.saving = false;
    state.command = null;
  }
  for (const url of photoDownloadUrls) URL.revokeObjectURL(url);
  photoDownloadUrls.clear();
}

function disposePhotoEditor() {
  if (photoDisposed) return;
  photoDisposed = true;
  mediaImportSerial++;
  mediaAwaitedImport = null;
  releaseRewind();
  videoRecorder?.dispose();
  clearVideoDownload();
  clearTimeout(compositionTimer);
  state.importId++;
  worker?.terminate();
  worker = null;
  state.photo = null;
  state.frame = null;
  state.ready = false;
  state.busy = false;
  textEditor?.clear();
  textEditor?.setImage(null);
  if (textEditor) textEditor.painter = null;
  textEditor = null;
  if (tapePainter) { tapePainter.canvas.width = 1; tapePainter.canvas.height = 1; }
  tapePainter = null;
  clearPhotoDownloads();
}
window.addEventListener("pagehide", disposePhotoEditor);
window.addEventListener("unload", disposePhotoEditor);
document.addEventListener("keydown", (event) => {
  if (event.defaultPrevented || fullscreen.active || fullscreen.pending) return;
  if (event.key === "Escape") releaseRewind();
  if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "o" && !state.saving && !videoRecorder?.active) {
    event.preventDefault();
    if (state.ready) { releaseRewind(); mediaRequestOpen(); }
    else if (startup.pending()) startup.describe("The editor is still loading. Open your photo when it’s ready.");
  }
  if (event.code === "Space" && !["INPUT", "TEXTAREA", "SELECT", "BUTTON", "SUMMARY"].includes(document.activeElement.tagName)
    && !$("about").open && !$("pause").disabled) {
    event.preventDefault(); $("pause").click();
  }
});
let dragDepth = 0;
document.addEventListener("dragenter", (event) => {
  if (fullscreen.active || fullscreen.pending) return;
  if (!event.dataTransfer.types.includes("Files")) return;
  event.preventDefault();
  if (state.ready) { dragDepth++; $("drop-hint").hidden = false; }
});
document.addEventListener("dragover", (event) => { event.preventDefault(); });
document.addEventListener("dragleave", () => { if (--dragDepth <= 0) { dragDepth = 0; $("drop-hint").hidden = true; } });
document.addEventListener("drop", (event) => {
  event.preventDefault(); dragDepth = 0; $("drop-hint").hidden = true;
  if (fullscreen.active || fullscreen.pending) return;
  mediaRouteFile(event.dataTransfer.files[0]);
});

journey.select(RecipeMode.RANDOM);
refresh();
if (startup.pending()) {
  try {
    startup.describe("Starting the editor on your device…");
    worker = new Worker(new URL("./photo-worker.js", import.meta.url), { type: "module" });
    worker.onmessage = handleWorkerMessage;
    worker.onerror = handleWorkerFailure;
    worker.onmessageerror = handleWorkerFailure;
    const canvas = $("preview").transferControlToOffscreen();
    worker.postMessage({ kind: "init", canvas }, [canvas]);
  } catch (error) {
    startup.fail(startupIssue(error));
  }
}

window.photoStudy = Object.freeze({ diagnostics: () => ({ ...diagnostics(),
  ready: state.ready, loading: state.loading, saving: state.saving, disposed: photoDisposed,
  workerActive: !!worker, retainedDownloadUrls: photoDownloadUrls.size }) });
