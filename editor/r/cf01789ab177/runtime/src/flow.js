// Port of production RecipeFlow/GlitchSettings.randomize. The full generator is
// reference-tested before the renderer projects it to its supported controls.
import { RandomPreferences, RandomFrequency, RawDamageRandomPolicy, randomGroup } from "./random-preferences.js";
import { CRTPolicy, PhosphorPolicy, PhosphorFixedKeys, phosphorSize, crtLineSize, RawDamageKeys, RawDamageDefaults, rawDamageSnapshot, RasterBloomKeys, RasterBloomDefaults, VideoFaultKeys, CodecTapeDefaults } from "./model.js";
import { previewTransition, releaseKeys } from "./random-peaks.js";
import { mixtureTarget } from "./random-mixtures.js";
import { RandomMixtureData } from "./random-mixture-data.js";

const f = Math.fround;
const add = (a, b) => f(f(a) + f(b));
const sub = (a, b) => f(f(a) - f(b));
const mul = (a, b) => f(f(a) * f(b));
const div = (a, b) => f(f(a) / f(b));
const roundAway = (v) => v < 0 ? -Math.round(-v) : Math.round(v);
const clamp = (v, low, high) => Math.max(low, Math.min(high, v));
const intensitySensitiveKeys = new Set(RandomMixtureData.policy.intensitySensitiveKeys);
const intensityKeys = [...RandomMixtureData.policy.amplitudeKeys, ...RawDamageKeys, "rgbSplit", "noise", "interlace"];

export const RewindPolicy = Object.freeze({ STATES: 3, TRANSITION_SECONDS: 2, HOLD_SECONDS: 0.4 });
export const RewindPhase = Object.freeze({ MOVING: "moving", ARRIVED: "arrived", EXHAUSTED: "exhausted" });

export class RecipeRewindPlan {
  constructor(entry, stops) { this.entry = entry; this.stops = stops; }
  position(elapsed) {
    if (!this.stops.length) return { time: this.entry, step: 0, count: 0, progress: 1, phase: RewindPhase.EXHAUSTED };
    const time = Number.isFinite(elapsed) ? Math.max(0, elapsed) : 0;
    const period = RewindPolicy.TRANSITION_SECONDS + RewindPolicy.HOLD_SECONDS;
    const index = Math.min(this.stops.length - 1, Math.floor(time / period));
    const progress = clamp((time - index * period) / RewindPolicy.TRANSITION_SECONDS, 0, 1);
    const from = index === 0 ? this.entry : this.stops[index - 1];
    const phase = time >= this.stops.length * period ? RewindPhase.EXHAUSTED : progress === 1 ? RewindPhase.ARRIVED : RewindPhase.MOVING;
    return { time: from + (this.stops[index] - from) * progress, step: index + 1, count: this.stops.length, progress, phase };
  }
}

export class RecipeRandom {
  constructor(seed) { this.state = BigInt.asUintN(64, BigInt(seed)); }

  next() {
    this.state = BigInt.asUintN(64, this.state + 0x9e3779b97f4a7c15n);
    let z = this.state;
    z = BigInt.asUintN(64, (z ^ z >> 30n) * 0xbf58476d1ce4e5b9n);
    z = BigInt.asUintN(64, (z ^ z >> 27n) * 0x94d049bb133111ebn);
    return z ^ z >> 31n;
  }

  integer(lower, upper) {
    const bound = BigInt(upper - lower + 1);
    const threshold = ((1n << 64n) - bound) % bound;
    for (;;) {
      const product = this.next() * bound;
      if (BigInt.asUintN(64, product) >= threshold) return lower + Number(product >> 64n);
    }
  }

  float(lower, upper) {
    const bound = 16777217n;
    const threshold = ((1n << 32n) - bound) % bound;
    for (;;) {
      const product = (this.next() & 0xffffffffn) * bound;
      if ((product & 0xffffffffn) < threshold) continue;
      const bits = Number(product >> 32n);
      return bits === 16777216 ? f(upper) : add(mul(sub(upper, lower), div(bits, 16777216)), lower);
    }
  }

