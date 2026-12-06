import {
  Axis, PixelatePolicy, PlaybackPolicy, WranglingPolicy, PhosphorControlKeys,
  RawDamageKeys, CoronaKeys, SupportedKeys, defaults, pixelIndex, pixelSizeFromIndex,
} from "./runtime/src/model.js";
import { PixelPalettes, pixelPalette } from "./runtime/src/pixel-palettes.js";
import { RandomPreferences } from "./runtime/src/random-preferences.js";
import { RandomTempo, RandomCycleLengths } from "./runtime/src/random-tempo.js";
import { RandomSettingsPanel } from "./runtime/src/random-settings-panel.js";
import { TapePainter } from "./runtime/src/tape.js";
import { TextEditor } from "./runtime/src/text-editor.js";
import { FullscreenPreview } from "./runtime/src/fullscreen-preview.js";
import { meltLineControl } from "./runtime/src/melt-line.js";

const $ = id => document.getElementById(id);
const descriptions = Object.freeze({
  VHS: "Tape drift and afterglow.", "Echo Chamber": "Repeating spectral echoes.",
  Iridescence: "Color fringes and shifting signal.", "Old TV": "Rolling lines and fading phosphors.",
  "Broken Air": "Color damage and tearing.", "Soft Tape": "Soft color trails and glowing lights.",
  Phosphor: "Broken contours, glowing cells and textured shadows.",
  "Cathode Fever": "Subtle contours and larger glowing cells.",
  "Forgotten Game": "Muted pixel colors and broad CRT scan lines.",
  Pixelate: "Palette colors and structured pixels.",
});

function controlGroups() {
  return [
    { title: "Pixels & variation", open: true, keys: ["pixelSize", "pixelPalette", "wander"] },
    { title: "Fractals", open: true, keys: ["selfsimilarity", "fractalDetail"] },
    { title: "Phosphor", open: true, keys: PhosphorControlKeys },
    { title: "Tape & transmission", open: true, keys: ["tracking", "syncLoss", "headSwitch", "chromaSmear", "chromaLoss", "crossColor", "interference", "interferenceFrequency", "interferenceAngle", "signalNoise"] },
    { title: "Screen & memory", open: true, keys: ["crtBeam", "crtLineSize", "crtMask", "crtGlow", "persistence", "barrel", "signalSoftness"] },
    { title: "Color damage", open: false, keys: ["colorDrive", "phaseWarp", "colorPhase", "colorLeak", "lineJitter", "colorStreaks", "blackPoint", "signalContrast"] },
    { title: "Tearing", open: false, keys: ["tear", "tearRainbow", "tearPosition", "tearSpread", "tearDrift"] },
    { title: "Bending & echo", open: false, keys: ["displacement", "bendShape", "comb", "combSpacing", "echoTrain", "scatter", "scatterDetail"] },
    { title: "Color & spectrum", open: false, keys: ["radialRGB", "rainbow", "rainbowRadius", "rainbowSpread", "dispersion", "spectralGain", "frequency", "bandwidth", "codecQuality", "originalBlend"] },
    { title: "Corona", open: false, keys: CoronaKeys },
    { title: "Stripes", open: false, keys: ["stripes", "stripeDensity"] },
    { title: "Melt", open: false, keys: ["melt"] },
    { title: "RAW damage", open: false, keys: [...RawDamageKeys, "rawReadout", "rawColorBlocks"] },
  ];
}

export class VideoEditorUI {
  static async create(options) {
    return new VideoEditorUI({ ...options, painter: await TapePainter.create() });
  }

