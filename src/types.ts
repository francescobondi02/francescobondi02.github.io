export type IslandCategory = 'music' | 'web' | 'education' | 'swe' | 'research';

export type InstrumentKind = 'piano' | 'acoustic-guitar' | 'electric-guitar' | 'synth';

export interface SongSpec {
  id: string;
  title: string;
  subtitle: string;
  instrument: InstrumentKind;
  durationLabel: string;
}

export interface ActiveSongState {
  song: SongSpec;
  /** Playback progress 0..1 */
  progress: number;
  /** Monotonic counter incremented on every played note/strum for 3D avatar animation sync */
  noteStep: number;
}

export interface PerformancePose {
  active: boolean;
  instrument: InstrumentKind;
  islandIndex: number;
  propId?: string;
  noteStep: number;
}

export interface IslandLink {
  label: string;
  url: string;
}

export interface PropStat {
  value: string;
  label: string;
}

export interface PropHotspot {
  id: string;
  label: string;
  actionHint: string;
  /** Local offset relative to island center (in world units) */
  localPos: [number, number, number];
  kind: 'overview' | 'instrument' | 'milestone' | 'terminal' | 'portal';
  /** Custom 1-line summary shown when interacting with THIS specific object */
  summary?: string;
  /** Max 2 short, skimmable bullet points for THIS object (omitted on instrument props) */
  bullets?: string[];
  /** Optional 2–3 compact metric pills for THIS object */
  stats?: PropStat[];
  /** Optional 2–4 tech or topic tags for THIS object */
  tags?: string[];
  /** Optional secondary links for THIS object */
  links?: IslandLink[];
  instrument?: InstrumentKind;
  noteIndex?: number;
  externalUrl?: string;
}

export interface IslandSpec {
  index: number;
  id: string;
  shortTitle: string;
  title: string;
  period: string;
  location: string;
  category: IslandCategory;
  badge: string;
  /** World center [x, y, z] — arranged as ascending Monument-Valley / Crossy-Road diorama steps */
  center: [number, number, number];
  /** Half-extents [halfWidthX, halfDepthZ] of the walkable top deck */
  halfSize: [number, number];
  palette: {
    top: string;
    side: string;
    accent: string;
    glow: string;
  };
  /** Base root frequency (Hz) for adaptive island ambient chord */
  bgmRootHz: number;
  summary: string;
  highlights: string[];
  techTags?: string[];
  links?: IslandLink[];
  sequencePrompt: string;
  sequenceGoalCount: number;
  props: PropHotspot[];
}

export interface CVSectionItem {
  role: string;
  org: string;
  location: string;
  period: string;
  summary?: string;
  bullets: string[];
  links?: IslandLink[];
  islandId?: string;
}

export interface ProfileData {
  name: string;
  avatarUrl?: string;
  cvPdfUrl?: string;
  headline: string;
  subheadline: string;
  location: string;
  availability: string;
  email: string;
  github: string;
  linkedin: string;
  spotifyPlaylistId: string;
  spotifyPlaylistUrl: string;
  spotifyPlaylistTitle: string;
  experience: CVSectionItem[];
  education: CVSectionItem[];
  projects: CVSectionItem[];
  skills: { category: string; items: string[] }[];
  languages: string[];
}

export interface WorldProgressState {
  currentIslandIndex: number;
  /** Count of unique interactions or seconds spent per island */
  islandInteractions: number[];
  /** Island i -> i+1 ladder unlocked when true */
  unlockedLadders: boolean[];
  /** IDs of props the visitor has interacted with */
  visitedPropIds: string[];
  nearbyProp: PropHotspot | null;
  soundEnabled: boolean;
  spotifyPlaying: boolean;
}