  shuffled(values) {
    const result = [...values];
    for (let i = 0; i < result.length - 1; i++) {
      const j = this.integer(i, result.length - 1);
      [result[i], result[j]] = [result[j], result[i]];
    }
    return result;
  }
}

const Ingredient = Object.freeze({
  DISPLACEMENT: "displacement", GAIN: "spectralGain", COMB: "comb", SCATTER: "scatter",
  RADIAL: "radialRGB", DISPERSION: "dispersion", RAINBOW: "rainbow",
});
const { DISPLACEMENT, GAIN, COMB, SCATTER, RADIAL, DISPERSION, RAINBOW } = Ingredient;
const ingredients = Object.values(Ingredient);
const ranges = Object.freeze({
  [DISPLACEMENT]: [[8, 20], [16, 40], [40, 65]],
  [GAIN]: [[18, 40], [35, 70], [65, 95]],
  [COMB]: [[8, 22], [18, 40], [40, 65]],
  [SCATTER]: [[3, 10], [10, 26], [26, 46]],
  [RADIAL]: [[4, 14], [14, 35], [35, 65]],
  [DISPERSION]: [[10, 25], [20, 50], [45, 80]],
  [RAINBOW]: [[16, 35], [35, 65], [65, 90]],
});
const partners = Object.freeze({
  [DISPLACEMENT]: [RADIAL, SCATTER, GAIN, DISPERSION],
  [GAIN]: [COMB, RADIAL, SCATTER, RAINBOW],
  [COMB]: [DISPERSION, SCATTER, RADIAL, GAIN],
  [SCATTER]: [RAINBOW, DISPERSION, RADIAL, DISPLACEMENT],
  [RADIAL]: [RAINBOW, SCATTER, COMB, GAIN],
  [DISPERSION]: [RAINBOW, SCATTER, COMB, GAIN],
  [RAINBOW]: [RADIAL, SCATTER, GAIN, DISPLACEMENT],
});

const hasSpectral = (s) => ["displacement", "spectralGain", "comb", "echoTrain", "scatter", "rgbSplit", "dispersion"]
  .some((key) => s[key] !== 0) || s.codecQuality < 1;
const strengths = (s) => [s.displacement, s.spectralGain, s.comb, s.scatter, s.radialRGB, s.dispersion,
  s.rainbow, s.noise, s.interlace, s.stripes];
export const hasFlowLead = (s) => s.stripes >= f(0.12) || s.echoTrain >= f(0.25)
  || s.displacement >= f(0.12) || Math.abs(s.spectralGain) >= f(0.4) || s.comb >= f(0.18)
  || s.scatter >= f(0.1) || s.radialRGB >= f(0.14) || s.dispersion >= f(0.2) || s.interlace >= f(0.3);

function ease(value) {
  const t = clamp(f(value), 0, 1);
  return clamp(mul(mul(mul(t, t), t), add(mul(t, sub(mul(t, 6), 15)), 10)), 0, 1);
}

export const RecipeGeneration = Object.freeze({ CLASSIC: "classic", MIXTURES_V1: "mixtures-v1", MIXTURES: "mixtures", PREVIEW: "preview" });

export class RecipeFlow {
  static DEFAULT_SPEED = 3.5;

