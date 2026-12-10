import {
  COMPILED_SONGS,
  getSongsForInstrument,
  midiToHz,
  noteToHz,
  SONGS,
  type CompiledSong,
  type SongNoteEvent,
} from './scores.ts';
import type { ActiveSongState, InstrumentKind, SongSpec } from './types.ts';

export { getSongsForInstrument, midiToHz, noteToHz, SONGS };

const PIANO_NOTES_HZ = [261.63, 293.66, 329.63, 392.0, 440.0, 523.25, 587.33, 659.25] as const;

const GUITAR_CHORDS_HZ: readonly (readonly [number, number, number, number])[] = [
  [164.81, 246.94, 293.66, 392.0], // Em7
  [196.0, 246.94, 293.66, 392.0],  // G
  [146.83, 220.0, 293.66, 392.0],  // Dsus4
  [130.81, 196.0, 293.66, 392.0],  // Cadd9
  [110.0, 196.0, 261.63, 329.63],  // Am7
];

const ELECTRIC_CHORDS_HZ: readonly (readonly [number, number, number, number])[] = [
  [130.81, 196.0, 261.63, 329.63], // C5 / C
  [98.0, 196.0, 246.94, 392.0],    // G5 / G
  [110.0, 164.81, 220.0, 261.63],  // Am7
  [87.31, 174.61, 220.0, 261.63],  // Fmaj7
  [82.41, 123.47, 164.81, 246.94], // E5
];

const SYNTH_NOTES_HZ = [220.0, 261.63, 329.63, 392.0, 440.0, 493.88, 523.25, 659.25] as const;

const DRIVE_CURVE: Float32Array<ArrayBuffer> = (() => {
  const n = 512;
  const curve = new Float32Array(new ArrayBuffer(n * 4));
  for (let i = 0; i < n; i++) {
    const x = (i * 2) / (n - 1) - 1;
    // Asymmetric British tube overdrive curve
    curve[i] = x >= 0 ? Math.tanh(x * 3.4) : Math.tanh(x * 2.6) * 0.92;
  }
  return curve;
})();

const AMBIENT_PAD_MAX_GAIN = 0.0085;
const AMBIENT_HIGHPASS_HZ = 280;
const AMBIENT_LOWPASS_HZ = 1600;
const BINAURAL_BEAT_HZ = 6.0;
const BINAURAL_PAN = 0.6;
const BREATH_LFO_HZ = 0.07;
const BREATH_BASE_GAIN = 0.65;
const BREATH_DEPTH_GAIN = 0.35;
const CHIME_INTERVAL_MS = 3400;
const CHIME_PEAK_GAIN = 0.014;
const CHIME_RATIOS = [1, 1.125, 1.25, 1.5, 2.0] as const;

function computeCarrierHz(islandRootHz: number): number {
  return Math.min(528, Math.max(384, islandRootHz * 3));
}

function connectWithStereoPan(
  ctx: AudioContext,
  source: AudioNode,
  destination: AudioNode,
  pan: number,
): AudioNode {
  const stereoCtx = ctx as AudioContext & {
    createStereoPanner?: () => StereoPannerNode;
  };
  if (typeof stereoCtx.createStereoPanner === 'function') {
    const panner = stereoCtx.createStereoPanner();
    panner.pan.value = Math.min(1, Math.max(-1, pan));
    source.connect(panner);
    panner.connect(destination);
    return panner;
  }
  const fallbackGain = ctx.createGain();
  fallbackGain.gain.value = 0.72;
  source.connect(fallbackGain);
  fallbackGain.connect(destination);
  return fallbackGain;
}

function wrapIndex(index: number, length: number): number {
  const n = Number.isFinite(index) ? Math.round(index) : 0;
  return ((n % length) + length) % length;
}

function nowMs(): number {
  return typeof performance !== 'undefined' ? performance.now() : Date.now();
}

interface AmbientRig {
  busGain: GainNode;
  inputFilter: BiquadFilterNode;
  leftOsc: OscillatorNode;
  rightOsc: OscillatorNode;
}

interface CachedPluck {
  buffer: AudioBuffer;
  actualHz: number;
}

const SCHEDULER_INTERVAL_MS = 45;
const SCHEDULER_LOOKAHEAD_SEC = 0.16;
const SONG_LEAD_IN_SEC = 0.06;
const STOP_FADE_SEC = 0.045;

interface ActiveSongRunner {
  compiled: CompiledSong;
  songBus: GainNode | null;
  slapDelayInput: GainNode | null;
  timer: ReturnType<typeof setInterval>;
  onUpdate?: (state: ActiveSongState | null) => void;
  elapsedSec: number;
  lastWallMs: number;
  anchorCtxTime: number | null;
  nextEventIndex: number;
  nextBeatIndex: number;
  progress: number;
  noteStep: number;
  localAudio?: {
    el: HTMLAudioElement;
    objectUrl: string;
    analyser: AnalyserNode | null;
    timeData: Uint8Array<ArrayBuffer>;
    lastStepAtMs: number;
  };
}

export class SoundEngine {
  private ctx: AudioContext | null = null;
  private sfxBus: GainNode | null = null;
  private ambient: AmbientRig | null = null;
  private chimeTimer: ReturnType<typeof setInterval> | null = null;
  private lastChimeIndex = 0;
  private activeSong: ActiveSongRunner | null = null;
  private pluckCache = new Map<string, CachedPluck>();

  private enabled = false;
  private spotifyPlaying = false;
  private islandRootHz = 130.81;

  private pulseValue = 0;
  private pulseTimestampMs = 0;
  private lastStepMs = 0;
  private lastLadderMs = 0;

  isEnabled(): boolean {
    return this.enabled;
  }

  setEnabled(enabled: boolean): void {
    this.enabled = enabled;
    if (enabled) {
      this.wakeForInstrument();
    }
    this.syncAmbient(!enabled);
  }

  setIslandRoot(freqHz: number): void {
    if (!Number.isFinite(freqHz) || freqHz <= 0) return;
    this.islandRootHz = Math.min(880, Math.max(55, freqHz));
    if (!this.ctx || !this.ambient) return;
    const carrierHz = computeCarrierHz(this.islandRootHz);
    const t = this.ctx.currentTime;
    try {
      this.ambient.leftOsc.frequency.setTargetAtTime(carrierHz, t, 0.5);
      this.ambient.rightOsc.frequency.setTargetAtTime(carrierHz + BINAURAL_BEAT_HZ, t, 0.5);
    } catch {
      this.ambient.leftOsc.frequency.value = carrierHz;
      this.ambient.rightOsc.frequency.value = carrierHz + BINAURAL_BEAT_HZ;
    }
  }

