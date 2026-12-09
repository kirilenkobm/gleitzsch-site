import { RecipeFlow, RewindPhase, projectRecipe } from "./flow.js";
import { RandomTempo } from "./random-tempo.js";
import { RandomPreferences } from "./random-preferences.js";
export { RewindPolicy } from "./flow.js";

export const RecipeMode = Object.freeze({ PRESET: "preset", RANDOM: "random", CUSTOM: "custom" });

export class RecipeSession {
  constructor(controls, supportedKeys) {
    this.controls = controls;
    this.supportedKeys = supportedKeys;
    this.mode = RecipeMode.PRESET;
    this.flow = null;
    this.elapsed = 0;
    this.seed = null;
    this.rewind = null;
    this.preferences = new RandomPreferences();
    this.tempo = new RandomTempo();
  }

  get running() { return this.flow !== null; }
  get rewinding() { return this.rewind !== null; }
  get canRewind() { return this.mode === RecipeMode.RANDOM && this.running && (this.rewinding
    ? this.rewindPosition.phase !== RewindPhase.EXHAUSTED : this.elapsed > 0.000001); }
  get rewindPosition() { return this.rewind?.plan.position(this.rewind.elapsed) ?? null; }

  start(settings, seed) {
    this.mode = RecipeMode.RANDOM;
    this.seed = String(seed);
    this.elapsed = 0;
    this.rewind = null;
    this.flow = new RecipeFlow(settings, seed, this.controls, this.preferences, true);
  }

  setPreferences(preferences, frame, seed) {
    if (JSON.stringify(preferences) === JSON.stringify(this.preferences)) return false;
    this.preferences = preferences;
    if (!this.running) return false;
    this.start(frame.settings, seed);
    return true;
  }

  setTempo(tempo) { this.tempo = tempo; }

  sync() {
    if (this.flow && !this.rewinding) this.elapsed = Math.floor(this.elapsed);
  }

  select(mode) { this.mode = mode; this.hold(); }

  // A pause retains Random mode, but Continue starts a fresh journey from the
  // held frame, just as the phone editor does. The old target is discarded.
  hold() { this.flow = null; this.rewind = null; }

  seekPresented(frame) {
    if (this.running && frame.recipe?.mode === RecipeMode.RANDOM && frame.recipe.seed === this.seed) this.elapsed = frame.recipe.elapsed;
  }

  beginRewind(frame) {
    if (!this.canRewind || frame.recipe?.mode !== RecipeMode.RANDOM || frame.recipe.seed !== this.seed) return false;
    this.seekPresented(frame);
    if (!this.canRewind) return false;
    const plan = this.flow.rewindPlan(this.elapsed);
    if (!plan.stops.length) return false;
    this.rewind = { plan, elapsed: 0 };
    return true;
  }

  advance(delta) {
    if (!this.flow) return 0;
    const before = this.elapsed;
    const bounded = Math.max(0, Number.isFinite(delta) ? delta : 0);
    if (this.rewind) {
      this.rewind.elapsed += bounded;
      this.elapsed = this.rewindPosition.time;
    } else this.elapsed += bounded * this.tempo.cyclesPerSecond;
    return (this.elapsed - before) / this.tempo.cyclesPerSecond;
  }

  sample(settings, delta = 0) {
    if (!this.flow) return { settings: this.mode === RecipeMode.RANDOM
      ? this.preferences.applyingVerticalJumpPolicy({ ...settings }) : { ...settings }, recipe: { mode: this.mode } };
    this.advance(delta);
    const frame = this.flow.sample(this.elapsed);
    // Wet/Dry belongs to the manual output mix, outside the seeded journey.
    const mixed = { ...frame.settings, effectMix: settings.effectMix ?? frame.settings.effectMix };
    return { settings: projectRecipe(mixed, this.supportedKeys), recipe: {
      mode: this.mode, seed: this.seed, elapsed: this.elapsed, cycle: frame.cycle,
      randomStep: Math.floor(this.elapsed), phase: this.elapsed - Math.floor(this.elapsed),
      bpm: this.tempo.bpm, beats: this.tempo.beats, progress: frame.progress, holding: frame.holding,
      transitionSeconds: frame.transitionSeconds / this.tempo.cyclesPerSecond, holdSeconds: frame.holdSeconds / this.tempo.cyclesPerSecond,
    } };
  }
}