  constructor(settings, seed, controls, preferences = new RandomPreferences(), beatBased = false, generation = RecipeGeneration.PREVIEW) {
    this.beatBased = beatBased;
    this.generation = generation;
    this.controls = controls;
    this.preferences = preferences;
    this.neutral = { rgbSplit: 0, pixelSize: 0, pixelPalette: 0, noise: 0, interlace: 0, interlaceSpacing: 0, interlaceJitter: 0,
      effectMix: 1, wander: 0, wanderSpeed: 0, exposure: 0, saturation: 0, crtLineSize: CRTPolicy.DEFAULT_LINE_SIZE, meltLineHeight: -1,
      ...CodecTapeDefaults, ...Object.fromEntries(controls.map((c) => [c.key, f(c.default)])),
      phosphorSize:PhosphorPolicy.DEFAULT_SIZE, phosphorDrive: PhosphorPolicy.DRIVE,
      phosphorSoftness: PhosphorPolicy.SOFTNESS, screenNoiseVariation:PhosphorPolicy.VARIATION, ...RawDamageDefaults };
    this.initial = { ...this.neutral, ...Object.fromEntries(Object.entries(settings).map(([k, v]) => [k, f(v)])),
      crtLineSize:crtLineSize(settings.crtLineSize), phosphorSize:phosphorSize(settings.phosphorSize), phosphorDrive: PhosphorPolicy.DRIVE,
      phosphorSoftness: PhosphorPolicy.SOFTNESS, screenNoiseVariation:PhosphorPolicy.VARIATION,
      pixelSize: 0, pixelPalette: 0, wander: 0, wanderSpeed: 0, ...rawDamageSnapshot(settings),
      interlaceSpacing: Math.min(f(0.25), settings.interlaceSpacing ?? 0) };
    this.seed = BigInt(seed);
    this.signalControls = controls.filter((c) => c.namespace !== "mix" && !RawDamageKeys.includes(c.key) && !RasterBloomKeys.includes(c.key));
    this.leadControls = this.signalControls.filter((c) => c.requires.length === 0 && !VideoFaultKeys.includes(c.key));
    this.axes = [...new Set([...Object.keys(this.neutral), ...controls.map((c) => c.key)])]
      .filter(key => key !== "pixelPalette" && key !== "meltLineHeight" && key !== "rawReadout" && key !== "rawColorBlocks" && (!RawDamageKeys.includes(key) || preferences.get("rawDamage") !== RandomFrequency.OFF) && !PhosphorFixedKeys.includes(key));
    this.effectAxes = new Set(["echoTrain", "displacement", "spectralGain", "comb", "scatter", "rgbSplit",
      "radialRGB", "rainbow", "noise", "interlace", "dispersion", "stripes", "melt", "selfsimilarity",
      "surfaceStructure", "phosphorAmount", "screenNoise", "corona", "rasterBloom", "codecRipple", "codecImprint", "codecOverflow", ...this.leadControls.map((c) => c.key)]);
    this.reset();
  }

  reset() {
    this.checkpoints = [];
    this.random = new RecipeRandom(this.seed);
    this.from = this.initial;
    this.to = this.initial;
    this.start = 0;
    this.cycle = 0;
    this.chooseNext();
  }

  enabled(control, settings) {
    return control.requires.every((alternatives) => alternatives.some((key) => settings[key] !== this.neutral[key]));
  }

  randomized() {
    const s = { ...this.neutral, effectMix: this.initial.effectMix ?? 1 };
    const roll = () => this.random.integer(0, 99);
    const sample = (range) => div(this.random.integer(...range), 100);
    const mood = roll();
    const tier = mood < 25 ? 0 : mood < 85 ? 1 : 2;
    const primary = this.preferences.usesDefaultSelection ? ingredients[this.random.integer(0, ingredients.length - 1)]
      : this.preferences.selected(ingredients, 1, randomGroup, this.random)[0];
    if (primary === undefined) return s;
    const leaders = roll() < 20 ? 2 : 1;
    const count = roll();
    const companions = Math.max(leaders - 1, count < 25 ? 0 : count < 70 ? 1 : count < 95 ? 2 : 3);
    const additions = this.preferences.usesDefaultSelection ? this.random.shuffled(partners[primary]).slice(0, companions)
      : this.preferences.selected(partners[primary], companions, randomGroup, this.random);
    const selected = [primary, ...additions];
    selected.forEach((key, index) => {
      const amount = sample(ranges[key][tier]);
      const strength = index < leaders ? amount : Math.max(f(0.01), div(roundAway(mul(mul(amount, sample([30, 60])), 100)), 100));
      s[key] = key === GAIN && roll() < 50 ? -strength : strength;
    });
    if (hasSpectral(s)) {
      const scale = roll();
      s.frequency = sample(scale < 40 ? [0, 20] : scale < 80 ? [20, 55] : [55, 90]);
      s.bandwidth = sample(tier === 2 ? [30, 85] : [8, 60]);
      if (roll() < 50) s.originalBlend = sample(tier === 2 ? [15, 35] : [5, 25]);
    }
    if (s.comb !== 0 || s.echoTrain !== 0) s.combSpacing = sample([0, 100]);
    if (s.scatter !== 0) s.scatterDetail = sample([0, 100]);
    if (s.displacement !== 0 && roll() < 70) s.bendShape = sample([5, 95]);
    if (s.rainbow !== 0) { s.rainbowRadius = sample([5, 95]); s.rainbowSpread = sample([4, 80]); }
    return s;
  }

