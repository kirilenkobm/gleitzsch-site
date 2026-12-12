// Cross-platform contract: shared/random-policy.json timing.
export const RandomTempoPolicy = Object.freeze({ MIN_BPM: 30, MAX_BPM: 300, DEFAULT_BPM: 120,
  DEFAULT_BEATS: 4, TAP_INTERVALS: 8, TAP_RESET_SECONDS: 2.5 });
export const RandomCycleLengths = Object.freeze([
  { value: 2, label: "2" }, { value: 4, label: "4" },
  { value: 8, label: "8" }, { value: 16, label: "16" },
].map(Object.freeze));
export class RandomTempo {
  constructor({ bpm, beats } = {}) {
    this.bpm = Number.isFinite(bpm) ? Math.min(RandomTempoPolicy.MAX_BPM, Math.max(RandomTempoPolicy.MIN_BPM, Math.round(bpm))) : RandomTempoPolicy.DEFAULT_BPM;
    this.beats = RandomCycleLengths.some(item => item.value === beats) ? beats : RandomTempoPolicy.DEFAULT_BEATS;
    Object.freeze(this);
  }
  get cyclesPerSecond() { return this.bpm / 60 / this.beats; }
  with(values) { return new RandomTempo({ ...this.toJSON(), ...values }); }
  toJSON() { return { bpm: this.bpm, beats: this.beats }; }
}
export class TapTempo {
  constructor() { this.reset(); }
  reset() { this.last = null; this.intervals = []; }
  tap(time) {
    if (!Number.isFinite(time)) return { accepted: false, bpm: null };
    const interval = this.last === null ? null : time - this.last;
    if (interval !== null && interval >= 0 && interval < 60 / RandomTempoPolicy.MAX_BPM - 1e-9) return { accepted: false, bpm: null };
    if (interval === null || interval <= 0 || interval > RandomTempoPolicy.TAP_RESET_SECONDS || interval > 60 / RandomTempoPolicy.MIN_BPM + 1e-9) this.intervals = [];
    else this.intervals = [...this.intervals, interval].slice(-RandomTempoPolicy.TAP_INTERVALS);
    this.last = time;
    const mean = this.intervals.reduce((sum, value) => sum + value, 0) / this.intervals.length;
    return { accepted: true, bpm: this.intervals.length ? new RandomTempo({ bpm: 60 / mean }).bpm : null };
  }
}
