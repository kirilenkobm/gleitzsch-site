import { CodecKeys, CoronaKeys, PhosphorControlKeys, PixelatePolicy, RasterBloomKeys, RawDamageKeys, SupportedKeys, WranglingPolicy } from "./model.js";
import { PixelPalettes } from "./pixel-palettes.js";

// UI order is independent of the order used to serialize effect settings.
export const editorGroups = [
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
  { title: "Color & spectrum", open: false, keys: ["radialRGB", "rainbow", "rainbowRadius", "rainbowSpread", "dispersion", "spectralGain", "frequency", "bandwidth"] },
  { title: "Codec", open: false, keys: CodecKeys },
  { title: "Corona", open: false, keys: CoronaKeys },
  { title: "Stripes", open: false, keys: ["stripes", "stripeDensity"] },
  { title: "Melt", open: false, keys: ["melt"] },
  { title: "RAW damage", open: false, keys: [...RawDamageKeys, "rawReadout", "rawColorBlocks"] },
];

// Stability needs successive frames. Still recipes keep its value.
export const photoGroups = editorGroups.map(group => ({
  ...group, keys: group.keys.filter(key => key !== "codecStability"),
}));

export function editorControls(controls) {
  return [
    ...controls.filter(control => SupportedKeys.includes(control.key)),
    { key: "pixelSize", title: "Pixel size", min: 0, max: PixelatePolicy.MAX, step: PixelatePolicy.STEP, uiMax: PixelatePolicy.MAX_INDEX, uiStep: 1, default: 0, hint: "Off, then even pixel sizes from 4 to 48." },
    { key: "pixelPalette", title: "Palette", min: 0, max: PixelPalettes.length - 1, step: 1, default: 0, hint: "Classic, Arcade, Quest, Candy or Ember 32. Colors are chosen before the glitch effects." },
    { key: "wander", title: "Wrangling", min: 0, max: WranglingPolicy.MAX, step: 0.01, default: 0, hint: "Smooth drift around the base values. Zero ingredients stay off." },
  ];
}

// The picker adds its own Original action. Pixelate is an editor action outside the factory.
export function editorPresets(records) {
  const looks = records.filter(preset => preset.id !== "original");
  if (!looks.some(preset => preset.id === "pixelate")) {
    looks.push({
      id: "pixelate", name: "Pixelate", pixelSize: PixelatePolicy.DEFAULT,
      settings: {}, signal: {}, wander: 0, direction: "Horizontal", signalSeed: 1337,
    });
  }
  return looks;
}