  // Sample the finished, unscaled mixture on its own stream. Do not disturb
  // classic recipe selection, existing cut points or later cycles.
  addCodecTape(candidate) {
    const policy = RandomMixtureData.policy;
    if (this.preferences.get("codec") === RandomFrequency.OFF ||
        candidate.codecQuality < policy.codecMinimumQualityPercent / 100 || candidate.codecQuality >= 1) return;
    const random = new RecipeRandom(this.seed ^ BigInt(this.cycle) * 0x9e3779b97f4a7c15n ^ BigInt(policy.codecSalt));
    if (random.integer(0, 99) >= policy.codecActivationChance) return;
    const bold = random.integer(0, 99) < policy.codecBoldChance;
    candidate.codecRipple = div(random.integer(...(bold ? policy.codecBoldRipplePercent : policy.codecRipplePercent)), 100);
    candidate.codecStability = div(random.integer(...policy.codecStabilityPercent), 100);
    candidate.codecImprint = random.integer(0, 99) < policy.codecImprintChance
      ? div(random.integer(...policy.codecImprintPercent), 100) : 0;
  }

  chooseNext() {
    let candidate;
    for (let attempt = 0; attempt < 32; attempt++) {
      candidate = this.randomized();
      candidate.exposure = this.initial.exposure;
      candidate.saturation = this.initial.saturation;
      if (mul(this.from.spectralGain, candidate.spectralGain) < 0) candidate.spectralGain *= -1;
      if (hasSpectral(candidate)) candidate.bandwidth = Math.max(f(0.18), candidate.bandwidth);
      const previous = strengths(this.from);
      const difference = strengths(candidate).reduce((total, value, i) => add(total, Math.abs(sub(previous[i], value))), 0);
      if (!this.preferences.hasCoreEffects || (hasFlowLead(candidate) && difference >= f(0.35))) break;
    }
    if (!hasFlowLead(candidate)) candidate = this.preferences.ensuringLead(candidate);
    if (this.preferences.includes("echo", 20, this.random)) {
      candidate.echoTrain = this.random.float(0.25, 0.85);
      candidate.combSpacing = this.random.float(0.15, 0.95);
    }
    if (this.preferences.includes("codec", 20, this.random)) candidate.codecQuality = this.random.float(0.25, 0.85);
    for (const key of ["noise", "interlace", "interlaceSpacing", "interlaceJitter", "exposure", "saturation"]) candidate[key] = 0;
    const selected = this.preferences.usesDefaultSelection ? this.random.shuffled(this.leadControls).slice(0, this.random.integer(1, 4))
      : this.preferences.selected(this.leadControls, this.random.integer(1, 4), c => randomGroup(c.key), this.random);
    for (const c of selected) {
      candidate[c.key] = this.random.float(c.min, c.max);
    }
    for (const c of this.signalControls.filter((c) => c.requires.length > 0 && c.key !== "crtLineSize")) {
      if (this.enabled(c, candidate) && this.preferences.get(randomGroup(c.key)) !== RandomFrequency.OFF) candidate[c.key] = this.random.float(c.min, c.max);
    }
    if (this.preferences.includes("stripes", 24, this.random)) {
      const mood = this.random.integer(0, 99);
      candidate.stripes = this.random.float(...(mood < 25 ? [0.12, 0.35] : mood < 85 ? [0.35, 0.75] : [0.85, 1]));
      candidate.stripeDensity = this.random.float(0, 1);
      if (candidate.stripes >= f(0.65)) {
        for (const [key, limit] of Object.entries({ displacement: 0.25, scatter: 0.12, comb: 0.25, echoTrain: 0.3,
          radialRGB: 0.2, interference: 0.2, signalNoise: 0.12, tracking: 0.25, tear: 0.25 })) {
          candidate[key] = Math.min(candidate[key], f(limit));
        }
      }
    }
    const meltRandom = new RecipeRandom(BigInt.asUintN(64, this.seed ^
      BigInt.asUintN(64, BigInt(this.cycle) * 0x9e3779b97f4a7c15n) ^ 0x4d454c54n));
    const meltRoll = meltRandom.next();
    candidate.melt = this.preferences.includesMelt(meltRoll) ? div(20 + Number((meltRoll >> 8n) % 81n), 100) : 0;
    const fractalRandom = new RecipeRandom(BigInt.asUintN(64, this.seed ^
      BigInt.asUintN(64, BigInt(this.cycle) * 0x9e3779b97f4a7c15n) ^ 0x46524143n));
    if (this.preferences.includesFractals(fractalRandom.next())) {
      candidate.selfsimilarity = div(35 + Number(fractalRandom.next() % 66n), 100);
      candidate.fractalDetail = div(20 + Number(fractalRandom.next() % 31n), 20);
    } else { candidate.selfsimilarity = 0; candidate.fractalDetail = f(1.75); }
    if (!this.preferences.usesDefaultSelection && hasSpectral(candidate)) candidate.bandwidth = Math.max(f(0.18), candidate.bandwidth);
    const pixelRandom = new RecipeRandom(BigInt.asUintN(64, this.seed ^
      BigInt.asUintN(64, BigInt(this.cycle) * 0x9e3779b97f4a7c15n) ^ 0x50495845n));
    candidate.pixelSize = this.preferences.includesPixelate(pixelRandom.next()) ? 4 + 2 * Number(pixelRandom.next() % 23n) : 0;
    const phosphorRandom = new RecipeRandom(BigInt.asUintN(64, this.seed ^
      BigInt.asUintN(64, BigInt(this.cycle) * 0x9e3779b97f4a7c15n) ^ 0x50484f53n));
    if (this.preferences.includesPhosphor(phosphorRandom.next())) {
      candidate.surfaceStructure = div(35 + Number(phosphorRandom.next() % 66n), 100);
      candidate.phosphorAmount = div(45 + Number(phosphorRandom.next() % 56n), 100);
      candidate.phosphorSize = div(70 + Number(phosphorRandom.next() % 81n), 10);
      // Retain both retired controls' draws so grain and subsequent targets keep
      // their established random sequence.
      phosphorRandom.next();
      phosphorRandom.next();
      candidate.screenNoise = div(20 + Number(phosphorRandom.next() % 81n), 100);
      candidate.screenNoiseVariation = 1;
    }
    Object.assign(candidate, rawDamageSnapshot(this.initial));
    candidate.rawReadout = this.initial.rawReadout ?? 0;
    candidate.rawColorBlocks = this.initial.rawColorBlocks ?? 0;
    if (this.preferences.get("rawDamage") !== RandomFrequency.OFF) {
      Object.assign(candidate, RawDamageDefaults);
      const random = new RecipeRandom(BigInt.asUintN(64, this.seed ^
        BigInt.asUintN(64, BigInt(this.cycle) * 0x9e3779b97f4a7c15n) ^ RawDamageRandomPolicy.SEED_SALT));
      if (this.preferences.includesRawDamage(random.next())) {
        const first = Number(random.next() % BigInt(RawDamageKeys.length));
        const amount = () => div(RawDamageRandomPolicy.MIN_PERCENT + Number(random.next() %
          BigInt(RawDamageRandomPolicy.MAX_PERCENT - RawDamageRandomPolicy.MIN_PERCENT + 1)), 100);
        candidate[RawDamageKeys[first]] = amount();
        if (Number(random.next() % 100n) < RawDamageRandomPolicy.TWO_FAULT_CHANCE) {
          const second = (first + 1 + Number(random.next() % BigInt(RawDamageKeys.length - 1))) % RawDamageKeys.length;
          candidate[RawDamageKeys[second]] = amount();
        }
      }
    }
    const coronaRandom = new RecipeRandom(BigInt.asUintN(64, this.seed ^
      BigInt.asUintN(64, BigInt(this.cycle) * 0x9e3779b97f4a7c15n) ^ 0x434f524fn));
    if (this.preferences.includesCorona(coronaRandom.next())) {
      candidate.corona = div(35 + Number(coronaRandom.next() % 52n), 100);
      candidate.coronaThreshold = div(34 + Number(coronaRandom.next() % 33n), 100);
      candidate.coronaBreakup = div(20 + Number(coronaRandom.next() % 51n), 100);
    } else { candidate.corona = 0; candidate.coronaThreshold = f(0.46); candidate.coronaBreakup = f(0.5); }
    if (this.generation !== RecipeGeneration.CLASSIC) {
      candidate = mixtureTarget({ legacy: candidate, vary: this.generation !== RecipeGeneration.MIXTURES_V1, neutral: this.neutral,
        seed: this.seed, cycle: this.cycle, preferences: this.preferences, controls: this.controls,
        makeRandom: state => new RecipeRandom(state) });
      this.addCodecTape(candidate);
    }
    // Keep manual Overflow and video faults without consuming extra Random draws.
    candidate.codecOverflow = this.initial.codecOverflow;
    for (const key of VideoFaultKeys) candidate[key] = this.initial[key] ?? 0;
    candidate.effectMix = this.initial.effectMix ?? 1;
    candidate.meltLineHeight = this.from.meltLineHeight;
    if (this.generation !== RecipeGeneration.CLASSIC && this.from.melt <= 0) {
      candidate.meltLineHeight = -1;
      if (candidate.melt > 0) {
        const policy = RandomMixtureData.policy;
        const heightRandom = new RecipeRandom(BigInt.asUintN(64, this.seed ^
          BigInt.asUintN(64, BigInt(this.cycle) * 0x9e3779b97f4a7c15n) ^ BigInt(policy.meltHeightSalt)));
        if (heightRandom.next() % 100n >= BigInt(policy.meltHeightAutoChance)) {
          const count = policy.meltHeightMaximumPercent - policy.meltHeightMinimumPercent + 1;
          candidate.meltLineHeight = div(policy.meltHeightMinimumPercent + Number(heightRandom.next() % BigInt(count)), 100);
        }
      }
    }
    // A peak changes only the displayed endpoints. Keep the normal from/to
    // pair and random state intact for the next cycle's similarity check.
    if (this.generation === RecipeGeneration.PREVIEW) {
      this.preview = previewTransition({ seed: this.seed, cycle: this.cycle, Random: RecipeRandom,
        from: this.cycle === 0 ? this.from : this.preview.to, to: candidate,
        neutral: this.neutral, preferences: this.preferences });
    }
    this.to = candidate;
    this.transition = [4, 6, 8][this.random.integer(0, 2)] * 0.75;
    this.hold = [2, 3, 4][this.random.integer(0, 2)] * 0.125;
    if (this.beatBased) {
      this.transition /= this.transition + this.hold;
      this.hold = 1 - this.transition;
    }
  }

