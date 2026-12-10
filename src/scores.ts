import type { InstrumentKind, SongSpec } from './types.ts';

export type VoiceKind =
  | 'piano'
  | 'guitar-finger'
  | 'guitar-clean'
  | 'electric-lead'
  | 'electric-rhythm'
  | 'synth-lead'
  | 'synth-bass'
  | 'synth-arp';

export interface SongNoteEvent {
  t: number;
  midi: number;
  hz: number;
  dur: number;
  vel: number;
  voice: VoiceKind;
  pan?: number;
}

export interface CompiledSong {
  spec: SongSpec;
  totalDurationSec: number;
  events: readonly SongNoteEvent[];
  beatTimes: readonly number[];
}

const PITCH_CLASS_SEMITONES: Readonly<Record<string, number>> = {
  C: 0,
  D: 2,
  E: 4,
  F: 5,
  G: 7,
  A: 9,
  B: 11,
};

export function midiToHz(midi: number): number {
  return 440 * Math.pow(2, (midi - 69) / 12);
}

export function noteToMidi(note: string): number {
  const match = /^([A-G])([#b]?)(-?\d+)$/.exec(note.trim());
  if (!match) return 69;
  const base = PITCH_CLASS_SEMITONES[match[1]] ?? 9;
  const accidental = match[2] === '#' ? 1 : match[2] === 'b' ? -1 : 0;
  const octave = Number(match[3]);
  return (octave + 1) * 12 + base + accidental;
}

export function noteToHz(note: string): number {
  return midiToHz(noteToMidi(note));
}

function n(
  events: SongNoteEvent[],
  t: number,
  note: string,
  dur: number,
  vel: number,
  voice: VoiceKind,
  pan?: number,
): void {
  const midi = noteToMidi(note);
  events.push({
    t: Math.max(0, t),
    midi,
    hz: midiToHz(midi),
    dur: Math.max(0.05, dur),
    vel: Math.min(1, Math.max(0.05, vel)),
    voice,
    pan,
  });
}

function ch(
  events: SongNoteEvent[],
  t: number,
  notes: readonly string[],
  dur: number,
  vel: number,
  voice: VoiceKind,
  staggerSec = 0,
  pan?: number,
): void {
  const ordered = staggerSec < 0 ? [...notes].reverse() : notes;
  const step = Math.abs(staggerSec);
  for (let i = 0; i < ordered.length; i++) {
    n(events, t + i * step, ordered[i], dur, vel, voice, pan);
  }
}

type SeqStep = readonly [
  notes: string | null | readonly string[],
  stepUnits: number,
  durUnits: number,
  vel: number,
];

function seq(
  events: SongNoteEvent[],
  startSec: number,
  unitSec: number,
  steps: readonly SeqStep[],
  voice: VoiceKind,
): number {
  let cur = startSec;
  for (const [notes, stepU, durU, vel] of steps) {
    if (notes !== null) {
      const dur = durU * unitSec;
      if (typeof notes === 'string') {
        n(events, cur, notes, dur, vel, voice);
      } else {
        ch(events, cur, notes, dur, vel, voice, 0.01);
      }
    }
    cur += stepU * unitSec;
  }
  return cur;
}

function finalize(spec: SongSpec, events: SongNoteEvent[], tailSec = 1.6): CompiledSong {
  events.sort((a, b) => a.t - b.t || a.midi - b.midi);
  const beatTimes: number[] = [];
  let maxEnd = 1;
  for (const ev of events) {
    maxEnd = Math.max(maxEnd, ev.t + ev.dur);
    if (beatTimes.length === 0 || ev.t - beatTimes[beatTimes.length - 1] >= 0.11) {
      beatTimes.push(ev.t);
    }
  }
  const totalSec = Math.ceil(maxEnd + tailSec * 0.25);
  const mins = Math.floor(totalSec / 60);
  const secs = String(totalSec % 60).padStart(2, '0');
  return {
    spec: { ...spec, durationLabel: `${mins}:${secs}` },
    totalDurationSec: totalSec,
    events,
    beatTimes,
  };
}

/** 1. Beethoven — Für Elise, WoO 59 (Breitkopf & Härtel 1888 Urtext) */
function buildFurElise(): CompiledSong {
  const ev: SongNoteEvent[] = [];
  const s = 0.195; // 16th note in 3/8 (6 sixteenths per bar)

  const lhAm = (b0: number): void => {
    n(ev, b0, 'A2', s * 5.2, 0.5, 'piano');
    n(ev, b0 + s, 'E3', s * 4.2, 0.42, 'piano');
    n(ev, b0 + 2 * s, 'A3', s * 3.2, 0.44, 'piano');
  };
  const lhE = (b0: number): void => {
    n(ev, b0, 'E2', s * 5.2, 0.5, 'piano');
    n(ev, b0 + s, 'E3', s * 4.2, 0.42, 'piano');
    n(ev, b0 + 2 * s, 'G#3', s * 3.2, 0.44, 'piano');
  };

  // Bars 1–7 core A-phrase (starts right after the 2-sixteenth E5–D#5 pickup)
  const playSectionA = (start: number): number => {
    let t = seq(ev, start, s, [
      ['E5', 1, 1.05, 0.8], ['D#5', 1, 1.05, 0.75], ['E5', 1, 1.05, 0.84],
      ['B4', 1, 1.05, 0.78], ['D5', 1, 1.05, 0.82], ['C5', 1, 1.05, 0.78],
    ], 'piano');
    // Bar 2: a'8 r16 c' e' a'
    lhAm(t);
    t = seq(ev, t, s, [
      ['A4', 2, 2.0, 0.82], [null, 1, 0, 0], ['C4', 1, 1.05, 0.6], ['E4', 1, 1.05, 0.65], ['A4', 1, 1.05, 0.72],
    ], 'piano');
    // Bar 3: b'8 r16 e' gis' b'
    lhE(t);
    t = seq(ev, t, s, [
      ['B4', 2, 2.0, 0.8], [null, 1, 0, 0], ['E4', 1, 1.05, 0.6], ['G#4', 1, 1.05, 0.66], ['B4', 1, 1.05, 0.74],
    ], 'piano');
    // Bar 4: c''8 r16 e' e'' dis''
    lhAm(t);
    t = seq(ev, t, s, [
      ['C5', 2, 2.0, 0.82], [null, 1, 0, 0], ['E4', 1, 1.0, 0.6], ['E5', 1, 1.05, 0.78], ['D#5', 1, 1.05, 0.74],
    ], 'piano');
    // Bar 5
    t = seq(ev, t, s, [
      ['E5', 1, 1.05, 0.82], ['D#5', 1, 1.05, 0.76], ['E5', 1, 1.05, 0.85],
      ['B4', 1, 1.05, 0.78], ['D5', 1, 1.05, 0.82], ['C5', 1, 1.05, 0.78],
    ], 'piano');
    // Bar 6
    lhAm(t);
    t = seq(ev, t, s, [
      ['A4', 2, 2.0, 0.82], [null, 1, 0, 0], ['C4', 1, 1.05, 0.6], ['E4', 1, 1.05, 0.66], ['A4', 1, 1.05, 0.74],
    ], 'piano');
    // Bar 7: b'8 r16 e' c'' b'
    lhE(t);
    t = seq(ev, t, s, [
      ['B4', 2, 2.0, 0.8], [null, 1, 0, 0], ['E4', 1, 1.05, 0.62], ['C5', 1, 1.05, 0.8], ['B4', 1, 1.05, 0.76],
    ], 'piano');
    return t;
  };

  // Initial pickup: e''16 dis''
  let t = seq(ev, 0, s, [['E5', 1, 1.05, 0.78], ['D#5', 1, 1.05, 0.74]], 'piano');
  t = playSectionA(t);

  // 1st ending: a'4 + repeat pickup e''16 dis''
  lhAm(t);
  t = seq(ev, t, s, [['A4', 4, 3.6, 0.82], ['E5', 1, 1.05, 0.78], ['D#5', 1, 1.05, 0.74]], 'piano');
  t = playSectionA(t);

  // 2nd ending: a'8 r16 b' c'' d''
  lhAm(t);
  t = seq(ev, t, s, [
    ['A4', 2, 2.0, 0.82], [null, 1, 0, 0], ['B4', 1, 1.05, 0.72], ['C5', 1, 1.05, 0.78], ['D5', 1, 1.05, 0.82],
  ], 'piano');

  // Bar 9 (C major): e''8. g'16 f'' e''
  n(ev, t, 'C3', s * 5.2, 0.54, 'piano');
  n(ev, t + s, 'G3', s * 4.2, 0.45, 'piano');
  n(ev, t + 2 * s, 'C4', s * 3.2, 0.46, 'piano');
  t = seq(ev, t, s, [
    ['E5', 3, 2.85, 0.88], ['G4', 1, 1.05, 0.65], ['F5', 1, 1.05, 0.86], ['E5', 1, 1.05, 0.82],
  ], 'piano');

  // Bar 10 (G major): d''8. f'16 e'' d''
  n(ev, t, 'G2', s * 5.2, 0.54, 'piano');
  n(ev, t + s, 'G3', s * 4.2, 0.44, 'piano');
  n(ev, t + 2 * s, 'B3', s * 3.2, 0.46, 'piano');
  t = seq(ev, t, s, [
    ['D5', 3, 2.85, 0.86], ['F4', 1, 1.05, 0.64], ['E5', 1, 1.05, 0.84], ['D5', 1, 1.05, 0.8],
  ], 'piano');

  // Bar 11 (A minor): c''8. e'16 d'' c''
  lhAm(t);
  t = seq(ev, t, s, [
    ['C5', 3, 2.85, 0.84], ['E4', 1, 1.05, 0.64], ['D5', 1, 1.05, 0.8], ['C5', 1, 1.05, 0.76],
  ], 'piano');

  // Bars 12–14 (Authentic E-octave & D#5–E5 cascade from Mutopia Urtext!)
  n(ev, t, 'E2', s * 3.0, 0.52, 'piano');
  n(ev, t + s, 'E3', s * 2.5, 0.44, 'piano');
  n(ev, t + 2 * s, 'E4', s * 2.0, 0.46, 'piano');
  t = seq(ev, t, s, [
    ['B4', 2, 1.9, 0.8], [null, 1, 0, 0], ['E4', 1, 1.0, 0.62], ['E5', 1, 1.0, 0.74], ['E4', 1, 1.0, 0.64],
    ['E5', 1, 1.0, 0.76], ['E5', 1, 1.0, 0.78], ['E6', 1, 1.05, 0.84], ['D#5', 1, 1.0, 0.72], ['E5', 1, 1.0, 0.78], ['D#5', 1, 1.0, 0.74],
    ['E5', 2, 1.8, 0.8], [null, 1, 0, 0], ['D#5', 1, 1.0, 0.74], ['E5', 1, 1.05, 0.8], ['D#5', 1, 1.05, 0.76],
  ], 'piano');

  // Final Reprise of Section A + tonic resolution
  t = playSectionA(t);
  ch(ev, t, ['A1', 'A2', 'E3', 'A3', 'C4', 'A4'], 2.0, 0.84, 'piano', 0.025);

  return finalize(
    {
      id: 'beethoven-fur-elise',
      title: 'Für Elise, WoO 59',
      subtitle: 'L. van Beethoven · 1810 Urtext',
      instrument: 'piano',
      durationLabel: '0:36',
    },
    ev,
  );
}

/** 2. Mozart — Rondo Alla Turca, KV 331 (Mutopia Urtext: A minor -> E minor -> A minor) */
function buildAllaTurca(): CompiledSong {
  const ev: SongNoteEvent[] = [];
  const s = 0.116; // 16th note in 2/4 (8 sixteenths per bar)

  const lhAm = (b0: number): void => {
    n(ev, b0, 'A3', s * 1.5, 0.56, 'piano');
    ch(ev, b0 + 2 * s, ['C4', 'E4'], s * 1.05, 0.44, 'piano');
    ch(ev, b0 + 4 * s, ['C4', 'E4'], s * 1.05, 0.46, 'piano');
    ch(ev, b0 + 6 * s, ['C4', 'E4'], s * 1.05, 0.42, 'piano');
  };
  const lhAm2 = (b0: number): void => {
    n(ev, b0, 'A3', s * 1.4, 0.56, 'piano');
    ch(ev, b0 + 2 * s, ['C4', 'E4'], s * 1.05, 0.45, 'piano');
    n(ev, b0 + 4 * s, 'A3', s * 1.4, 0.56, 'piano');
    ch(ev, b0 + 6 * s, ['C4', 'E4'], s * 1.05, 0.45, 'piano');
  };
  const lhEm = (b0: number): void => {
    n(ev, b0, 'E3', s * 1.5, 0.58, 'piano');
    ch(ev, b0 + 2 * s, ['B3', 'E4'], s * 1.05, 0.45, 'piano');
    ch(ev, b0 + 4 * s, ['B3', 'E4'], s * 1.05, 0.47, 'piano');
    ch(ev, b0 + 6 * s, ['B3', 'E4'], s * 1.05, 0.44, 'piano');
  };

  // Pickup: B4 A4 G#4 A4
  let t = seq(ev, 0, s, [
    ['B4', 1, 0.9, 0.78], ['A4', 1, 0.9, 0.72], ['G#4', 1, 0.9, 0.74], ['A4', 1, 0.9, 0.78],
  ], 'piano');

  // Bars 1–3
  lhAm(t);
  t = seq(ev, t, s, [
    ['C5', 2, 1.4, 0.85], [null, 2, 0, 0],
    ['D5', 1, 0.9, 0.8], ['C5', 1, 0.9, 0.74], ['B4', 1, 0.9, 0.74], ['C5', 1, 0.9, 0.8],
  ], 'piano');
  lhAm(t);
  t = seq(ev, t, s, [
    ['E5', 2, 1.4, 0.88], [null, 2, 0, 0],
    ['F5', 1, 0.9, 0.82], ['E5', 1, 0.9, 0.76], ['D#5', 1, 0.9, 0.76], ['E5', 1, 0.9, 0.82],
  ], 'piano');
  lhAm2(t);
  t = seq(ev, t, s, [
    ['B5', 1, 0.9, 0.86], ['A5', 1, 0.9, 0.78], ['G#5', 1, 0.9, 0.78], ['A5', 1, 0.9, 0.82],
    ['B5', 1, 0.9, 0.88], ['A5', 1, 0.9, 0.8], ['G#5', 1, 0.9, 0.8], ['A5', 1, 0.9, 0.84],
  ], 'piano');

  // Bar 4: c'''4 a''8 c'''8
  lhAm(t);
  t = seq(ev, t, s, [['C6', 4, 3.4, 0.92], ['A5', 2, 1.3, 0.8], ['C6', 2, 1.3, 0.85]], 'piano');

  // Bars 5–7: E-minor episode with grace notes g32 a32 -> b8 <fis a>8 <e g>8 <fis a>8
  const graceB5 = (at: number): void => {
    n(ev, at - 0.045, 'G5', 0.04, 0.58, 'piano');
    n(ev, at - 0.022, 'A5', 0.04, 0.62, 'piano');
  };
  lhEm(t);
  graceB5(t);
  t = seq(ev, t, s, [
    ['B5', 2, 1.3, 0.88], [['F#5', 'A5'], 2, 1.25, 0.78], [['E5', 'G5'], 2, 1.25, 0.76], [['F#5', 'A5'], 2, 1.25, 0.78],
  ], 'piano');

  lhEm(t);
  graceB5(t);
  t = seq(ev, t, s, [
    ['B5', 2, 1.3, 0.88], [['F#5', 'A5'], 2, 1.25, 0.78], [['E5', 'G5'], 2, 1.25, 0.76], [['F#5', 'A5'], 2, 1.25, 0.78],
  ], 'piano');

  n(ev, t, 'E3', s * 1.5, 0.58, 'piano');
  ch(ev, t + 2 * s, ['B3', 'E4'], s * 1.1, 0.46, 'piano');
  n(ev, t + 4 * s, 'B2', s * 1.4, 0.56, 'piano');
  n(ev, t + 6 * s, 'B3', s * 1.4, 0.52, 'piano');
  graceB5(t);
  t = seq(ev, t, s, [
    ['B5', 2, 1.3, 0.88], [['F#5', 'A5'], 2, 1.25, 0.78], [['E5', 'G5'], 2, 1.25, 0.78], [['D#5', 'F#5'], 2, 1.3, 0.8],
  ], 'piano');

  // Bar 8: e''4 + pickup to second period (rightaa / leftaa)
  n(ev, t, 'E3', s * 3.4, 0.6, 'piano');
  t = seq(ev, t, s, [
    ['E5', 4, 3.4, 0.86],
    ['B4', 1, 0.9, 0.78], ['A4', 1, 0.9, 0.72], ['G#4', 1, 0.9, 0.74], ['A4', 1, 0.9, 0.78],
  ], 'piano');

  // Bars 9–11
  lhAm(t);
  t = seq(ev, t, s, [
    ['C5', 2, 1.4, 0.85], [null, 2, 0, 0],
    ['D5', 1, 0.9, 0.8], ['C5', 1, 0.9, 0.74], ['B4', 1, 0.9, 0.74], ['C5', 1, 0.9, 0.8],
  ], 'piano');
  lhAm(t);
  t = seq(ev, t, s, [
    ['E5', 2, 1.4, 0.88], [null, 2, 0, 0],
    ['F5', 1, 0.9, 0.82], ['E5', 1, 0.9, 0.76], ['D#5', 1, 0.9, 0.76], ['E5', 1, 0.9, 0.82],
  ], 'piano');
  lhAm2(t);
  t = seq(ev, t, s, [
    ['B5', 1, 0.9, 0.86], ['A5', 1, 0.9, 0.78], ['G#5', 1, 0.9, 0.78], ['A5', 1, 0.9, 0.82],
    ['B5', 1, 0.9, 0.88], ['A5', 1, 0.9, 0.8], ['G#5', 1, 0.9, 0.8], ['A5', 1, 0.9, 0.84],
  ], 'piano');

  // Bar 12: f3 + <a3 dis4>x3 | c6 (quarter) a5 b5
  n(ev, t, 'F3', s * 1.5, 0.6, 'piano');
  ch(ev, t + 2 * s, ['A3', 'D#4'], s * 1.1, 0.48, 'piano');
  ch(ev, t + 4 * s, ['A3', 'D#4'], s * 1.1, 0.48, 'piano');
  ch(ev, t + 6 * s, ['A3', 'D#4'], s * 1.1, 0.46, 'piano');
  t = seq(ev, t, s, [['C6', 4, 3.4, 0.92], ['A5', 2, 1.3, 0.82], ['B5', 2, 1.3, 0.84]], 'piano');

  // Bar 13: e3 <a3 e4> d3 <f3 b3> | c6 b5 a5 gis5
  n(ev, t, 'E3', s * 1.5, 0.58, 'piano');
  ch(ev, t + 2 * s, ['A3', 'E4'], s * 1.1, 0.46, 'piano');
  n(ev, t + 4 * s, 'D3', s * 1.5, 0.58, 'piano');
  ch(ev, t + 6 * s, ['F3', 'B3'], s * 1.1, 0.46, 'piano');
  t = seq(ev, t, s, [
    ['C6', 2, 1.4, 0.9], ['B5', 2, 1.3, 0.84], ['A5', 2, 1.3, 0.82], ['G#5', 2, 1.3, 0.8],
  ], 'piano');

  // Bar 14: c3 <e3 a3> d3 <f3 b3> | a5 e5 f5 d5
  n(ev, t, 'C3', s * 1.5, 0.58, 'piano');
  ch(ev, t + 2 * s, ['E3', 'A3'], s * 1.1, 0.46, 'piano');
  n(ev, t + 4 * s, 'D3', s * 1.5, 0.58, 'piano');
  ch(ev, t + 6 * s, ['F3', 'B3'], s * 1.1, 0.46, 'piano');
  t = seq(ev, t, s, [
    ['A5', 2, 1.35, 0.86], ['E5', 2, 1.3, 0.78], ['F5', 2, 1.35, 0.82], ['D5', 2, 1.3, 0.78],
  ], 'piano');

  // Bar 15: <e3 a3>x2 <e3 gis3>x2 | c54 b48.\trill(a32 b32)
  ch(ev, t, ['E3', 'A3'], s * 1.4, 0.52, 'piano');
  ch(ev, t + 2 * s, ['E3', 'A3'], s * 1.4, 0.5, 'piano');
  ch(ev, t + 4 * s, ['E3', 'G#3'], s * 1.4, 0.52, 'piano');
  ch(ev, t + 6 * s, ['E3', 'G#3'], s * 1.4, 0.5, 'piano');
  t = seq(ev, t, s, [
    ['C5', 4, 3.6, 0.86],
    ['C5', 0.6, 0.6, 0.76], ['B4', 0.6, 0.6, 0.78], ['C5', 0.6, 0.6, 0.76],
    ['B4', 1.2, 1.2, 0.8], ['A4', 0.5, 0.5, 0.74], ['B4', 0.5, 0.5, 0.78],
  ], 'piano');

  // Bar 16: <a2 a3>4 + a4
  ch(ev, t, ['A2', 'A3', 'A4'], 1.4, 0.9, 'piano', 0.01);

  return finalize(
    {
      id: 'mozart-alla-turca',
      title: 'Rondo Alla Turca, K. 331',
      subtitle: 'W. A. Mozart · Urtext',
      instrument: 'piano',
      durationLabel: '0:18',
    },
    ev,
  );
}

/** 3. Chopin — Nocturne Op. 9 No. 2 in Eb Major (Schirmer 1881 Urtext Bars 1–4) */
function buildChopinNocturne(): CompiledSong {
  const ev: SongNoteEvent[] = [];
  const e = 0.41; // 8th note in 12/8 (~132 eighth BPM with expressive cantabile)

  const lhGroup = (t0: number, bass: string, c1: readonly string[], c2: readonly string[]): void => {
    n(ev, t0, bass, e * 3.1, 0.48, 'piano');
    ch(ev, t0 + e, c1, e * 1.8, 0.34, 'piano', 0.008);
    ch(ev, t0 + 2 * e, c2, e * 1.4, 0.36, 'piano', 0.008);
  };

  // Pickup: bf8 (Bb4)
  n(ev, 0, 'Bb4', e * 1.05, 0.76, 'piano');
  let t = e;

  // Bar 1: g'4.~ g8 f8 g8 f4. ef4 bf8
  lhGroup(t, 'Eb2', ['G3', 'Eb4'], ['Bb3', 'Eb4', 'G4']);
  lhGroup(t + 3 * e, 'Eb2', ['Ab3', 'D4'], ['B3', 'D4', 'Ab4']);
  lhGroup(t + 6 * e, 'Eb2', ['G3', 'Eb4'], ['Bb3', 'Eb4', 'G4']);
  lhGroup(t + 9 * e, 'D2', ['G3', 'Eb4'], ['Bb3', 'Eb4', 'G4']);
  seq(ev, t, e, [
    ['G5', 4, 4.05, 0.9], ['F5', 1, 1.05, 0.8], ['G5', 1, 1.05, 0.84],
    ['F5', 3, 3.05, 0.86], ['Eb5', 2, 2.0, 0.82], ['Bb4', 1, 1.05, 0.76],
  ], 'piano');
  t += 12 * e;

  // Bar 2: g'4 c,8(\turn) c'4 g8 bf4. af4 g8
  lhGroup(t, 'C2', ['G3', 'E4'], ['Bb3', 'E4', 'G4']);
  lhGroup(t + 3 * e, 'C3', ['G3', 'E4'], ['C4', 'E4', 'Bb4']);
  lhGroup(t + 6 * e, 'F2', ['F3', 'Db4'], ['Bb3', 'Db4', 'E4']);
  lhGroup(t + 9 * e, 'F2', ['F3', 'C4'], ['Ab3', 'C4', 'F4']);
  seq(ev, t, e, [
    ['G5', 2, 2.05, 0.86],
    ['C5', 0.4, 0.45, 0.74], ['D5', 0.15, 0.2, 0.7], ['C5', 0.15, 0.2, 0.7], ['B4', 0.15, 0.2, 0.7], ['C5', 0.15, 0.2, 0.74],
    ['C6', 2, 2.05, 0.94], ['G5', 1, 1.05, 0.82],
    ['Bb5', 3, 3.05, 0.9], ['Ab5', 2, 2.05, 0.84], ['G5', 1, 1.05, 0.8],
  ], 'piano');
  t += 12 * e;

  // Bar 3: f4. g4 d8 ef4. c4.
  lhGroup(t, 'Bb1', ['F3', 'D4'], ['Bb3', 'D4', 'Ab4']);
  lhGroup(t + 3 * e, 'B1', ['G3', 'F4'], ['D4', 'F4', 'G4']);
  lhGroup(t + 6 * e, 'C2', ['G3', 'Eb4'], ['C4', 'Eb4', 'G4']);
  lhGroup(t + 9 * e, 'A1', ['F#3', 'Eb4'], ['C4', 'Eb4', 'F#4']);
  seq(ev, t, e, [
    ['F5', 3, 3.05, 0.86], ['G5', 2, 2.05, 0.88], ['D5', 1, 1.05, 0.78],
    ['Eb5', 3, 3.05, 0.86], ['C5', 3, 3.0, 0.82],
  ], 'piano');
  t += 12 * e;

  // Bar 4: bf8 d'8 c8 bf16 af g af c, d ef4.
  lhGroup(t, 'Bb1', ['F3', 'Eb4'], ['Bb3', 'Eb4', 'Ab4']);
  lhGroup(t + 3 * e, 'Bb1', ['F3', 'D4'], ['Bb3', 'D4', 'Ab4']);
  lhGroup(t + 6 * e, 'Eb2', ['G3', 'Eb4'], ['Bb3', 'Eb4', 'G4']);
  n(ev, t + 9 * e, 'Eb2', e * 4.2, 0.48, 'piano');
  ch(ev, t + 10 * e, ['Bb2', 'G3', 'Eb4'], e * 3.2, 0.4, 'piano', 0.02);
  seq(ev, t, e, [
    ['Bb4', 1, 1.05, 0.82], ['D6', 1, 1.05, 0.94], ['C6', 1, 1.05, 0.9],
    ['Bb5', 0.5, 0.55, 0.86], ['Ab5', 0.5, 0.55, 0.82], ['G5', 0.5, 0.55, 0.8],
    ['Ab5', 0.5, 0.55, 0.82], ['C5', 0.5, 0.55, 0.76], ['D5', 0.5, 0.55, 0.78],
    ['Eb5', 5.5, 5.2, 0.88],
  ], 'piano');

  return finalize(
    {
      id: 'chopin-nocturne-op9',
      title: 'Nocturne Op. 9 No. 2',
      subtitle: 'F. Chopin · 1832 Urtext',
      instrument: 'piano',
      durationLabel: '0:21',
    },
    ev,
  );
}

/** 4. Beethoven — Moonlight Sonata, Op. 27 No. 2 (I. Adagio sostenuto, Bars 1–6) */
function buildMoonlightSonata(): CompiledSong {
  const ev: SongNoteEvent[] = [];
  const tr = 0.31; // Triplet 8th (12 triplets = 3.72s per 4/4 bar)

  const barTriplets = (
    b0: number,
    bassNotes: readonly string[],
    trips: readonly [string, string, string][],
  ): number => {
    for (const bNote of bassNotes) {
      n(ev, b0, bNote, tr * 11.8, 0.52, 'piano');
    }
    for (let beat = 0; beat < 4; beat++) {
      const [n1, n2, n3] = trips[beat];
      const bt = b0 + beat * 3 * tr;
      n(ev, bt, n1, tr * 2.8, 0.42, 'piano');
      n(ev, bt + tr, n2, tr * 2.5, 0.44, 'piano');
      n(ev, bt + 2 * tr, n3, tr * 2.2, 0.46, 'piano');
    }
    return b0 + 12 * tr;
  };

  const csm: [string, string, string] = ['G#3', 'C#4', 'E4'];
  let t = 0;
  // Bar 1: C#m
  t = barTriplets(t, ['C#2', 'C#3'], [csm, csm, csm, csm]);
  // Bar 2: C#m/B
  t = barTriplets(t, ['B1', 'B2'], [csm, csm, csm, csm]);
  // Bar 3: A major -> F#dim/G# -> G#7
  t = barTriplets(t, ['A1', 'A2'], [
    ['A3', 'C#4', 'E4'], ['A3', 'C#4', 'E4'],
    ['A3', 'D4', 'F#4'], ['A3', 'D4', 'F#4'],
  ]);
  // Bar 4: G#7 -> C#m
  t = barTriplets(t, ['G#1', 'G#2'], [
    ['G#3', 'B#3', 'F#4'], ['G#3', 'C#4', 'E4'],
    ['G#3', 'C#4', 'D#4'], ['F#3', 'B#3', 'D#4'],
  ]);
  // Bar 5: Iconic mourning dotted-rhythm G#4 entrance!
  n(ev, t + 9 * tr, 'G#4', tr * 2.3, 0.78, 'piano');
  n(ev, t + 11.25 * tr, 'G#4', tr * 0.85, 0.72, 'piano');
  t = barTriplets(t, ['C#2', 'C#3'], [
    ['E3', 'G#3', 'C#4'], csm, csm, csm,
  ]);
  // Bar 6: G#4 sustained over C#m/B -> A major resolution
  n(ev, t, 'G#4', tr * 8.8, 0.84, 'piano');
  n(ev, t + 9 * tr, 'G#4', tr * 2.25, 0.78, 'piano');
  n(ev, t + 11.25 * tr, 'G#4', tr * 0.85, 0.74, 'piano');
  t = barTriplets(t, ['B1', 'B2'], [
    ['G#3', 'D#4', 'F#4'], ['G#3', 'D#4', 'F#4'],
    ['G#3', 'D#4', 'F#4'], ['G#3', 'D#4', 'F#4'],
  ]);
  // Final resonant C# minor chord
  ch(ev, t, ['A1', 'A2', 'A3', 'C#4', 'E4', 'A4'], 2.8, 0.82, 'piano', 0.03);

  return finalize(
    {
      id: 'beethoven-moonlight',
      title: 'Moonlight Sonata, Op. 27 No. 2',
      subtitle: 'L. van Beethoven · 1801 Urtext',
      instrument: 'piano',
      durationLabel: '0:25',
    },
    ev,
  );
}

/** 5. Anonymous — Spanish Romance / Romanza (Complete 16-Bar Urtext from spanish-romance.ly) */
function buildSpanishRomanza(): CompiledSong {
  const ev: SongNoteEvent[] = [];
  const p = 0.168; // Triplet 8th (9 plucks = 1.512s per 3/4 bar)

  const bar = (
    b0: number,
    basses: readonly [string, number][], // [note, beatIndex 0..2]
    i1: string,
    i2: string,
    m1: string,
    m2: string,
    m3: string,
  ): number => {
    for (const [bNote, beatIdx] of basses) {
      const dur = basses.length === 1 ? p * 8.8 : p * 2.9;
      n(ev, b0 + beatIdx * 3 * p, bNote, dur, 0.78, 'guitar-finger', -0.16);
    }
    const mels = [m1, m2, m3];
    for (let beat = 0; beat < 3; beat++) {
      const bt = b0 + beat * 3 * p;
      n(ev, bt, mels[beat], p * 3.2, beat === 0 ? 0.9 : 0.83, 'guitar-finger', 0.15);
      n(ev, bt + p, i1, p * 2.3, 0.48, 'guitar-finger', 0.04);
      n(ev, bt + 2 * p, i2, p * 2.0, 0.44, 'guitar-finger', -0.04);
    }
    return b0 + 9 * p;
  };

  let t = 0;
  // Bars 1–6 (E2 bass, B3–G3 inner)
  t = bar(t, [['E2', 0]], 'B3', 'G3', 'B4', 'B4', 'B4');
  t = bar(t, [['E2', 0]], 'B3', 'G3', 'B4', 'A4', 'G4');
  t = bar(t, [['E2', 0]], 'B3', 'G3', 'G4', 'F#4', 'E4');
  t = bar(t, [['E2', 0]], 'B3', 'G3', 'E4', 'G4', 'B4');
  t = bar(t, [['E2', 0]], 'B3', 'G3', 'E5', 'E5', 'E5');
  t = bar(t, [['E2', 0]], 'B3', 'G3', 'E5', 'D5', 'C5');
  // Bars 7–8 (A2 bass, E4–C4 inner)
  t = bar(t, [['A2', 0]], 'E4', 'C4', 'C5', 'B4', 'A4');
  t = bar(t, [['A2', 0]], 'E4', 'C4', 'A4', 'B4', 'C5');
  // Bars 9–10 (B2 bass, F#4–D#4 inner)
  t = bar(t, [['B2', 0]], 'F#4', 'D#4', 'B4', 'C5', 'B4');
  t = bar(t, [['B2', 0]], 'F#4', 'D#4', 'D#5', 'C5', 'B4');
  // Bars 11–12 (E2 bass, B3–G3 inner)
  t = bar(t, [['E2', 0]], 'B3', 'G3', 'B4', 'A4', 'G4');
  t = bar(t, [['E2', 0]], 'B3', 'G3', 'G4', 'F#4', 'E4');
  // Bar 13 (B2 bass, B3–A3 inner)
  t = bar(t, [['B2', 0]], 'B3', 'A3', 'F#4', 'F#4', 'F#4');
  // Bar 14 (D#3 bass, B3–A3 inner)
  t = bar(t, [['D#3', 0]], 'B3', 'A3', 'F#4', 'G4', 'F#4');
  // Bar 15 (E3, B2, G2 bass walkdown + E4, E4, E4)
  t = bar(t, [['E3', 0], ['B2', 1], ['G2', 2]], 'B3', 'G3', 'E4', 'E4', 'E4');
  // Bar 16: Final warm E-minor chord
  ch(ev, t, ['E2', 'B2', 'E3', 'G3', 'B3', 'E4'], 2.4, 0.88, 'guitar-finger', 0.04);

  return finalize(
    {
      id: 'spanish-romanza',
      title: 'Spanish Romance (Romanza)',
      subtitle: '19th-c. Classical Guitar · Complete 16-Bar Urtext',
      instrument: 'acoustic-guitar',
      durationLabel: '0:25',
    },
    ev,
  );
}

/** 6. J. S. Bach — Bourrée in E Minor, BWV 996 (Mutopia Urtext 2-voice lute counterpoint) */
function buildBachBourree(): CompiledSong {
  const ev: SongNoteEvent[] = [];
  const e = 0.205; // 8th note (~146 quarter BPM)

  // Upper voice (pickup + 8 bars to G-major cadence, sounding guitar register)
  seq(ev, 0, e, [
    ['E4', 1, 1.05, 0.82], ['F#4', 1, 1.05, 0.78],
    // Bar 1
    ['G4', 2, 1.9, 0.88], ['F#4', 1, 1.0, 0.78], ['E4', 1, 1.0, 0.78],
    ['D#4', 2, 1.9, 0.86], ['E4', 1, 1.0, 0.78], ['F#4', 1, 1.0, 0.8],
    // Bar 2
    ['B3', 2, 1.9, 0.84], ['C#4', 1, 1.0, 0.78], ['D#4', 1, 1.0, 0.8],
    ['E4', 2, 1.9, 0.88], ['D4', 1, 1.0, 0.78], ['C4', 1, 1.0, 0.78],
    // Bar 3
    ['B3', 2, 1.9, 0.84], ['A3', 1, 1.0, 0.76], ['G3', 1, 1.0, 0.76],
    ['F#3', 2, 1.9, 0.82], ['G3', 1, 1.0, 0.76], ['A3', 1, 1.0, 0.78],
    // Bar 4
    ['B3', 1, 1.0, 0.82], ['A3', 1, 1.0, 0.76], ['G3', 1, 1.0, 0.76], ['F#3', 1, 1.0, 0.76],
    ['E3', 2, 1.9, 0.84], ['E4', 1, 1.05, 0.82], ['F#4', 1, 1.05, 0.78],
    // Bar 5
    ['G4', 2, 1.9, 0.88], ['F#4', 1, 1.0, 0.78], ['E4', 1, 1.0, 0.78],
    ['D#4', 2, 1.9, 0.86], ['E4', 1, 1.0, 0.78], ['F#4', 1, 1.0, 0.8],
    // Bar 6
    ['B3', 2, 1.9, 0.84], ['C#4', 1, 1.0, 0.78], ['D#4', 1, 1.0, 0.8],
    ['E4', 2, 1.9, 0.88], ['D4', 1, 1.0, 0.78], ['C4', 1, 1.0, 0.78],
    // Bar 7
    ['B3', 2, 1.9, 0.84], ['A3', 1, 1.0, 0.78], ['G3', 1, 1.0, 0.78],
    ['F#3', 3, 2.8, 0.84], ['G3', 1, 1.0, 0.8],
    // Bar 8
    [['B3', 'D4', 'G4'], 6, 6.2, 0.88],
  ], 'guitar-finger');

  // Bass voice (exact bourree.ly bassA + bassAend)
  seq(ev, 0, e, [
    ['G3', 1, 1.0, 0.7], ['F#3', 1, 1.0, 0.68],
    // Bar 1
    ['E3', 2, 1.9, 0.76], ['A2', 2, 1.9, 0.74], ['B2', 2, 1.9, 0.76], ['A2', 2, 1.9, 0.72],
    // Bar 2
    ['G2', 2, 1.9, 0.76], ['F#2', 2, 1.9, 0.74], ['E2', 2, 1.9, 0.78], ['F#2', 2, 1.9, 0.74],
    // Bar 3
    ['G2', 2, 1.9, 0.76], ['A2', 2, 1.9, 0.74], ['B2', 2, 1.9, 0.76], ['A2', 2, 1.9, 0.74],
    // Bar 4
    ['G2', 2, 1.9, 0.76], ['B2', 2, 1.9, 0.74],
    ['E2', 1, 1.0, 0.78], ['F#2', 1, 1.0, 0.7], ['G2', 1, 1.0, 0.72], ['F#2', 1, 1.0, 0.7],
    // Bar 5
    ['E2', 2, 1.9, 0.78], ['A2', 2, 1.9, 0.74], ['B2', 2, 1.9, 0.76], ['A2', 2, 1.9, 0.72],
    // Bar 6
    ['G2', 2, 1.9, 0.76], ['F#2', 2, 1.9, 0.74], ['E2', 2, 1.9, 0.78], ['F#2', 2, 1.9, 0.74],
    // Bar 7
    ['G2', 2, 1.9, 0.76], ['C3', 2, 1.9, 0.76], ['D3', 2, 1.9, 0.76], ['D2', 2, 1.9, 0.78],
    // Bar 8
    ['G2', 6, 6.2, 0.84],
  ], 'guitar-finger');

  return finalize(
    {
      id: 'bach-bourree-em',
      title: 'Bourrée in E Minor, BWV 996',
      subtitle: 'J. S. Bach · Baroque Lute Urtext',
      instrument: 'acoustic-guitar',
      durationLabel: '0:15',
    },
    ev,
  );
}

/** 7. Greensleeves (16th-c. English Traditional · Acoustic Fingerstyle) */
function buildGreensleeves(): CompiledSong {
  const ev: SongNoteEvent[] = [];
  const e = 0.295; // 8th note in 6/8

  const arp = (b0: number, b1: string, m1: string, t1: string, b2: string, m2: string, t2: string): void => {
    n(ev, b0, b1, e * 3.2, 0.68, 'guitar-finger', -0.14);
    n(ev, b0 + e, m1, e * 2.1, 0.44, 'guitar-finger');
    n(ev, b0 + 2 * e, t1, e * 1.6, 0.42, 'guitar-finger');
    n(ev, b0 + 3 * e, b2, e * 3.0, 0.62, 'guitar-finger', -0.14);
    n(ev, b0 + 4 * e, m2, e * 2.1, 0.44, 'guitar-finger');
    n(ev, b0 + 5 * e, t2, e * 1.6, 0.42, 'guitar-finger');
  };

  // Pickup A4
  n(ev, 0, 'A4', e * 1.1, 0.8, 'guitar-finger', 0.14);
  let t = e;
  arp(t, 'A2', 'E3', 'A3', 'A2', 'E3', 'A3');
  arp(t + 6 * e, 'G2', 'D3', 'G3', 'G2', 'D3', 'G3');
  arp(t + 12 * e, 'F2', 'C3', 'F3', 'A2', 'E3', 'A3');
  arp(t + 18 * e, 'E2', 'B2', 'G#3', 'E2', 'B2', 'G#3');
  arp(t + 24 * e, 'C3', 'G3', 'C4', 'C3', 'G3', 'C4');
  arp(t + 30 * e, 'G2', 'D3', 'G3', 'G2', 'D3', 'G3');
  arp(t + 36 * e, 'A2', 'E3', 'A3', 'E2', 'B2', 'G#3');
  ch(ev, t + 42 * e, ['A2', 'E3', 'A3', 'C#4', 'E4', 'A4'], 2.4, 0.86, 'guitar-finger', 0.035);

  seq(ev, t, e, [
    ['C5', 2, 2.1, 0.88], ['D5', 1, 1.05, 0.8], ['E5', 1.5, 1.55, 0.9], ['F5', 0.5, 0.55, 0.78], ['E5', 1, 1.05, 0.84],
    ['D5', 2, 2.1, 0.86], ['B4', 1, 1.05, 0.78], ['G4', 1.5, 1.55, 0.82], ['A4', 0.5, 0.55, 0.76], ['B4', 1, 1.05, 0.8],
    ['C5', 2, 2.1, 0.86], ['A4', 1, 1.05, 0.78], ['A4', 1.5, 1.55, 0.82], ['G#4', 0.5, 0.55, 0.76], ['A4', 1, 1.05, 0.8],
    ['B4', 2, 2.1, 0.84], ['G#4', 1, 1.05, 0.76], ['E4', 3, 2.8, 0.8],
    ['G5', 3, 3.0, 0.92], ['G5', 1.5, 1.55, 0.88], ['F#5', 0.5, 0.55, 0.8], ['E5', 1, 1.05, 0.84],
    ['D5', 2, 2.1, 0.86], ['B4', 1, 1.05, 0.78], ['G4', 1.5, 1.55, 0.82], ['A4', 0.5, 0.55, 0.76], ['B4', 1, 1.05, 0.8],
    ['C5', 1.5, 1.55, 0.86], ['B4', 0.5, 0.55, 0.78], ['A4', 1, 1.05, 0.8],
    ['G#4', 1.5, 1.55, 0.82], ['F#4', 0.5, 0.55, 0.76], ['G#4', 1, 1.05, 0.8],
  ], 'guitar-finger');

  return finalize(
    {
      id: 'greensleeves-acoustic',
      title: 'Greensleeves',
      subtitle: '16th-c. English Traditional · Fingerstyle',
      instrument: 'acoustic-guitar',
      durationLabel: '0:16',
    },
    ev,
  );
}

/** 8. Unplugged Open-Chord Acoustic Strum (Original) */
function buildUnpluggedStrum(): CompiledSong {
  const ev: SongNoteEvent[] = [];
  const b = 0.5;

  const CHORDS: Readonly<Record<string, readonly string[]>> = {
    Em7: ['E2', 'B2', 'E3', 'G3', 'D4', 'G4'],
    G: ['G2', 'B2', 'D3', 'G3', 'D4', 'G4'],
    Dsus4: ['D3', 'A3', 'D4', 'G4'],
    A7sus4: ['A2', 'E3', 'G3', 'D4', 'G4'],
    Cadd9: ['C3', 'E3', 'G3', 'D4', 'G4'],
  };

  const strum = (b0: number, name: string): number => {
    const full = CHORDS[name];
    const top = full.slice(-4);
    ch(ev, b0, full, b * 1.6, 0.84, 'guitar-finger', 0.018, -0.08);
    ch(ev, b0 + b, full, b * 1.1, 0.72, 'guitar-finger', 0.016, 0.08);
    ch(ev, b0 + 1.5 * b, top, b * 1.1, 0.58, 'guitar-finger', -0.013, 0.12);
    ch(ev, b0 + 2.5 * b, top, b * 0.85, 0.6, 'guitar-finger', -0.013, -0.08);
    ch(ev, b0 + 3.0 * b, full, b * 0.95, 0.76, 'guitar-finger', 0.016, 0.06);
    ch(ev, b0 + 3.5 * b, top, b * 0.85, 0.54, 'guitar-finger', -0.013, -0.1);
    return b0 + 4 * b;
  };

  let t = 0;
  for (const name of ['Em7', 'G', 'Dsus4', 'A7sus4', 'Cadd9', 'G', 'Dsus4']) {
    t = strum(t, name);
  }
  ch(ev, t, CHORDS.Em7, 2.3, 0.88, 'guitar-finger', 0.03);

  return finalize(
    {
      id: 'unplugged-90s-strum',
      title: '90s Unplugged Wall-of-Strum',
      subtitle: 'Original Open-Voicing Acoustic Progression',
      instrument: 'acoustic-guitar',
      durationLabel: '0:17',
    },
    ev,
  );
}

/** 9. Johann Pachelbel — Canon Rock in D (Mutopia CanonInD.ly Electric Guitar Solo + Power Chords) */
function buildPachelbelCanonRock(): CompiledSong {
  const ev: SongNoteEvent[] = [];
  const b = 0.48; // Quarter note (~125 BPM stadium rock groove)

  const PROG: readonly (readonly string[])[] = [
    ['D2', 'A2', 'D3'],
    ['A1', 'E2', 'A2'],
    ['B1', 'F#2', 'B2'],
    ['F#1', 'C#2', 'F#2'],
    ['G1', 'D2', 'G2'],
    ['D2', 'A2', 'D3'],
    ['G1', 'D2', 'G2'],
    ['A1', 'E2', 'A2'],
  ];

  const backCycle = (start: number): void => {
    for (let i = 0; i < PROG.length; i++) {
      const c0 = start + i * 2 * b;
      ch(ev, c0, PROG[i], b * 1.15, 0.62, 'electric-rhythm', 0.008, -0.18);
      n(ev, c0 + b, PROG[i][0], b * 0.85, 0.5, 'electric-rhythm', -0.18);
      n(ev, c0 + 1.5 * b, PROG[i][1], b * 0.48, 0.46, 'electric-rhythm', -0.18);
    }
  };

  // Cycle 1: Singing sustained tube-amp electric melody (F#5 E5 D5 C#5 B4 A4 B4 C#5)
  backCycle(0);
  let t = seq(ev, 0, b, [
    ['F#5', 2, 1.95, 0.88], ['E5', 2, 1.95, 0.86], ['D5', 2, 1.95, 0.88], ['C#5', 2, 1.95, 0.84],
    ['B4', 2, 1.95, 0.84], ['A4', 2, 1.95, 0.82], ['B4', 2, 1.95, 0.86], ['C#5', 2, 1.95, 0.88],
  ], 'electric-lead');

  // Cycle 2: Pachelbel's famous running 8th-note lead variation from CanonInD.ly!
  backCycle(t);
  t = seq(ev, t, b * 0.5, [
    ['D5', 1, 0.95, 0.9], ['C#5', 1, 0.95, 0.84], ['D5', 1, 0.95, 0.88], ['D4', 1, 0.95, 0.78],
    ['C#4', 1, 0.95, 0.8], ['A4', 1, 0.95, 0.86], ['E4', 1, 0.95, 0.8], ['F#4', 1, 0.95, 0.84],
    ['D4', 1, 0.95, 0.8], ['D5', 1, 0.95, 0.9], ['C#5', 1, 0.95, 0.86], ['B4', 1, 0.95, 0.84],
    ['C#5', 1, 0.95, 0.88], ['F#4', 1, 0.95, 0.8], ['A4', 1, 0.95, 0.84], ['B4', 1, 0.95, 0.86],
    ['G4', 1, 0.95, 0.86], ['F#4', 1, 0.95, 0.82], ['E4', 1, 0.95, 0.8], ['G4', 1, 0.95, 0.86],
    ['F#4', 1, 0.95, 0.86], ['E4', 1, 0.95, 0.82], ['D4', 1, 0.95, 0.8], ['C#5', 1, 0.95, 0.9],
    ['B4', 1, 0.95, 0.88], ['A4', 1, 0.95, 0.84], ['G4', 1, 0.95, 0.84], ['F#4', 1, 0.95, 0.82],
    ['E4', 1, 0.95, 0.82], ['G4', 1, 0.95, 0.86], ['F#4', 1, 0.95, 0.86], ['E4', 1, 0.95, 0.84],
  ], 'electric-lead');

  // Final soaring D5 + F#5 stadium harmony + D5 power chord
  ch(ev, t, ['D2', 'A2', 'D3', 'A3'], 2.4, 0.75, 'electric-rhythm', 0.01);
  n(ev, t, 'D5', 2.4, 0.92, 'electric-lead', -0.15);
  n(ev, t + 0.02, 'F#5', 2.4, 0.86, 'electric-lead', 0.18);

  return finalize(
    {
      id: 'pachelbel-canon-rock',
      title: 'Canon Rock in D (Electric Solo)',
      subtitle: 'J. Pachelbel · Public Domain Tube-Amp Lead',
      instrument: 'electric-guitar',
      durationLabel: '0:18',
    },
    ev,
  );
}

/** 10. J. S. Bach — Toccata in D Minor, BWV 565 (Electric Guitar Lead Showpiece) */
function buildBachToccataElectric(): CompiledSong {
  const ev: SongNoteEvent[] = [];

  // Dramatic iconic mordent opening: A5–G5–A5 (hold) -> G5–F5–E5–D5–C#5–D5!
  let t = 0;
  const openPhrase = (oct: number): void => {
    n(ev, t, `A${oct}`, 0.11, 0.92, 'electric-lead');
    n(ev, t + 0.11, `G${oct}`, 0.11, 0.86, 'electric-lead');
    n(ev, t + 0.22, `A${oct}`, 1.25, 0.95, 'electric-lead');
    t += 1.65;
    t = seq(ev, t, 0.15, [
      [`G${oct}`, 1, 0.98, 0.88], [`F${oct}`, 1, 0.98, 0.86], [`E${oct}`, 1, 0.98, 0.86],
      [`D${oct}`, 1, 0.98, 0.88], [`C#${oct}`, 2, 1.9, 0.9], [`D${oct}`, 6, 5.6, 0.94],
    ], 'electric-lead');
    t += 0.25;
  };

  ch(ev, 0.22, ['D2', 'A2', 'D3'], 1.2, 0.68, 'electric-rhythm');
  openPhrase(5);
  ch(ev, t + 0.22, ['D2', 'A2', 'D3'], 1.2, 0.72, 'electric-rhythm');
  openPhrase(4);

  // Diminished 7th sweep (C#4 - E4 - G4 - Bb4 - C#5 - E5 - G5 -> F5 - E5 - D5)
  n(ev, t, 'D2', 3.2, 0.74, 'electric-rhythm');
  t = seq(ev, t, 0.14, [
    ['C#4', 1, 1.4, 0.82], ['E4', 1, 1.4, 0.84], ['G4', 1, 1.4, 0.86], ['Bb4', 1, 1.4, 0.88],
    ['C#5', 1, 1.4, 0.9], ['E5', 1, 1.4, 0.92], ['G5', 4, 3.8, 0.95],
    ['F5', 1, 0.95, 0.88], ['E5', 1, 0.95, 0.86], ['D5', 1, 0.95, 0.88], ['C#5', 1, 0.95, 0.86],
  ], 'electric-lead');

  // Baroque D-minor pedal-point 16th-note shred!
  const s = 0.115;
  ch(ev, t, ['A1', 'A2'], s * 16, 0.68, 'electric-rhythm');
  t = seq(ev, t, s, [
    ['D5', 1, 0.92, 0.9], ['A4', 1, 0.9, 0.78], ['F5', 1, 0.92, 0.9], ['A4', 1, 0.9, 0.78],
    ['E5', 1, 0.92, 0.88], ['A4', 1, 0.9, 0.78], ['D5', 1, 0.92, 0.88], ['A4', 1, 0.9, 0.78],
    ['C#5', 1, 0.92, 0.9], ['A4', 1, 0.9, 0.78], ['E5', 1, 0.92, 0.9], ['A4', 1, 0.9, 0.78],
    ['G5', 1, 0.92, 0.92], ['F5', 1, 0.92, 0.88], ['E5', 1, 0.92, 0.88], ['C#5', 1, 0.92, 0.86],
  ], 'electric-lead');

  ch(ev, t, ['D2', 'A2', 'D3', 'A3', 'D4'], 2.4, 0.84, 'electric-rhythm', 0.012);
  n(ev, t, 'D5', 2.4, 0.95, 'electric-lead');

  return finalize(
    {
      id: 'bach-toccata-electric',
      title: 'Toccata in D Minor (Electric Shred)',
      subtitle: 'J. S. Bach, BWV 565 · Public Domain',
      instrument: 'electric-guitar',
      durationLabel: '0:15',
    },
    ev,
  );
}

/** 11. Beethoven — Symphony No. 5 Fate Motif (Electric Guitar Riff) */
function buildBeethovenFifthElectric(): CompiledSong {
  const ev: SongNoteEvent[] = [];
  const e = 0.21; // 8th note

  const motif = (t0: number, shortN: string, longN: string, powerChord: readonly string[], holdUnits: number): number => {
    seq(ev, t0, e, [
      [null, 1, 0, 0],
      [shortN, 1, 0.85, 0.9], [shortN, 1, 0.85, 0.9], [shortN, 1, 0.85, 0.92],
      [longN, holdUnits, holdUnits - 0.15, 0.96],
    ], 'electric-lead');
    ch(ev, t0 + 4 * e, powerChord, (holdUnits - 0.2) * e, 0.8, 'electric-rhythm', 0.008);
    return t0 + (4 + holdUnits) * e;
  };

  let t = 0;
  // G - G - G - Eb! | F - F - F - D!
  t = motif(t, 'G4', 'Eb4', ['C2', 'G2', 'C3'], 6);
  t = motif(t, 'F4', 'D4', ['G1', 'D2', 'G2'], 6);

  // Rising layered fate-motif build across Cm -> Fm -> G7 -> Cm!
  ch(ev, t, ['C2', 'G2', 'C3'], 8 * e, 0.72, 'electric-rhythm');
  t = seq(ev, t, e, [
    [null, 1, 0, 0], ['G4', 1, 0.85, 0.88], ['G4', 1, 0.85, 0.88], ['G4', 1, 0.85, 0.9], ['Eb4', 4, 3.8, 0.9],
    [null, 1, 0, 0], ['Ab4', 1, 0.85, 0.88], ['Ab4', 1, 0.85, 0.88], ['Ab4', 1, 0.85, 0.9], ['F4', 4, 3.8, 0.92],
  ], 'electric-lead');

  ch(ev, t - 4 * e, ['F2', 'C3', 'F3'], 4 * e, 0.74, 'electric-rhythm');
  ch(ev, t, ['G1', 'D2', 'G2'], 8 * e, 0.78, 'electric-rhythm');
  t = seq(ev, t, e, [
    [null, 1, 0, 0], ['D5', 1, 0.85, 0.9], ['D5', 1, 0.85, 0.9], ['D5', 1, 0.85, 0.92], ['B4', 4, 3.8, 0.94],
    ['C5', 2, 1.8, 0.94], ['G4', 2, 1.8, 0.88], ['Eb5', 2, 1.8, 0.94], ['D5', 2, 1.8, 0.92],
  ], 'electric-lead');

  ch(ev, t, ['C2', 'G2', 'C3', 'G3', 'C4'], 2.4, 0.88, 'electric-rhythm', 0.01);
  n(ev, t, 'C5', 2.4, 0.96, 'electric-lead');

  return finalize(
    {
      id: 'beethoven-fifth-electric',
      title: 'Symphony No. 5 (Electric Riff)',
      subtitle: 'L. van Beethoven · Public Domain',
      instrument: 'electric-guitar',
      durationLabel: '0:14',
    },
    ev,
  );
}

/** 12. 90s Manchester Anthem Solo (100% Original Britpop-Style Electric Lead & Rhythm) */
function buildManchester90sSolo(): CompiledSong {
  const ev: SongNoteEvent[] = [];
  const b = 0.52; // ~115 BPM stadium anthem tempo

  const RHYTHM: readonly (readonly string[])[] = [
    ['C2', 'G2', 'C3', 'E3'],
    ['B1', 'G2', 'D3', 'G3'],
    ['A1', 'E2', 'A2', 'C3'],
    ['E2', 'B2', 'E3', 'G#3'],
    ['F2', 'C3', 'F3', 'A3'],
    ['G2', 'D3', 'G3', 'B3'],
    ['C2', 'G2', 'C3', 'E3'],
    ['G2', 'D3', 'G3', 'B3'],
  ];

  for (let i = 0; i < RHYTHM.length; i++) {
    const c0 = i * 4 * b;
    ch(ev, c0, RHYTHM[i], b * 1.8, 0.64, 'electric-rhythm', 0.012, -0.2);
    ch(ev, c0 + 2 * b, RHYTHM[i], b * 1.4, 0.58, 'electric-rhythm', 0.012, -0.2);
    ch(ev, c0 + 3.5 * b, RHYTHM[i].slice(1), b * 0.5, 0.48, 'electric-rhythm', -0.01, -0.2);
  }

  // Original C-major / A-minor pentatonic soaring electric solo (original phrase, zero Oasis melody)
  let t = seq(ev, 0, b, [
    ['G4', 0.5, 0.5, 0.84], ['A4', 0.5, 0.5, 0.86], ['C5', 1.5, 1.45, 0.92], ['D5', 0.5, 0.5, 0.86], ['E5', 1.0, 0.98, 0.9],
    ['D5', 2.0, 1.9, 0.9], ['B4', 1.0, 0.95, 0.84], ['G4', 1.0, 0.95, 0.82],
    ['A4', 1.5, 1.45, 0.9], ['C5', 0.5, 0.5, 0.86], ['E5', 1.5, 1.45, 0.92], ['D5', 0.5, 0.5, 0.86],
    ['B4', 2.5, 2.4, 0.9], ['G#4', 1.5, 1.4, 0.86],
    ['A4', 1.0, 0.95, 0.88], ['C5', 1.0, 0.95, 0.9], ['F5', 1.5, 1.45, 0.94], ['E5', 0.5, 0.5, 0.88],
    ['D5', 1.5, 1.45, 0.92], ['E5', 0.5, 0.5, 0.88], ['G5', 2.0, 1.95, 0.95],
    ['E5', 1.5, 1.45, 0.92], ['D5', 0.5, 0.5, 0.86], ['C5', 1.5, 1.45, 0.9], ['A4', 0.5, 0.5, 0.84],
    ['G5', 1.0, 0.95, 0.94], ['E5', 1.0, 0.95, 0.9], ['D5', 1.0, 0.95, 0.9], ['B4', 1.0, 0.95, 0.86],
  ], 'electric-lead');

  ch(ev, t, ['C2', 'G2', 'C3', 'E3', 'G3'], 2.5, 0.76, 'electric-rhythm', 0.012);
  n(ev, t, 'C5', 2.5, 0.95, 'electric-lead');

  return finalize(
    {
      id: 'manchester-90s-solo',
      title: '90s Manchester Anthem Lead',
      subtitle: 'Original Britpop Tube-Amp Guitar Solo',
      instrument: 'electric-guitar',
      durationLabel: '0:19',
    },
    ev,
  );
}

/** 13. Beethoven — Ode to Joy (Op. 125 Urtext Melody + Poly-Synth Bass) */
function buildOdeToJoySynth(): CompiledSong {
  const ev: SongNoteEvent[] = [];
  const b = 0.45;

  seq(ev, 0, b, [
    ['E4', 1, 0.92, 0.84], ['E4', 1, 0.92, 0.8], ['F4', 1, 0.92, 0.82], ['G4', 1, 0.92, 0.88],
    ['G4', 1, 0.92, 0.86], ['F4', 1, 0.92, 0.82], ['E4', 1, 0.92, 0.82], ['D4', 1, 0.92, 0.78],
    ['C4', 1, 0.92, 0.84], ['C4', 1, 0.92, 0.78], ['D4', 1, 0.92, 0.82], ['E4', 1, 0.92, 0.86],
    ['E4', 1.5, 1.4, 0.88], ['D4', 0.5, 0.48, 0.76], ['D4', 2, 1.85, 0.82],

    [['C4', 'E4'], 1, 0.92, 0.84], [['C4', 'E4'], 1, 0.92, 0.8],
    [['C4', 'F4'], 1, 0.92, 0.84], [['B3', 'G4'], 1, 0.92, 0.9],
    [['B3', 'G4'], 1, 0.92, 0.88], [['A3', 'F4'], 1, 0.92, 0.84],
    [['G3', 'E4'], 1, 0.92, 0.84], [['B3', 'D4'], 1, 0.92, 0.8],
    [['A3', 'C4'], 1, 0.92, 0.84], [['E3', 'C4'], 1, 0.92, 0.8],
    [['F3', 'D4'], 1, 0.92, 0.84], [['G3', 'E4'], 1, 0.92, 0.88],
    [['F3', 'D4'], 1.5, 1.4, 0.88], [['E3', 'C4'], 0.5, 0.48, 0.8],
    [['E3', 'G3', 'C4', 'C5'], 2, 3.4, 0.9],
  ], 'synth-lead');

  const bassBars = [
    ['C2', 'C2', 'C2', 'C2'],
    ['G1', 'G1', 'B1', 'G1'],
    ['A1', 'A1', 'F1', 'F1'],
    ['C2', 'G1', 'G1', 'G1'],
    ['C2', 'C2', 'D2', 'E2'],
    ['E2', 'D2', 'C2', 'G1'],
    ['A1', 'E1', 'F1', 'C2'],
  ];
  for (let barIdx = 0; barIdx < bassBars.length; barIdx++) {
    for (let beat = 0; beat < 4; beat++) {
      const root = bassBars[barIdx][beat];
      const t0 = (barIdx * 4 + beat) * b;
      n(ev, t0, root, b * 0.44, 0.76, 'synth-bass');
      n(ev, t0 + 0.5 * b, root, b * 0.42, 0.6, 'synth-bass');
    }
  }
  const b8 = 28 * b;
  n(ev, b8, 'G1', b * 0.45, 0.8, 'synth-bass');
  n(ev, b8 + 0.5 * b, 'G1', b * 0.45, 0.68, 'synth-bass');
  n(ev, b8 + 1.0 * b, 'G1', b * 0.9, 0.82, 'synth-bass');
  n(ev, b8 + 2.0 * b, 'C2', b * 3.4, 0.88, 'synth-bass');

  return finalize(
    {
      id: 'ode-to-joy-synth',
      title: 'Ode to Joy (Zurich Synth)',
      subtitle: 'L. van Beethoven · Op. 125 Urtext',
      instrument: 'synth',
      durationLabel: '0:16',
    },
    ev,
  );
}

/** 14. Spatial Horizon Arpeggio (Original Summit Poly-Synth) */
function buildSpatialAiArp(): CompiledSong {
  const ev: SongNoteEvent[] = [];
  const s = 0.122;

  const ARP_BARS: readonly { bass: string; notes: readonly string[] }[] = [
    {
      bass: 'A1',
      notes: ['A3', 'C4', 'E4', 'G4', 'B4', 'E5', 'B4', 'G4', 'E4', 'G4', 'B4', 'E5', 'G5', 'E5', 'B4', 'G4'],
    },
    {
      bass: 'F1',
      notes: ['F3', 'A3', 'C4', 'E4', 'G4', 'C5', 'G4', 'E4', 'C4', 'E4', 'G4', 'C5', 'E5', 'C5', 'G4', 'E4'],
    },
    {
      bass: 'C2',
      notes: ['C3', 'G3', 'B3', 'E4', 'G4', 'B4', 'E5', 'B4', 'G4', 'E4', 'B3', 'E4', 'G4', 'B4', 'E5', 'G5'],
    },
    {
      bass: 'E1',
      notes: ['E3', 'A3', 'B3', 'D4', 'E4', 'A4', 'B4', 'D5', 'E5', 'D5', 'B4', 'A4', 'G#4', 'B4', 'D5', 'E5'],
    },
  ];

  let t = 0;
  for (let cycle = 0; cycle < 2; cycle++) {
    for (let barIdx = 0; barIdx < ARP_BARS.length; barIdx++) {
      const isLast = cycle === 1 && barIdx === ARP_BARS.length - 1;
      const spec = ARP_BARS[barIdx];
      n(ev, t, spec.bass, 15.5 * s, 0.72, 'synth-bass');
      const count = isLast ? 12 : 16;
      for (let i = 0; i < count; i++) {
        const pan = Math.sin((barIdx * 16 + i) * 0.55) * 0.45;
        n(ev, t + i * s, spec.notes[i], s * 2.5, i % 4 === 0 ? 0.84 : 0.66, 'synth-arp', pan);
      }
      if (isLast) {
        const endHit = t + 12 * s;
        n(ev, endHit, 'A1', 1.8, 0.8, 'synth-bass');
        ch(ev, endHit, ['A3', 'E4', 'G4', 'B4', 'E5', 'A5'], 1.85, 0.86, 'synth-lead', 0.03);
      }
      t += 16 * s;
    }
  }

  return finalize(
    {
      id: 'spatial-ai-arp',
      title: 'Spatial Horizon Arpeggio',
      subtitle: 'Original Summit Poly-Synth',
      instrument: 'synth',
      durationLabel: '0:16',
    },
    ev,
  );
}

export const COMPILED_SONGS: readonly CompiledSong[] = [
  buildFurElise(),
  buildAllaTurca(),
  buildChopinNocturne(),
  buildMoonlightSonata(),
  buildSpanishRomanza(),
  buildBachBourree(),
  buildGreensleeves(),
  buildUnpluggedStrum(),
  buildPachelbelCanonRock(),
  buildBachToccataElectric(),
  buildBeethovenFifthElectric(),
  buildManchester90sSolo(),
  buildOdeToJoySynth(),
  buildSpatialAiArp(),
];

export const SONGS: readonly SongSpec[] = COMPILED_SONGS.map((entry) => entry.spec);

export function getSongsForInstrument(instrument: InstrumentKind): SongSpec[] {
  return SONGS.filter((song) => song.instrument === instrument);
}
