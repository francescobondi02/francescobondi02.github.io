import './style.css';
import { mountSpotifyController, SONGS, SoundEngine } from './audio.ts';
import { ISLANDS, PROFILE } from './data.ts';
import type {
  ActiveSongState,
  InstrumentKind,
  IslandSpec,
  PropHotspot,
  WorldProgressState,
} from './types.ts';
import { createPortfolioUI } from './ui.ts';
import { createVoxelWorld } from './world.ts';

const canvas = document.getElementById('world-canvas') as HTMLCanvasElement | null;
const hudRoot = document.getElementById('hud-root') as HTMLElement | null;

if (!canvas || !hudRoot) {
  throw new Error('Missing #world-canvas or #hud-root mount elements.');
}

const sound = new SoundEngine();
let spotifyPlaying = false;
let lastIslandIndex = -1;
let isAnyModalOpen = false;
let activePerfIslandIndex = 0;
let activePerfPropId: string | undefined;

function triggerInstrumentSound(kind: InstrumentKind, index: number): void {
  if (kind === 'piano') {
    sound.playPianoNote(index);
  } else if (kind === 'acoustic-guitar') {
    sound.playGuitarChord(index);
  } else if (kind === 'electric-guitar') {
    sound.playElectricGuitarChord(index);
  } else {
    sound.playSynthPad(index);
  }
}

let worldCtrl: ReturnType<typeof createVoxelWorld> | null = null;

function stopPerformance(): void {
  if (sound.getActiveSong()) {
    sound.stopSong();
  } else {
    worldCtrl?.setPerformanceMode(null);
    ui.updateActiveSong(null);
  }
}

const ui = createPortfolioUI(
  hudRoot,
  PROFILE,
  ISLANDS,
  {
    onTeleport: (islandIndex: number) => {
      stopPerformance();
      worldCtrl?.teleportTo(islandIndex);
      const target = ISLANDS[islandIndex];
      if (target) {
        sound.setIslandRoot(target.bgmRootHz);
        sound.playUnlockSfx();
      }
    },
    onToggleSound: () => {
      const next = !sound.isEnabled();
      sound.setEnabled(next);
      worldCtrl?.setSoundState(sound.isEnabled(), spotifyPlaying);
    },
    onPlayInstrument: (kind: InstrumentKind, index: number) => {
      triggerInstrumentSound(kind, index);
      worldCtrl?.setSoundState(sound.isEnabled(), spotifyPlaying);
    },
    onStartSong: (songId: string, islandIndex: number, propId?: string) => {
      activePerfIslandIndex = islandIndex;
      activePerfPropId = propId;
      sound.startSong(songId, (songState: ActiveSongState | null) => {
        ui.updateActiveSong(songState);
        if (!songState) {
          worldCtrl?.setPerformanceMode(null);
          return;
        }
        worldCtrl?.setPerformanceMode({
          active: true,
          instrument: songState.song.instrument,
          islandIndex: activePerfIslandIndex,
          propId: activePerfPropId,
          noteStep: songState.noteStep,
        });
      });
    },
    onStartLocalAudio: (file: File, instrument: InstrumentKind, islandIndex: number, propId?: string) => {
      activePerfIslandIndex = islandIndex;
      activePerfPropId = propId;
      void sound.startLocalAudioFile(file, instrument, (songState: ActiveSongState | null) => {
        ui.updateActiveSong(songState);
        if (!songState) {
          worldCtrl?.setPerformanceMode(null);
          return;
        }
        worldCtrl?.setPerformanceMode({
          active: true,
          instrument: songState.song.instrument,
          islandIndex: activePerfIslandIndex,
          propId: activePerfPropId,
          noteStep: songState.noteStep,
        });
      });
    },
    onStopSong: () => {
      stopPerformance();
    },
    onTriggerNearbyProp: () => {
      worldCtrl?.triggerNearbyProp();
    },
    onJoystickMove: (x: number, y: number) => {
      if (Math.hypot(x, y) > 0.18 && sound.getActiveSong()) {
        stopPerformance();
      }
      worldCtrl?.setJoystickVector(x, y);
    },
    onModalOpenChange: (modalOpen: boolean) => {
      isAnyModalOpen = modalOpen;
      worldCtrl?.setInputLocked(modalOpen);
    },
    onMountSpotify: (mountEl: HTMLElement) => {
      mountSpotifyController(mountEl, PROFILE.spotifyPlaylistId, (playing: boolean) => {
        spotifyPlaying = playing;
        if (playing) {
          stopPerformance();
        }
        sound.setSpotifyPlaying(playing);
        worldCtrl?.setSoundState(sound.isEnabled(), spotifyPlaying);
      });
    },
  },
  SONGS,
);

// Pressing WASD / Arrow movement keys while watching a stage performance gracefully steps off stage
window.addEventListener(
  'keydown',
  (e: KeyboardEvent) => {
    if (isAnyModalOpen || !sound.getActiveSong()) return;
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    const c = e.code;
    if (
      c === 'KeyW' ||
      c === 'KeyA' ||
      c === 'KeyS' ||
      c === 'KeyD' ||
      c === 'ArrowUp' ||
      c === 'ArrowDown' ||
      c === 'ArrowLeft' ||
      c === 'ArrowRight' ||
      (c.startsWith('Digit') && Number(c.slice(5)) >= 1 && Number(c.slice(5)) <= ISLANDS.length)
    ) {
      stopPerformance();
    }
  },
  { capture: true },
);

const handleStateChange = (state: WorldProgressState, unlockRatio: number): void => {
  if (state.currentIslandIndex !== lastIslandIndex) {
    if (lastIslandIndex !== -1 && sound.getActiveSong() && state.currentIslandIndex !== activePerfIslandIndex) {
      stopPerformance();
    }
    lastIslandIndex = state.currentIslandIndex;
    const island = ISLANDS[state.currentIslandIndex];
    if (island) {
      sound.setIslandRoot(island.bgmRootHz);
    }
  }
  ui.updateProgress(state, unlockRatio);
};

const handlePropInteract = (
  island: IslandSpec,
  prop: PropHotspot,
  source: 'walk' | 'interact',
): void => {
  if (prop.instrument && !sound.getActiveSong()) {
    triggerInstrumentSound(prop.instrument, prop.noteIndex ?? 0);
    worldCtrl?.setSoundState(sound.isEnabled(), spotifyPlaying);
  } else if (!prop.instrument) {
    sound.playLadderTickSfx();
  }

  // Walking across floor piano keys plays real notes without interrupting movement with a modal
  if (source === 'walk') {
    return;
  }

  ui.openIslandCard(island, prop);
};

worldCtrl = createVoxelWorld({
  canvas,
  islands: ISLANDS,
  onStateChange: handleStateChange,
  onPropInteract: handlePropInteract,
  getBeatPulse: () => sound.getBeatPulse(),
  onStep: (isLadder: boolean) => {
    if (isLadder) {
      sound.playLadderTickSfx();
    } else {
      sound.playStepSfx();
    }
  },
  onLadderUnlock: () => {
    sound.playUnlockSfx();
  },
});

if (!worldCtrl.webglSupported) {
  ui.showWebGLFallbackBanner();
  ui.openCVModal();
}