  morph(a, b, progress, span = null) {
    if (progress <= 0) return { ...a, phosphorDrive: PhosphorPolicy.DRIVE, phosphorSoftness: PhosphorPolicy.SOFTNESS, screenNoiseVariation:PhosphorPolicy.VARIATION };
    if (progress >= 1) return { ...b, phosphorDrive: PhosphorPolicy.DRIVE, phosphorSoftness: PhosphorPolicy.SOFTNESS, screenNoiseVariation:PhosphorPolicy.VARIATION };
    const t = f(progress);
    const weight = ease(t);
    const outgoing = span ? ease(div(sub(span, t), span)) : 0;
    const incoming = span ? ease(div(sub(t, sub(1, span)), span)) : 0;
    const result = { ...a };
    for (const key of this.axes) {
      let value = add(a[key], mul(sub(b[key], a[key]), weight));
      if (span && releaseKeys.has(key)) {
        value = add(mul(a[key], outgoing), mul(b[key], incoming));
      } else if (this.effectAxes.has(key)) {
        if (a[key] === 0) value = mul(b[key], ease(div(t, 0.65)));
        else if (b[key] === 0) value = mul(a[key], sub(1, ease(div(sub(t, 0.35), 0.65))));
      }
      result[key] = value;
    }
    const oldPixelIndex = a.pixelSize > 0 ? (a.pixelSize - 2) / 2 : 0;
    const newPixelIndex = b.pixelSize > 0 ? (b.pixelSize - 2) / 2 : 0;
    const pixelIndex = roundAway(add(oldPixelIndex, mul(sub(newPixelIndex, oldPixelIndex), weight)));
    result.pixelSize = pixelIndex > 0 ? 2 + 2 * pixelIndex : 0;
    const shape = (key, oldActive, newActive) => {
      if (!oldActive && newActive) result[key] = b[key];
      else if (oldActive && !newActive) result[key] = a[key];
    };
    for (const key of ["frequency", "bandwidth", "originalBlend"]) shape(key, hasSpectral(a), hasSpectral(b));
    shape("combSpacing", a.comb !== 0 || a.echoTrain !== 0, b.comb !== 0 || b.echoTrain !== 0);
    shape("scatterDetail", a.scatter !== 0, b.scatter !== 0);
    shape("codecStability", a.codecRipple > 0, b.codecRipple > 0);
    shape("bendShape", a.displacement !== 0, b.displacement !== 0);
    for (const key of ["rainbowRadius", "rainbowSpread"]) shape(key, a.rainbow !== 0, b.rainbow !== 0);
    for (const key of ["interlaceSpacing", "interlaceJitter"]) shape(key, a.interlace !== 0, b.interlace !== 0);
    shape("stripeDensity", a.stripes > 0, b.stripes > 0);
    result.meltLineHeight = a.melt > 0 ? a.meltLineHeight : b.meltLineHeight;
    shape("fractalDetail", a.selfsimilarity > 0, b.selfsimilarity > 0);
    shape("phosphorSize", a.phosphorAmount > 0, b.phosphorAmount > 0);
    shape("coronaThreshold", a.corona > 0, b.corona > 0);
    shape("coronaBreakup", a.corona > 0, b.corona > 0);
    shape("rasterMoire", a.rasterBloom > 0, b.rasterBloom > 0);
    shape("rasterCells", a.rasterBloom > 0, b.rasterBloom > 0);
    for (const c of this.signalControls.filter((c) => c.requires.length > 0)) shape(c.key, this.enabled(c, a), this.enabled(c, b));
    result.phosphorSoftness = PhosphorPolicy.SOFTNESS;
    result.phosphorDrive = PhosphorPolicy.DRIVE;
    result.screenNoiseVariation = PhosphorPolicy.VARIATION;
    return result;
  }