  setSpotifyPlaying(isPlaying: boolean): void {
    this.spotifyPlaying = isPlaying;
    this.syncAmbient(isPlaying);
  }

  private createSongBuses(ctx: AudioContext | null): {
    songBus: GainNode | null;
    slapDelayInput: GainNode | null;
  } {
    if (!ctx || !this.sfxBus) {
      return { songBus: null, slapDelayInput: null };
    }
    const songBus = ctx.createGain();
    songBus.gain.setValueAtTime(1, ctx.currentTime);
    songBus.connect(this.sfxBus);

    // Subtle warm British studio slapback / room ambience for electric guitar leads
    const slapIn = ctx.createGain();
    slapIn.gain.value = 1;
    const delay = ctx.createDelay(0.4);
    delay.delayTime.value = 0.115;
    const fb = ctx.createGain();
    fb.gain.value = 0.22;
    const wetLp = ctx.createBiquadFilter();
    wetLp.type = 'lowpass';
    wetLp.frequency.value = 2100;
    const wetGain = ctx.createGain();
    wetGain.gain.value = 0.2;

    slapIn.connect(delay);
    delay.connect(wetLp);
    wetLp.connect(fb);
    fb.connect(delay);
    wetLp.connect(wetGain);
    wetGain.connect(songBus);

    return { songBus, slapDelayInput: slapIn };
  }

  startSong(
    songId: string,
    onUpdate?: (state: ActiveSongState | null) => void,
  ): ActiveSongState | null {
    const compiled = COMPILED_SONGS.find((entry) => entry.spec.id === songId);
    if (!compiled) return null;

    if (this.activeSong) {
      this.stopSong();
    }

    const ctx = this.ensureContext();
    const { songBus, slapDelayInput } = this.createSongBuses(ctx);

    const runner: ActiveSongRunner = {
      compiled,
      songBus,
      slapDelayInput,
      timer: globalThis.setInterval(() => {
        this.tickSongScheduler(runner);
      }, SCHEDULER_INTERVAL_MS),
      onUpdate,
      elapsedSec: 0,
      lastWallMs: nowMs(),
      anchorCtxTime: ctx && ctx.state === 'running' ? ctx.currentTime + SONG_LEAD_IN_SEC : null,
      nextEventIndex: 0,
      nextBeatIndex: 0,
      progress: 0,
      noteStep: 0,
    };

    this.activeSong = runner;
    this.syncAmbient(true);
    this.bumpPulse(0.85);

    if (ctx && ctx.state === 'running') {
      if (compiled.beatTimes.length > 0 && compiled.beatTimes[0] <= 0.02) {
        runner.nextBeatIndex = 1;
      }
      this.scheduleLookaheadEvents(runner);
    } else if (ctx) {
      void ctx
        .resume()
        .then(() => {
          if (this.activeSong !== runner) return;
          runner.anchorCtxTime = ctx.currentTime + SONG_LEAD_IN_SEC;
          runner.lastWallMs = nowMs();
          runner.elapsedSec = 0;
          if (compiled.beatTimes.length > 0 && compiled.beatTimes[0] <= 0.02) {
            runner.nextBeatIndex = 1;
          }
          this.scheduleLookaheadEvents(runner);
        })
        .catch(() => {});
    }

    const snapshot: ActiveSongState = {
      song: compiled.spec,
      progress: 0,
      noteStep: 0,
    };
    onUpdate?.(snapshot);
    return snapshot;
  }

  async startLocalAudioFile(
    file: File,
    instrument: InstrumentKind,
    onUpdate?: (state: ActiveSongState | null) => void,
  ): Promise<ActiveSongState | null> {
    if (typeof window === 'undefined' || typeof URL === 'undefined') return null;

    if (this.activeSong) {
      this.stopSong();
    }

    const ctx = this.wakeForInstrument();
    const { songBus } = this.createSongBuses(ctx);
    const objectUrl = URL.createObjectURL(file);
    const audioEl = new Audio(objectUrl);
    audioEl.preload = 'auto';

    const cleanTitle = file.name.replace(/\.[^.]+$/, '').slice(0, 42) || 'Custom Audio Track';
    const spec: SongSpec = {
      id: 'local-audio-track',
      title: cleanTitle,
      subtitle: 'Local Audio · Live Stage Sync',
      instrument,
      durationLabel: 'Live',
    };

    let analyser: AnalyserNode | null = null;
    if (ctx && songBus) {
      try {
        const mediaSrc = ctx.createMediaElementSource(audioEl);
        analyser = ctx.createAnalyser();
        analyser.fftSize = 256;
        mediaSrc.connect(analyser);
        analyser.connect(songBus);
      } catch {
        // Fallback to native element output if MediaElementSource cannot attach
      }
    }

    const compiledPlaceholder: CompiledSong = {
      spec,
      totalDurationSec: 180,
      events: [],
      beatTimes: [],
    };

    const runner: ActiveSongRunner = {
      compiled: compiledPlaceholder,
      songBus,
      slapDelayInput: null,
      timer: globalThis.setInterval(() => {
        this.tickLocalAudioRunner(runner);
      }, 55),
      onUpdate,
      elapsedSec: 0,
      lastWallMs: nowMs(),
      anchorCtxTime: null,
      nextEventIndex: 0,
      nextBeatIndex: 0,
      progress: 0,
      noteStep: 0,
      localAudio: {
        el: audioEl,
        objectUrl,
        analyser,
        timeData: new Uint8Array(new ArrayBuffer(256)),
        lastStepAtMs: 0,
      },
    };

    audioEl.addEventListener('ended', () => {
      if (this.activeSong === runner) {
        this.finishSong(runner);
      }
    });

    this.activeSong = runner;
    this.syncAmbient(true);

    try {
      await audioEl.play();
    } catch {
      this.finishSong(runner);
      return null;
    }

    const snapshot: ActiveSongState = { song: spec, progress: 0, noteStep: 0 };
    onUpdate?.(snapshot);
    return snapshot;
  }

  stopSong(): void {
    if (!this.activeSong) return;
    this.finishSong(this.activeSong);
  }

