import { RandomMixtureData } from "./random-mixture-data.js";
import { RandomFrequency } from "./random-preferences.js";

const policy = RandomMixtureData.policy;
const f = Math.fround;
const add = (a, b) => f(f(a) + f(b));
const sub = (a, b) => f(f(a) - f(b));
const mul = (a, b) => f(f(a) * f(b));
const div = (a, b) => f(f(a) / f(b));
const clamp = (value, min, max) => Math.max(min, Math.min(max, value));
const golden = 0x9e3779b97f4a7c15n;
const amplitudes = new Set(policy.amplitudeKeys);
const templates = RandomMixtureData.recipes;
const effectKeys = Object.values(policy.groupEffectKeys).flat();
const carriedGroups = new Set(["pixelate", "rawDamage"]);
const variationGroups = [...policy.coreGroups, ...policy.signalGroups];
const Variation = Object.freeze({ MIXTURE: "mixture", ACCENT: "accent", SPARSE: "sparse" });

export const MixtureMode = Object.freeze({ RECIPE: 0, BLEND: 1, BLOCKS: 2 });

// Whole correlated snapshots, not image analysis or a perceptual quality score.
// makeRandom reuses RecipeFlow's cross-platform RNG without another clock/state.
export function mixtureTarget({ legacy, vary, neutral, seed, cycle, preferences, controls, makeRandom }) {
  const random = makeRandom(BigInt.asUintN(64, BigInt(seed) ^ BigInt(cycle) * golden ^ BigInt(policy.mixtureSalt)));
  const count = templates.length;
  const familyBlock = Math.floor(cycle / count);
  const rawDeck = block => makeRandom(BigInt.asUintN(64, BigInt(seed) ^ BigInt(block) * golden ^ BigInt(policy.familySalt)))
    .shuffled(Array.from({ length: count }, (_, index) => index));
  const deck = rawDeck(familyBlock);
  if (familyBlock > 0 && deck[0] === rawDeck(familyBlock - 1).at(-1)) [deck[0], deck[1]] = [deck[1], deck[0]];
  const primary = deck[cycle % count];
  const mode = random.integer(MixtureMode.RECIPE, MixtureMode.BLOCKS);
  const secondary = (primary + random.integer(1, count - 1)) % count;
  const bold = random.integer(0, 99) < policy.boldChance;
  const percent = range => div(random.integer(...range), 100);
  const amount = percent(bold ? policy.boldAmountPercent : policy.amountPercent);
  const snapshot = index => ({ ...neutral, ...Object.fromEntries(Object.entries(templates[index]).map(([key, value]) => [key, f(value)])) });
  const active = (settings, keys) => keys.some(key => settings[key] !== neutral[key]);
  const groupActive = (settings, group) => active(settings, policy.groupEffectKeys[group]);
  let result = snapshot(primary);

  if (mode === MixtureMode.BLEND) {
    const other = snapshot(secondary);
    const weight = percent(policy.blendPercent);
    for (const control of controls) {
      const key = control.key;
      result[key] = add(result[key], mul(sub(other[key], result[key]), weight));
    }
  } else if (mode === MixtureMode.BLOCKS) {
    result = { ...neutral };
    const order = random.shuffled(policy.blocks);
    const blocks = order.slice(0, random.integer(...policy.freeBlockCount));
    for (const block of blocks) {
      const keys = block.members.filter(key => amplitudes.has(key));
      const eligible = templates.map((_, index) => index).filter(index => active(snapshot(index), keys));
      const source = snapshot(eligible[random.integer(0, eligible.length - 1)]);
      for (const key of block.members) result[key] = source[key];
    }
  }

  for (const block of policy.blocks) {
    const sampled = random.integer(...block.gainPercent);
    const factor = div(bold ? Math.max(policy.boldMinimumBlockPercent, sampled) : sampled, 100);
    const gain = mul(amount, factor);
    for (const key of block.members.filter(key => amplitudes.has(key))) {
      result[key] = add(neutral[key], mul(sub(result[key], neutral[key]), gain));
    }
  }
  if (result.comb !== 0 || result.echoTrain !== 0) {
    result.combSpacing = clamp(add(result.combSpacing, percent(policy.combSpacingJitterPercent)), 0, 1);
  }
  if (["displacement", "comb", "scatter", "spectralGain"].some(key => result[key] !== 0)) {
    result.frequency = clamp(add(result.frequency, percent(policy.frequencyJitterPercent)), 0, 1);
  }

  function supplyTexture(texture) {
    const wasActive = groupActive(result, texture.group);
    const values = texture.values.map(value => {
      const [min, max, divisor] = bold ? value.bold : value.normal;
      return [value.key, div(random.integer(min, max), divisor)];
    });
    // A selected base recipe keeps its own coordinated form when already active.
    if (!wasActive) for (const [key, value] of values) result[key] = value;
  }
  const usedTextures = new Set();
  for (const chance of policy.textureChances) {
    if (random.integer(0, 99) >= chance) continue;
    const available = policy.textures.filter(texture => !usedTextures.has(texture.group));
    const texture = available[random.integer(0, available.length - 1)];
    usedTextures.add(texture.group);
    supplyTexture(texture);
  }

  function groupMembers(group) {
    return group === "detail" ? ["spectralGain"] : RandomMixtureData.groupMembers[group];
  }
  function clear(group) {
    for (const key of groupMembers(group)) result[key] = neutral[key];
  }
  for (const group of Object.keys(RandomMixtureData.groupMembers)) {
    if (carriedGroups.has(group)) continue;
    const frequency = preferences.get(group);
    if (frequency === RandomFrequency.OFF) clear(group);
    else if (frequency === RandomFrequency.LESS && random.integer(0, 99) < policy.lessDropChance) clear(group);
    else if (frequency === RandomFrequency.MORE && !groupActive(result, group)
      && random.integer(0, 99) < policy.moreSupplyChance) {
      const eligible = templates.map((_, index) => index).filter(index => groupActive(snapshot(index), group));
      if (eligible.length) {
        const source = snapshot(eligible[random.integer(0, eligible.length - 1)]);
        for (const key of groupMembers(group)) {
          result[key] = amplitudes.has(key) ? add(neutral[key], mul(sub(source[key], neutral[key]), amount)) : source[key];
        }
      } else {
        const texture = policy.textures.find(texture => texture.group === group);
        if (texture) supplyTexture(texture);
        else for (const key of groupMembers(group)) result[key] = legacy[key];
      }
    }
  }

  // This fallback accepts the existing preference-obeying candidate; it neither
  // forces a leader nor mistakes manual RAW / opted-in pixels for a base mixture.
  if (!active(result, effectKeys)) result = { ...legacy };
  // Shuffle the three arrangements separately from recipe and texture draws.
  // Both sources have already honored group frequencies. Keep Codec, textures
  // and the retired Original blend on the recipe path.
  if (vary && preferences.hasCoreEffects) {
    const size = policy.variationDeck.length;
    const block = Math.floor(cycle / size);
    const variation = makeRandom(BigInt(seed) ^ BigInt(block) * golden ^ BigInt(policy.variationSalt));
    const arrangement = variation.shuffled(policy.variationDeck)[cycle % size];
    if (arrangement !== Variation.MIXTURE) {
      const available = policy.signalGroups.filter(group => groupActive(result, group));
      const accent = arrangement === Variation.ACCENT && available.length
        ? available[variation.integer(0, available.length - 1)] : null;
      const gain = div(policy.accentGainPercent, 100);
      for (const group of variationGroups) {
        for (const key of RandomMixtureData.groupMembers[group]) {
          if (key === "originalBlend") continue;
          if (group !== accent) result[key] = legacy[key];
          else if (amplitudes.has(key)) result[key] = mul(result[key], gain);
        }
      }
    }
  }
  for (const group of ["pixelate", "rawDamage"]) {
    for (const key of RandomMixtureData.groupMembers[group]) result[key] = legacy[key];
  }
  result.pixelPalette = legacy.pixelPalette;
  result.rawReadout = legacy.rawReadout ?? 0;
  result.rawColorBlocks = legacy.rawColorBlocks ?? 0;
  result.exposure = legacy.exposure;
  result.saturation = legacy.saturation;
  result.wander = 0;
  result.wanderSpeed = 0;
  result.crtLineSize = neutral.crtLineSize;
  for (const control of controls) {
    const enabled = control.requires.every(alternatives => alternatives.some(key => result[key] !== neutral[key]));
    if (!enabled) result[control.key] = f(control.default);
    result[control.key] = f(clamp(result[control.key], f(control.min), f(control.max)));
  }
  const spectral = ["displacement", "spectralGain", "comb", "echoTrain", "scatter", "dispersion"].some(key => result[key] !== 0)
    || result.codecQuality < 1;
  if (!spectral) {
    result.frequency = neutral.frequency;
    result.bandwidth = neutral.bandwidth;
    result.originalBlend = neutral.originalBlend;
  } else result.bandwidth = Math.max(f(0.18), result.bandwidth);
  // RAW Off retains the literal manual snapshot, including JS Number precision.
  for (const key of RandomMixtureData.groupMembers.rawDamage) result[key] = legacy[key];
  return result;
}
