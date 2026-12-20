// Standalone Web trial. The released journey still chooses every base target.
import { RandomMixtureData } from "./random-mixture-data.js";

export const Peak = Object.freeze({ NONE: "none", SOLO: "solo", STACK: "stack" });
const period = 16;
const step = 0x9e3779b97f4a7c15n;
const scheduleSalt = 0x5343484544554c45n;
const styleSalt = 0x5045414b54595045n;
const peakSalt = 0x5045414b4d495845n;
const transitionSalt = 0x5452414e5349544en;
const geometry = ["bend", "echo", "prism", "detail"];
const signal = ["tape", "tear", "color", "noise", "crt"];
const texture = ["melt", "fractals", "corona", "phosphor", "stripes"];
const groups = [...geometry, ...signal, ...texture];
const amplitudes = new Set(RandomMixtureData.policy.amplitudeKeys);
const members = RandomMixtureData.groupMembers;
const mixKeys = [...groups, "tone"].flatMap(group => members[group]);
export const releaseKeys = new Set(mixKeys.filter(key => amplitudes.has(key)));

// Each pair of windows gets both kinds in a shuffled order. Jitter leaves a
// minimum of ten cycles between peaks, even across a window boundary.
function scheduledPeak(seed, cycle, Random) {
  const block = Math.floor(cycle / period);
  const position = new Random(seed ^ BigInt(block) * step ^ scheduleSalt);
  if (cycle % period !== position.integer(3, 9)) return Peak.NONE;
  const order = new Random(seed ^ BigInt(Math.floor(block / 2)) * step ^ styleSalt);
  return block % 2 === order.integer(0, 1) ? Peak.STACK : Peak.SOLO;
}

function peakGroups(peak, preferences, random, base) {
  // A continuous Melt run owns one height. Only amplify an existing run so
  // a peak cannot bridge two unrelated heights and jump at the next hold.
  const choose = (pool, count) => preferences.selected(
    pool.filter(group => group !== "melt" || base.melt > 0), count, group => group, random);

  if (peak === Peak.SOLO) return choose(groups, 1);
  // Different kinds of damage should remain legible together. Don't fill a
  // stack with six varieties of interference or six heavy texture passes.
  const count = random.integer(4, 6);
  const selected = [...choose(geometry, 2), ...choose(signal, count - 3), ...choose(texture, 1)];
  const spare = groups.filter(group => !selected.includes(group));
  return selected.concat(choose(spare, count - selected.length));
}

function peakTarget(base, neutral, selected, peak, random) {
  const solo = peak === Peak.SOLO;
  const result = { ...base };
  // Leave RAW, Codec, pixel cells, Mix, exposure and manual-only axes alone.
  for (const key of mixKeys) result[key] = neutral[key];
  const sample = (low, high) => Math.fround(random.integer(low, high) / 100);
  const strong = () => solo ? sample(87, 100) : sample(66, 94);
  const either = () => random.integer(0, 1) === 1;
  for (const group of selected) {
    switch (group) {
      case "bend":
        if (either()) {
          result.displacement = strong();
          result.bendShape = sample(10, 95);
        } else {
          result.scatter = strong();
          result.scatterDetail = sample(12, 86);
        }
        break;
      case "echo":
        if (either()) result.echoTrain = strong();
        else result.comb = strong();
        result.combSpacing = sample(8, 96);
        break;
      case "prism":
        if (either()) result.radialRGB = strong();
        else {
          result.rainbow = strong();
          result.rainbowRadius = sample(15, 90);
          result.rainbowSpread = sample(16, 75);
        }
        break;
      case "detail":
        result.spectralGain = either() ? strong() : -strong();
        break;
      case "tape":
        result.tracking = strong();
        result.lineJitter = sample(9, 28);
        break;
      case "tear":
        result.tear = strong();
        result.tearPosition = sample(18, 82);
        result.tearSpread = sample(15, 53);
        result.tearRainbow = sample(30, 95);
        result.tearDrift = sample(18, 66);
        break;
      case "color":
        if (either()) result.chromaSmear = either() ? strong() : -strong();
        else result.crossColor = strong();
        result.colorDrive = sample(35, 75);
        break;
      case "noise":
        result.interference = strong();
        result.interferenceFrequency = sample(2, 89);
        result.interferenceAngle = sample(-95, 95);
        break;
      case "crt":
        result.crtBeam = strong();
        result.crtMask = sample(20, 52);
        if (solo) result.crtGlow = sample(40, 88);
        result.barrel = sample(35, 90);
        break;
      case "melt":
        result.melt = strong();
        break;
      case "fractals":
        result.selfsimilarity = strong();
        result.fractalDetail = Math.fround(random.integer(22, 46) / 20);
        break;
      case "corona":
        result.corona = strong();
        result.coronaThreshold = sample(30, 57);
        result.coronaBreakup = sample(23, 80);
        break;
      case "phosphor":
        result.phosphorAmount = strong();
        result.surfaceStructure = sample(32, 63);
        result.phosphorSize = Math.fround(random.integer(75, 140) / 10);
        break;
      case "stripes":
        result.stripes = strong();
        result.stripeDensity = sample(9, 84);
        break;
    }
  }
  if (result.displacement || result.scatter || result.spectralGain || result.echoTrain || result.comb) {
    // Give isolated spectral gestures a broad band that reaches the subject.
    result.frequency = solo ? sample(4, 36) : sample(4, 72);
    result.bandwidth = solo ? sample(60, 92) : sample(32, 82);
  } else if (result.codecQuality < 1) {
    result.frequency = base.frequency;
    result.bandwidth = base.bandwidth;
  }
  return result;
}

export function previewTransition({ seed, cycle, from, to, neutral, preferences, Random }) {
  const scheduled = scheduledPeak(seed, cycle, Random);
  const random = new Random(seed ^ BigInt(cycle) * step ^ peakSalt);
  const selected = scheduled === Peak.NONE ? [] : peakGroups(scheduled, preferences, random, to);
  const peak = !selected.length ? Peak.NONE : selected.length === 1 ? Peak.SOLO : scheduled;
  const target = peak === Peak.NONE ? to : peakTarget(to, neutral, selected, peak, random);
  const timing = new Random(seed ^ BigInt(cycle) * step ^ transitionSalt);
  // Keep the entry from the displayed frame exact. Occasionally let the old
  // treatment recede before bringing the new one up. Never cut to Original.
  const release = cycle > 0 && (peak !== Peak.NONE || timing.integer(0, 3) === 0);
  const span = release ? timing.integer(74, 86) / 100 : null;
  return { from, to: target, peak, span, selected };
}
