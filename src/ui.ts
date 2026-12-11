import type {
  ActiveSongState,
  CVSectionItem,
  InstrumentKind,
  IslandLink,
  IslandSpec,
  ProfileData,
  PropHotspot,
  SongSpec,
  WorldProgressState,
} from './types';

export interface PortfolioUICallbacks {
  onTeleport: (islandIndex: number) => void;
  onToggleSound: () => void;
  onPlayInstrument: (kind: InstrumentKind, index: number) => void;
  onStartSong: (songId: string, islandIndex: number, propId?: string) => void;
  onStartLocalAudio?: (
    file: File,
    instrument: InstrumentKind,
    islandIndex: number,
    propId?: string
  ) => void;
  onStopSong: () => void;
  onTriggerNearbyProp: () => void;
  onJoystickMove: (x: number, y: number) => void;
  onModalOpenChange?: (isAnyModalOpen: boolean) => void;
  onMountSpotify: (mountEl: HTMLElement) => void;
}

export interface UIController {
  updateProgress: (state: WorldProgressState, unlockRatio: number) => void;
  updateActiveSong: (activeSong: ActiveSongState | null) => void;
  openIslandCard: (island: IslandSpec, prop?: PropHotspot) => void;
  closeIslandCard: () => void;
  isIslandCardOpen: () => boolean;
  openCVModal: () => void;
  showWebGLFallbackBanner: () => void;
}

type ElAttrs = Record<string, string | boolean | undefined>;
type ElChild = Node | string | null | undefined | false;
type CVTabId = 'experience' | 'projects' | 'education' | 'skills';

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  attrs?: ElAttrs,
  ...children: ElChild[]
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (attrs) {
    for (const [key, val] of Object.entries(attrs)) {
      if (val === undefined || val === false) continue;
      if (key === 'className') node.className = String(val);
      else if (val === true) node.setAttribute(key, '');
      else node.setAttribute(key, String(val));
    }
  }
  for (const child of children) {
    if (child === null || child === undefined || child === false) continue;
    node.append(typeof child === 'string' ? document.createTextNode(child) : child);
  }
  return node;
}

const KEY_CAP_HINTS = ['Z', 'X', 'C', 'V', 'B'] as const;
const INSTRUMENT_NOTE_NAMES: Record<InstrumentKind, readonly string[]> = {
  piano: ['C4', 'D4', 'E4', 'G4', 'A4'],
  'acoustic-guitar': ['Em7', 'G', 'Dsus4', 'Cadd9', 'Am7'],
  'electric-guitar': ['C5', 'G5', 'Am7', 'Fmaj7', 'E5'],
  synth: ['A3', 'C4', 'E4', 'G4', 'A4'],
};
const INSTRUMENT_TITLES: Record<InstrumentKind, string> = {
  piano: 'Upright Piano · 5 Keys',
  'acoustic-guitar': 'Acoustic Guitar · 5 Open Chords',
  'electric-guitar': 'Electric Guitar · Tube Amp Chords',
  synth: 'Poly Synth · 5 Pads',
};

function renderSkimText(text: string): DocumentFragment {
  const frag = document.createDocumentFragment();
  const parts = text.split(/\*\*([^*]+)\*\*/g);
  for (let i = 0; i < parts.length; i += 1) {
    const part = parts[i];
    if (!part) continue;
    frag.append(
      i % 2 === 1
        ? el('strong', { className: 'skim-hl' }, part)
        : document.createTextNode(part)
    );
  }
  return frag;
}

function linkAttrs(className: string, href: string): ElAttrs {
  const isMail = href.startsWith('mailto:');
  return {
    className,
    href,
    target: isMail ? undefined : '_blank',
    rel: isMail ? undefined : 'noopener noreferrer',
  };
}

function formatPrimaryPropActionLabel(prop: PropHotspot): string {
  const url = prop.externalUrl ?? '';
  if (url.includes('physicsnova')) return 'Launch PhysicsNova ↗';
  if (url.includes('ml-visualization') && !url.includes('github.com/')) {
    return 'Launch ML Visualization ↗';
  }
  if (url.includes('spotify.com')) return 'Open in Spotify ↗';
  if (url.includes('github.com')) return 'Open on GitHub ↗';
  if (url.includes('linkedin.com')) return 'Open LinkedIn ↗';
  const matched = prop.links?.find((l) => l.url === url);
  if (matched?.label) {
    return matched.label.endsWith('↗') ? matched.label : `${matched.label} ↗`;
  }
  return 'Launch Live ↗';
}

function formatSecondaryLinkLabel(url: string, label = '', allLinks: IslandLink[] = []): string {
  if (url.startsWith('mailto:')) {
    if (!label) return 'Email ✉';
    return label.includes('✉') ? label : `${label} ✉`;
  }
  if (label.endsWith('↗')) return label;
  if (!label) {
    if (url.includes('github.com')) return 'Open on GitHub ↗';
    if (url.includes('spotify.com')) return 'Open in Spotify ↗';
    if (url.includes('linkedin.com')) return 'Open LinkedIn ↗';
    return 'Open Link ↗';
  }
  if (label.startsWith('GitHub — ')) {
    const ghCount = allLinks.filter((l) => l.url.includes('github.com')).length;
    return ghCount > 1 ? `GitHub · ${label.slice(9)} ↗` : 'Open on GitHub ↗';
  }
  if (label === 'GitHub') return 'Open on GitHub ↗';
  if (label.startsWith('Spotify — ')) return 'Open in Spotify ↗';
  if (label === 'LinkedIn' || label.startsWith('LinkedIn — ')) return 'Open LinkedIn ↗';
  return `${label} ↗`;
}

function formatSpotifyStudioFooterLabel(label: string, url: string): string {
  if (label.includes('MACCHINA BOND') || url.includes('3mn3ysYKqmSDIQeOoZ9jP7')) {
    return 'Open MACCHINA BOND in Spotify ↗';
  }
  if (label.startsWith('Spotify — ')) {
    return `Open ${label.slice(10)} in Spotify ↗`;
  }
  return 'Open in Spotify ↗';
}

function formatCVItemLinkLabel(url: string, label: string, allLinks: IslandLink[]): string {
  if (url.startsWith('mailto:')) {
    if (!label) return 'Email ✉';
    return label.includes('✉') ? label : `${label} ✉`;
  }
  if (label.endsWith('↗')) return label;
  if (url.includes('github.com')) {
    const ghCount = allLinks.filter((l) => l.url.includes('github.com')).length;
    if (ghCount > 1 && label.startsWith('GitHub — ')) {
      return `GitHub (${label.slice(9)}) ↗`;
    }
    return 'GitHub ↗';
  }
  if (url.includes('spotify.com')) return 'Spotify ↗';
  if (label.toLowerCase().includes('live') || label.toLowerCase().includes('launch')) {
    return 'Launch Live ↗';
  }
  return `${label || 'Open Link'} ↗`;
}

function getChecklistPropType(prop: PropHotspot): {
  label: 'Instrument' | 'Project' | 'Story';
  slug: 'instrument' | 'project' | 'story';
} {
  if (prop.kind === 'instrument') {
    return { label: 'Instrument', slug: 'instrument' };
  }
  if (prop.kind === 'portal' || prop.kind === 'terminal') {
    return { label: 'Project', slug: 'project' };
  }
  return { label: 'Story', slug: 'story' };
}

function resolveIslandForCVItem(
  item: CVSectionItem,
  section: 'experience' | 'education' | 'projects',
  islands: IslandSpec[]
): IslandSpec | null {
  if (islands.length === 0) return null;
  if (item.islandId !== undefined) {
    return islands.find((i) => i.id === item.islandId) ?? null;
  }
  const text = `${item.org} ${item.role}`.toLowerCase();
  const pick = (...ids: string[]): IslandSpec =>
    islands.find((i) => ids.includes(i.id)) ?? islands[islands.length - 1];
  if (text.includes('physicsnova') || text.includes('physics')) {
    return pick('hs-physicsnova', 'hs-physics-web');
  }
  if (text.includes('politecnico') || text.includes('polimi') || text.includes('beccaccino')) {
    return pick('polimi-milan', 'uni-robotics');
  }
  if (text.includes('tum') || text.includes('munich')) {
    return pick('tum-munich', 'uni-robotics');
  }
  if (
    text.includes('geometry') ||
    text.includes('cvg') ||
    text.includes('ml visualization') ||
    (section === 'education' && text.includes('eth'))
  ) {
    return pick('eth-zurich', 'uni-robotics');
  }
  if (text.includes('amazon')) return pick('amazon-madrid', 'amazon-sde');
  return pick('summit-spatial-ai');
}

function formatIslandStep(index: number, total: number, spaced = false): string {
  const cur = String(index + 1).padStart(2, '0');
  const max = String(Math.max(total, 1)).padStart(2, '0');
  return spaced ? `STAGE ${cur} / ${max}` : `STAGE ${cur}/${max}`;
}

function getVisibleFocusables(
  container: HTMLElement,
  excludeSelector?: string
): HTMLElement[] {
  return Array.from(
    container.querySelectorAll<HTMLElement>(
      'button:not([hidden]):not([disabled]), a[href]:not([hidden])'
    )
  ).filter((node) => {
    if (node.closest('[hidden]')) return false;
    if (excludeSelector && node.matches(excludeSelector)) return false;
    return true;
  });
}

function isInteractiveControl(node: Element | null): boolean {
  if (!(node instanceof HTMLElement)) return false;
  return node.matches('button, a[href], summary, [role="button"], [role="tab"]');
}

