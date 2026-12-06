import { RandomPreferences } from "./random-preferences.js";
import { RandomTempo, RandomTempoPolicy } from "./random-tempo.js";

export const RandomSettingsKey = "gleitzsch.randomSettings.v1";
// Storage may be disabled or full. Editing remains available without it.
export class RandomSettingsStore {
  constructor(storage) { this.storage = storage; }
  load() {
    try {
      const value = JSON.parse(this.storage?.getItem(RandomSettingsKey) ?? "null");
      if (value?.schema === 1) return { preferences: new RandomPreferences(value.preferences ?? {}), tempo: new RandomTempo(value.tempo ?? {}) };
    } catch { /* Invalid/denied local storage falls back to the defaults. */ }
    return { preferences: new RandomPreferences(), tempo: new RandomTempo() };
  }
  save(preferences, tempo) {
    try {
      if (preferences.isDefault && tempo.bpm === RandomTempoPolicy.DEFAULT_BPM && tempo.beats === RandomTempoPolicy.DEFAULT_BEATS) this.storage?.removeItem(RandomSettingsKey);
      else this.storage?.setItem(RandomSettingsKey, JSON.stringify({ schema: 1, preferences: preferences.overrides, tempo: tempo.toJSON() }));
    } catch { /* Keep this session's settings when storage is unavailable. */ }
  }
}