  getActiveSong(): ActiveSongState | null {
    if (!this.activeSong) return null;
    return {
      song: this.activeSong.compiled.spec,
      progress: this.activeSong.progress,
      noteStep: this.activeSong.noteStep,
    };
  }

  playPianoNote(noteIndex: number): void {
    this.bumpPulse(0.85);
    const ctx = this.wakeForInstrument();
    if (!ctx || !this.sfxBus) return;
    const freq = PIANO_NOTES_HZ[wrapIndex(noteIndex, PIANO_NOTES_HZ.length)];
    this.triggerSongVoice(
      ctx,
      this.sfxBus,
      { t: 0, midi: 64, hz: freq, dur: 1.15, vel: 0.88, voice: 'piano' },
      ctx.currentTime + 0.003,
      null,
    );
  }

  playGuitarChord(chordIndex: number): void {
    this.bumpPulse(0.95);
    const ctx = this.wakeForInstrument();
    if (!ctx || !this.sfxBus) return;
    const chord = GUITAR_CHORDS_HZ[wrapIndex(chordIndex, GUITAR_CHORDS_HZ.length)];
    const t0 = ctx.currentTime + 0.003;
    for (let i = 0; i < chord.length; i++) {
      this.triggerSongVoice(
        ctx,
        this.sfxBus,
        {
          t: 0,
          midi: 52 + i * 5,
          hz: chord[i],
          dur: 1.55,
          vel: 0.85,
          voice: 'guitar-finger',
          pan: (i - 1.5) * 0.06,
        },
        t0 + i * 0.024,
        null,
      );
    }
  }

  playElectricGuitarChord(chordIndex: number): void {
    this.bumpPulse(1.0);
    const ctx = this.wakeForInstrument();
    if (!ctx || !this.sfxBus) return;
    const chord = ELECTRIC_CHORDS_HZ[wrapIndex(chordIndex, ELECTRIC_CHORDS_HZ.length)];
    const t0 = ctx.currentTime + 0.003;
    for (let i = 0; i < chord.length; i++) {
      this.triggerSongVoice(
        ctx,
        this.sfxBus,
        {
          t: 0,
          midi: 48 + i * 5,
          hz: chord[i],
          dur: 1.45,
          vel: i === chord.length - 1 ? 0.88 : 0.78,
          voice: i === chord.length - 1 ? 'electric-lead' : 'electric-rhythm',
          pan: (i - 1.5) * 0.08,
        },
        t0 + i * 0.016,
        null,
      );
    }
  }

  playSynthPad(noteIndex: number): void {
    this.bumpPulse(0.95);
    const ctx = this.wakeForInstrument();
    if (!ctx || !this.sfxBus) return;
    const freq = SYNTH_NOTES_HZ[wrapIndex(noteIndex, SYNTH_NOTES_HZ.length)];
    this.triggerSongVoice(
      ctx,
      this.sfxBus,
      { t: 0, midi: 60, hz: freq, dur: 1.4, vel: 0.86, voice: 'synth-lead' },
      ctx.currentTime + 0.003,
      null,
    );
  }

  playStepSfx(): void {
    if (!this.enabled) return;
    const now = nowMs();
    if (now - this.lastStepMs < 95) return;
    this.lastStepMs = now;

    const ctx = this.ensureContext();
    if (!ctx || !this.sfxBus) return;
    const t = ctx.currentTime;

    const osc = ctx.createOscillator();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(210, t);
    osc.frequency.exponentialRampToValueAtTime(110, t + 0.045);

    const env = ctx.createGain();
    env.gain.setValueAtTime(0.0001, t);
    env.gain.linearRampToValueAtTime(0.032, t + 0.004);
    env.gain.exponentialRampToValueAtTime(0.0005, t + 0.05);

    osc.connect(env);
    env.connect(this.sfxBus);
    osc.start(t);
    osc.stop(t + 0.055);
  }

  playLadderTickSfx(): void {
    if (!this.enabled) return;
    const now = nowMs();
    if (now - this.lastLadderMs < 75) return;
    this.lastLadderMs = now;

    const ctx = this.ensureContext();
    if (!ctx || !this.sfxBus) return;
    const t = ctx.currentTime;

    const osc = ctx.createOscillator();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(420, t);
    osc.frequency.exponentialRampToValueAtTime(260, t + 0.035);

    const env = ctx.createGain();
    env.gain.setValueAtTime(0.0001, t);
    env.gain.linearRampToValueAtTime(0.028, t + 0.003);
    env.gain.exponentialRampToValueAtTime(0.0005, t + 0.04);

    osc.connect(env);
    env.connect(this.sfxBus);
    osc.start(t);
    osc.stop(t + 0.045);
  }

  playUnlockSfx(): void {
    this.bumpPulse(0.75);
    if (!this.enabled) return;
    const ctx = this.ensureContext();
    if (!ctx || !this.sfxBus) return;

    const chimeHz = [523.25, 659.25, 783.99, 1046.5];
    const t0 = ctx.currentTime;

    for (let i = 0; i < chimeHz.length; i++) {
      const t = t0 + i * 0.07;
      const osc = ctx.createOscillator();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(chimeHz[i], t);

      const env = ctx.createGain();
      env.gain.setValueAtTime(0.0001, t);
      env.gain.linearRampToValueAtTime(0.065, t + 0.008);
      env.gain.exponentialRampToValueAtTime(0.0006, t + 0.42);

      osc.connect(env);
      env.connect(this.sfxBus);
      osc.start(t);
      osc.stop(t + 0.45);
    }
  }

  getBeatPulse(): number {
    const now = nowMs();
    const dtSec = Math.max(0, (now - this.pulseTimestampMs) / 1000);
    const transient = this.pulseValue * Math.exp(-dtSec * 3.8);

    let lfo = 0;
    if (this.spotifyPlaying || this.activeSong !== null) {
      lfo = 0.22 + 0.16 * (0.5 + 0.5 * Math.sin((now / 1000) * Math.PI * 3.6));
    } else if (this.enabled) {
      lfo = 0.08 + 0.07 * (0.5 + 0.5 * Math.sin((now / 1000) * Math.PI * 1.4));
    }

    return Math.min(1, Math.max(0, transient + lfo));
  }

