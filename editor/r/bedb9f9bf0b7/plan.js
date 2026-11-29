import { RecipeFlow, projectRecipe } from "./runtime/src/flow.js";
import {
  Axis, PixelatePolicy, PlaybackPolicy, SupportedKeys, WranglingPolicy,
  defaults, normalizedSettings, playbackRate, presetSettings, wranglingPhaseRate,
} from "./runtime/src/model.js";
import { RandomPreferences } from "./runtime/src/random-preferences.js";
import { ParameterWander } from "./runtime/src/wander.js";

export const VideoRecipeMode = Object.freeze({ PRESET: "preset", CUSTOM: "custom", RANDOM: "random" });

function controlSnapshot(controls) {
  return Object.freeze(controls.map(control => Object.freeze({ ...control,
    requires: Object.freeze((control.requires ?? []).map(group => Object.freeze([...group]))),
  })));
}

function preferenceSnapshot(preferences) {
  return preferences instanceof RandomPreferences ? preferences
    : new RandomPreferences(preferences?.overrides ?? preferences ?? {});
}

function effectSpeed(speed) {
  return Math.max(PlaybackPolicy.MIN, Math.min(PlaybackPolicy.MAX,
    Number.isFinite(speed) ? speed : PlaybackPolicy.DEFAULT));
}

/** Photo-editor preset selection policy, including standalone Pixelate.
 * The synthetic Pixelate record stores its size outside the factory JSON;
 * presetSettings alone would overwrite settings.pixelSize with zero. */
export function selectPreset({ preset, controls, current = {} }) {
  const values = !preset || preset.id === "original" ? defaults(controls) : presetSettings(preset, controls);
  if (preset?.id === "pixelate") {
    values.pixelSize = current.pixelSize > 0 ? current.pixelSize : PixelatePolicy.DEFAULT;
    values.pixelPalette = current.pixelSize > 0 ? current.pixelPalette ?? 0 : 0;
  }
  return Object.freeze(normalizedSettings(values, controls));
}

/** An immutable selection with a private, reconstructable RecipeFlow cache.
 * Sampling depends on clip time, never playback callbacks or loop count.
 * No exposure, text or source pixels belong in a recipe plan. */
export class VideoEffectPlan {
  #controls;
  #flow;
  #wander;

  constructor({ controls, mode = VideoRecipeMode.CUSTOM, settings = {}, seed = "0",
    preferences, speed = PlaybackPolicy.DEFAULT, presetId = null, axis = Axis.VERTICAL }) {
    if (!Object.values(VideoRecipeMode).includes(mode)) throw new Error("Unknown video recipe mode.");
    if (!Object.values(Axis).includes(axis)) throw new Error("Unknown video processing axis.");
    this.#controls = controlSnapshot(controls);
    const initial = normalizedSettings(settings, this.#controls);
    if (mode === VideoRecipeMode.RANDOM) {
      // Match photo Random's start policy, without creating a new seed on Play.
      initial.pixelSize = 0;
      initial.wander = 0;
    }
    this.selection = Object.freeze({ mode, presetId, axis,
      seed: BigInt.asUintN(64, BigInt(seed)).toString(),
      speed: effectSpeed(speed), initial: Object.freeze(initial),
      preferences: preferenceSnapshot(preferences),
    });
    this.#flow = mode === VideoRecipeMode.RANDOM
      ? new RecipeFlow(initial, BigInt(this.selection.seed), this.#controls, this.selection.preferences) : null;
    this.#wander = new ParameterWander(this.#controls);
    Object.freeze(this);
  }

  sample(mediaTime) {
    const clipTime = Number.isFinite(mediaTime) ? Math.max(0, mediaTime) : 0;
    const time = clipTime * playbackRate(this.selection.speed);
    const { mode, initial, seed, presetId } = this.selection;
    if (this.#flow) {
      const elapsed = time * RecipeFlow.DEFAULT_SPEED;
      const frame = this.#flow.sample(elapsed);
      return Object.freeze({
        mediaTime: clipTime, time, wanderTime: time, playbackSpeed: this.selection.speed,
        settings: Object.freeze(projectRecipe(frame.settings, SupportedKeys)),
        recipe: Object.freeze({ mode, seed, elapsed, cycle: frame.cycle, progress: frame.progress,
          holding: frame.holding, transitionSeconds: frame.transitionSeconds, holdSeconds: frame.holdSeconds }),
        artisticPhase: 0,
      });
    }
    return Object.freeze({
      mediaTime: clipTime, time, wanderTime: time, playbackSpeed: this.selection.speed,
      settings: Object.freeze(this.#wander.applying(initial, time)),
      recipe: Object.freeze({ mode, id: presetId }),
      // Base controls are constant for one clip plan, so the integrated rate
      // has this closed form independent of preview frame omissions.
      artisticPhase: time * wranglingPhaseRate(initial) * WranglingPolicy.PHASE_SPEED,
    });
  }

  copy(changes = {}) {
    return new VideoEffectPlan({ controls: this.#controls, settings: this.selection.initial,
      ...this.selection, ...changes });
  }

  reroll(seed) { return this.copy({ seed }); }

  withSpeed(speed) { return this.copy({ speed }); }
}