  rememberCycle() {
    if (this.checkpoints.some((entry) => entry.cycle === this.cycle)) return;
    this.checkpoints.push({ from: this.from, to: this.to, start: this.start, cycle: this.cycle,
      transition: this.transition, hold: this.hold, preview: this.preview, randomState: this.random.state });
    this.checkpoints.sort((a, b) => a.cycle - b.cycle);
    this.checkpoints = this.checkpoints.slice(-8);
  }

  rewindPlan(elapsed) {
    const entry = Number.isFinite(elapsed) ? Math.max(0, elapsed) : 0;
    this.sample(entry);
    const stops = [...new Set([...this.checkpoints.map((c) => c.start), this.start])]
      .filter((time) => time < entry - 0.000001).sort((a, b) => b - a).slice(0, RewindPolicy.STATES);
    return new RecipeRewindPlan(entry, stops);
  }

  sample(elapsed) {
    const time = Number.isFinite(elapsed) ? Math.max(0, elapsed) : 0;
    if (time < this.start) {
      const checkpoint = [...this.checkpoints].reverse().find((entry) => entry.start <= time);
      if (checkpoint) {
        const { randomState, ...cycle } = checkpoint;
        Object.assign(this, cycle);
        this.random.state = randomState;
      } else this.reset();
    }
    while (time >= (this.beatBased ? this.start + 1 : this.start + this.transition + this.hold)) {
      this.rememberCycle();
      this.start += this.beatBased ? 1 : this.transition + this.hold;
      this.cycle++;
      this.from = this.to;
      this.chooseNext();
    }
    const progress = clamp((time - this.start) / this.transition, 0, 1);
    // Keep unscaled endpoints in the generator/checkpoints so intensity never
    // changes selection or timing. Preserve the displayed entry anchor.
    const { from, to, span } = this.preview ?? this;
    const settings = this.morph(this.cycle === 0 ? from : this.withIntensity(from), this.withIntensity(to), progress, span);
    return { settings: this.preferences.applyingVerticalJumpPolicy(settings), cycle: this.cycle,
      holding: time >= this.start + this.transition, progress, transitionSeconds: this.transition, holdSeconds: this.hold };
  }