  private tickLocalAudioRunner(runner: ActiveSongRunner): void {
    if (this.activeSong !== runner || !runner.localAudio) return;
    const local = runner.localAudio;
    const dur = Number.isFinite(local.el.duration) && local.el.duration > 0 ? local.el.duration : 180;
    runner.progress = Math.min(1, Math.max(0, local.el.currentTime / dur));

    const now = nowMs();
    let rms = 0.18;
    if (local.analyser) {
      local.analyser.getByteTimeDomainData(local.timeData);
      let sumSq = 0;
      for (let i = 0; i < local.timeData.length; i++) {
        const v = (local.timeData[i] - 128) / 128;
        sumSq += v * v;
      }
      rms = Math.sqrt(sumSq / local.timeData.length);
    }

    const beatIntervalMs = rms > 0.14 ? 190 : 340;
    if (now - local.lastStepAtMs >= beatIntervalMs && !local.el.paused) {
      local.lastStepAtMs = now;
      runner.noteStep++;
      this.bumpPulse(Math.min(1, 0.35 + rms * 2.4));
    }

    runner.onUpdate?.({
      song: runner.compiled.spec,
      progress: runner.progress,
      noteStep: runner.noteStep,
    });
  }

  private tickSongScheduler(runner: ActiveSongRunner): void {
    if (this.activeSong !== runner) return;
    const ctx = this.ctx;
    if (ctx && ctx.state !== 'running') {
      // Hold timeline at 0 while browser finishes resuming suspended AudioContext
      runner.lastWallMs = nowMs();
      return;
    }

    const now = nowMs();
    const wallDt = Math.max(0, (now - runner.lastWallMs) / 1000);
    runner.lastWallMs = now;

    if (ctx && ctx.state === 'running') {
      if (runner.anchorCtxTime === null) {
        runner.anchorCtxTime = ctx.currentTime + SONG_LEAD_IN_SEC;
      }
      runner.elapsedSec = Math.max(0, ctx.currentTime - runner.anchorCtxTime);
    } else {
      runner.elapsedSec += wallDt;
    }

    this.scheduleLookaheadEvents(runner);

    const beats = runner.compiled.beatTimes;
    let beatFired = false;
    while (runner.nextBeatIndex < beats.length && beats[runner.nextBeatIndex] <= runner.elapsedSec) {
      runner.nextBeatIndex++;
      runner.noteStep++;
      beatFired = true;
    }
    if (beatFired) {
      this.bumpPulse(0.85);
    }

    runner.progress = Math.min(1, Math.max(0, runner.elapsedSec / runner.compiled.totalDurationSec));

    if (runner.elapsedSec >= runner.compiled.totalDurationSec) {
      this.finishSong(runner);
      return;
    }

    runner.onUpdate?.({
      song: runner.compiled.spec,
      progress: runner.progress,
      noteStep: runner.noteStep,
    });
  }

  private scheduleLookaheadEvents(runner: ActiveSongRunner): void {
    const ctx = this.ctx;
    if (ctx && ctx.state !== 'running') return;

    const horizon = runner.elapsedSec + SCHEDULER_LOOKAHEAD_SEC;
    const events = runner.compiled.events;

    while (runner.nextEventIndex < events.length && events[runner.nextEventIndex].t <= horizon) {
      const ev = events[runner.nextEventIndex];
      runner.nextEventIndex++;

      if (ctx && runner.songBus && runner.anchorCtxTime !== null && ev.t >= runner.elapsedSec - 0.08) {
        const startAt = Math.max(ctx.currentTime + 0.003, runner.anchorCtxTime + ev.t);
        this.triggerSongVoice(ctx, runner.songBus, ev, startAt, runner.slapDelayInput);
      }
    }
  }

  private finishSong(runner: ActiveSongRunner): void {
    if (this.activeSong !== runner) return;
    this.activeSong = null;
    globalThis.clearInterval(runner.timer);

    if (runner.localAudio) {
      try {
        runner.localAudio.el.pause();
        runner.localAudio.el.src = '';
        URL.revokeObjectURL(runner.localAudio.objectUrl);
      } catch {}
    }

    if (runner.songBus && this.ctx) {
      const bus = runner.songBus;
      const t = this.ctx.currentTime;
      try {
        bus.gain.cancelScheduledValues(t);
        bus.gain.setValueAtTime(Math.max(0.0001, bus.gain.value), t);
        bus.gain.linearRampToValueAtTime(0.0001, t + STOP_FADE_SEC);
      } catch {
        bus.gain.value = 0;
      }
      globalThis.setTimeout(() => {
        try {
          bus.disconnect();
          runner.slapDelayInput?.disconnect();
        } catch {}
      }, 75);
    }

    this.syncAmbient(false);
    runner.onUpdate?.(null);
  }