export function createPortfolioUI(
  root: HTMLElement,
  profile: ProfileData,
  islands: IslandSpec[],
  callbacks: PortfolioUICallbacks,
  songs: readonly SongSpec[] = []
): UIController {
  root.replaceChildren();

  let isMapOpen = false;
  let isSpotifyOpen = false;
  let isSpotifyMinimized = false;
  let isCVOpen = false;
  let webglFallbackActive = false;

  let activeCardIsland: IslandSpec | null = null;
  let activeCardProp: PropHotspot | null = null;
  let activeCardInstrument: InstrumentKind | null = null;
  let sessionAcousticProp: PropHotspot | null = null;
  let sessionElectricProp: PropHotspot | null = null;
  let lastEmittedModalOpen = false;

  let soundEnabled = false;
  let spotifyPlaying = false;
  let currentIslandIndex = 0;
  let nearbyProp: PropHotspot | null = null;

  let activeSongState: ActiveSongState | null = null;
  let lastSongStudioContext: { islandIndex: number; propId?: string } | null = null;

  const visitedPropIds = new Set<string>();
  const localVisitedPropIds = new Set<string>();
  const activeChecklistRows = new Map<
    string,
    { row: HTMLButtonElement; check: HTMLSpanElement }
  >();
  const activeJukeboxRows = new Map<
    string,
    { row: HTMLButtonElement; cta: HTMLSpanElement }
  >();
  let activeChecklistSummaryEl: HTMLSpanElement | null = null;
  let activeChecklistTotal = 0;

  let previousModalFocus: HTMLElement | null = null;
  let previousCardFocus: HTMLElement | null = null;
  let previousMapFocus: HTMLElement | null = null;
  const strumTimers: number[] = [];

  function getPropInstrument(island: IslandSpec, prop: PropHotspot): InstrumentKind {
    if (prop.instrument) return prop.instrument;
    if (island.id.includes('guitar')) return 'acoustic-guitar';
    return island.category === 'music' ? 'piano' : 'synth';
  }

  function getSongsForInstrument(kind: InstrumentKind): SongSpec[] {
    return songs.filter((s) => s.instrument === kind);
  }

  function resolveStudioTarget(
    instrument: InstrumentKind
  ): { island: IslandSpec; prop?: PropHotspot } | null {
    if (lastSongStudioContext !== null) {
      const ctxIsland = islands[lastSongStudioContext.islandIndex];
      if (ctxIsland) {
        const ctxProp = lastSongStudioContext.propId
          ? ctxIsland.props.find((p) => p.id === lastSongStudioContext?.propId)
          : undefined;
        if (
          ctxProp &&
          ctxProp.kind === 'instrument' &&
          getPropInstrument(ctxIsland, ctxProp) === instrument
        ) {
          return { island: ctxIsland, prop: ctxProp };
        }
      }
    }

    const curIsland = islands[currentIslandIndex];
    const searchOrder = curIsland
      ? [curIsland, ...islands.filter((isl) => isl.index !== curIsland.index)]
      : islands;

    for (const isl of searchOrder) {
      const instProps = isl.props.filter(
        (p) => p.kind === 'instrument' && getPropInstrument(isl, p) === instrument
      );
      if (instProps.length > 0) {
        const preferred =
          instProps.find((p) => !p.id.startsWith('piano-floor-key-')) ?? instProps[0];
        return { island: isl, prop: preferred };
      }
    }
    return null;
  }

  function startSongPerformance(
    song: SongSpec,
    island: IslandSpec,
    prop?: PropHotspot
  ): void {
    lastSongStudioContext = { islandIndex: island.index, propId: prop?.id };
    callbacks.onStartSong(song.id, island.index, prop?.id);
    closeIslandCard();
  }

  function stepActiveSong(delta: -1 | 1): void {
    if (!activeSongState) return;
    const instSongs = getSongsForInstrument(activeSongState.song.instrument);
    const pool = instSongs.length > 0 ? instSongs : [...songs];
    if (pool.length === 0) return;
    const curIdx = pool.findIndex((s) => s.id === activeSongState?.song.id);
    const nextIdx =
      curIdx === -1 ? 0 : (curIdx + delta + pool.length) % pool.length;
    const nextSong = pool[nextIdx];
    if (!nextSong) return;

    const target =
      resolveStudioTarget(nextSong.instrument) ??
      (islands[currentIslandIndex] ? { island: islands[currentIslandIndex] } : null);
    const targetIslandIdx = target?.island.index ?? currentIslandIndex;
    const targetPropId = target?.prop?.id;
    lastSongStudioContext = { islandIndex: targetIslandIdx, propId: targetPropId };
    callbacks.onStartSong(nextSong.id, targetIslandIdx, targetPropId);
  }

  function reopenActiveSongStudio(): boolean {
    if (!activeSongState) return false;
    const target = resolveStudioTarget(activeSongState.song.instrument);
    if (!target) return false;
    openIslandCard(target.island, target.prop);
    return true;
  }

  // 1. Top-Left Identity Card + Current Stage Milestone Card
  const brandPill = el(
    'div',
    { className: 'hud-pill hud-brand-pill' },
    profile.avatarUrl
      ? el('img', {
          className: 'hud-brand-avatar',
          src: profile.avatarUrl,
          alt: profile.name || 'Francesco Bondi',
          width: '48',
          height: '48',
          decoding: 'async',
        })
      : null,
    el(
      'div',
      { className: 'hud-brand-copy' },
      el('span', { className: 'hud-brand-name' }, (profile.name || 'FRANCESCO BONDI').toUpperCase()),
      el('span', { className: 'hud-brand-sub' }, 'ML Engineer · CV & Robotics · Musician'),
      el(
        'span',
        { className: 'hud-brand-status' },
        el('span', { className: 'hud-live-dot', 'aria-hidden': 'true' }),
        el('span', undefined, 'Zurich · Open Mar 2027')
      )
    )
  );

  const islandDot = el('span', { className: 'hud-island-dot', 'aria-hidden': 'true' });
  const islandCodeEl = el(
    'span',
    { className: 'hud-island-code' },
    formatIslandStep(0, islands.length)
  );
  const islandTitleEl = el(
    'span',
    { className: 'hud-island-title' },
    islands[0]?.shortTitle ?? 'Origin Island'
  );
  const ladderStatusEl = el(
    'span',
    { className: 'hud-ladder-status' },
    'Unlocking next ladder...'
  );
  const storyHintEl = el('span', { className: 'hud-story-hint' }, 'Overview [E]');
  const progressFillEl = el('div', { className: 'hud-progress-fill' });
  const progressTrackEl = el(
    'div',
    {
      className: 'hud-progress-track',
      role: 'progressbar',
      'aria-label': 'Next ladder unlock progress',
      'aria-valuemin': '0',
      'aria-valuemax': '100',
      'aria-valuenow': '0',
    },
    progressFillEl
  );

  const currentIslandBtn = el(
    'button',
    {
      type: 'button',
      className: 'hud-pill hud-island-pill',
      'aria-label': 'Inspect current stage overview (Shortcut E)',
      'aria-haspopup': 'dialog',
    },
    el('span', { className: 'hud-island-row' }, islandDot, islandCodeEl, islandTitleEl),
    el('span', { className: 'hud-ladder-row' }, progressTrackEl, ladderStatusEl, storyHintEl)
  );
  currentIslandBtn.addEventListener('click', () => {
    const island = islands[currentIslandIndex] ?? islands[0];
    if (!island) return;
    const isShowingOverview =
      activeCardIsland?.index === island.index &&
      (!activeCardProp || activeCardProp.kind === 'overview') &&
      !milestoneModalBackdrop.hidden;
    if (isShowingOverview) {
      closeIslandCard();
    } else {
      openIslandCard(island);
    }
  });

  const brandCluster = el('div', { className: 'hud-brand-cluster' }, brandPill, currentIslandBtn);

  // 2. Top-Right Action Cluster + World Map Popover
  const cvBtn = el(
    'button',
    {
      type: 'button',
      className: 'hud-btn hud-btn-primary',
      'aria-label': 'Open 2D CV and Projects dialog (Shortcut C)',
      'aria-haspopup': 'dialog',
    },
    el('span', undefined, '2D CV & Projects'),
    el('kbd', { className: 'hud-kbd', 'aria-hidden': 'true' }, 'C')
  );

  const mapBtn = el(
    'button',
    {
      type: 'button',
      className: 'hud-btn',
      'aria-label': 'Toggle World Map fast-travel menu (Shortcut M)',
      'aria-expanded': 'false',
      'aria-controls': 'world-map-popover',
    },
    el('span', undefined, `World Map (${islands.length})`),
    el('kbd', { className: 'hud-kbd', 'aria-hidden': 'true' }, 'M')
  );

  const soundTextEl = el('span', undefined, 'Sound: OFF');
  const eqBarsEl = el(
    'span',
    { className: 'eq-bars', 'aria-hidden': 'true' },
    el('span', { className: 'eq-bar' }),
    el('span', { className: 'eq-bar' }),
    el('span', { className: 'eq-bar' })
  );
  const soundBtn = el(
    'button',
    {
      type: 'button',
      className: 'hud-btn',
      'aria-label': 'Toggle world audio and synth sound effects (Shortcut S)',
      'aria-pressed': 'false',
    },
    eqBarsEl,
    soundTextEl,
    el('kbd', { className: 'hud-kbd', 'aria-hidden': 'true' }, 'S')
  );

  const spotifyDotEl = el('span', { className: 'hud-spotify-dot', 'aria-hidden': 'true' });
  const spotifyBtn = el(
    'button',
    {
      type: 'button',
      className: 'hud-btn hud-btn-spotify',
      'aria-label': 'Toggle MACCHINA BOND Spotify playlist dock (Shortcut P)',
      'aria-expanded': 'false',
      'aria-controls': 'spotify-dock',
    },
    spotifyDotEl,
    el('span', undefined, 'Spotify'),
    el('kbd', { className: 'hud-kbd', 'aria-hidden': 'true' }, 'P')
  );

  // World Map Popover
  const mapRowButtons: HTMLButtonElement[] = [];
  const mapRowTags: HTMLSpanElement[] = [];
  const mapLadderList = el('div', { className: 'map-ladder-list' });

  islands.forEach((island, idx) => {
    const stepStr = String(idx + 1).padStart(2, '0');
    const swatch = el('span', { className: 'map-island-swatch', 'aria-hidden': 'true' });
    swatch.style.backgroundColor = island.palette.accent;
    const tagEl = el('span', { className: 'map-island-tag' }, idx === 0 ? 'Here' : 'Fast-Travel');
    const rowBtn = el(
      'button',
      {
        type: 'button',
        className: idx === 0 ? 'map-island-btn is-current' : 'map-island-btn',
        'aria-label': `Teleport to island ${idx + 1}: ${island.shortTitle} (${island.period})`,
      },
      el(
        'span',
        { className: 'map-island-left' },
        el('span', { className: 'map-step-num' }, stepStr),
        swatch,
        el(
          'span',
          { className: 'map-island-meta' },
          el('span', { className: 'map-island-name' }, island.shortTitle),
          el('span', { className: 'map-island-period' }, `${island.period} · ${island.location}`)
        )
      ),
      tagEl
    );
    rowBtn.addEventListener('click', () => {
      currentIslandIndex = island.index;
      callbacks.onTeleport(island.index);
      setMapOpen(false);
      const canvasEl = document.getElementById('world-canvas');
      if (canvasEl instanceof HTMLElement) {
        canvasEl.focus({ preventScroll: true });
      }
    });
    mapRowButtons.push(rowBtn);
    mapRowTags.push(tagEl);
    mapLadderList.append(rowBtn);
  });

  const mapCloseBtn = el(
    'button',
    {
      type: 'button',
      className: 'icon-close-btn',
      'aria-label': 'Close World Map (Shortcut M or Escape)',
    },
    '×'
  );

  const worldMapPopover = el(
    'div',
    {
      id: 'world-map-popover',
      className: 'world-map-popover',
      role: 'region',
      'aria-label': 'World Map Fast-Travel',
      hidden: true,
    },
    el(
      'div',
      { className: 'popover-header' },
      el(
        'div',
        { className: 'popover-title-wrap' },
        el('span', { className: 'popover-title' }, `${islands.length}-Island Life & Career Ladder`),
        el('span', { className: 'popover-sub' }, '↑↓ Navigate · Enter Teleport · Esc Close')
      ),
      mapCloseBtn
    ),
    mapLadderList
  );

  function setMapOpen(next: boolean, restoreFocus = false): void {
    if (next === isMapOpen) return;
    if (next) {
      if (activeCardIsland !== null) {
        hideIslandCardDom();
      }
      if (isCVOpen) {
        isCVOpen = false;
        cvModalBackdrop.hidden = true;
        cvBtn.classList.remove('is-active');
      }
      previousMapFocus =
        document.activeElement instanceof HTMLElement ? document.activeElement : null;
    }
    isMapOpen = next;
    worldMapPopover.hidden = !next;
    mapBtn.classList.toggle('is-active', next);
    mapBtn.setAttribute('aria-expanded', String(next));
    syncModalOpenState();

    if (next) {
      const targetRow = mapRowButtons[currentIslandIndex] ?? mapRowButtons[0];
      if (targetRow) {
        targetRow.focus({ preventScroll: true });
        targetRow.scrollIntoView({ block: 'nearest' });
      }
    } else if (restoreFocus) {
      if (previousMapFocus && document.contains(previousMapFocus)) {
        previousMapFocus.focus({ preventScroll: true });
      } else {
        mapBtn.focus({ preventScroll: true });
      }
    }
  }

  mapBtn.addEventListener('click', () => setMapOpen(!isMapOpen, isMapOpen));
  mapCloseBtn.addEventListener('click', () => setMapOpen(false, true));

  soundBtn.addEventListener('click', () => {
    callbacks.onToggleSound();
  });

  const actionsWrap = el(
    'div',
    { className: 'hud-actions-wrap' },
    el('div', { className: 'hud-actions' }, cvBtn, mapBtn, soundBtn, spotifyBtn),
    worldMapPopover
  );

  const topBar = el('header', { className: 'hud-topbar' }, brandCluster, actionsWrap);

  const reopenCVFallbackBtn = el(
    'button',
    { type: 'button', className: 'hud-btn hud-btn-primary' },
    'Open 2D CV'
  );
  const webglHudNotice = el(
    'div',
    { className: 'webgl-hud-notice', hidden: true, role: 'status' },
    el(
      'span',
      undefined,
      'WebGL 3D view unavailable on this device — full 2D CV & mini-synths remain active.'
    ),
    reopenCVFallbackBtn
  );

  // 3. Spotify Playlist Dock (Bottom-Left)
  const spotifyMountEl = el('div', {
    id: 'spotify-embed-mount',
    className: 'spotify-embed-mount',
  });
  const spotifyEmbedShell = el('div', { className: 'spotify-embed-shell' }, spotifyMountEl);

  const spotifyMinBtn = el(
    'button',
    {
      type: 'button',
      className: 'icon-close-btn',
      'aria-label': 'Collapse or expand Spotify player height',
      title: 'Collapse / Expand',
    },
    '–'
  );

  const spotifyCloseBtn = el(
    'button',
    {
      type: 'button',
      className: 'icon-close-btn',
      'aria-label': 'Hide Spotify dock',
      title: 'Hide dock',
    },
    '×'
  );

  const spotifyPlaylistTitle = profile.spotifyPlaylistTitle || 'MACCHINA BOND';
  const spotifyDock = el(
    'aside',
    {
      id: 'spotify-dock',
      className: 'spotify-dock is-closed',
      'aria-label': `Spotify playlist ${spotifyPlaylistTitle}`,
    },
    el(
      'div',
      { className: 'spotify-dock-header' },
      el(
        'div',
        { className: 'spotify-dock-meta' },
        el(
          'span',
          { className: 'spotify-dock-title' },
          `Spotify · ${spotifyPlaylistTitle} (auto-ducks world BGM)`
        ),
        el(
          'a',
          {
            className: 'spotify-open-link',
            href: profile.spotifyPlaylistUrl || 'https://open.spotify.com',
            target: '_blank',
            rel: 'noopener noreferrer',
          },
          'Open in Spotify ↗'
        )
      ),
      el('div', { className: 'spotify-dock-controls' }, spotifyMinBtn, spotifyCloseBtn)
    ),
    spotifyEmbedShell
  );
  spotifyDock.inert = true;

  function setSpotifyOpen(next: boolean): void {
    isSpotifyOpen = next;
    if (next) isSpotifyMinimized = false;
    spotifyDock.classList.toggle('is-closed', !next);
    spotifyDock.classList.toggle('is-minimized', isSpotifyMinimized);
    spotifyDock.inert = !next;
    spotifyMinBtn.textContent = isSpotifyMinimized ? '+' : '–';
    spotifyBtn.classList.toggle('is-active', next);
    spotifyBtn.setAttribute('aria-expanded', String(next));
  }

  spotifyBtn.addEventListener('click', () => setSpotifyOpen(!isSpotifyOpen));
  spotifyMinBtn.addEventListener('click', () => {
    isSpotifyMinimized = !isSpotifyMinimized;
    spotifyDock.classList.toggle('is-minimized', isSpotifyMinimized);
    spotifyMinBtn.textContent = isSpotifyMinimized ? '+' : '–';
  });
  spotifyCloseBtn.addEventListener('click', () => {
    setSpotifyOpen(false);
    spotifyBtn.focus();
  });

  const desktopHintPill = el(
    'div',
    { className: 'hud-pill desktop-hint-pill' },
    'WASD / Arrows: Walk & Climb · [E] or Click Props: Inspect · Scroll: Zoom'
  );

  // 4. Mobile Virtual Joystick + Action Button
  const joystickPuck = el('div', { className: 'joystick-puck', 'aria-hidden': 'true' });
  const joystickZone = el(
    'div',
    {
      className: 'joystick-zone',
      role: 'application',
      'aria-label': 'Virtual thumb joystick to walk and climb',
    },
    joystickPuck
  );

  let activeJoystickPointerId: number | null = null;

  function updateJoystickFromPointer(clientX: number, clientY: number): void {
    const rect = joystickZone.getBoundingClientRect();
    const cx = rect.left + rect.width / 2;
    const cy = rect.top + rect.height / 2;
    const maxRadius = Math.max((rect.width - 42) / 2, 24);

    const dx = clientX - cx;
    const dy = clientY - cy;
    const dist = Math.hypot(dx, dy);
    const clampedDist = Math.min(dist, maxRadius);
    const angle = Math.atan2(dy, dx);

    const px = dist > 0 ? Math.cos(angle) * clampedDist : 0;
    const py = dist > 0 ? Math.sin(angle) * clampedDist : 0;
    joystickPuck.style.transform = `translate3d(${px.toFixed(1)}px, ${py.toFixed(1)}px, 0)`;

    const normMag = clampedDist / maxRadius;
    if (normMag < 0.08) {
      callbacks.onJoystickMove(0, 0);
      return;
    }
    const nx = Math.max(-1, Math.min(1, Math.cos(angle) * normMag));
    const ny = Math.max(-1, Math.min(1, -Math.sin(angle) * normMag));
    callbacks.onJoystickMove(Number(nx.toFixed(3)), Number(ny.toFixed(3)));
  }

  function resetJoystick(): void {
    activeJoystickPointerId = null;
    joystickPuck.style.transform = 'translate3d(0, 0, 0)';
    callbacks.onJoystickMove(0, 0);
  }

  joystickZone.addEventListener('pointerdown', (e: PointerEvent) => {
    if (activeJoystickPointerId !== null) return;
    e.preventDefault();
    activeJoystickPointerId = e.pointerId;
    try {
      joystickZone.setPointerCapture(e.pointerId);
    } catch {
      // Synthetic events without pointer capture still track smoothly
    }
    updateJoystickFromPointer(e.clientX, e.clientY);
  });

  joystickZone.addEventListener('pointermove', (e: PointerEvent) => {
    if (e.pointerId !== activeJoystickPointerId) return;
    e.preventDefault();
    updateJoystickFromPointer(e.clientX, e.clientY);
  });

  const endJoystickPointer = (e: PointerEvent): void => {
    if (e.pointerId !== activeJoystickPointerId) return;
    resetJoystick();
  };
  joystickZone.addEventListener('pointerup', endJoystickPointer);
  joystickZone.addEventListener('pointercancel', endJoystickPointer);
  joystickZone.addEventListener('lostpointercapture', endJoystickPointer);

  const mobileInteractMainEl = el('span', { className: 'mobile-interact-main' }, 'INSPECT');
  const mobileInteractSubEl = el('span', { className: 'mobile-interact-sub' }, '');
  const mobileInteractBtn = el(
    'button',
    {
      type: 'button',
      className: 'mobile-interact-btn',
      'aria-label': 'Inspect nearby object',
      hidden: true,
    },
    mobileInteractMainEl,
    mobileInteractSubEl
  );
  mobileInteractBtn.addEventListener('click', () => {
    callbacks.onTriggerNearbyProp();
  });

  const mobileControls = el('div', { className: 'mobile-controls' }, joystickZone, mobileInteractBtn);

  // Compact Floating "Now Performing" Concert Bar
  const concertEqEl = el(
    'span',
    { className: 'eq-bars is-on concert-eq', 'aria-hidden': 'true' },
    el('span', { className: 'eq-bar' }),
    el('span', { className: 'eq-bar' }),
    el('span', { className: 'eq-bar' }),
    el('span', { className: 'eq-bar' })
  );
  const concertTitleEl = el('span', { className: 'concert-bar-title' }, '');
  const concertSubEl = el('span', { className: 'concert-bar-subtitle' }, '');
  const concertProgressFillEl = el('div', { className: 'concert-progress-fill' });
  const concertProgressTrackEl = el(
    'div',
    {
      className: 'concert-progress-track',
      role: 'progressbar',
      'aria-label': 'Song playback progress',
      'aria-valuemin': '0',
      'aria-valuemax': '100',
      'aria-valuenow': '0',
    },
    concertProgressFillEl
  );

  const prevSongBtn = el(
    'button',
    {
      type: 'button',
      className: 'concert-ctrl-btn',
      'aria-label': 'Previous song on this instrument (Shortcut [)',
      title: 'Previous song [',
    },
    '◀ ['
  );
  prevSongBtn.addEventListener('click', () => stepActiveSong(-1));

  const nextSongBtn = el(
    'button',
    {
      type: 'button',
      className: 'concert-ctrl-btn',
      'aria-label': 'Next song on this instrument (Shortcut ])',
      title: 'Next song ]',
    },
    '] ▶'
  );
  nextSongBtn.addEventListener('click', () => stepActiveSong(1));

  const studioSongBtn = el(
    'button',
    {
      type: 'button',
      className: 'concert-ctrl-btn is-studio',
      'aria-label': 'Re-open instrument studio modal (Shortcut E)',
    },
    el('span', undefined, 'Studio'),
    el('kbd', { className: 'hud-kbd', 'aria-hidden': 'true' }, '[E]')
  );
  studioSongBtn.addEventListener('click', () => {
    reopenActiveSongStudio();
  });

  const stopSongBtn = el(
    'button',
    {
      type: 'button',
      className: 'concert-ctrl-btn is-stop',
      'aria-label': 'Stop song performance (Shortcut X or Space)',
    },
    el('span', undefined, '■ Stop'),
    el('kbd', { className: 'hud-kbd', 'aria-hidden': 'true' }, '[X]')
  );
  stopSongBtn.addEventListener('click', () => {
    callbacks.onStopSong();
  });

  const nowPerformingBar = el(
    'section',
    {
      className: 'now-performing-bar',
      role: 'region',
      'aria-label': 'Now Performing Concert Bar',
      hidden: true,
    },
    el(
      'div',
      { className: 'concert-bar-main' },
      el(
        'div',
        { className: 'concert-bar-info' },
        concertEqEl,
        el(
          'div',
          { className: 'concert-bar-copy' },
          el(
            'div',
            { className: 'concert-bar-headline' },
            el('span', { className: 'concert-bar-prefix' }, 'Now Performing:'),
            concertTitleEl
          ),
          concertSubEl
        )
      ),
      el(
        'div',
        { className: 'concert-bar-controls' },
        prevSongBtn,
        nextSongBtn,
        studioSongBtn,
        stopSongBtn
      )
    ),
    concertProgressTrackEl
  );

  const nearbyPromptLabelEl = el('span', undefined, 'Inspect');
  const nearbyPromptBtn = el(
    'button',
    {
      type: 'button',
      className: 'nearby-prompt-btn',
      'aria-label': 'Inspect nearby prop (Shortcut E)',
      hidden: true,
    },
    el('kbd', { className: 'hud-kbd nearby-kbd', 'aria-hidden': 'true' }, '[E]'),
    nearbyPromptLabelEl
  );
  nearbyPromptBtn.addEventListener('click', () => {
    callbacks.onTriggerNearbyProp();
  });

  const bottomCenter = el(
    'div',
    { className: 'hud-bottom-center' },
    nowPerformingBar,
    nearbyPromptBtn
  );
  const bottomLeft = el('div', { className: 'hud-bottom-left' }, spotifyDock, desktopHintPill);
  const bottomBar = el('div', { className: 'hud-bottom' }, bottomLeft, bottomCenter, mobileControls);

  function syncNearbyPromptVisibility(): void {
    const anyModalOpen = isCVOpen || activeCardIsland !== null;
    if (!nearbyProp || anyModalOpen || activeSongState !== null) {
      nearbyPromptBtn.hidden = true;
      mobileInteractBtn.hidden = true;
      return;
    }
    const verb = nearbyProp.kind === 'instrument' ? 'Play' : 'Inspect';
    nearbyPromptLabelEl.textContent = `${verb}: ${nearbyProp.label}`;
    nearbyPromptBtn.hidden = false;
    mobileInteractMainEl.textContent = verb.toUpperCase();
    mobileInteractSubEl.textContent = nearbyProp.label;
    mobileInteractBtn.hidden = false;
  }

  function syncActiveJukeboxMarks(): void {
    if (activeJukeboxRows.size === 0) return;
    const playingId = activeSongState?.song.id ?? null;
    for (const [songId, entry] of activeJukeboxRows.entries()) {
      const isPlaying = playingId === songId;
      entry.row.classList.toggle('is-playing', isPlaying);
      entry.cta.textContent = isPlaying ? '■ Playing' : '▶ Perform';
      entry.cta.classList.toggle('is-playing', isPlaying);
    }
  }

  let prevActiveSongId = '';
  let prevActiveSongPct = -1;

  function updateActiveSong(nextSong: ActiveSongState | null): void {
    const wasActive = activeSongState !== null;
    activeSongState = nextSong;

    if (!nextSong) {
      if (wasActive) {
        nowPerformingBar.hidden = true;
        prevActiveSongId = '';
        prevActiveSongPct = -1;
        syncActiveJukeboxMarks();
        syncNearbyPromptVisibility();
      }
      return;
    }

    if (!wasActive) {
      nowPerformingBar.hidden = false;
      syncNearbyPromptVisibility();
    }

    if (nextSong.song.id !== prevActiveSongId) {
      prevActiveSongId = nextSong.song.id;
      concertTitleEl.textContent = nextSong.song.title;
      concertSubEl.textContent = nextSong.song.subtitle;
      syncActiveJukeboxMarks();
    }

    const pct = Math.max(0, Math.min(100, Math.round(nextSong.progress * 1000) / 10));
    if (pct !== prevActiveSongPct) {
      prevActiveSongPct = pct;
      concertProgressFillEl.style.width = `${pct}%`;
      concertProgressTrackEl.setAttribute('aria-valuenow', String(Math.round(pct)));
    }
  }

  function syncModalOpenState(): void {
    syncNearbyPromptVisibility();
    const anyOpen = isCVOpen || activeCardIsland !== null;
    if (anyOpen !== lastEmittedModalOpen) {
      lastEmittedModalOpen = anyOpen;
      callbacks.onModalOpenChange?.(anyOpen);
    }
  }

  // 5. Three Distinct, Ultra-Skimmable Centered 3D Modals
  const cardStagePillEl = el('span', { className: 'island-stage-pill' }, '');
  const cardMetaEl = el('span', { className: 'island-meta-text', hidden: true }, '');
  const cardTitleEl = el('h2', { id: 'milestone-modal-title', className: 'island-card-title' }, '');
  const cardCloseBtn = el(
    'button',
    {
      type: 'button',
      className: 'modal-close-e-btn',
      'aria-label': 'Close dialog (Shortcut E or Escape)',
    },
    el('span', undefined, 'Close'),
    el('kbd', { className: 'hud-kbd', 'aria-hidden': 'true' }, '[E]')
  );

  const milestonePane = el('div', { className: 'milestone-pane' });

  // Mode A — Instrument-Only Studio Deck (Guitar Switcher + Song Jukebox + Local Audio + Manual Keys)
  const guitarAcousticSwitchBtn = el(
    'button',
    {
      type: 'button',
      className: 'guitar-switch-pill is-acoustic',
      'aria-pressed': 'false',
    },
    'Acoustic Guitar'
  );
  const guitarElectricSwitchBtn = el(
    'button',
    {
      type: 'button',
      className: 'guitar-switch-pill is-electric',
      'aria-pressed': 'false',
    },
    'Electric Guitar ⚡'
  );
  const guitarSwitcherBar = el(
    'div',
    {
      className: 'guitar-switcher-bar',
      role: 'group',
      'aria-label': 'Switch between Acoustic Guitar and Electric Guitar',
      hidden: true,
    },
    guitarAcousticSwitchBtn,
    guitarElectricSwitchBtn
  );

  function switchGuitarInstrument(targetKind: 'acoustic-guitar' | 'electric-guitar'): void {
    const island = activeCardIsland;
    const focusBtn =
      targetKind === 'acoustic-guitar' ? guitarAcousticSwitchBtn : guitarElectricSwitchBtn;
    if (!island || activeCardInstrument === targetKind) {
      focusBtn.focus({ preventScroll: true });
      return;
    }
    const remembered =
      targetKind === 'acoustic-guitar' ? sessionAcousticProp : sessionElectricProp;
    const targetProp =
      remembered ??
      island.props.find(
        (p) => p.kind === 'instrument' && getPropInstrument(island, p) === targetKind
      );
    if (!targetProp) return;
    openIslandCard(island, targetProp);
    focusBtn.focus({ preventScroll: true });
  }

  guitarAcousticSwitchBtn.addEventListener('click', () => {
    switchGuitarInstrument('acoustic-guitar');
  });
  guitarElectricSwitchBtn.addEventListener('click', () => {
    switchGuitarInstrument('electric-guitar');
  });

  const instSubtitleEl = el('p', { className: 'instrument-subtitle' }, '');
  const instVoiceLabelEl = el('span', { className: 'instrument-voice-label' }, '');
  const instMuteWarnBtn = el(
    'button',
    {
      type: 'button',
      className: 'instrument-mute-warn',
      hidden: true,
    },
    'Audio is OFF — click or press [S] to enable sound'
  );
  instMuteWarnBtn.addEventListener('click', () => {
    if (!soundEnabled) callbacks.onToggleSound();
  });

  const jukeboxHintEl = el('span', { className: 'instrument-hint' }, 'Keys 1–4 or click');
  const instJukeboxHeader = el(
    'div',
    { className: 'song-jukebox-header' },
    el(
      'span',
      { className: 'song-jukebox-title' },
      'Perform a Song — Watch Voxel Francesco Play'
    ),
    jukeboxHintEl
  );
  const instJukeboxList = el('div', { className: 'song-jukebox-list' });

  const localAudioInput = el('input', {
    type: 'file',
    accept: 'audio/*',
    className: 'local-audio-input',
    hidden: true,
    tabindex: '-1',
    'aria-hidden': 'true',
  });
  const localAudioBtn = el(
    'button',
    {
      type: 'button',
      className: 'local-audio-btn',
      'aria-label': 'Play local audio file on stage',
    },
    '📂 Play Local Audio File'
  );
  localAudioBtn.addEventListener('click', () => {
    localAudioInput.click();
  });
  localAudioInput.addEventListener('change', () => {
    const file = localAudioInput.files?.[0];
    localAudioInput.value = '';
    if (!file || !activeCardInstrument || !activeCardIsland) return;
    const islandIndex = activeCardIsland.index;
    const propId = activeCardProp?.id;
    lastSongStudioContext = { islandIndex, propId };
    callbacks.onStartLocalAudio?.(file, activeCardInstrument, islandIndex, propId);
    closeIslandCard();
  });

  const localAudioRow = el(
    'div',
    { className: 'local-audio-row' },
    el('span', { className: 'local-audio-copy' }, 'Have your own MP3 / recording?'),
    localAudioBtn,
    localAudioInput
  );

  const instJukeboxSection = el(
    'div',
    { className: 'song-jukebox-section', hidden: true },
    instJukeboxHeader,
    instJukeboxList,
    localAudioRow
  );

  const instKeysGrid = el('div', { className: 'instrument-keys' });
  const instKeyButtons: HTMLButtonElement[] = [];
  const instKeyNoteSpans: HTMLSpanElement[] = [];

  function clearStrumTimers(): void {
    while (strumTimers.length > 0) {
      const id = strumTimers.pop();
      if (id !== undefined) window.clearTimeout(id);
    }
  }

  function triggerInstrumentNote(noteIdx: number): void {
    if (!activeCardInstrument) return;
    const bounded = Math.max(0, Math.min(KEY_CAP_HINTS.length - 1, noteIdx));
    callbacks.onPlayInstrument(activeCardInstrument, bounded);
    const keyBtn = instKeyButtons[bounded];
    if (keyBtn) {
      keyBtn.classList.add('is-playing');
      window.setTimeout(() => keyBtn.classList.remove('is-playing'), 170);
    }
    window.setTimeout(() => {
      instMuteWarnBtn.hidden = soundEnabled || activeCardInstrument === null;
    }, 80);
  }

  KEY_CAP_HINTS.forEach((cap, idx) => {
    const noteSpan = el('span', { className: 'inst-key-note' }, INSTRUMENT_NOTE_NAMES.piano[idx]);
    const btn = el(
      'button',
      {
        type: 'button',
        className: 'inst-key-btn',
        'aria-label': `Play note ${idx + 1} (Key ${cap})`,
      },
      noteSpan,
      el('span', { className: 'inst-key-cap' }, cap)
    );
    btn.addEventListener('pointerdown', (e: PointerEvent) => {
      e.preventDefault();
      triggerInstrumentNote(idx);
    });
    btn.addEventListener('click', (e: MouseEvent) => {
      if (e.detail === 0) triggerInstrumentNote(idx);
    });
    instKeyNoteSpans.push(noteSpan);
    instKeyButtons.push(btn);
    instKeysGrid.append(btn);
  });

  const guitarStrumBtn = el(
    'button',
    {
      type: 'button',
      className: 'strum-btn',
      hidden: true,
    },
    'Play Chord Progression ♬'
  );
  guitarStrumBtn.addEventListener('click', () => {
    clearStrumTimers();
    for (let i = 0; i < KEY_CAP_HINTS.length; i += 1) {
      const timerId = window.setTimeout(() => triggerInstrumentNote(i), i * 420);
      strumTimers.push(timerId);
    }
  });

  const instSpotifyFooterLink = el(
    'a',
    {
      className: 'instrument-spotify-link',
      href: '#',
      target: '_blank',
      rel: 'noopener noreferrer',
      hidden: true,
    },
    'Open MACCHINA BOND in Spotify ↗'
  );

  const instFooterHintEl = el(
    'span',
    { className: 'modal-kbd-hint' },
    '1–4 Perform · Z–B Notes · ↑↓ Navigate · E Close'
  );

  const instrumentStudioView = el(
    'div',
    { className: 'instrument-studio-view', hidden: true },
    guitarSwitcherBar,
    instSubtitleEl,
    instMuteWarnBtn,
    instJukeboxSection,
    el(
      'div',
      { className: 'instrument-deck' },
      el(
        'div',
        { className: 'instrument-deck-top' },
        instVoiceLabelEl,
        el('span', { className: 'instrument-hint' }, 'Keys Z · X · C · V · B or click / tap')
      ),
      instKeysGrid,
      guitarStrumBtn
    ),
    el('div', { className: 'modal-quiet-footer' }, instSpotifyFooterLink, instFooterHintEl)
  );

  const cardBody = el('div', { className: 'island-card-body' }, milestonePane, instrumentStudioView);

  const islandCard = el(
    'section',
    {
      className: 'island-card milestone-modal',
      role: 'dialog',
      'aria-modal': 'true',
      'aria-labelledby': 'milestone-modal-title',
    },
    el(
      'div',
      { className: 'island-card-header' },
      el(
        'div',
        { className: 'island-card-header-main' },
        el('div', { className: 'island-card-eyebrow' }, cardStagePillEl, cardMetaEl),
        cardTitleEl
      ),
      cardCloseBtn
    ),
    cardBody
  );

  const milestoneModalBackdrop = el(
    'div',
    {
      className: 'milestone-modal-backdrop',
      hidden: true,
    },
    islandCard
  );

  function syncActiveChecklistMarks(): void {
    if (activeChecklistRows.size === 0) return;
    let visitedCount = 0;
    for (const [propId, entry] of activeChecklistRows.entries()) {
      const visited = visitedPropIds.has(propId);
      if (visited) visitedCount += 1;
      entry.check.textContent = visited ? '✓' : '○';
      entry.check.classList.toggle('is-visited', visited);
      entry.row.classList.toggle('is-visited', visited);
    }
    if (activeChecklistSummaryEl) {
      activeChecklistSummaryEl.textContent = `${visitedCount}/${activeChecklistTotal} explored`;
    }
  }

  function hideIslandCardDom(): void {
    clearStrumTimers();
    activeCardIsland = null;
    activeCardProp = null;
    activeCardInstrument = null;
    sessionAcousticProp = null;
    sessionElectricProp = null;
    activeChecklistRows.clear();
    activeJukeboxRows.clear();
    activeChecklistSummaryEl = null;
    milestoneModalBackdrop.hidden = true;
    currentIslandBtn.classList.remove('is-active');
  }

  function closeIslandCard(): void {
    if (activeCardIsland === null && milestoneModalBackdrop.hidden) return;
    hideIslandCardDom();
    syncModalOpenState();

    const canvasEl = document.getElementById('world-canvas');
    if (canvasEl instanceof HTMLElement) {
      canvasEl.focus({ preventScroll: true });
    } else if (previousCardFocus && document.contains(previousCardFocus)) {
      previousCardFocus.focus();
    }
  }

  function isIslandCardOpen(): boolean {
    return activeCardIsland !== null && !milestoneModalBackdrop.hidden;
  }

  cardCloseBtn.addEventListener('click', closeIslandCard);
  milestoneModalBackdrop.addEventListener('click', (e: MouseEvent) => {
    if (e.target === milestoneModalBackdrop) {
      closeIslandCard();
    }
  });

  function openIslandCard(island: IslandSpec, prop?: PropHotspot): void {
    clearStrumTimers();
    if (isMapOpen) {
      setMapOpen(false);
    }
    if (isCVOpen) {
      isCVOpen = false;
      cvModalBackdrop.hidden = true;
      cvBtn.classList.remove('is-active');
    }

    if (activeCardIsland === null) {
      previousCardFocus =
        document.activeElement instanceof HTMLElement ? document.activeElement : null;
    } else if (activeCardIsland.index !== island.index) {
      sessionAcousticProp = null;
      sessionElectricProp = null;
    }

    if (prop && prop.kind !== 'overview') {
      localVisitedPropIds.add(prop.id);
      visitedPropIds.add(prop.id);
    }

    activeCardIsland = island;
    activeCardProp = prop ?? null;
    activeChecklistRows.clear();
    activeJukeboxRows.clear();
    activeChecklistSummaryEl = null;

    milestoneModalBackdrop.style.setProperty('--island-accent', island.palette.accent);
    islandCard.style.setProperty('--island-accent', island.palette.accent);

    const stageNum = String(island.index + 1).padStart(2, '0');
    milestonePane.replaceChildren();
    let initialFocusTarget: HTMLElement | null = null;

    // Mode A — Instrument-Only Studio
    if (prop?.kind === 'instrument') {
      const instKind = getPropInstrument(island, prop);
      activeCardInstrument = instKind;
      lastSongStudioContext = { islandIndex: island.index, propId: prop.id };

      if (instKind === 'acoustic-guitar') {
        sessionAcousticProp = prop;
      } else if (instKind === 'electric-guitar') {
        sessionElectricProp = prop;
      }

      const isGuitar = instKind === 'acoustic-guitar' || instKind === 'electric-guitar';
      const hasAcousticOnIsland = island.props.some(
        (p) => p.kind === 'instrument' && getPropInstrument(island, p) === 'acoustic-guitar'
      );
      const hasElectricOnIsland = island.props.some(
        (p) => p.kind === 'instrument' && getPropInstrument(island, p) === 'electric-guitar'
      );
      const showGuitarSwitcher = isGuitar && hasAcousticOnIsland && hasElectricOnIsland;
      guitarSwitcherBar.hidden = !showGuitarSwitcher;
      if (showGuitarSwitcher) {
        const isAcoustic = instKind === 'acoustic-guitar';
        guitarAcousticSwitchBtn.classList.toggle('is-active', isAcoustic);
        guitarAcousticSwitchBtn.setAttribute('aria-pressed', String(isAcoustic));
        guitarElectricSwitchBtn.classList.toggle('is-active', !isAcoustic);
        guitarElectricSwitchBtn.setAttribute('aria-pressed', String(!isAcoustic));
      }

      cardStagePillEl.textContent = `Instrument · Stage ${stageNum}`;
      cardMetaEl.hidden = true;
      cardTitleEl.textContent = prop.label;

      instSubtitleEl.replaceChildren(renderSkimText(prop.summary ?? island.sequencePrompt));
      instVoiceLabelEl.textContent = INSTRUMENT_TITLES[instKind];
      instMuteWarnBtn.hidden = soundEnabled;
      instKeysGrid.className = `instrument-keys is-${instKind}`;
      guitarStrumBtn.hidden = !isGuitar;
      guitarStrumBtn.className =
        instKind === 'electric-guitar' ? 'strum-btn is-electric-guitar' : 'strum-btn';

      const noteLabels = INSTRUMENT_NOTE_NAMES[instKind];
      instKeyNoteSpans.forEach((span, idx) => {
        span.textContent = noteLabels[idx] ?? String(idx + 1);
      });

      const instSongs = getSongsForInstrument(instKind);
      instJukeboxList.replaceChildren();
      instJukeboxSection.hidden = false;
      if (instSongs.length > 0) {
        instJukeboxHeader.hidden = false;
        instJukeboxList.hidden = false;
        const maxNum = Math.min(instSongs.length, 9);
        jukeboxHintEl.textContent =
          maxNum > 1 ? `Keys 1–${maxNum} or click` : 'Key 1 or click';
        instFooterHintEl.textContent = `1–${maxNum} Perform · Z–B Notes · ↑↓ Navigate · E Close`;

        instSongs.forEach((song, idx) => {
          const isPlaying = activeSongState?.song.id === song.id;
          const keyBadgeText = idx < 9 ? `[${idx + 1}]` : '♪';
          const ctaSpan = el(
            'span',
            { className: isPlaying ? 'song-row-cta is-playing' : 'song-row-cta' },
            isPlaying ? '■ Playing' : '▶ Perform'
          );
          const songBtn = el(
            'button',
            {
              type: 'button',
              className: isPlaying ? 'song-jukebox-btn is-playing' : 'song-jukebox-btn',
              'aria-label': `Perform ${song.title} (${song.subtitle}, ${song.durationLabel})`,
            },
            el(
              'span',
              { className: 'song-row-left' },
              el('kbd', { className: 'hud-kbd jukebox-kbd', 'aria-hidden': 'true' }, keyBadgeText),
              el(
                'span',
                { className: 'song-row-copy' },
                el('span', { className: 'song-row-title' }, song.title),
                el('span', { className: 'song-row-subtitle' }, song.subtitle)
              )
            ),
            el(
              'span',
              { className: 'song-row-right' },
              el('span', { className: 'song-row-duration' }, song.durationLabel),
              ctaSpan
            )
          );
          songBtn.addEventListener('click', () => {
            startSongPerformance(song, island, prop);
          });
          activeJukeboxRows.set(song.id, { row: songBtn, cta: ctaSpan });
          instJukeboxList.append(songBtn);
          if (idx === 0) {
            initialFocusTarget = songBtn;
          }
        });
      } else {
        instJukeboxHeader.hidden = true;
        instJukeboxList.hidden = true;
        instFooterHintEl.textContent = 'Z–B Play Notes · ↑↓ Navigate · E Close';
        initialFocusTarget = instKeyButtons[0] ?? null;
      }

      const spotifyLink =
        [...(prop.links ?? []), ...(island.links ?? [])].find((l) =>
          l.url.includes('spotify.com')
        ) ??
        (prop.externalUrl?.includes('spotify.com')
          ? { label: 'MACCHINA BOND', url: prop.externalUrl }
          : null);

      if (spotifyLink) {
        instSpotifyFooterLink.href = spotifyLink.url;
        instSpotifyFooterLink.textContent = formatSpotifyStudioFooterLabel(
          spotifyLink.label,
          spotifyLink.url
        );
        instSpotifyFooterLink.hidden = false;
      } else {
        instSpotifyFooterLink.hidden = true;
      }

      milestonePane.hidden = true;
      instrumentStudioView.hidden = false;
    } else if (prop && prop.kind !== 'overview') {
      // Mode B — Custom Per-Object Micro-Card
      activeCardInstrument = null;
      instrumentStudioView.hidden = true;
      milestonePane.hidden = false;

      cardStagePillEl.textContent = `Stage ${stageNum} · ${island.shortTitle}`;
      cardMetaEl.hidden = true;
      cardTitleEl.textContent = prop.label;

      milestonePane.append(
        el(
          'p',
          { className: 'modal-lead-summary island-summary' },
          renderSkimText(prop.summary ?? island.summary)
        )
      );

      if (prop.stats && prop.stats.length > 0) {
        const statsRow = el('div', { className: 'prop-stats-row' });
        for (const stat of prop.stats.slice(0, 3)) {
          statsRow.append(
            el(
              'div',
              { className: 'prop-stat-tile' },
              el('span', { className: 'prop-stat-value prop-stat-val' }, stat.value),
              el('span', { className: 'prop-stat-label' }, stat.label)
            )
          );
        }
        milestonePane.append(statsRow);
      }

      const bullets = (prop.bullets ?? island.highlights).slice(0, 2);
      if (bullets.length > 0) {
        const list = el('ul', { className: 'modal-clean-bullets micro-bullets' });
        for (const bullet of bullets) {
          list.append(el('li', undefined, renderSkimText(bullet)));
        }
        milestonePane.append(list);
      }

      if (prop.tags && prop.tags.length > 0) {
        const tagsWrap = el('div', { className: 'tag-list' });
        for (const tag of prop.tags) {
          tagsWrap.append(el('span', { className: 'tech-tag' }, tag));
        }
        milestonePane.append(tagsWrap);
      }

      const secondaryLinks = (prop.links ?? []).filter((l) => l.url !== prop.externalUrl);
      if (prop.externalUrl || secondaryLinks.length > 0) {
        const actionsWrapEl = el('div', { className: 'card-links' });
        if (prop.externalUrl) {
          const primaryLinkEl = el(
            'a',
            linkAttrs('modal-primary-link-btn', prop.externalUrl),
            formatPrimaryPropActionLabel(prop)
          );
          initialFocusTarget = primaryLinkEl;
          actionsWrapEl.append(primaryLinkEl);
        }
        for (const link of secondaryLinks) {
          const secLinkEl = el(
            'a',
            linkAttrs('ext-link-btn', link.url),
            formatSecondaryLinkLabel(link.url, link.label, secondaryLinks)
          );
          if (!initialFocusTarget) initialFocusTarget = secLinkEl;
          actionsWrapEl.append(secLinkEl);
        }
        milestonePane.append(actionsWrapEl);
      }

      const overviewBtn = el(
        'button',
        {
          type: 'button',
          className: 'overview-footer-btn',
        },
        'View Island Overview →'
      );
      overviewBtn.addEventListener('click', () => {
        openIslandCard(island);
      });
      if (!initialFocusTarget) {
        initialFocusTarget = overviewBtn;
      }
      milestonePane.append(
        el(
          'div',
          { className: 'modal-quiet-footer' },
          overviewBtn,
          el('span', { className: 'modal-kbd-hint' }, '↑↓ Navigate · Enter Select · E Close')
        )
      );
    } else {
      // Mode C — Island Signpost Overview
      activeCardInstrument = null;
      instrumentStudioView.hidden = true;
      milestonePane.hidden = false;

      cardStagePillEl.textContent = formatIslandStep(island.index, islands.length, true);
      cardMetaEl.textContent = `${island.period} · ${island.location}`;
      cardMetaEl.hidden = false;
      cardTitleEl.textContent = island.title;

      milestonePane.append(
        el('p', { className: 'modal-lead-summary island-summary' }, renderSkimText(island.summary))
      );

      const topHighlights = island.highlights.slice(0, 2);
      if (topHighlights.length > 0) {
        const list = el('ul', { className: 'modal-clean-bullets micro-bullets' });
        for (const bullet of topHighlights) {
          list.append(el('li', undefined, renderSkimText(bullet)));
        }
        milestonePane.append(list);
      }

      const checklistProps = island.props.filter(
        (p) => p.kind !== 'overview' && !p.id.startsWith('piano-floor-key-')
      );
      if (checklistProps.length > 0) {
        activeChecklistTotal = checklistProps.length;
        let visitedCount = 0;
        const checklistList = el('div', { className: 'island-checklist' });

        checklistProps.forEach((targetProp, idx) => {
          const isVisited = visitedPropIds.has(targetProp.id);
          if (isVisited) visitedCount += 1;
          const propType = getChecklistPropType(targetProp);

          const checkEl = el(
            'span',
            {
              className: isVisited ? 'checklist-check is-visited' : 'checklist-check',
              'aria-hidden': 'true',
            },
            isVisited ? '✓' : '○'
          );

          const rowBtn = el(
            'button',
            {
              type: 'button',
              className: isVisited ? 'checklist-row-btn is-visited' : 'checklist-row-btn',
            },
            el(
              'span',
              { className: 'checklist-row-left' },
              checkEl,
              el('span', { className: 'checklist-row-label' }, targetProp.label)
            ),
            el(
              'span',
              { className: 'checklist-row-right' },
              el('span', { className: `checklist-kind-tag is-${propType.slug}` }, propType.label),
              el('span', { className: 'checklist-row-arrow', 'aria-hidden': 'true' }, '→')
            )
          );
          rowBtn.addEventListener('click', () => {
            openIslandCard(island, targetProp);
          });

          activeChecklistRows.set(targetProp.id, { row: rowBtn, check: checkEl });
          checklistList.append(rowBtn);
          if (idx === 0) {
            initialFocusTarget = rowBtn;
          }
        });

        const countSpan = el(
          'span',
          { className: 'checklist-progress-meta' },
          `${visitedCount}/${checklistProps.length} explored`
        );
        activeChecklistSummaryEl = countSpan;

        milestonePane.append(
          el(
            'div',
            { className: 'island-checklist-section' },
            el(
              'div',
              { className: 'island-checklist-header' },
              el('span', { className: 'island-checklist-title' }, 'Island Objects'),
              countSpan
            ),
            checklistList
          )
        );
      }

      milestonePane.append(
        el(
          'div',
          { className: 'modal-quiet-footer is-end' },
          el('span', { className: 'modal-kbd-hint' }, '↑↓ Navigate · Enter Select · E Close')
        )
      );
    }

    milestoneModalBackdrop.hidden = false;
    currentIslandBtn.classList.toggle('is-active', island.index === currentIslandIndex);
    cardBody.scrollTop = 0;
    syncModalOpenState();
    (initialFocusTarget ?? cardCloseBtn).focus({ preventScroll: true });
  }

  // 6. Clean, Minimal Hybrid 2D CV (Segmented Tabs + Collapsible Role Accordions)
  const jumpIslandButtons: HTMLButtonElement[] = [];

  interface AccordionController {
    setExpanded: (expanded: boolean) => void;
    isExpanded: () => boolean;
  }

  const tabAccordions: Record<'experience' | 'projects' | 'education', AccordionController[]> = {
    experience: [],
    projects: [],
    education: [],
  };

  let activeCVTab: CVTabId = 'experience';

  const expandToggleBtn = el(
    'button',
    {
      type: 'button',
      className: 'cv-expand-toggle-btn',
    },
    'Expand all'
  );

  function syncExpandToggleButton(): void {
    if (activeCVTab === 'skills') {
      expandToggleBtn.hidden = true;
      return;
    }
    const list = tabAccordions[activeCVTab];
    if (list.length === 0) {
      expandToggleBtn.hidden = true;
      return;
    }
    expandToggleBtn.hidden = false;
    const allExpanded = list.every((acc) => acc.isExpanded());
    expandToggleBtn.textContent = allExpanded ? 'Collapse all [A]' : 'Expand all [A]';
  }

  function toggleExpandAllActiveCVTab(): void {
    if (activeCVTab === 'skills') return;
    const list = tabAccordions[activeCVTab];
    if (list.length === 0) return;
    const shouldExpand = !list.every((acc) => acc.isExpanded());
    for (const acc of list) {
      acc.setExpanded(shouldExpand);
    }
    syncExpandToggleButton();
  }

  expandToggleBtn.addEventListener('click', toggleExpandAllActiveCVTab);

  function renderCVAccordionPanel(
    tabId: 'experience' | 'projects' | 'education',
    items: CVSectionItem[]
  ): HTMLElement {
    const listWrap = el('div', { className: 'cv-accordion-list' });

    items.forEach((item, idx) => {
      let expanded = idx === 0;
      const bodyId = `cv-acc-body-${tabId}-${idx}`;
      const chevronEl = el(
        'span',
        { className: 'cv-acc-chevron', 'aria-hidden': 'true' },
        expanded ? '▾' : '▸'
      );

      const triggerBtn = el(
        'button',
        {
          type: 'button',
          className: 'cv-accordion-trigger',
          'aria-expanded': String(expanded),
          'aria-controls': bodyId,
        },
        el(
          'span',
          { className: 'cv-acc-left' },
          chevronEl,
          el(
            'span',
            { className: 'cv-acc-heading' },
            el('span', { className: 'cv-acc-role' }, item.role),
            item.org ? el('span', { className: 'cv-acc-org' }, ` · ${item.org}`) : null
          )
        ),
        el('span', { className: 'cv-acc-period' }, item.period)
      );

      const bodyChildren: ElChild[] = [];

      if (item.summary || item.location) {
        bodyChildren.push(
          el(
            'div',
            { className: 'cv-acc-submeta' },
            item.summary ? el('p', { className: 'cv-acc-summary' }, renderSkimText(item.summary)) : null,
            item.location ? el('span', { className: 'cv-acc-location' }, item.location) : null
          )
        );
      }

      if (item.bullets.length > 0) {
        const bulletsList = el('ul', { className: 'cv-acc-bullets' });
        for (const bullet of item.bullets) {
          bulletsList.append(el('li', undefined, renderSkimText(bullet)));
        }
        bodyChildren.push(bulletsList);
      }

      const matchedIsland = resolveIslandForCVItem(item, tabId, islands);
      const actionsRow = el('div', { className: 'cv-acc-actions' });
      const itemLinks = item.links ?? [];

      for (const link of itemLinks) {
        actionsRow.append(
          el(
            'a',
            linkAttrs('cv-action-link', link.url),
            formatCVItemLinkLabel(link.url, link.label, itemLinks)
          )
        );
      }

      if (matchedIsland) {
        const jumpBtn = el(
          'button',
          {
            type: 'button',
            className: 'cv-jump-island-btn',
            hidden: webglFallbackActive,
            'aria-label': `Jump to Island ${matchedIsland.index + 1}: ${matchedIsland.shortTitle}`,
          },
          `Jump to Island (${String(matchedIsland.index + 1).padStart(2, '0')}) ↗`
        );
        jumpBtn.addEventListener('click', () => {
          currentIslandIndex = matchedIsland.index;
          closeCVModal();
          callbacks.onTeleport(matchedIsland.index);
        });
        jumpIslandButtons.push(jumpBtn);
        actionsRow.append(jumpBtn);
      }

      if (actionsRow.childElementCount > 0) {
        bodyChildren.push(actionsRow);
      }

      const bodyEl = el(
        'div',
        {
          id: bodyId,
          className: 'cv-accordion-body',
          hidden: !expanded,
        },
        ...bodyChildren
      );

      const cardEl = el(
        'article',
        {
          className: expanded ? 'cv-accordion-card is-expanded' : 'cv-accordion-card',
        },
        triggerBtn,
        bodyEl
      );

      const setExpanded = (next: boolean): void => {
        expanded = next;
        bodyEl.hidden = !next;
        chevronEl.textContent = next ? '▾' : '▸';
        triggerBtn.setAttribute('aria-expanded', String(next));
        cardEl.classList.toggle('is-expanded', next);
      };

      triggerBtn.addEventListener('click', () => {
        setExpanded(!expanded);
        syncExpandToggleButton();
      });

      tabAccordions[tabId].push({
        setExpanded,
        isExpanded: () => expanded,
      });

      listWrap.append(cardEl);
    });

    return el(
      'section',
      {
        id: `cv-panel-${tabId}`,
        className: 'cv-tabpanel',
        role: 'tabpanel',
        'aria-labelledby': `cv-tab-${tabId}`,
        hidden: tabId !== activeCVTab,
      },
      listWrap
    );
  }

  const skillsGrid = el('div', { className: 'cv-skills-grid' });
  for (const group of profile.skills) {
    const tagWrap = el('div', { className: 'cv-skill-pills' });
    for (const skill of group.items) {
      tagWrap.append(el('span', { className: 'cv-skill-pill' }, skill));
    }
    skillsGrid.append(
      el(
        'div',
        { className: 'cv-skill-card' },
        el('h3', { className: 'cv-skill-category' }, group.category),
        tagWrap
      )
    );
  }

  const languagePills = el('div', { className: 'cv-skill-pills' });
  for (const lang of profile.languages) {
    languagePills.append(el('span', { className: 'cv-skill-pill' }, lang));
  }

  const skillsPanel = el(
    'section',
    {
      id: 'cv-panel-skills',
      className: 'cv-tabpanel',
      role: 'tabpanel',
      'aria-labelledby': 'cv-tab-skills',
      hidden: true,
    },
    skillsGrid,
    profile.languages.length > 0
      ? el(
          'div',
          { className: 'cv-skill-card cv-languages-card' },
          el('h3', { className: 'cv-skill-category' }, 'Spoken Languages'),
          languagePills
        )
      : null
  );

  const experiencePanel = renderCVAccordionPanel('experience', profile.experience);
  const projectsPanel = renderCVAccordionPanel('projects', profile.projects);
  const educationPanel = renderCVAccordionPanel('education', profile.education);

  const cvPanels: Record<CVTabId, HTMLElement> = {
    experience: experiencePanel,
    projects: projectsPanel,
    education: educationPanel,
    skills: skillsPanel,
  };

  const tabSpecs: { id: CVTabId; label: string }[] = [
    { id: 'experience', label: `Experience (${profile.experience.length})` },
    { id: 'projects', label: `Projects (${profile.projects.length})` },
    { id: 'education', label: `Education (${profile.education.length})` },
    { id: 'skills', label: 'Skills' },
  ];

  const cvTabButtons = new Map<CVTabId, HTMLButtonElement>();
  const cvTabListEl = el('div', {
    className: 'cv-tablist',
    role: 'tablist',
    'aria-label': 'CV Sections',
  });

  function setActiveCVTab(nextTab: CVTabId, moveFocus = false): void {
    activeCVTab = nextTab;
    for (const spec of tabSpecs) {
      const isSelected = spec.id === nextTab;
      const btn = cvTabButtons.get(spec.id);
      if (btn) {
        btn.classList.toggle('is-active', isSelected);
        btn.setAttribute('aria-selected', String(isSelected));
        btn.tabIndex = isSelected ? 0 : -1;
        if (isSelected && moveFocus) {
          btn.focus();
        }
      }
      cvPanels[spec.id].hidden = !isSelected;
    }
    syncExpandToggleButton();
    cvModalBody.scrollTop = 0;
  }

  tabSpecs.forEach((spec) => {
    const isSelected = spec.id === activeCVTab;
    const btn = el(
      'button',
      {
        id: `cv-tab-${spec.id}`,
        type: 'button',
        role: 'tab',
        className: isSelected ? 'cv-tab-btn is-active' : 'cv-tab-btn',
        'aria-selected': String(isSelected),
        'aria-controls': `cv-panel-${spec.id}`,
        tabindex: isSelected ? '0' : '-1',
      },
      spec.label
    );
    btn.addEventListener('click', () => {
      setActiveCVTab(spec.id);
    });
    cvTabButtons.set(spec.id, btn);
    cvTabListEl.append(btn);
  });

  const cvTabsBar = el('div', { className: 'cv-tabs-bar' }, cvTabListEl, expandToggleBtn);

  const webglFallbackBanner = el(
    'div',
    { className: 'webgl-fallback-banner', hidden: true, role: 'status' },
    '3D WebGL diorama is unavailable in this browser/device — switched automatically to the full interactive 2D CV & Projects view.'
  );

  const cvCloseLabelEl = el('span', undefined, 'Back to 3D World');
  const cvCloseBtn = el(
    'button',
    {
      type: 'button',
      className: 'cv-close-btn',
      'aria-label': 'Close 2D CV and Projects dialog (Escape)',
    },
    cvCloseLabelEl,
    el('kbd', { className: 'hud-kbd', 'aria-hidden': 'true' }, 'Esc')
  );

  const mailHref = profile.email.startsWith('mailto:') ? profile.email : `mailto:${profile.email}`;
  const headerMetaLine =
    profile.name === 'Francesco Bondi'
      ? 'Zurich, Switzerland · Available full-time Mar 2027 (part-time earlier)'
      : [profile.location, profile.availability].filter(Boolean).join(' · ');

  const cvModalBody = el(
    'div',
    { className: 'cv-modal-body' },
    experiencePanel,
    projectsPanel,
    educationPanel,
    skillsPanel
  );

  const cvModalFooter = el(
    'div',
    { className: 'cv-modal-footer' },
    '← → Switch Tabs · ↑ ↓ Navigate Rows · Enter Expand · A Expand All · Esc Close'
  );

  syncExpandToggleButton();

  const cvModalSheet = el(
    'div',
    {
      className: 'cv-modal-sheet',
      role: 'dialog',
      'aria-modal': 'true',
      'aria-labelledby': 'cv-modal-title',
    },
    webglFallbackBanner,
    el(
      'div',
      { className: 'cv-modal-header' },
      el(
        'div',
        { className: 'cv-header-top' },
        el(
          'div',
          { className: 'cv-identity-row' },
          profile.avatarUrl
            ? el('img', {
                className: 'cv-avatar',
                src: profile.avatarUrl,
                alt: profile.name || 'Francesco Bondi',
                width: '80',
                height: '80',
                decoding: 'async',
              })
            : null,
          el(
            'div',
            { className: 'cv-title-block' },
            el('h2', { id: 'cv-modal-title', className: 'cv-name' }, profile.name),
            el('p', { className: 'cv-headline' }, profile.headline),
            el(
              'p',
              { className: 'cv-meta-line' },
              el('span', { className: 'hud-live-dot', 'aria-hidden': 'true' }),
              el('span', undefined, headerMetaLine)
            )
          )
        ),
        cvCloseBtn
      ),
      el(
        'div',
        { className: 'cv-link-strip' },
        profile.cvPdfUrl
          ? el(
              'a',
              {
                className: 'cv-strip-link is-pdf',
                href: profile.cvPdfUrl,
                download: 'Francesco_Bondi_CV.pdf',
              },
              'Download PDF ↓'
            )
          : null,
        el(
          'a',
          {
            className: 'cv-strip-link',
            href: profile.github,
            target: '_blank',
            rel: 'noopener noreferrer',
          },
          'GitHub ↗'
        ),
        el(
          'a',
          {
            className: 'cv-strip-link',
            href: profile.linkedin,
            target: '_blank',
            rel: 'noopener noreferrer',
          },
          'LinkedIn ↗'
        ),
        el('a', { className: 'cv-strip-link', href: mailHref }, 'Email ✉')
      ),
      cvTabsBar
    ),
    cvModalBody,
    cvModalFooter
  );

  const cvModalBackdrop = el(
    'div',
    {
      className: 'cv-modal-backdrop',
      hidden: true,
    },
    cvModalSheet
  );

  function openCVModal(): void {
    if (isCVOpen) return;
    setMapOpen(false);
    if (activeCardIsland !== null) {
      hideIslandCardDom();
    }
    previousModalFocus =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    isCVOpen = true;
    cvModalBackdrop.hidden = false;
    cvBtn.classList.add('is-active');
    syncModalOpenState();

    const firstRowTrigger = cvPanels[activeCVTab].querySelector<HTMLElement>(
      '.cv-accordion-trigger'
    );
    const activeTabBtn = cvTabButtons.get(activeCVTab);
    (firstRowTrigger ?? activeTabBtn ?? cvCloseBtn).focus({ preventScroll: true });
  }

  function closeCVModal(): void {
    if (!isCVOpen) return;
    isCVOpen = false;
    cvModalBackdrop.hidden = true;
    cvBtn.classList.remove('is-active');
    if (webglFallbackActive) {
      webglHudNotice.hidden = false;
    }
    syncModalOpenState();
    if (previousModalFocus && document.contains(previousModalFocus)) {
      previousModalFocus.focus();
    } else {
      cvBtn.focus();
    }
  }

  cvBtn.addEventListener('click', () => {
    if (isCVOpen) closeCVModal();
    else openCVModal();
  });
  reopenCVFallbackBtn.addEventListener('click', openCVModal);
  cvCloseBtn.addEventListener('click', closeCVModal);
  cvModalBackdrop.addEventListener('click', (e: MouseEvent) => {
    if (e.target === cvModalBackdrop) closeCVModal();
  });

  function showWebGLFallbackBanner(): void {
    webglFallbackActive = true;
    webglFallbackBanner.hidden = false;
    cvCloseLabelEl.textContent = 'Close Panel';
    for (const btn of jumpIslandButtons) {
      btn.hidden = true;
    }
    openCVModal();
  }

  // Close World Map popover when clicking outside
  document.addEventListener('pointerdown', (e: PointerEvent) => {
    if (!isMapOpen) return;
    const target = e.target as Node | null;
    if (target && !actionsWrap.contains(target)) {
      setMapOpen(false);
    }
  });

  function trapFocusWithin(container: HTMLElement, e: KeyboardEvent): void {
    const focusables = getVisibleFocusables(
      container,
      '[tabindex="-1"]'
    );
    if (focusables.length === 0) return;
    const first = focusables[0];
    const last = focusables[focusables.length - 1];
    if (e.shiftKey && document.activeElement === first) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && document.activeElement === last) {
      e.preventDefault();
      first.focus();
    }
  }

  function stepFocusList(
    items: HTMLElement[],
    mode: 'next' | 'prev' | 'first' | 'last'
  ): void {
    if (items.length === 0) return;
    const curIdx = items.indexOf(document.activeElement as HTMLElement);
    let nextIdx = 0;
    if (mode === 'first') {
      nextIdx = 0;
    } else if (mode === 'last') {
      nextIdx = items.length - 1;
    } else if (mode === 'next') {
      nextIdx = curIdx === -1 ? 0 : (curIdx + 1) % items.length;
    } else {
      nextIdx = curIdx === -1 ? items.length - 1 : (curIdx - 1 + items.length) % items.length;
    }
    const target = items[nextIdx];
    if (target) {
      target.focus({ preventScroll: true });
      target.scrollIntoView({ block: 'nearest' });
    }
  }

  // Complete End-to-End Keyboard Navigation & Modal Focus Trap
  window.addEventListener('keydown', (e: KeyboardEvent) => {
    if (e.key === 'Tab') {
      if (isCVOpen) {
        trapFocusWithin(cvModalSheet, e);
        return;
      }
      if (activeCardIsland !== null) {
        trapFocusWithin(islandCard, e);
        return;
      }
      if (isMapOpen) {
        trapFocusWithin(worldMapPopover, e);
        return;
      }
    }

    if (e.key === 'Escape') {
      if (isCVOpen) {
        e.preventDefault();
        e.stopImmediatePropagation();
        closeCVModal();
        return;
      }
      if (isMapOpen) {
        e.preventDefault();
        e.stopImmediatePropagation();
        setMapOpen(false, true);
        return;
      }
      if (activeCardIsland !== null) {
        e.preventDefault();
        e.stopImmediatePropagation();
        closeIslandCard();
        return;
      }
      if (isSpotifyOpen) {
        e.preventDefault();
        e.stopImmediatePropagation();
        setSpotifyOpen(false);
        spotifyBtn.focus();
      }
      return;
    }

    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const activeEl = document.activeElement;
    if (
      activeEl instanceof HTMLInputElement ||
      activeEl instanceof HTMLTextAreaElement ||
      activeEl instanceof HTMLSelectElement ||
      (activeEl instanceof HTMLElement && activeEl.isContentEditable)
    ) {
      return;
    }

    // 1. 2D CV Modal Keyboard Navigation
    if (isCVOpen) {
      if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
        e.preventDefault();
        e.stopImmediatePropagation();
        const curTabIdx = tabSpecs.findIndex((s) => s.id === activeCVTab);
        const delta = e.key === 'ArrowRight' ? 1 : -1;
        const nextIdx =
          ((curTabIdx === -1 ? 0 : curTabIdx) + delta + tabSpecs.length) % tabSpecs.length;
        setActiveCVTab(tabSpecs[nextIdx].id, true);
        return;
      }
      if (
        e.key === 'ArrowDown' ||
        e.key === 'ArrowUp' ||
        e.key === 'Home' ||
        e.key === 'End'
      ) {
        e.preventDefault();
        e.stopImmediatePropagation();
        const items = getVisibleFocusables(
          cvModalSheet,
          '.cv-tab-btn:not(.is-active)'
        );
        const mode =
          e.key === 'ArrowDown'
            ? 'next'
            : e.key === 'ArrowUp'
              ? 'prev'
              : e.key === 'Home'
                ? 'first'
                : 'last';
        stepFocusList(items, mode);
        return;
      }
      if (e.repeat) return;
      const cvUpper = e.key.toUpperCase();
      if (cvUpper === 'A') {
        e.preventDefault();
        e.stopImmediatePropagation();
        toggleExpandAllActiveCVTab();
        return;
      }
      if (cvUpper === 'C') {
        e.preventDefault();
        e.stopImmediatePropagation();
        closeCVModal();
        return;
      }
      if (cvUpper === 'M') {
        e.preventDefault();
        e.stopImmediatePropagation();
        setMapOpen(true);
        return;
      }
      if (cvUpper === 'S') {
        e.preventDefault();
        e.stopImmediatePropagation();
        callbacks.onToggleSound();
        return;
      }
      if (cvUpper === 'P') {
        e.preventDefault();
        e.stopImmediatePropagation();
        setSpotifyOpen(!isSpotifyOpen);
        return;
      }
      if (cvUpper === 'X' && activeSongState !== null) {
        e.preventDefault();
        e.stopImmediatePropagation();
        callbacks.onStopSong();
        return;
      }
      if ((e.key === '[' || e.key === ']') && activeSongState !== null) {
        e.preventDefault();
        e.stopImmediatePropagation();
        stepActiveSong(e.key === ']' ? 1 : -1);
        return;
      }
      return;
    }

    // 2. World Map Popover Keyboard Navigation
    if (isMapOpen) {
      if (
        e.key === 'ArrowDown' ||
        e.key === 'ArrowUp' ||
        e.key === 'Home' ||
        e.key === 'End'
      ) {
        e.preventDefault();
        e.stopImmediatePropagation();
        const mode =
          e.key === 'ArrowDown'
            ? 'next'
            : e.key === 'ArrowUp'
              ? 'prev'
              : e.key === 'Home'
                ? 'first'
                : 'last';
        stepFocusList(mapRowButtons, mode);
        return;
      }
      if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
        e.preventDefault();
        e.stopImmediatePropagation();
        return;
      }
    }

    // 3. Centered 3D Modal Keyboard Navigation
    if (activeCardIsland !== null) {
      if (
        e.key === 'ArrowDown' ||
        e.key === 'ArrowRight' ||
        e.key === 'ArrowUp' ||
        e.key === 'ArrowLeft' ||
        e.key === 'Home' ||
        e.key === 'End'
      ) {
        e.preventDefault();
        e.stopImmediatePropagation();
        const controls = getVisibleFocusables(islandCard);
        const mode =
          e.key === 'ArrowDown' || e.key === 'ArrowRight'
            ? 'next'
            : e.key === 'ArrowUp' || e.key === 'ArrowLeft'
              ? 'prev'
              : e.key === 'Home'
                ? 'first'
                : 'last';
        stepFocusList(controls, mode);
        return;
      }

      if (!e.repeat && activeCardInstrument !== null) {
        if (e.key >= '1' && e.key <= '9') {
          const instSongs = getSongsForInstrument(activeCardInstrument);
          const targetSong = instSongs[Number(e.key) - 1];
          if (targetSong) {
            e.preventDefault();
            e.stopImmediatePropagation();
            startSongPerformance(
              targetSong,
              activeCardIsland,
              activeCardProp ?? undefined
            );
            return;
          }
        }

        const upperKey = e.key.toUpperCase();
        const noteIdx = KEY_CAP_HINTS.indexOf(
          upperKey as (typeof KEY_CAP_HINTS)[number]
        );
        if (noteIdx !== -1) {
          e.preventDefault();
          e.stopImmediatePropagation();
          triggerInstrumentNote(noteIdx);
          return;
        }
      }
    }

    if (e.repeat) return;
    const upper = e.key.toUpperCase();

    // 4. Global HUD Shortcuts
    if (upper === 'E') {
      e.preventDefault();
      e.stopImmediatePropagation();
      if (activeCardIsland !== null) {
        closeIslandCard();
      } else if (activeSongState !== null && reopenActiveSongStudio()) {
        return;
      } else if (nearbyProp !== null) {
        callbacks.onTriggerNearbyProp();
      } else {
        const curIsland = islands[currentIslandIndex] ?? islands[0];
        if (curIsland) {
          openIslandCard(curIsland);
        }
      }
      return;
    }

    if (upper === 'C') {
      e.preventDefault();
      e.stopImmediatePropagation();
      openCVModal();
      return;
    }

    if (upper === 'M') {
      e.preventDefault();
      e.stopImmediatePropagation();
      setMapOpen(!isMapOpen, isMapOpen);
      return;
    }

    if (upper === 'S') {
      if (activeCardIsland !== null || isMapOpen) {
        e.preventDefault();
        e.stopImmediatePropagation();
      }
      callbacks.onToggleSound();
      return;
    }

    if (upper === 'P') {
      e.preventDefault();
      e.stopImmediatePropagation();
      const opening = !isSpotifyOpen;
      setSpotifyOpen(opening);
      if (!opening && spotifyDock.contains(activeEl)) {
        spotifyBtn.focus();
      }
      return;
    }

    if (activeSongState !== null) {
      if (upper === 'X') {
        e.preventDefault();
        e.stopImmediatePropagation();
        callbacks.onStopSong();
        return;
      }
      if ((e.key === ' ' || e.code === 'Space') && !isInteractiveControl(activeEl)) {
        e.preventDefault();
        e.stopImmediatePropagation();
        callbacks.onStopSong();
        return;
      }
      if (e.key === '[' || e.key === ']') {
        e.preventDefault();
        e.stopImmediatePropagation();
        stepActiveSong(e.key === ']' ? 1 : -1);
        return;
      }
    }
  });

  // Diff-checked 60fps-safe progress updater
  let prevStepCode = '';
  let prevIslandTitle = '';
  let prevIslandAccent = '';
  let prevLadderText = '';
  let prevLadderReady: boolean | null = null;
  let prevProgressHidden: boolean | null = null;
  let prevProgressPct = -1;
  let prevNearbyId = '';
  let prevVisitedKey = '';
  let prevSoundState: boolean | null = null;
  let prevSpotifyPlayState: boolean | null = null;

  function updateProgress(state: WorldProgressState, unlockRatio: number): void {
    const clampedIdx = Math.max(
      0,
      Math.min(Math.max(islands.length - 1, 0), state.currentIslandIndex)
    );
    currentIslandIndex = clampedIdx;
    const curIsland = islands[clampedIdx];

    const incomingVisited = state.visitedPropIds ?? [];
    const nextVisitedKey = incomingVisited.join('|');
    if (nextVisitedKey !== prevVisitedKey) {
      prevVisitedKey = nextVisitedKey;
      visitedPropIds.clear();
      for (const id of incomingVisited) {
        visitedPropIds.add(id);
      }
      for (const id of localVisitedPropIds) {
        visitedPropIds.add(id);
      }
      syncActiveChecklistMarks();
    }

    const stepCode = formatIslandStep(clampedIdx, islands.length);
    if (stepCode !== prevStepCode) {
      prevStepCode = stepCode;
      islandCodeEl.textContent = stepCode;
    }

    const nextTitle = curIsland?.shortTitle ?? curIsland?.title ?? 'Island';
    if (nextTitle !== prevIslandTitle) {
      prevIslandTitle = nextTitle;
      islandTitleEl.textContent = nextTitle;
    }

    const nextAccent = curIsland?.palette.accent ?? '#63b3ed';
    if (nextAccent !== prevIslandAccent) {
      prevIslandAccent = nextAccent;
      root.style.setProperty('--island-accent', nextAccent);
    }

    const isLastIsland = clampedIdx >= islands.length - 1;
    const isUnlocked =
      isLastIsland || Boolean(state.unlockedLadders[clampedIdx]) || unlockRatio >= 1;
    const nextLadderText = isLastIsland
      ? 'Summit Reached ★'
      : isUnlocked
        ? 'Ladder Unlocked ↑'
        : 'Unlocking next ladder...';

    if (nextLadderText !== prevLadderText) {
      prevLadderText = nextLadderText;
      ladderStatusEl.textContent = nextLadderText;
    }
    if (isUnlocked !== prevLadderReady) {
      prevLadderReady = isUnlocked;
      ladderStatusEl.classList.toggle('is-ready', isUnlocked);
    }

    const hideProgress = isUnlocked;
    if (hideProgress !== prevProgressHidden) {
      prevProgressHidden = hideProgress;
      progressTrackEl.hidden = hideProgress;
    }
    if (!hideProgress) {
      const pct = Math.max(0, Math.min(100, Math.round(unlockRatio * 100)));
      if (pct !== prevProgressPct) {
        prevProgressPct = pct;
        progressFillEl.style.width = `${pct}%`;
        progressTrackEl.setAttribute('aria-valuenow', String(pct));
      }
    }

    mapRowButtons.forEach((btn, idx) => {
      const isCur = idx === clampedIdx;
      btn.classList.toggle('is-current', isCur);
      const tag = mapRowTags[idx];
      if (tag) {
        const label = isCur
          ? 'Here'
          : idx < clampedIdx || state.unlockedLadders[idx - 1]
            ? 'Climbed ↑'
            : 'Fast-Travel';
        if (tag.textContent !== label) tag.textContent = label;
      }
    });

    nearbyProp = state.nearbyProp;
    const nextNearbyKey = nearbyProp
      ? `${nearbyProp.id}:${nearbyProp.label}:${nearbyProp.kind}`
      : '';
    if (nextNearbyKey !== prevNearbyId) {
      prevNearbyId = nextNearbyKey;
      syncNearbyPromptVisibility();
    }

    if (state.soundEnabled !== prevSoundState) {
      prevSoundState = state.soundEnabled;
      soundEnabled = state.soundEnabled;
      soundTextEl.textContent = soundEnabled ? 'Sound: ON' : 'Sound: OFF';
      soundBtn.setAttribute('aria-pressed', String(soundEnabled));
      soundBtn.classList.toggle('is-active', soundEnabled);
      eqBarsEl.classList.toggle('is-on', soundEnabled);
      instMuteWarnBtn.hidden = soundEnabled || activeCardInstrument === null;
    }

    if (state.spotifyPlaying !== prevSpotifyPlayState) {
      prevSpotifyPlayState = state.spotifyPlaying;
      spotifyPlaying = state.spotifyPlaying;
      spotifyBtn.classList.toggle('is-playing', spotifyPlaying);
      spotifyDotEl.classList.toggle('is-live', spotifyPlaying);
      eqBarsEl.classList.toggle('is-ducked', spotifyPlaying);
    }
  }

  root.append(topBar, webglHudNotice, bottomBar, milestoneModalBackdrop, cvModalBackdrop);

  if (islands[0]) {
    root.style.setProperty('--island-accent', islands[0].palette.accent);
  }

  callbacks.onMountSpotify(spotifyMountEl);

  return {
    updateProgress,
    updateActiveSong,
    openIslandCard,
    closeIslandCard,
    isIslandCardOpen,
    openCVModal,
    showWebGLFallbackBanner,
  };
}