  withIntensity(settings) {
    const policy = RandomMixtureData.policy;
    if (this.preferences.intensityPercent === policy.intensityDefaultPercent) return settings;
    const amount = div(this.preferences.intensityPercent, policy.intensityDefaultPercent);
    const factor = key => intensitySensitiveKeys.has(key)
      ? mul(amount, sub(1, mul(div(policy.intensityExtraAttenuationPercent, 100), sub(1, amount)))) : amount;
    const result = { ...settings };
    for (const key of intensityKeys) {
      if (RawDamageKeys.includes(key) && this.preferences.get("rawDamage") === RandomFrequency.OFF) continue;
      result[key] = add(this.neutral[key], mul(sub(settings[key], this.neutral[key]), factor(key)));
    }
    // Pixelate has discrete even sizes with a minimum active cell of four.
    const pixelIndex = roundAway(mul(settings.pixelSize > 0 ? (settings.pixelSize - 2) / 2 : 0, amount));
    result.pixelSize = pixelIndex > 0 ? 2 + 2 * pixelIndex : 0;
    return result;
  }

  snapped(settings) {
    const result = { ...settings };
    for (const key of this.axes) {
      const scale = key === "exposure" ? 20 : 100;
      result[key] = f(roundAway(div(settings[key], 1 / scale)) / scale);
    }
    if (result.comb === 0 && result.echoTrain === 0) result.combSpacing = 0;
    if (result.scatter === 0) result.scatterDetail = 0;
    if (result.codecRipple === 0) result.codecStability = this.neutral.codecStability;
    if (result.rainbow === 0) { result.rainbowRadius = f(0.4); result.rainbowSpread = f(0.4); }
    if (result.interlace === 0) { result.interlaceSpacing = 0; result.interlaceJitter = 0; }
    if (result.stripes === 0) result.stripeDensity = this.neutral.stripeDensity;
    if (result.rasterBloom === 0) { result.rasterMoire = RasterBloomDefaults.rasterMoire; result.rasterCells = RasterBloomDefaults.rasterCells; }
    if (result.corona === 0) { result.coronaThreshold = f(0.46); result.coronaBreakup = f(0.5); }
    if (result.displacement === 0) result.bendShape = 0;
    result.fractalDetail = result.selfsimilarity > 0 ? f(roundAway(div(result.fractalDetail, 0.05)) / 20) : f(1.75);
    if (result.phosphorAmount === 0) {
      result.phosphorSize = PhosphorPolicy.DEFAULT_SIZE;
    }
    result.screenNoiseVariation = PhosphorPolicy.VARIATION;
    result.phosphorSoftness = PhosphorPolicy.SOFTNESS;
    result.phosphorDrive = PhosphorPolicy.DRIVE;
    if (!hasSpectral(result)) { result.frequency = f(0.5); result.bandwidth = 0; result.originalBlend = 0; }
    for (const c of this.signalControls) if (!this.enabled(c, result)) result[c.key] = c.key === "crtLineSize" ? CRTPolicy.DEFAULT_LINE_SIZE : 0;
    return result;
  }
}

export function projectRecipe(settings, supportedKeys) {
  return Object.fromEntries(supportedKeys.map((key) => [key, settings[key]]));
}