  private triggerSongVoice(
    ctx: AudioContext,
    dest: GainNode,
    ev: SongNoteEvent,
    startAt: number,
    slapDelayInput: GainNode | null,
  ): void {
    const dur = Math.max(0.055, ev.dur);
    const vel = ev.vel;

    if (ev.voice === 'piano') {
      const pan = ev.pan ?? Math.max(-0.38, Math.min(0.38, ((ev.midi - 62) / 28) * 0.34));
      const filter = ctx.createBiquadFilter();
      filter.type = 'lowpass';
      filter.frequency.setValueAtTime(Math.min(9200, ev.hz * (3.6 + vel * 4.0)), startAt);
      filter.frequency.exponentialRampToValueAtTime(
        Math.max(360, ev.hz * 1.5),
        startAt + dur + 0.14,
      );

      const releaseTail = Math.min(0.24, Math.max(0.09, dur * 0.32));
      const env = ctx.createGain();
      env.gain.setValueAtTime(0.0001, startAt);
      env.gain.linearRampToValueAtTime(0.185 * vel, startAt + 0.004);
      env.gain.exponentialRampToValueAtTime(0.085 * vel, startAt + Math.min(0.18, dur * 0.55));
      env.gain.exponentialRampToValueAtTime(0.0005, startAt + dur + releaseTail);

      // Subtle inharmonic piano string pair + 2nd & 3rd partials
      const oscFund = ctx.createOscillator();
      oscFund.type = 'triangle';
      oscFund.frequency.setValueAtTime(ev.hz, startAt);

      const oscString2 = ctx.createOscillator();
      oscString2.type = 'sine';
      oscString2.frequency.setValueAtTime(ev.hz * 1.0006, startAt);
      const str2Gain = ctx.createGain();
      str2Gain.gain.setValueAtTime(0.42, startAt);

      const oscH2 = ctx.createOscillator();
      oscH2.type = 'sine';
      oscH2.frequency.setValueAtTime(ev.hz * 2.001, startAt);
      const h2Gain = ctx.createGain();
      h2Gain.gain.setValueAtTime(0.3, startAt);
      h2Gain.gain.exponentialRampToValueAtTime(0.015, startAt + Math.min(0.75, dur + 0.08));

      const oscH3 = ctx.createOscillator();
      oscH3.type = 'sine';
      oscH3.frequency.setValueAtTime(ev.hz * 3.003, startAt);
      const h3Gain = ctx.createGain();
      h3Gain.gain.setValueAtTime(0.11 * vel, startAt);
      h3Gain.gain.exponentialRampToValueAtTime(0.001, startAt + Math.min(0.24, dur));

      oscFund.connect(filter);
      oscString2.connect(str2Gain);
      str2Gain.connect(filter);
      oscH2.connect(h2Gain);
      h2Gain.connect(filter);
      oscH3.connect(h3Gain);
      h3Gain.connect(filter);

      filter.connect(env);
      const out = connectWithStereoPan(ctx, env, dest, pan);

      oscFund.onended = () => {
        try {
          out.disconnect();
        } catch {}
      };

      const stopAt = startAt + dur + releaseTail + 0.03;
      oscFund.start(startAt);
      oscString2.start(startAt);
      oscH2.start(startAt);
      oscH3.start(startAt);
      oscFund.stop(stopAt);
      oscString2.stop(stopAt);
      oscH2.stop(stopAt);
      oscH3.stop(stopAt);
      return;
    }

    if (ev.voice === 'guitar-finger' || ev.voice === 'guitar-clean') {
      const isClean = ev.voice === 'guitar-clean';
      const pan = ev.pan ?? 0;
      const cached = this.getCachedPluckBuffer(
        ctx,
        ev.hz,
        Math.min(3.5, dur + 0.35),
        isClean ? 0.9974 : 0.9962,
      );
      const src = ctx.createBufferSource();
      src.buffer = cached.buffer;
      // Exact fractional-delay pitch compensation: 0.00 cents error across all frets!
      src.playbackRate.setValueAtTime(ev.hz / cached.actualHz, startAt);

      const bodyRes = ctx.createBiquadFilter();
      bodyRes.type = 'peaking';
      bodyRes.frequency.setValueAtTime(215, startAt);
      bodyRes.Q.setValueAtTime(1.4, startAt);
      bodyRes.gain.setValueAtTime(3.2, startAt);

      const filter = ctx.createBiquadFilter();
      filter.type = 'lowpass';
      filter.frequency.setValueAtTime(isClean ? 3900 : 3200, startAt);
      filter.Q.setValueAtTime(0.75, startAt);

      const env = ctx.createGain();
      env.gain.setValueAtTime(0.25 * vel, startAt);
      env.gain.setValueAtTime(0.22 * vel, startAt + Math.max(0.02, dur * 0.7));
      env.gain.exponentialRampToValueAtTime(0.0007, startAt + dur + 0.18);

      src.connect(bodyRes);
      bodyRes.connect(filter);
      filter.connect(env);
      const out = connectWithStereoPan(ctx, env, dest, pan);

      src.onended = () => {
        try {
          out.disconnect();
        } catch {}
      };
      src.start(startAt);
      src.stop(startAt + dur + 0.22);
      return;
    }

    if (ev.voice === 'electric-lead') {
      const pan = ev.pan ?? 0.06;

      // Singing British Tube-Amp Lead: dual oscillators + pick transient + delayed finger vibrato
      const oscSaw = ctx.createOscillator();
      oscSaw.type = 'sawtooth';
      oscSaw.frequency.setValueAtTime(ev.hz, startAt);
      oscSaw.detune.setValueAtTime(-4, startAt);

      const oscSq = ctx.createOscillator();
      oscSq.type = 'square';
      oscSq.frequency.setValueAtTime(ev.hz, startAt);
      oscSq.detune.setValueAtTime(4, startAt);
      const sqMix = ctx.createGain();
      sqMix.gain.setValueAtTime(0.52, startAt);

      // Expressive finger vibrato kicking in smoothly on sustained notes
      const vibOsc = ctx.createOscillator();
      vibOsc.type = 'sine';
      vibOsc.frequency.setValueAtTime(5.6, startAt);
      const vibGain = ctx.createGain();
      vibGain.gain.setValueAtTime(0, startAt);
      if (dur > 0.24) {
        vibGain.gain.setValueAtTime(0, startAt + 0.14);
        vibGain.gain.linearRampToValueAtTime(9.5, startAt + Math.min(dur, 0.42));
      }
      vibOsc.connect(vibGain);
      vibGain.connect(oscSaw.detune);
      vibGain.connect(oscSq.detune);

      // Pick attack transient via pitch-exact Karplus pluck burst
      const pickPluck = this.getCachedPluckBuffer(ctx, ev.hz, 0.28, 0.992);
      const pickSrc = ctx.createBufferSource();
      pickSrc.buffer = pickPluck.buffer;
      pickSrc.playbackRate.setValueAtTime(ev.hz / pickPluck.actualHz, startAt);
      const pickGain = ctx.createGain();
      pickGain.gain.setValueAtTime(0.85, startAt);
      pickGain.gain.exponentialRampToValueAtTime(0.01, startAt + 0.09);

      const preDrive = ctx.createGain();
      preDrive.gain.setValueAtTime(0.95 * vel, startAt);

      const shaper = ctx.createWaveShaper();
      shaper.curve = DRIVE_CURVE;
      shaper.oversample = '2x';

      const midBoost = ctx.createBiquadFilter();
      midBoost.type = 'peaking';
      midBoost.frequency.setValueAtTime(1150, startAt);
      midBoost.Q.setValueAtTime(1.2, startAt);
      midBoost.gain.setValueAtTime(4.5, startAt);

      const cabLp = ctx.createBiquadFilter();
      cabLp.type = 'lowpass';
      cabLp.frequency.setValueAtTime(2850, startAt);
      cabLp.Q.setValueAtTime(0.95, startAt);

      const env = ctx.createGain();
      env.gain.setValueAtTime(0.0001, startAt);
      env.gain.linearRampToValueAtTime(0.115 * vel, startAt + 0.009);
      env.gain.setValueAtTime(0.102 * vel, startAt + Math.max(0.02, dur * 0.84));
      env.gain.exponentialRampToValueAtTime(0.0006, startAt + dur + 0.09);

      oscSaw.connect(preDrive);
      oscSq.connect(sqMix);
      sqMix.connect(preDrive);
      pickSrc.connect(pickGain);
      pickGain.connect(preDrive);

      preDrive.connect(shaper);
      shaper.connect(midBoost);
      midBoost.connect(cabLp);
      cabLp.connect(env);

      const out = connectWithStereoPan(ctx, env, dest, pan);
      if (slapDelayInput) {
        env.connect(slapDelayInput);
      }

      oscSaw.onended = () => {
        try {
          out.disconnect();
          env.disconnect();
        } catch {}
      };

      const stopAt = startAt + dur + 0.11;
      oscSaw.start(startAt);
      oscSq.start(startAt);
      vibOsc.start(startAt);
      pickSrc.start(startAt);
      oscSaw.stop(stopAt);
      oscSq.stop(stopAt);
      vibOsc.stop(stopAt);
      pickSrc.stop(Math.min(stopAt, startAt + 0.25));
      return;
    }

    if (ev.voice === 'electric-rhythm') {
      const pan = ev.pan ?? -0.14;
      const cached = this.getCachedPluckBuffer(ctx, ev.hz, Math.min(2.6, dur + 0.2), 0.9958);
      const src = ctx.createBufferSource();
      src.buffer = cached.buffer;
      src.playbackRate.setValueAtTime(ev.hz / cached.actualHz, startAt);

      const bodyOsc = ctx.createOscillator();
      bodyOsc.type = 'sawtooth';
      bodyOsc.frequency.setValueAtTime(ev.hz, startAt);
      const bodyGain = ctx.createGain();
      bodyGain.gain.setValueAtTime(0.14 * vel, startAt);
      bodyGain.gain.exponentialRampToValueAtTime(0.003, startAt + dur + 0.05);

      const preGain = ctx.createGain();
      preGain.gain.setValueAtTime(1.25 * vel, startAt);

      const shaper = ctx.createWaveShaper();
      shaper.curve = DRIVE_CURVE;
      shaper.oversample = '2x';

      const cab = ctx.createBiquadFilter();
      cab.type = 'lowpass';
      cab.frequency.setValueAtTime(2250, startAt);
      cab.Q.setValueAtTime(1.0, startAt);

      const env = ctx.createGain();
      env.gain.setValueAtTime(0.11 * vel, startAt);
      env.gain.setValueAtTime(0.095 * vel, startAt + Math.max(0.02, dur * 0.72));
      env.gain.exponentialRampToValueAtTime(0.0006, startAt + dur + 0.08);

      src.connect(preGain);
      bodyOsc.connect(bodyGain);
      bodyGain.connect(preGain);
      preGain.connect(shaper);
      shaper.connect(cab);
      cab.connect(env);
      const out = connectWithStereoPan(ctx, env, dest, pan);

      src.onended = () => {
        try {
          out.disconnect();
        } catch {}
      };

      const stopAt = startAt + dur + 0.1;
      src.start(startAt);
      bodyOsc.start(startAt);
      src.stop(stopAt);
      bodyOsc.stop(stopAt);
      return;
    }

    if (ev.voice === 'synth-bass') {
      const filter = ctx.createBiquadFilter();
      filter.type = 'lowpass';
      filter.Q.setValueAtTime(2.6, startAt);
      filter.frequency.setValueAtTime(920 * vel + 220, startAt);
      filter.frequency.exponentialRampToValueAtTime(175, startAt + dur + 0.05);

      const env = ctx.createGain();
      env.gain.setValueAtTime(0.0001, startAt);
      env.gain.linearRampToValueAtTime(0.17 * vel, startAt + 0.012);
      env.gain.exponentialRampToValueAtTime(0.0008, startAt + dur + 0.08);

      const oscSaw = ctx.createOscillator();
      oscSaw.type = 'sawtooth';
      oscSaw.frequency.setValueAtTime(ev.hz, startAt);

      const oscSub = ctx.createOscillator();
      oscSub.type = 'sine';
      oscSub.frequency.setValueAtTime(ev.hz, startAt);
      const subGain = ctx.createGain();
      subGain.gain.setValueAtTime(0.75, startAt);

      oscSaw.connect(filter);
      oscSub.connect(subGain);
      subGain.connect(filter);
      filter.connect(env);
      env.connect(dest);

      oscSaw.onended = () => {
        try {
          env.disconnect();
        } catch {}
      };

      const stopAt = startAt + dur + 0.1;
      oscSaw.start(startAt);
      oscSub.start(startAt);
      oscSaw.stop(stopAt);
      oscSub.stop(stopAt);
      return;
    }

    const isArp = ev.voice === 'synth-arp';
    const pan = ev.pan ?? 0;

    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.Q.setValueAtTime(isArp ? 2.5 : 2.1, startAt);
    filter.frequency.setValueAtTime(isArp ? 4200 : 3100, startAt);
    filter.frequency.exponentialRampToValueAtTime(isArp ? 680 : 760, startAt + dur + 0.1);

    const env = ctx.createGain();
    env.gain.setValueAtTime(0.0001, startAt);
    env.gain.linearRampToValueAtTime((isArp ? 0.115 : 0.13) * vel, startAt + (isArp ? 0.008 : 0.022));
    env.gain.exponentialRampToValueAtTime(0.0007, startAt + dur + 0.14);

    const oscA = ctx.createOscillator();
    oscA.type = 'sawtooth';
    oscA.frequency.setValueAtTime(ev.hz, startAt);
    oscA.detune.setValueAtTime(-8, startAt);

    const oscB = ctx.createOscillator();
    oscB.type = isArp ? 'triangle' : 'sawtooth';
    oscB.frequency.setValueAtTime(isArp ? ev.hz * 2 : ev.hz, startAt);
    oscB.detune.setValueAtTime(8, startAt);
    const gainB = ctx.createGain();
    gainB.gain.setValueAtTime(isArp ? 0.34 : 0.78, startAt);

    oscA.connect(filter);
    oscB.connect(gainB);
    gainB.connect(filter);
    filter.connect(env);
    const out = connectWithStereoPan(ctx, env, dest, pan);

    oscA.onended = () => {
      try {
        out.disconnect();
      } catch {}
    };

    const stopAt = startAt + dur + 0.16;
    oscA.start(startAt);
    oscB.start(startAt);
    oscA.stop(stopAt);
    oscB.stop(stopAt);
  }