  constructor(options) {
    this.options = options;
    this.catalog = Array.isArray(options.catalog) ? options.catalog : options.catalog.controls;
    this.controls = [...this.catalog.filter(control => SupportedKeys.includes(control.key)),
      { key: "pixelSize", title: "Pixel size", min: 0, max: PixelatePolicy.MAX, step: PixelatePolicy.STEP, uiMax: PixelatePolicy.MAX_INDEX, uiStep: 1, default: 0, hint: "Off, then even pixel sizes from 4 to 48." },
      { key: "pixelPalette", title: "Palette", min: 0, max: PixelPalettes.length - 1, step: 1, default: 0, hint: "Classic, Arcade, Quest, Candy or Ember 32. Colors are chosen before the glitch effects." },
      { key: "wander", title: "Wrangling", min: 0, max: WranglingPolicy.MAX, step: 0.01, default: 0, hint: "Smooth drift around the base values. Zero ingredients stay off." },
    ];
    this.snapshot = { settings: defaults(this.controls), ready: false, random: true, randomPreferences: new RandomPreferences() };
    this.painter = options.painter;
    this.image = null;
    this.overlayCache = null;
    this.createPresets(options.presets);
    this.createControls();
    this.randomSettings = new RandomSettingsPanel({
      entry: $("random-settings-button"), container: $("random-settings"), controls: $("controls"),
      resetEffects: $("reset"), preferences: this.snapshot.randomPreferences,
      onChange: preferences => this.emit("onPreferences", preferences),
    });
    this.fullscreen = new FullscreenPreview({ stage: $("stage"), enter: $("fullscreen"), exit: $("exit-fullscreen"),
      onError: message => this.emit("onError", message) });
    this.textEditor = new TextEditor({ painter: this.painter, stage: $("stage"), panel: $("tape-panel"), overlay: $("tape-overlay"),
      onChange: () => { this.overlayCache = null; this.emit("onText", this.textEditor.snapshot()); },
      onState: () => this.update(this.snapshot) });
    $("text-toggle").addEventListener("click", () => this.textEditor.toggle());
    $("random").addEventListener("click", () => this.emit("onRandom"));
    $("custom").addEventListener("click", () => this.emit("onCustom"));
    $("dice").addEventListener("click", () => this.emit("onDice"));
    $("random-bpm").addEventListener("input", () => this.emit("onTempo", { bpm: Number($("random-bpm").value) }));
    $("random-intensity").addEventListener("input", () => {
      if (!$("random-intensity").disabled) this.emit("onPreferences",
        this.randomSettings.preferences.withIntensity(Number($("random-intensity").value)));
    });
    for (const length of RandomCycleLengths) {
      const button = document.createElement("button");
      button.type = "button";
      button.textContent = length.label;
      button.dataset.beats = String(length.value);
      button.addEventListener("click", () => this.emit("onTempo", { beats: length.value }));
      $("random-cycle-lengths").append(button);
    }
    $("random-tap").addEventListener("click", () => this.emit("onTap"));
    $("random-sync").addEventListener("click", () => this.emit("onSync"));
    $("playback-speed").addEventListener("input", () => this.emit("onSpeed", Number($("playback-speed").value)));
    $("photo-exposure").addEventListener("input", () => this.emit("onExposure", Number($("photo-exposure").value)));
    $("photo-exposure").addEventListener("dblclick", () => this.emit("onExposure", 0));
    $("rotate").addEventListener("click", () => this.emit("onRotate"));
    $("axis").addEventListener("click", () => this.emit("onAxis"));
    $("original").addEventListener("click", () => this.emit("onOriginal", !this.snapshot.original));
    $("reset").addEventListener("click", () => this.emit("onReset"));
    $("about-button").addEventListener("click", () => $("about").showModal());
    document.querySelectorAll(".about-processing").forEach(button => button.addEventListener("click", () => $("about").showModal()));
    $("close-about").addEventListener("click", () => $("about").close());
    document.addEventListener("keydown", event => {
      if (event.defaultPrevented || this.fullscreen.active || this.fullscreen.pending) return;
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "o" && !$("open").disabled) {
        event.preventDefault(); $("file").click();
      }
      if (event.code === "Space" && !["INPUT", "TEXTAREA", "SELECT", "BUTTON", "SUMMARY"].includes(document.activeElement.tagName)
        && !$("about").open && !$("play").disabled) { event.preventDefault(); $("play").click(); }
    });
    this.update(this.snapshot);
  }

  emit(name, value) {
    try {
      const result = this.options[name]?.(value);
      if (result?.catch) result.catch(error => this.options.onError?.(error.message || String(error)));
    } catch (error) { this.options.onError?.(error.message || String(error)); }
  }

  get dragging() { return this.textEditor?.dragging ?? false; }

  setImage(image, { clearText = true } = {}) {
    this.image = image ? Object.freeze({ width: image.width, height: image.height }) : null;
    this.overlayCache = null;
    if (clearText) this.textEditor.clear();
    this.textEditor.setImage(this.image);
  }

  overlaySnapshot() {
    if (!this.overlayCache) {
      const labels = this.textEditor.snapshot();
      this.overlayCache = Object.freeze({ labels: Object.freeze(labels), pixels: this.image && labels.length
        ? this.painter.raster(labels, this.image.width, this.image.height) : null });
    }
    return this.overlayCache;
  }

  clearText() {
    this.textEditor.clear();
    this.overlayCache = null;
  }

  createPresets(presets) {
    const records = Array.isArray(presets) ? presets : presets.presets;
    const looks = records.some(preset => preset.id === "pixelate") ? records
      : [...records, { id: "pixelate", name: "Pixelate" }];
    for (const preset of [{ id: "original", name: "No effects" }, ...looks.filter(preset => preset.id !== "original")]) {
      const button = document.createElement("button");
      button.className = "preset";
      button.dataset.preset = preset.id;
      button.setAttribute("aria-pressed", "false");
      const name = document.createElement("span"); name.textContent = preset.name;
      const description = document.createElement("small"); description.textContent = descriptions[preset.name] ?? "Keep exposure and text.";
      button.append(name, description);
      button.addEventListener("click", () => this.emit("onPreset", preset.id));
      $("presets").append(button);
    }
  }

  createControls() {
    for (const group of controlGroups()) {
      const section = document.createElement("details"); section.className = "control-group"; section.open = group.open;
      const summary = document.createElement("summary"); summary.textContent = group.title; section.append(summary);
      for (const key of group.keys) {
        const control = this.controls.find(item => item.key === key);
        if (!control) continue;
        const row = document.createElement("div"); row.className = "control";
        const label = document.createElement("label"); label.htmlFor = "effect-" + key; label.title = control.hint;
        label.append(document.createTextNode(control.title));
        const output = document.createElement("output"); output.id = "value-" + key; output.htmlFor = "effect-" + key; label.append(output);
        const input = document.createElement("input");
        Object.assign(input, { type: "range", id: "effect-" + key, min: control.min, max: control.uiMax ?? control.max,
          step: control.uiStep ?? control.step, disabled: true });
        input.title = control.hint;
        input.addEventListener("input", () => {
          const value = Number(input.value);
          const current = this.snapshot.random ? this.snapshot.frame?.settings ?? this.snapshot.settings : this.snapshot.settings;
          this.emit("onChange", { ...current, [key]: key === "pixelSize" ? pixelSizeFromIndex(value) : value });
        });
        row.append(label, input); section.append(row);
      }
      if (group.title === "Melt") {
        this.meltLine = meltLineControl(height => this.emit("onMeltLine", height));
        section.append(this.meltLine.element);
      }
      $("controls").append(section);
    }
  }

  update(snapshot) {
    this.snapshot = snapshot;
    const settings = snapshot.random ? snapshot.frame?.settings ?? snapshot.settings : snapshot.settings;
    const values = { ...defaults(this.controls), ...settings };
    const usable = snapshot.ready && snapshot.hasClip && !snapshot.busy && !snapshot.exporting;
    const compose = usable && !snapshot.original;
    document.body.classList.toggle("has-photo", !!snapshot.hasClip);
    $("random").disabled = !snapshot.ready || snapshot.busy || snapshot.exporting || snapshot.original;
    $("custom").disabled = $("random").disabled;
    $("random").setAttribute("aria-pressed", String(!!snapshot.random));
    $("custom").setAttribute("aria-pressed", String(!snapshot.random && !snapshot.preset));
    $("dice").disabled = !usable || !snapshot.random || snapshot.original;
    document.querySelectorAll(".preset").forEach(button => {
      button.disabled = !snapshot.ready || snapshot.busy || snapshot.exporting || snapshot.original;
      button.setAttribute("aria-pressed", String(button.dataset.preset === snapshot.preset));
    });
    this.randomSettings?.update(snapshot.randomPreferences ?? new RandomPreferences(), {
      visible: !!snapshot.random, enabled: usable && !snapshot.original,
    });
    this.textEditor?.setEnabled(compose);
    $("text-toggle").disabled = !compose;
    $("text-toggle").setAttribute("aria-pressed", String(!!this.textEditor?.editing));
    $("photo-exposure").disabled = !compose;
    $("photo-exposure").value = String(snapshot.exposure ?? 0);
    const exposure = snapshot.exposure ?? 0;
    $("exposure-value").textContent = `${exposure > 0 ? "+" : ""}${exposure.toFixed(1)} EV`;
    $("playback-speed").closest("label").hidden = !!snapshot.random;
    $("random-tempo").hidden = !snapshot.random;
    const tempo = snapshot.tempo ?? new RandomTempo();
    $("random-bpm").value = String(tempo.bpm);
    $("random-bpm-value").textContent = `${tempo.bpm} BPM`;
    $("random-bpm").setAttribute("aria-valuetext", `${tempo.bpm} BPM`);
    const intensity = (snapshot.randomPreferences ?? new RandomPreferences()).intensityPercent;
    $("random-intensity").value = String(intensity);
    $("random-intensity-value").textContent = `${intensity}%`;
    $("random-intensity").setAttribute("aria-valuetext", `${intensity}%`);
    const tempoEnabled = snapshot.ready && !snapshot.busy && !snapshot.exporting && !snapshot.original;
    for (const input of $("random-tempo").querySelectorAll("button, input")) input.disabled = !tempoEnabled;
    for (const choice of $("random-cycle-lengths").children) choice.setAttribute("aria-pressed", String(Number(choice.dataset.beats) === tempo.beats));
    $("playback-speed").disabled = !usable || snapshot.original;
    $("playback-speed").value = String(snapshot.speed ?? PlaybackPolicy.DEFAULT);
    $("speed-value").textContent = `${snapshot.speed ?? PlaybackPolicy.DEFAULT}%`;
    $("rotate").disabled = !usable || snapshot.original;
    $("axis").disabled = !usable || snapshot.original;
    $("axis").textContent = snapshot.axis === Axis.HORIZONTAL ? "Horizontal" : "Vertical";
    $("original").disabled = !usable || !snapshot.frame;
    $("original").setAttribute("aria-pressed", String(!!snapshot.original));
    $("reset").disabled = !usable || snapshot.original;
    this.meltLine?.update(snapshot.meltLineHeight ?? null, compose);
    this.fullscreen?.update(usable && !!snapshot.frame && !snapshot.original);
    $("loading").hidden = !snapshot.loading;
    $("view-mode").textContent = snapshot.original ? "ORIGINAL" : !snapshot.hasClip ? "READY WHEN YOU ARE"
      : snapshot.exporting ? "EXPORTING" : !snapshot.playing ? "PAUSED" : snapshot.random ? "RANDOM" : "LIVE SIGNAL";
    $("engine-state").textContent = !snapshot.ready ? "Starting the editor…" : snapshot.exporting ? "Preparing MP4"
      : snapshot.original ? "Original video" : !snapshot.hasClip ? "On-device processing" : snapshot.random ? "Random exploring" : "Your mix";
    $("dimensions").textContent = snapshot.width && snapshot.height ? `${snapshot.width} × ${snapshot.height} · MP4 EXPORT`
      : "Saves a new MP4. Your original stays unchanged.";
    for (const control of this.controls) {
      const input = $("effect-" + control.key);
      const value = values[control.key];
      input.value = String(control.key === "pixelSize" ? pixelIndex(value) : value);
      input.disabled = !compose || (control.key === "pixelPalette" && values.pixelSize === 0)
        || (control.key === "crtLineSize" && values.crtBeam === 0)
        || (CoronaKeys.includes(control.key) && control.requires.some(group =>
          !group.some(key => values[key] !== this.controls.find(item => item.key === key).default)));
      $("value-" + control.key).textContent = control.key === "pixelSize" ? value > 0 ? `${value} px` : "Off"
        : control.key === "pixelPalette" ? PixelPalettes[pixelPalette(value)].name
        : control.key === "wander" || (RawDamageKeys.includes(control.key) || control.key === "rawReadout" || control.key === "rawColorBlocks") ? `${(value * 100).toFixed(0)}%` : Number(value).toFixed(2);
      if (control.key === "pixelPalette") input.setAttribute("aria-valuetext", PixelPalettes[pixelPalette(value)].name);
      if ((RawDamageKeys.includes(control.key) || control.key === "rawReadout" || control.key === "rawColorBlocks")) input.setAttribute("aria-valuetext", `${(value * 100).toFixed(0)} percent ${control.title}`);
    }
  }
}