  private bumpPulse(amount: number): void {
    const current = this.getBeatPulse();
    this.pulseValue = Math.min(1, Math.max(current, amount));
    this.pulseTimestampMs = nowMs();
  }

  private wakeForInstrument(): AudioContext | null {
    const ctx = this.ensureContext();
    if (ctx && ctx.state === 'suspended') {
      void ctx.resume().catch(() => {});
    }
    return ctx;
  }

  private ensureContext(): AudioContext | null {
    if (this.ctx) return this.ctx;
    if (typeof globalThis === 'undefined') return null;

    const AudioCtx = (
      globalThis as { AudioContext?: typeof AudioContext; webkitAudioContext?: typeof AudioContext }
    ).AudioContext ?? (globalThis as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;

    if (!AudioCtx) return null;

    try {
      const ctx = new AudioCtx();
      const sfxBus = ctx.createGain();
      sfxBus.gain.value = 0.9;
      sfxBus.connect(ctx.destination);

      const ambHighpass = ctx.createBiquadFilter();
      ambHighpass.type = 'highpass';
      ambHighpass.frequency.value = AMBIENT_HIGHPASS_HZ;
      ambHighpass.Q.value = 0.707;

      const ambLowpass = ctx.createBiquadFilter();
      ambLowpass.type = 'lowpass';
      ambLowpass.frequency.value = AMBIENT_LOWPASS_HZ;
      ambLowpass.Q.value = 0.707;

      const ambBusGain = ctx.createGain();
      ambBusGain.gain.value = 0;

      ambHighpass.connect(ambLowpass);
      ambLowpass.connect(ambBusGain);
      ambBusGain.connect(ctx.destination);

      const breathGain = ctx.createGain();
      breathGain.gain.value = BREATH_BASE_GAIN;

      const breathLfo = ctx.createOscillator();
      breathLfo.type = 'sine';
      breathLfo.frequency.value = BREATH_LFO_HZ;

      const breathLfoDepth = ctx.createGain();
      breathLfoDepth.gain.value = BREATH_DEPTH_GAIN;

      breathLfo.connect(breathLfoDepth);
      breathLfoDepth.connect(breathGain.gain);

      const padGain = ctx.createGain();
      padGain.gain.value = AMBIENT_PAD_MAX_GAIN;

      const carrierHz = computeCarrierHz(this.islandRootHz);

      const leftOsc = ctx.createOscillator();
      leftOsc.type = 'sine';
      leftOsc.frequency.value = carrierHz;

      const rightOsc = ctx.createOscillator();
      rightOsc.type = 'sine';
      rightOsc.frequency.value = carrierHz + BINAURAL_BEAT_HZ;

      connectWithStereoPan(ctx, leftOsc, breathGain, -BINAURAL_PAN);
      connectWithStereoPan(ctx, rightOsc, breathGain, BINAURAL_PAN);

      breathGain.connect(padGain);
      padGain.connect(ambHighpass);

      leftOsc.start();
      rightOsc.start();
      breathLfo.start();

      this.ctx = ctx;
      this.sfxBus = sfxBus;
      this.ambient = {
        busGain: ambBusGain,
        inputFilter: ambHighpass,
        leftOsc,
        rightOsc,
      };
      return ctx;
    } catch {
      return null;
    }
  }

  private syncAmbient(fastDuck: boolean): void {
    const shouldPlay = this.enabled && !this.spotifyPlaying && this.activeSong === null;
    if (!shouldPlay) {
      this.stopChimeLoop();
    }
    if (!this.ctx || !this.ambient) return;
    const target = shouldPlay ? 1 : 0;
    const tc = fastDuck ? 0.06 : 0.4;
    try {
      this.ambient.busGain.gain.setTargetAtTime(target, this.ctx.currentTime, tc);
    } catch {
      this.ambient.busGain.gain.value = target;
    }
    if (shouldPlay) {
      this.startChimeLoop();
    }
  }

  private startChimeLoop(): void {
    if (this.chimeTimer !== null) return;
    this.playAmbientChime(0.25, true);
    this.chimeTimer = globalThis.setInterval(() => {
      if (!this.enabled || this.spotifyPlaying || this.activeSong !== null) {
        this.stopChimeLoop();
        return;
      }
      this.playAmbientChime(Math.random() * 0.45, false);
    }, CHIME_INTERVAL_MS);
  }

  private stopChimeLoop(): void {
    if (this.chimeTimer !== null) {
      globalThis.clearInterval(this.chimeTimer);
      this.chimeTimer = null;
    }
  }

  private playAmbientChime(delaySec: number, allowSuspendedStart: boolean): void {
    const ctx = this.ctx;
    const ambient = this.ambient;
    if (!ctx || !ambient) return;
    if (!allowSuspendedStart && ctx.state !== 'running') return;

    const step = 1 + Math.floor(Math.random() * (CHIME_RATIOS.length - 1));
    this.lastChimeIndex = (this.lastChimeIndex + step) % CHIME_RATIOS.length;
    const ratio = CHIME_RATIOS[this.lastChimeIndex];
    const freq = computeCarrierHz(this.islandRootHz) * ratio;

    const t = ctx.currentTime + Math.max(0, delaySec);
    const attackEnd = t + 0.04;
    const releaseEnd = attackEnd + 2.6;

    const env = ctx.createGain();
    env.gain.setValueAtTime(0.0001, t);
    env.gain.linearRampToValueAtTime(CHIME_PEAK_GAIN, attackEnd);
    env.gain.exponentialRampToValueAtTime(0.00008, releaseEnd);

    const oscFund = ctx.createOscillator();
    oscFund.type = 'sine';
    oscFund.frequency.setValueAtTime(freq, t);
    const fundGain = ctx.createGain();
    fundGain.gain.setValueAtTime(0.86, t);

    const oscOvertone = ctx.createOscillator();
    oscOvertone.type = 'sine';
    oscOvertone.frequency.setValueAtTime(freq * 2, t);
    const overtoneGain = ctx.createGain();
    overtoneGain.gain.setValueAtTime(0.14, t);
    overtoneGain.gain.exponentialRampToValueAtTime(0.01, t + 0.9);

    oscFund.connect(fundGain);
    fundGain.connect(env);
    oscOvertone.connect(overtoneGain);
    overtoneGain.connect(env);

    const pan = (Math.random() * 2 - 1) * 0.35;
    const outNode = connectWithStereoPan(ctx, env, ambient.inputFilter, pan);

    oscFund.onended = () => {
      try {
        outNode.disconnect();
      } catch {}
    };

    oscFund.start(t);
    oscOvertone.start(t);

    const stopAt = releaseEnd + 0.05;
    oscFund.stop(stopAt);
    oscOvertone.stop(stopAt);
  }

  private getCachedPluckBuffer(
    ctx: AudioContext,
    freqHz: number,
    durationSec: number,
    damping: number,
  ): CachedPluck {
    const roundedDur = Math.max(0.25, Math.ceil(durationSec * 4) / 4);
    const period = Math.max(4, Math.round(ctx.sampleRate / freqHz + 0.5));
    const key = `${ctx.sampleRate}:${period}:${roundedDur}:${damping}`;
    const existing = this.pluckCache.get(key);
    if (existing) return existing;

    if (this.pluckCache.size >= 112) {
      const oldestKey = this.pluckCache.keys().next().value;
      if (oldestKey !== undefined) {
        this.pluckCache.delete(oldestKey);
      }
    }

    const built = this.buildPluckBuffer(ctx, period, roundedDur, damping);
    this.pluckCache.set(key, built);
    return built;
  }

  /**
   * 2-sample averaging Karplus-Strong `y[i] = d * 0.5 * (y[i - N] + y[i - N + 1])`
   * has exact loop delay `(N - 0.5)` samples => `actualHz = sampleRate / (N - 0.5)`.
   * Compensating via `playbackRate = targetHz / actualHz` yields 0.00-cent tuning!
   */
  private buildPluckBuffer(
    ctx: AudioContext,
    period: number,
    durationSec: number,
    damping = 0.996,
  ): CachedPluck {
    const sr = ctx.sampleRate;
    const total = Math.max(64, Math.floor(sr * durationSec));
    const buffer = ctx.createBuffer(1, total, sr);
    const data = buffer.getChannelData(0);

    let prev = 0;
    for (let i = 0; i < period && i < total; i++) {
      const white = Math.random() * 2 - 1;
      prev = 0.58 * white + 0.42 * prev;
      data[i] = prev;
    }

    for (let i = period; i < total; i++) {
      const a = data[i - period];
      const b = data[i - period + 1];
      data[i] = damping * 0.5 * (a + b);
    }

    return {
      buffer,
      actualHz: sr / (period - 0.5),
    };
  }
}

interface SpotifyPlaybackUpdateEvent {
  data?: {
    isPaused?: boolean;
  };
}

interface SpotifyEmbedController {
  addListener: (event: string, cb: (e: SpotifyPlaybackUpdateEvent) => void) => void;
}

interface SpotifyIframeApi {
  createController: (
    element: HTMLElement,
    options: { uri: string; width?: string | number; height?: string | number },
    callback: (controller: SpotifyEmbedController) => void,
  ) => void;
}

let cachedSpotifyApi: SpotifyIframeApi | null = null;
const pendingSpotifyCallbacks: Array<(api: SpotifyIframeApi) => void> = [];

function renderFallbackIframe(container: HTMLElement, playlistId: string): void {
  container.replaceChildren();
  const iframe = document.createElement('iframe');
  iframe.src = `https://open.spotify.com/embed/playlist/${encodeURIComponent(playlistId)}?utm_source=generator&theme=0`;
  iframe.width = '100%';
  iframe.height = '152';
  iframe.style.border = '0';
  iframe.style.borderRadius = '12px';
  iframe.allow = 'autoplay; clipboard-write; encrypted-media; fullscreen; picture-in-picture';
  iframe.loading = 'lazy';
  iframe.title = 'Spotify Playlist';
  container.appendChild(iframe);
}

export function mountSpotifyController(
  container: HTMLElement,
  playlistId: string,
  onPlaybackChange: (playing: boolean) => void,
): void {
  if (typeof window === 'undefined' || typeof document === 'undefined') return;

  let mounted = false;
  let lastPlayingState: boolean | null = null;

  const notify = (playing: boolean): void => {
    if (lastPlayingState === playing) return;
    lastPlayingState = playing;
    onPlaybackChange(playing);
  };

  window.addEventListener('message', (event: MessageEvent) => {
    if (typeof event.origin === 'string' && !event.origin.includes('spotify.com')) return;
    const raw = event.data as { type?: string; payload?: { isPaused?: boolean } } | null;
    if (raw && raw.type === 'playback_update' && typeof raw.payload?.isPaused === 'boolean') {
      notify(!raw.payload.isPaused);
    }
  });

  const mountWithApi = (api: SpotifyIframeApi): void => {
    if (mounted) return;
    mounted = true;
    container.replaceChildren();
    const target = document.createElement('div');
    container.appendChild(target);
    try {
      api.createController(
        target,
        { uri: `spotify:playlist:${playlistId}`, width: '100%', height: 152 },
        (controller) => {
          controller.addListener('playback_update', (e) => {
            if (typeof e?.data?.isPaused === 'boolean') {
              notify(!e.data.isPaused);
            }
          });
        },
      );
    } catch {
      renderFallbackIframe(container, playlistId);
    }
  };

  if (cachedSpotifyApi) {
    mountWithApi(cachedSpotifyApi);
    return;
  }

  const fallbackTimer = window.setTimeout(() => {
    if (!mounted) {
      mounted = true;
      renderFallbackIframe(container, playlistId);
    }
  }, 4000);

  pendingSpotifyCallbacks.push((api) => {
    window.clearTimeout(fallbackTimer);
    mountWithApi(api);
  });

  const win = window as unknown as {
    onSpotifyIframeApiReady?: (api: SpotifyIframeApi) => void;
  };

  const prevReady = win.onSpotifyIframeApiReady;
  win.onSpotifyIframeApiReady = (api: SpotifyIframeApi) => {
    cachedSpotifyApi = api;
    if (typeof prevReady === 'function') {
      prevReady(api);
    }
    while (pendingSpotifyCallbacks.length > 0) {
      const cb = pendingSpotifyCallbacks.shift();
      cb?.(api);
    }
  };

  const scriptSrc = 'https://open.spotify.com/embed/iframe-api/v1';
  if (!document.querySelector(`script[src="${scriptSrc}"]`)) {
    const script = document.createElement('script');
    script.src = scriptSrc;
    script.async = true;
    script.onerror = () => {
      window.clearTimeout(fallbackTimer);
      if (!mounted) {
        mounted = true;
        renderFallbackIframe(container, playlistId);
      }
    };
    document.head.appendChild(script);
  }
}
