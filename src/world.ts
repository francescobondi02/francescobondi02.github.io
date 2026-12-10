import * as THREE from 'three';
import {
  advanceIslandTimer,
  createNavigationState,
  findNearbyProp,
  getLadderSegment,
  recordInteraction,
  screenInputToWorld,
  stepAvatar,
  teleportToIsland,
  toWorldProgressState,
} from './navigation.ts';
import type { IslandSpec, PerformancePose, PropHotspot, WorldProgressState } from './types.ts';

export interface VoxelWorldOptions {
  canvas: HTMLCanvasElement;
  islands: IslandSpec[];
  onStateChange: (state: WorldProgressState, unlockRatio: number) => void;
  onPropInteract: (island: IslandSpec, prop: PropHotspot, source: 'walk' | 'interact') => void;
  getBeatPulse: () => number;
  onStep?: (isLadder: boolean) => void;
  onLadderUnlock?: (ladderIndex: number) => void;
}

export interface VoxelWorldController {
  readonly webglSupported: boolean;
  setJoystickVector: (x: number, y: number) => void;
  setInputLocked: (locked: boolean) => void;
  setPerformanceMode: (pose: PerformancePose | null) => void;
  teleportTo: (islandIndex: number) => void;
  triggerNearbyProp: () => void;
  setSoundState: (soundEnabled: boolean, spotifyPlaying: boolean) => void;
  getState: () => WorldProgressState;
  dispose: () => void;
}

interface MatOpts {
  roughness?: number;
  metalness?: number;
  emissive?: string | number;
  emissiveIntensity?: number;
  transparent?: boolean;
  opacity?: number;
}

interface PropVisualEntry {
  islandIndex: number;
  island: IslandSpec;
  prop: PropHotspot;
  scalableRoot: THREE.Group | null;
  hitbox: THREE.Mesh;
  beacon: THREE.Mesh;
  beaconMat: THREE.MeshStandardMaterial;
  baseBeaconY: number;
  highlightMats: THREE.MeshStandardMaterial[];
  baseEmissive: number[];
  pulseBoost: number;
  hoverAmount: number;
}

interface FloorPianoKeyVisual {
  noteIndex: number;
  worldX: number;
  worldZ: number;
  halfW: number;
  halfD: number;
  mesh: THREE.Mesh;
  mat: THREE.MeshStandardMaterial;
  baseY: number;
  depress: number;
  prop: PropHotspot;
}

interface UprightPianoKeyVisual {
  islandIndex: number;
  keyIndex: number;
  mesh: THREE.Mesh;
  mat: THREE.MeshStandardMaterial;
  baseY: number;
}

interface MusicNoteParticle {
  group: THREE.Group;
  active: boolean;
  age: number;
  duration: number;
  originX: number;
  originY: number;
  originZ: number;
  phase: number;
  swayRadius: number;
  spinDir: number;
}

interface LadderVisual {
  ladderIndex: number;
  rungs: THREE.Mesh[];
  rungMats: THREE.MeshStandardMaterial[];
  railMat: THREE.MeshStandardMaterial;
  lockGroup: THREE.Group;
  ringMats: THREE.MeshStandardMaterial[];
  unlockAnim: number;
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

function lerpAngle(current: number, target: number, alpha: number): number {
  let diff = ((target - current + Math.PI) % (Math.PI * 2)) - Math.PI;
  if (diff < -Math.PI) diff += Math.PI * 2;
  return current + diff * alpha;
}

function hash01(seed: number): number {
  const s = Math.sin(seed * 127.1 + 311.7) * 43758.5453123;
  return s - Math.floor(s);
}

function createSkyTexture(): THREE.CanvasTexture | null {
  if (typeof document === 'undefined') return null;
  const c = document.createElement('canvas');
  c.width = 4;
  c.height = 256;
  const ctx = c.getContext('2d');
  if (!ctx) return null;

  const grad = ctx.createLinearGradient(0, 0, 0, 256);
  grad.addColorStop(0.0, '#0c1226');
  grad.addColorStop(0.35, '#19224a');
  grad.addColorStop(0.68, '#2d2b63');
  grad.addColorStop(0.88, '#4a3568');
  grad.addColorStop(1.0, '#6c4365');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 4, 256);

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function isEditableElement(el: Element | null): boolean {
  if (!el) return false;
  const tag = el.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
  return (el as HTMLElement).isContentEditable === true;
}

function isInteractiveHudElement(el: Element | null): boolean {
  if (!el) return false;
  const tag = el.tagName;
  return tag === 'BUTTON' || tag === 'A' || tag === 'SUMMARY' || isEditableElement(el);
}

class VoxelFactory {
  readonly boxGeo = new THREE.BoxGeometry(1, 1, 1);
  readonly sphereGeo = new THREE.SphereGeometry(0.5, 14, 12);
  readonly circleGeo = new THREE.CircleGeometry(0.44, 24);
  private readonly sharedMats = new Map<string, THREE.MeshStandardMaterial>();
  private readonly ownedMaterials: THREE.Material[] = [];
  private readonly ownedGeometries: THREE.BufferGeometry[] = [
    this.boxGeo,
    this.sphereGeo,
    this.circleGeo,
  ];
  private readonly ownedTextures: THREE.Texture[] = [];

  trackTexture<T extends THREE.Texture>(tex: T): T {
    this.ownedTextures.push(tex);
    return tex;
  }

  trackGeometry<T extends THREE.BufferGeometry>(geo: T): T {
    this.ownedGeometries.push(geo);
    return geo;
  }

  trackMaterial<T extends THREE.Material>(mat: T): T {
    this.ownedMaterials.push(mat);
    return mat;
  }

  mat(color: string | number, opts: MatOpts = {}): THREE.MeshStandardMaterial {
    const key = JSON.stringify([
      color,
      opts.roughness ?? 0.72,
      opts.metalness ?? 0.06,
      opts.emissive ?? 0,
      opts.emissiveIntensity ?? 0,
      opts.transparent ?? false,
      opts.opacity ?? 1,
    ]);
    const existing = this.sharedMats.get(key);
    if (existing) return existing;
    const created = this.uniqueMat(color, opts);
    this.sharedMats.set(key, created);
    return created;
  }

  uniqueMat(color: string | number, opts: MatOpts = {}): THREE.MeshStandardMaterial {
    const m = new THREE.MeshStandardMaterial({
      color,
      roughness: opts.roughness ?? 0.72,
      metalness: opts.metalness ?? 0.06,
      emissive: opts.emissive !== undefined ? new THREE.Color(opts.emissive) : new THREE.Color(0x000000),
      emissiveIntensity: opts.emissiveIntensity ?? 0,
      transparent: opts.transparent ?? false,
      opacity: opts.opacity ?? 1,
    });
    this.ownedMaterials.push(m);
    return m;
  }

  /**
   * Adds a box with bottom centered at `(x, bottomY, z)` and size `(w, h, d)`.
   */
  box(
    parent: THREE.Object3D,
    w: number,
    h: number,
    d: number,
    x: number,
    bottomY: number,
    z: number,
    material: THREE.Material,
    castShadow = true,
    receiveShadow = true,
  ): THREE.Mesh {
    const mesh = new THREE.Mesh(this.boxGeo, material);
    mesh.scale.set(w, h, d);
    mesh.position.set(x, bottomY + h * 0.5, z);
    mesh.castShadow = castShadow;
    mesh.receiveShadow = receiveShadow;
    parent.add(mesh);
    return mesh;
  }

  dispose(): void {
    for (const g of this.ownedGeometries) g.dispose();
    for (const m of this.ownedMaterials) m.dispose();
    for (const t of this.ownedTextures) t.dispose();
    this.sharedMats.clear();
  }
}

export function createVoxelWorld(options: VoxelWorldOptions): VoxelWorldController {
  const { canvas, islands, onStateChange, onPropInteract, getBeatPulse, onStep, onLadderUnlock } =
    options;

  const navState = createNavigationState(islands);
  let soundEnabled = false;
  let spotifyPlaying = false;
  let lastStateSignature = '';

  const computeUnlockRatio = (): number => {
    const idx = navState.currentIslandIndex;
    if (idx >= navState.unlockedLadders.length) return 1;
    if (navState.unlockedLadders[idx]) return 1;
    return clamp((navState.islandTimers[idx] ?? 0) / 5.0, 0, 1);
  };

  const emitStateIfChanged = (force = false): void => {
    const unlockRatio = computeUnlockRatio();
    const ratioBucket = Math.round(unlockRatio * 25);
    const sig = [
      navState.currentIslandIndex,
      navState.nearbyProp?.id ?? '',
      soundEnabled ? 1 : 0,
      spotifyPlaying ? 1 : 0,
      navState.unlockedLadders.map((u) => (u ? '1' : '0')).join(''),
      navState.islandInteractions.join(','),
      navState.visitedPropIds.size,
      ratioBucket,
    ].join('|');
    if (!force && sig === lastStateSignature) return;
    lastStateSignature = sig;
    onStateChange(toWorldProgressState(navState, soundEnabled, spotifyPlaying), unlockRatio);
  };

  // Graceful WebGL fallback controller if context creation fails
  let renderer: THREE.WebGLRenderer;
  try {
    renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: true,
      powerPreference: 'high-performance',
      alpha: false,
    });
  } catch {
    emitStateIfChanged(true);
    return {
      webglSupported: false,
      setJoystickVector: () => {},
      setInputLocked: () => {},
      setPerformanceMode: () => {},
      teleportTo: (islandIndex: number) => {
        teleportToIsland(navState, islands, islandIndex);
        emitStateIfChanged(true);
      },
      triggerNearbyProp: () => {
        const island = islands[navState.currentIslandIndex];
        const prop = navState.nearbyProp ?? island?.props[0] ?? null;
        if (!island || !prop) return;
        const newlyUnlocked = recordInteraction(navState, island.index, prop.id);
        if (newlyUnlocked) onLadderUnlock?.(island.index);
        emitStateIfChanged(true);
        onPropInteract(island, prop, 'interact');
      },
      setSoundState: (enabled: boolean, spotify: boolean) => {
        soundEnabled = enabled;
        spotifyPlaying = spotify;
        emitStateIfChanged();
      },
      getState: () => toWorldProgressState(navState, soundEnabled, spotifyPlaying),
      dispose: () => {},
    };
  }

  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.06;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;

  const vf = new VoxelFactory();
  const scene = new THREE.Scene();
  const skyTex = createSkyTexture();
  if (skyTex) {
    vf.trackTexture(skyTex);
    scene.background = skyTex;
  } else {
    scene.background = new THREE.Color(0x19224a);
  }

  // Orthographic 45° isometric camera (offset [22, 22, 22])
  const cameraOffset = new THREE.Vector3(22, 22, 22);
  const cameraTarget = new THREE.Vector3(
    navState.position[0],
    navState.position[1] + 0.6,
    navState.position[2],
  );
  const camera = new THREE.OrthographicCamera(-10, 10, 10, -10, 1, 260);
  let targetZoom = 1.0;
  camera.zoom = 1.0;
  camera.position.copy(cameraTarget).add(cameraOffset);
  camera.lookAt(cameraTarget);

  const updateViewport = (): void => {
    const width = Math.max(1, window.innerWidth || canvas.clientWidth || 800);
    const height = Math.max(1, window.innerHeight || canvas.clientHeight || 600);
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    renderer.setPixelRatio(dpr);
    renderer.setSize(width, height, false);

    const aspect = width / height;
    const baseHalfH = aspect < 1 ? 9.4 / Math.max(0.66, aspect * 0.92) : 9.4;
    camera.left = -baseHalfH * aspect;
    camera.right = baseHalfH * aspect;
    camera.top = baseHalfH;
    camera.bottom = -baseHalfH;
    camera.updateProjectionMatrix();
  };
  updateViewport();
  const resizeObserver =
    typeof ResizeObserver !== 'undefined' ? new ResizeObserver(() => updateViewport()) : null;
  resizeObserver?.observe(document.documentElement);

  // Warm Monument-Valley / Crossy-Road lighting
  const hemiLight = new THREE.HemisphereLight(0xe6eeff, 0x3b2d5e, 1.08);
  scene.add(hemiLight);

  const sunOffset = new THREE.Vector3(16, 28, 12);
  const dirLight = new THREE.DirectionalLight(0xfff3de, 1.65);
  dirLight.position.copy(cameraTarget).add(sunOffset);
  dirLight.target.position.copy(cameraTarget);
  dirLight.castShadow = true;
  dirLight.shadow.mapSize.set(2048, 2048);
  dirLight.shadow.camera.near = 2;
  dirLight.shadow.camera.far = 96;
  const shadowSpan = 16;
  dirLight.shadow.camera.left = -shadowSpan;
  dirLight.shadow.camera.right = shadowSpan;
  dirLight.shadow.camera.top = shadowSpan;
  dirLight.shadow.camera.bottom = -shadowSpan;
  dirLight.shadow.bias = -0.0005;
  dirLight.shadow.normalBias = 0.025;
  scene.add(dirLight);
  scene.add(dirLight.target);

  const rimLight = new THREE.DirectionalLight(0x7dd3fc, 0.45);
  rimLight.position.set(-18, 14, -20);
  scene.add(rimLight);

  // Dynamic animation registries
  const frameUpdaters: Array<(t: number, dt: number, pulse: number, reduced: boolean) => void> = [];
  const propVisuals: PropVisualEntry[] = [];
  const raycastHitboxes: THREE.Object3D[] = [];
  const floorPianoKeys: FloorPianoKeyVisual[] = [];
  const uprightPianoKeys: UprightPianoKeyVisual[] = [];
  const ladderVisuals: LadderVisual[] = [];
  const cornerBeaconMats: Array<{ islandIndex: number; mat: THREE.MeshStandardMaterial }> = [];
  let deployLeverTriggerTime = -10;
  let performancePose: PerformancePose | null = null;
  let strumKick = 0;

  // Pool of 14 reusable floating 3D voxel eighth-note particles
  const notePalette = ['#fbbf24', '#f472b6', '#38bdf8', '#34d399', '#a78bfa'];
  const noteMats = notePalette.map((hex) =>
    vf.mat(hex, {
      emissive: hex,
      emissiveIntensity: 0.85,
      roughness: 0.24,
      metalness: 0.1,
    }),
  );
  const noteParticles: MusicNoteParticle[] = [];
  let notePoolCursor = 0;
  let noteSeedCounter = 0;

  for (let n = 0; n < 14; n++) {
    const nGroup = new THREE.Group();
    nGroup.visible = false;
    const nMat = noteMats[n % noteMats.length];
    const head = vf.box(nGroup, 0.115, 0.082, 0.062, -0.026, 0, 0, nMat, false, false);
    head.rotation.z = 0.22;
    vf.box(nGroup, 0.034, 0.23, 0.034, 0.024, 0.032, 0, nMat, false, false);
    const flag = vf.box(nGroup, 0.098, 0.046, 0.034, 0.064, 0.205, 0, nMat, false, false);
    flag.rotation.z = -0.38;
    scene.add(nGroup);
    noteParticles.push({
      group: nGroup,
      active: false,
      age: 0,
      duration: 1.3,
      originX: 0,
      originY: 0,
      originZ: 0,
      phase: n * 0.85,
      swayRadius: 0.18,
      spinDir: n % 2 === 0 ? 1 : -1,
    });
  }

  const spawnMusicNotes = (wx: number, wy: number, wz: number, count = 2): void => {
    for (let i = 0; i < count; i++) {
      const p = noteParticles[notePoolCursor];
      notePoolCursor = (notePoolCursor + 1) % noteParticles.length;
      noteSeedCounter += 1;
      const jx = (hash01(noteSeedCounter * 3.1) - 0.5) * 0.36;
      const jy = hash01(noteSeedCounter * 5.7) * 0.14;
      const jz = (hash01(noteSeedCounter * 7.3) - 0.5) * 0.36;
      p.active = true;
      p.age = 0;
      p.duration = 1.3;
      p.originX = wx + jx;
      p.originY = wy + jy;
      p.originZ = wz + jz;
      p.phase = hash01(noteSeedCounter * 11.3) * Math.PI * 2;
      p.swayRadius = 0.14 + hash01(noteSeedCounter * 13.7) * 0.12;
      p.spinDir = noteSeedCounter % 2 === 0 ? 1 : -1;
      p.group.position.set(p.originX, p.originY, p.originZ);
      p.group.rotation.set(0, Math.PI * 0.25, 0);
      p.group.scale.setScalar(0.01);
      p.group.visible = true;
    }
  };

  // Build ambient background voxel clouds & stars along trajectory
  const bgGroup = new THREE.Group();
  scene.add(bgGroup);
  const cloudMat = vf.mat(0xf4f1ff, { roughness: 0.9, metalness: 0.0, transparent: true, opacity: 0.82 });
  const starColors = [0xfde68a, 0xa5f3fc, 0xc4b5fd, 0xfdba74];

  const cloudCount = Math.max(12, islands.length * 2);
  for (let c = 0; c < cloudCount; c++) {
    const anchorIsland = islands[c % Math.max(1, islands.length)];
    const base = anchorIsland ? anchorIsland.center : [0, 0, 0];
    const side = c % 2 === 0 ? -1 : 1;
    const cx = base[0] + side * (7.5 + hash01(c * 3 + 1) * 5.5);
    const cy = base[1] + 2.5 + hash01(c * 3 + 2) * 4.5;
    const cz = base[2] + (hash01(c * 3 + 3) - 0.5) * 9.0;

    const cloud = new THREE.Group();
    cloud.position.set(cx, cy, cz);
    vf.box(cloud, 2.2, 0.48, 1.2, 0, 0, 0, cloudMat, false, false);
    vf.box(cloud, 1.3, 0.42, 0.95, -0.35, 0.42, 0.05, cloudMat, false, false);
    vf.box(cloud, 0.95, 0.32, 0.85, 0.55, 0.36, -0.1, cloudMat, false, false);
    bgGroup.add(cloud);

    const phase = c * 1.17;
    const baseX = cx;
    const baseY = cy;
    frameUpdaters.push((t, _dt, _pulse, reduced) => {
      if (reduced) return;
      cloud.position.x = baseX + Math.sin(t * 0.28 + phase) * 0.65;
      cloud.position.y = baseY + Math.cos(t * 0.42 + phase) * 0.18;
    });
  }

  const starCount = Math.max(32, islands.length * 5);
  for (let s = 0; s < starCount; s++) {
    const anchorIsland = islands[s % Math.max(1, islands.length)];
    const base = anchorIsland ? anchorIsland.center : [0, 0, 0];
    const angle = hash01(s * 5 + 1) * Math.PI * 2;
    const radius = 8.0 + hash01(s * 5 + 2) * 8.5;
    const sx = base[0] + Math.cos(angle) * radius;
    const sy = base[1] - 2.0 + hash01(s * 5 + 3) * 9.0;
    const sz = base[2] + Math.sin(angle) * radius;
    const starColor = starColors[s % starColors.length];
    const sMat = vf.uniqueMat(starColor, {
      emissive: starColor,
      emissiveIntensity: 0.7,
      roughness: 0.3,
    });
    const szCube = 0.14 + hash01(s * 5 + 4) * 0.12;
    const star = vf.box(bgGroup, szCube, szCube, szCube, sx, sy, sz, sMat, false, false);
    star.rotation.set(0.6, 0.6, 0.4);
    const phase = s * 0.9;
    frameUpdaters.push((t, _dt, pulse, reduced) => {
      sMat.emissiveIntensity = 0.5 + (reduced ? 0.2 : 0.45 * (0.5 + 0.5 * Math.sin(t * 2.1 + phase))) + pulse * 0.35;
    });
  }

  // Helper to register an interactive PropHotspot visual + hitbox + floating diamond beacon
  const registerPropHotspot = (
    island: IslandSpec,
    prop: PropHotspot,
    islandGroup: THREE.Group,
    highlightMats: THREE.MeshStandardMaterial[],
    beaconHeight = 1.65,
    hitboxSize: [number, number, number] = [1.45, 1.9, 1.45],
    scalableRoot: THREE.Group | null = null,
  ): { entry: PropVisualEntry; root: THREE.Group } => {
    const root = new THREE.Group();
    root.position.set(prop.localPos[0], prop.localPos[1], prop.localPos[2]);
    islandGroup.add(root);

    const hitboxMat = vf.mat(0xffffff, { transparent: true, opacity: 0 });
    hitboxMat.depthWrite = false;
    const hitbox = vf.box(
      root,
      hitboxSize[0],
      hitboxSize[1],
      hitboxSize[2],
      0,
      0,
      0,
      hitboxMat,
      false,
      false,
    );

    const beaconColor =
      prop.kind === 'instrument'
        ? 0xfbbf24
        : prop.kind === 'portal'
          ? 0x38bdf8
          : prop.kind === 'overview'
            ? 0xfde68a
            : island.palette.glow;
    const beaconMat = vf.uniqueMat(beaconColor, {
      emissive: beaconColor,
      emissiveIntensity: 0.75,
      roughness: 0.25,
      metalness: 0.1,
    });
    const beacon = new THREE.Mesh(vf.boxGeo, beaconMat);
    beacon.scale.set(0.19, 0.19, 0.19);
    beacon.position.set(0, beaconHeight, 0);
    beacon.rotation.set(Math.PI * 0.25, Math.PI * 0.25, 0);
    root.add(beacon);

    const entry: PropVisualEntry = {
      islandIndex: island.index,
      island,
      prop,
      scalableRoot: scalableRoot ?? root,
      hitbox,
      beacon,
      beaconMat,
      baseBeaconY: beaconHeight,
      highlightMats,
      baseEmissive: highlightMats.map((m) => m.emissiveIntensity),
      pulseBoost: 0,
      hoverAmount: 0,
    };

    hitbox.userData = { propEntry: entry };
    raycastHitboxes.push(hitbox);
    propVisuals.push(entry);
    return { entry, root };
  };

  // Build generic voxel prop fallback if any custom island supplies unmapped prop IDs
  const buildFallbackPropModel = (
    root: THREE.Group,
    island: IslandSpec,
    prop: PropHotspot,
  ): THREE.MeshStandardMaterial[] => {
    const baseMat = vf.mat(island.palette.side, { roughness: 0.8 });
    const glowMat = vf.uniqueMat(island.palette.glow, {
      emissive: island.palette.glow,
      emissiveIntensity: 0.45,
      roughness: 0.35,
    });
    vf.box(root, 0.75, 0.18, 0.75, 0, 0, 0, baseMat);
    if (prop.kind === 'portal') {
      vf.box(root, 0.18, 1.35, 0.18, -0.35, 0.18, 0, baseMat);
      vf.box(root, 0.18, 1.35, 0.18, 0.35, 0.18, 0, baseMat);
      vf.box(root, 0.92, 0.18, 0.24, 0, 1.53, 0, baseMat);
      const coreMat = vf.uniqueMat(island.palette.glow, {
        emissive: island.palette.glow,
        emissiveIntensity: 0.65,
        transparent: true,
        opacity: 0.6,
      });
      vf.box(root, 0.52, 1.28, 0.08, 0, 0.2, 0, coreMat, false, false);
      return [glowMat, coreMat];
    }
    if (prop.kind === 'terminal') {
      vf.box(root, 0.56, 0.62, 0.44, 0, 0.18, 0, vf.mat(0x334155));
      vf.box(root, 0.46, 0.34, 0.05, 0, 0.36, 0.22, glowMat, false, false);
      return [glowMat];
    }
    vf.box(root, 0.44, 0.75, 0.44, 0, 0.18, 0, vf.mat(island.palette.accent));
    vf.box(root, 0.28, 0.28, 0.28, 0, 0.96, 0, glowMat);
    return [glowMat];
  };

  const cozyCamYaw = (px: number): number => clamp(-px * 0.11 + 0.26, -0.22, 0.68);

  const pickClearCorner = (island: IslandSpec, extraAvoid: Array<[number, number]> = []): [number, number] => {
    const [hx, hz] = island.halfSize;
    const candidates: Array<[number, number]> = [
      [-hx + 1.1, -hz + 1.1],
      [hx - 1.1, -hz + 1.1],
      [-hx + 1.1, hz - 1.1],
      [hx - 1.1, hz - 1.1],
    ];
    const avoid: Array<[number, number]> = island.props.map((p) => [p.localPos[0], p.localPos[2]]);
    avoid.push(...extraAvoid);
    if (island.index > 0 && island.index <= islands.length - 1) {
      const prev = getLadderSegment(islands, island.index - 1);
      avoid.push([prev.end[0] - island.center[0], prev.end[2] - island.center[2]]);
    }
    if (island.index >= 0 && island.index < islands.length - 1) {
      const next = getLadderSegment(islands, island.index);
      avoid.push([next.start[0] - island.center[0], next.start[2] - island.center[2]]);
    }
    let best = candidates[0];
    let bestMinDist = -1;
    for (const cand of candidates) {
      let minDist = 999;
      for (const a of avoid) {
        minDist = Math.min(minDist, Math.hypot(cand[0] - a[0], cand[1] - a[1]));
      }
      if (minDist > bestMinDist) {
        bestMinDist = minDist;
        best = cand;
      }
    }
    return best;
  };

  // Build bespoke set-pieces for all 8 personalized islands
  const buildIslandSetPieces = (island: IslandSpec, islandGroup: THREE.Group): Set<string> => {
    const handledPropIds = new Set<string>();
    const propById = new Map<string, PropHotspot>(island.props.map((p) => [p.id, p]));

    const buildOverviewSignpost = (targetIsland: IslandSpec, prop: PropHotspot): void => {
      handledPropIds.add(prop.id);
      const [sx, sy, sz] = prop.localPos;
      const signGroup = new THREE.Group();
      signGroup.position.set(sx, sy, sz);
      signGroup.rotation.y = clamp(-sx * 0.08 + 0.46, 0.24, 0.68);
      islandGroup.add(signGroup);

      const stoneBaseMat = vf.mat(0x64748b, { roughness: 0.82, metalness: 0.06 });
      const stoneStepMat = vf.mat(0x94a3b8, { roughness: 0.76, metalness: 0.08 });
      const postWoodMat = vf.mat(0x8b5a36, { roughness: 0.66 });
      const darkWoodMat = vf.mat(0x5c3622, { roughness: 0.7 });
      const boardFaceMat = vf.mat(0x1e2436, { roughness: 0.48, metalness: 0.08 });
      const accentTrimMat = vf.mat(targetIsland.palette.accent, {
        roughness: 0.46,
        metalness: 0.14,
      });
      const emblemMat = vf.uniqueMat(0xfef3c7, {
        emissive: 0xfbbf24,
        emissiveIntensity: 0.78,
        roughness: 0.22,
        metalness: 0.12,
      });
      const finialMat = vf.uniqueMat(0xfde68a, {
        emissive: 0xf59e0b,
        emissiveIntensity: 0.88,
        roughness: 0.2,
        metalness: 0.25,
      });

      // Stepped stone voxel base (0.56 x 0.14 x 0.56 + upper step)
      vf.box(signGroup, 0.56, 0.14, 0.56, 0, 0, 0, stoneBaseMat);
      vf.box(signGroup, 0.38, 0.08, 0.38, 0, 0.14, 0, stoneStepMat);

      // Warm wooden vertical post (0.14 x 1.18 x 0.14) + mounting collar
      vf.box(signGroup, 0.14, 1.18, 0.14, 0, 0.22, 0, postWoodMat);
      vf.box(signGroup, 0.2, 0.1, 0.18, 0, 0.94, 0.02, darkWoodMat);

      // Angled/framed signboard plaque (0.82 x 0.52 x 0.12) trimmed in island.palette.accent
      const plaqueGroup = new THREE.Group();
      plaqueGroup.position.set(0, 0.99, 0.13);
      plaqueGroup.rotation.x = -0.15;
      signGroup.add(plaqueGroup);

      vf.box(plaqueGroup, 0.82, 0.52, 0.1, 0, -0.26, -0.01, accentTrimMat);
      vf.box(plaqueGroup, 0.82, 0.06, 0.02, 0, 0.2, 0.05, accentTrimMat);
      vf.box(plaqueGroup, 0.82, 0.06, 0.02, 0, -0.26, 0.05, accentTrimMat);
      vf.box(plaqueGroup, 0.06, 0.4, 0.02, -0.38, -0.2, 0.05, accentTrimMat);
      vf.box(plaqueGroup, 0.06, 0.4, 0.02, 0.38, -0.2, 0.05, accentTrimMat);
      vf.box(plaqueGroup, 0.7, 0.4, 0.01, 0, -0.2, 0.045, boardFaceMat);

      // Glowing cream/gold "i" voxel emblem (dot + stem) on the front face
      vf.box(plaqueGroup, 0.09, 0.082, 0.026, 0, 0.084, 0.063, emblemMat, false, false);
      vf.box(plaqueGroup, 0.126, 0.036, 0.024, -0.02, 0.004, 0.062, emblemMat, false, false);
      vf.box(plaqueGroup, 0.086, 0.124, 0.024, 0, -0.12, 0.062, emblemMat, false, false);
      vf.box(plaqueGroup, 0.16, 0.036, 0.024, 0, -0.156, 0.062, emblemMat, false, false);

      // Warm lantern/star finial on top of post
      vf.box(signGroup, 0.22, 0.045, 0.22, 0, 1.4, 0, darkWoodMat);
      vf.box(signGroup, 0.16, 0.18, 0.16, 0, 1.445, 0, finialMat, false, false);
      const starBurst = vf.box(signGroup, 0.145, 0.14, 0.145, 0, 1.465, 0, finialMat, false, false);
      starBurst.rotation.y = Math.PI * 0.25;
      vf.box(signGroup, 0.23, 0.04, 0.23, 0, 1.625, 0, darkWoodMat);
      vf.box(signGroup, 0.08, 0.065, 0.08, 0, 1.665, 0, finialMat, false, false);

      registerPropHotspot(
        targetIsland,
        prop,
        islandGroup,
        [emblemMat, finialMat],
        1.96,
        [1.35, 1.95, 1.35],
        signGroup,
      );
    };

    for (const prop of island.props) {
      if (prop.kind === 'overview') {
        buildOverviewSignpost(island, prop);
      }
    }

    if (
      island.id === 'ravenna-piano' ||
      island.id === 'piano-origin' ||
      (island.category === 'music' && island.index === 0)
    ) {
      // 1. Voxel Upright Piano + Bench + Classical Sheet Music Stand
      const pianoProp = propById.get('voxel-upright-piano');
      const px = pianoProp ? pianoProp.localPos[0] : -2.2;
      const py = pianoProp ? pianoProp.localPos[1] : 0;
      const pz = pianoProp ? pianoProp.localPos[2] : -2.0;
      const pianoGroup = new THREE.Group();
      pianoGroup.position.set(px, py, pz);
      pianoGroup.rotation.y = cozyCamYaw(px);
      islandGroup.add(pianoGroup);

      const woodDark = vf.mat(0x3b2316, { roughness: 0.58 });
      const woodTrim = vf.mat(0x5c3622, { roughness: 0.55 });
      const ivoryMat = vf.uniqueMat(0xfefcf6, {
        emissive: 0xffd28a,
        emissiveIntensity: 0.08,
        roughness: 0.35,
      });
      const ebonyMat = vf.mat(0x18181b, { roughness: 0.35 });
      const brassMat = vf.mat(0xf59e0b, { roughness: 0.3, metalness: 0.7 });

      vf.box(pianoGroup, 1.72, 1.32, 0.62, 0, 0, -0.12, woodDark);
      vf.box(pianoGroup, 1.8, 0.12, 0.7, 0, 1.32, -0.12, woodTrim);
      vf.box(pianoGroup, 1.66, 0.12, 0.46, 0, 0.68, 0.22, woodTrim);
      vf.box(pianoGroup, 0.1, 0.26, 0.48, -0.82, 0.68, 0.22, woodDark);
      vf.box(pianoGroup, 0.1, 0.26, 0.48, 0.82, 0.68, 0.22, woodDark);
      vf.box(pianoGroup, 0.07, 0.05, 0.14, -0.14, 0.02, 0.22, brassMat);
      vf.box(pianoGroup, 0.07, 0.05, 0.14, 0, 0.02, 0.22, brassMat);
      vf.box(pianoGroup, 0.07, 0.05, 0.14, 0.14, 0.02, 0.22, brassMat);
      vf.box(pianoGroup, 0.68, 0.32, 0.05, 0, 0.92, 0.16, ivoryMat);
      vf.box(pianoGroup, 0.48, 0.03, 0.06, 0, 1.12, 0.19, ebonyMat);
      vf.box(pianoGroup, 0.42, 0.03, 0.06, 0, 1.02, 0.19, ebonyMat);
      const uprightWhiteMats: THREE.MeshStandardMaterial[] = [ivoryMat];
      for (let k = 0; k < 11; k++) {
        const kx = -0.7 + k * 0.14;
        const uKeyMat = vf.uniqueMat(0xfefcf6, {
          emissive: 0xffd28a,
          emissiveIntensity: 0.08,
          roughness: 0.35,
        });
        const uKeyMesh = vf.box(pianoGroup, 0.115, 0.06, 0.34, kx, 0.8, 0.26, uKeyMat);
        uprightWhiteMats.push(uKeyMat);
        uprightPianoKeys.push({
          islandIndex: island.index,
          keyIndex: k,
          mesh: uKeyMesh,
          mat: uKeyMat,
          baseY: 0.83,
        });
        if (k !== 2 && k !== 6 && k < 10) {
          vf.box(pianoGroup, 0.07, 0.05, 0.2, kx + 0.07, 0.85, 0.19, ebonyMat);
        }
      }
      // Cushioned piano bench
      vf.box(pianoGroup, 0.92, 0.08, 0.38, 0, 0.42, 0.78, woodTrim);
      vf.box(pianoGroup, 0.86, 0.04, 0.34, 0, 0.5, 0.78, vf.mat(0x7f1d1d));
      for (const [bx, bz] of [
        [-0.38, 0.66],
        [0.38, 0.66],
        [-0.38, 0.9],
        [0.38, 0.9],
      ]) {
        vf.box(pianoGroup, 0.1, 0.42, 0.1, bx, 0, bz, woodDark);
      }
      // Classical sheet music stand beside bench
      const standGroup = new THREE.Group();
      standGroup.position.set(1.06, 0, 0.56);
      standGroup.rotation.y = -0.4;
      pianoGroup.add(standGroup);
      vf.box(standGroup, 0.36, 0.04, 0.1, 0, 0, 0, ebonyMat);
      vf.box(standGroup, 0.1, 0.04, 0.36, 0, 0, 0, ebonyMat);
      vf.box(standGroup, 0.05, 0.88, 0.05, 0, 0.04, 0, brassMat);
      const musicDesk = new THREE.Group();
      musicDesk.position.set(0, 0.92, 0);
      musicDesk.rotation.x = -0.36;
      standGroup.add(musicDesk);
      vf.box(musicDesk, 0.52, 0.34, 0.04, 0, 0, 0, woodTrim);
      vf.box(musicDesk, 0.44, 0.28, 0.03, 0, 0.03, 0.03, ivoryMat);
      vf.box(musicDesk, 0.34, 0.025, 0.035, 0, 0.18, 0.04, ebonyMat);
      vf.box(musicDesk, 0.3, 0.025, 0.035, 0, 0.1, 0.04, ebonyMat);

      if (pianoProp) {
        handledPropIds.add(pianoProp.id);
        registerPropHotspot(
          island,
          pianoProp,
          islandGroup,
          uprightWhiteMats,
          1.78,
          [2.1, 1.8, 1.6],
          pianoGroup,
        );
      }

      // 2. Giant 7-Key Walkable & Clickable Floor Piano
      const floorProps = island.props.filter(
        (p) => p.id.includes('floor') || (p.instrument === 'piano' && p.id !== 'voxel-upright-piano'),
      );
      for (const fp of floorProps) handledPropIds.add(fp.id);

      const keyPitch = 0.54;
      let floorCenterX = -0.78;
      let floorZ = 2.15;
      if (floorProps.length > 0) {
        const avgX = floorProps.reduce((acc, p) => acc + p.localPos[0], 0) / floorProps.length;
        const avgZ = floorProps.reduce((acc, p) => acc + p.localPos[2], 0) / floorProps.length;
        floorCenterX = clamp(avgX, -(island.halfSize[0] - 2.2), island.halfSize[0] - 2.2);
        floorZ = clamp(avgZ, -(island.halfSize[1] - 1.05), island.halfSize[1] - 1.05);
      }
      const floorOriginX = floorCenterX - 3 * keyPitch;
      const keyLabels = ['C4', 'D4', 'E4', 'G4', 'A4', 'C5', 'D5'];
      const frameBedMat = vf.mat(0x27201c, { roughness: 0.7 });
      vf.box(
        islandGroup,
        7 * keyPitch + 0.24,
        0.05,
        1.54,
        floorCenterX,
        0,
        floorZ,
        frameBedMat,
      );

      const assignedKeyForProp = new Map<number, PropHotspot>();
      for (const fp of floorProps) {
        let bestK = 3;
        let bestD = 999;
        for (let k = 0; k < 7; k++) {
          const d = Math.abs(floorOriginX + k * keyPitch - fp.localPos[0]);
          if (d < bestD && !assignedKeyForProp.has(k)) {
            bestD = d;
            bestK = k;
          }
        }
        assignedKeyForProp.set(bestK, fp);
      }

      const basePianoProp: PropHotspot = floorProps[0] ??
        pianoProp ?? {
          id: 'piano-floor-synth',
          label: 'Floor Piano Tile',
          actionHint: 'Play piano note',
          localPos: [floorCenterX, 0, floorZ],
          kind: 'instrument',
          instrument: 'piano',
          noteIndex: 0,
        };

      for (let k = 0; k < 7; k++) {
        const localX = floorOriginX + k * keyPitch;
        const keyMat = vf.uniqueMat(0xfffdf7, {
          roughness: 0.32,
          metalness: 0.04,
          emissive: 0xffa94d,
          emissiveIntensity: 0.04,
        });
        const baseY = 0.05;
        const keyMesh = vf.box(islandGroup, 0.48, 0.11, 1.36, localX, baseY, floorZ, keyMat);
        const matchedDataProp = assignedKeyForProp.get(k);

        const walkProp: PropHotspot = matchedDataProp
          ? { ...matchedDataProp, instrument: 'piano', noteIndex: matchedDataProp.noteIndex ?? k }
          : {
              ...basePianoProp,
              id: `floor-piano-tile-${k}`,
              label: `Floor Piano Key · ${keyLabels[k]}`,
              actionHint: `Play ${keyLabels[k]} note`,
              localPos: [localX, 0, floorZ],
              kind: 'instrument',
              instrument: 'piano',
              noteIndex: k,
            };

        const fkEntry: FloorPianoKeyVisual = {
          noteIndex: k,
          worldX: island.center[0] + localX,
          worldZ: island.center[2] + floorZ,
          halfW: 0.27,
          halfD: 0.72,
          mesh: keyMesh,
          mat: keyMat,
          baseY: baseY + 0.055,
          depress: 0,
          prop: walkProp,
        };
        floorPianoKeys.push(fkEntry);

        const clickEntry: PropVisualEntry = {
          islandIndex: island.index,
          island,
          prop: matchedDataProp ?? walkProp,
          scalableRoot: null,
          hitbox: keyMesh,
          beacon: keyMesh,
          beaconMat: keyMat,
          baseBeaconY: fkEntry.baseY,
          highlightMats: [keyMat],
          baseEmissive: [0.04],
          pulseBoost: 0,
          hoverAmount: 0,
        };
        keyMesh.userData = { propEntry: clickEntry, floorKey: fkEntry };
        raycastHitboxes.push(keyMesh);
        propVisuals.push(clickEntry);
      }

      const blackMat = vf.mat(0x1c1917, { roughness: 0.35, metalness: 0.12 });
      for (const k of [0, 1, 3, 4, 5]) {
        const bx = floorOriginX + (k + 0.5) * keyPitch;
        vf.box(islandGroup, 0.29, 0.16, 0.8, bx, 0.07, floorZ - 0.25, blackMat);
      }

      // 3. Colorful 60s-90s Vinyl Record Crate + Dark-Side Rainbow Prism + Spinning LP
      const vinylProp = propById.get('vinyl-crate-60s-90s') ?? propById.get('origin-memory-plaque');
      const vx = vinylProp ? vinylProp.localPos[0] : 2.1;
      const vy = vinylProp ? vinylProp.localPos[1] : 0;
      const vz = vinylProp ? vinylProp.localPos[2] : 1.9;
      const crateGroup = new THREE.Group();
      crateGroup.position.set(vx, vy, vz);
      crateGroup.rotation.y = cozyCamYaw(vx);
      islandGroup.add(crateGroup);

      const crateWood = vf.mat(0xa16207, { roughness: 0.74 });
      const crateDark = vf.mat(0x713f12, { roughness: 0.78 });
      vf.box(crateGroup, 1.04, 0.08, 0.82, 0, 0, 0, crateDark);
      for (const hOff of [0.1, 0.26, 0.42]) {
        vf.box(crateGroup, 1.04, 0.1, 0.06, 0, hOff, -0.38, crateWood);
        vf.box(crateGroup, 1.04, 0.1, 0.06, 0, hOff, 0.38, crateWood);
        vf.box(crateGroup, 0.06, 0.1, 0.82, -0.49, hOff, 0, crateWood);
        vf.box(crateGroup, 0.06, 0.1, 0.82, 0.49, hOff, 0, crateWood);
      }
      const sleeveColors = [0xef4444, 0x38bdf8, 0xfacc15, 0xa855f7, 0x22c55e, 0xf97316];
      for (let r = 0; r < sleeveColors.length; r++) {
        const sm = vf.mat(sleeveColors[r], { roughness: 0.45 });
        const slv = vf.box(crateGroup, 0.72, 0.68, 0.04, (r - 2.5) * 0.05, 0.12, -0.22 + r * 0.085, sm);
        slv.rotation.x = -0.14 + (r % 2) * 0.05;
      }

      // Front-leaning matte-black sleeve with tiny Dark-Side rainbow prism
      const prismSleeve = new THREE.Group();
      prismSleeve.position.set(-0.08, 0.1, 0.47);
      prismSleeve.rotation.x = -0.22;
      crateGroup.add(prismSleeve);
      vf.box(prismSleeve, 0.68, 0.68, 0.045, 0, 0, 0, vf.mat(0x0f172a, { roughness: 0.4 }));
      const prismGlow = vf.uniqueMat(0xf8fafc, {
        emissive: 0xffffff,
        emissiveIntensity: 0.85,
        roughness: 0.2,
      });
      const rayIn = vf.box(prismSleeve, 0.24, 0.024, 0.02, -0.18, 0.31, 0.028, prismGlow, false, false);
      rayIn.rotation.z = 0.22;
      // Voxel triangle prism
      vf.box(prismSleeve, 0.16, 0.032, 0.024, 0, 0.27, 0.03, prismGlow, false, false);
      vf.box(prismSleeve, 0.11, 0.06, 0.024, 0, 0.3, 0.03, prismGlow, false, false);
      vf.box(prismSleeve, 0.05, 0.05, 0.024, 0, 0.36, 0.03, prismGlow, false, false);
      const rainbowHex = [0xef4444, 0xf97316, 0xfacc15, 0x22c55e, 0x38bdf8, 0xa855f7];
      const rainbowMats: THREE.MeshStandardMaterial[] = [prismGlow];
      for (let rb = 0; rb < rainbowHex.length; rb++) {
        const rm = vf.uniqueMat(rainbowHex[rb], {
          emissive: rainbowHex[rb],
          emissiveIntensity: 0.9,
          roughness: 0.2,
        });
        rainbowMats.push(rm);
        const beam = vf.box(
          prismSleeve,
          0.23,
          0.02,
          0.02,
          0.18,
          0.37 - rb * 0.024,
          0.028,
          rm,
          false,
          false,
        );
        beam.rotation.z = -0.14 - rb * 0.03;
      }

      // Spinning angled vinyl LP disc rising from crate
      const vinylDiscPivot = new THREE.Group();
      vinylDiscPivot.position.set(0.32, 0.84, 0.06);
      vinylDiscPivot.rotation.x = 0.38;
      vinylDiscPivot.rotation.z = -0.24;
      crateGroup.add(vinylDiscPivot);
      const lpMesh = new THREE.Mesh(
        vf.circleGeo,
        vf.mat(0x111827, { roughness: 0.22, metalness: 0.35 }),
      );
      lpMesh.scale.set(0.84, 0.84, 1);
      vinylDiscPivot.add(lpMesh);
      vf.box(vinylDiscPivot, 0.18, 0.18, 0.025, 0, -0.09, 0.01, vf.mat(0xdc2626), false, false);
      vf.box(vinylDiscPivot, 0.05, 0.05, 0.035, 0, -0.025, 0.015, brassMat, false, false);
      frameUpdaters.push((t, _dt, _pulse, reduced) => {
        if (!reduced) {
          vinylDiscPivot.rotation.z = t * 1.9;
        }
      });

      if (vinylProp) {
        handledPropIds.add(vinylProp.id);
        registerPropHotspot(island, vinylProp, islandGroup, rainbowMats, 1.55, [1.5, 1.7, 1.5], crateGroup);
      }

      // 4. Ravenna Byzantine Mosaic Corner Accent
      const [mcx, mcz] = pickClearCorner(island, [[floorCenterX, floorZ]]);
      const mosaic = new THREE.Group();
      mosaic.position.set(mcx, 0, mcz);
      islandGroup.add(mosaic);
      const mGold = vf.uniqueMat(0xf59e0b, { emissive: 0xfbbf24, emissiveIntensity: 0.42, roughness: 0.3, metalness: 0.5 });
      const mTeal = vf.mat(0x0d9488, { roughness: 0.4 });
      const mCobalt = vf.mat(0x1d4ed8, { roughness: 0.4 });
      const mTerra = vf.mat(0xea580c, { roughness: 0.55 });
      const mIvory = vf.mat(0xfef3c7, { roughness: 0.5 });
      vf.box(mosaic, 1.44, 0.024, 1.44, 0, 0, 0, mTerra, false, true);
      vf.box(mosaic, 1.24, 0.03, 1.24, 0, 0, 0, mCobalt, false, true);
      vf.box(mosaic, 0.96, 0.036, 0.96, 0, 0, 0, mIvory, false, true);
      for (let tx = -1; tx <= 1; tx++) {
        for (let tz = -1; tz <= 1; tz++) {
          const matChoice = tx === 0 && tz === 0 ? mGold : (Math.abs(tx) + Math.abs(tz)) % 2 === 1 ? mTeal : mGold;
          vf.box(mosaic, 0.24, 0.046, 0.24, tx * 0.28, 0, tz * 0.28, matChoice, false, true);
        }
      }
    } else if (
      island.id === 'hs-physicsnova' ||
      island.id === 'hs-physics-web' ||
      island.category === 'web'
    ) {
      const oak = vf.mat(0xb07d4f, { roughness: 0.68 });
      const frameSteel = vf.mat(0x475569, { roughness: 0.4, metalness: 0.55 });

      // 1. Projectile Motion & Swinging Pendulum Lab Bench (projectile-lab-rig)
      const rigProp = propById.get('projectile-lab-rig') ?? propById.get('newtons-cradle-prop');
      const rx = rigProp ? rigProp.localPos[0] : 2.1;
      const ry = rigProp ? rigProp.localPos[1] : 0;
      const rz = rigProp ? rigProp.localPos[2] : -1.8;
      const benchGroup = new THREE.Group();
      benchGroup.position.set(rx, ry, rz);
      benchGroup.rotation.y = cozyCamYaw(rx);
      islandGroup.add(benchGroup);

      const chromeMat = vf.uniqueMat(0xe2e8f0, {
        roughness: 0.18,
        metalness: 0.82,
        emissive: 0x38bdf8,
        emissiveIntensity: 0.14,
      });
      const trajDotMat = vf.uniqueMat(0x22d3ee, {
        emissive: 0x22d3ee,
        emissiveIntensity: 0.85,
        roughness: 0.2,
      });
      const projBallMat = vf.uniqueMat(0xfbbf24, {
        emissive: 0xf59e0b,
        emissiveIntensity: 0.95,
        roughness: 0.2,
      });

      vf.box(benchGroup, 1.92, 0.1, 1.04, 0, 0.68, 0, oak);
      for (const [lx, lz] of [
        [-0.82, -0.4],
        [0.82, -0.4],
        [-0.82, 0.4],
        [0.82, 0.4],
      ]) {
        vf.box(benchGroup, 0.1, 0.68, 0.1, lx, 0, lz, frameSteel);
      }

      // Left half: brass spring launcher + parabolic glowing trajectory dots + arcing projectile ball
      vf.box(benchGroup, 0.24, 0.08, 0.22, -0.74, 0.78, 0.12, frameSteel);
      const barrel = vf.box(
        benchGroup,
        0.24,
        0.09,
        0.09,
        -0.68,
        0.86,
        0.12,
        vf.mat(0xd97706, { metalness: 0.6, roughness: 0.3 }),
      );
      barrel.rotation.z = 0.62;
      vf.box(benchGroup, 0.22, 0.05, 0.22, 0.04, 0.78, 0.12, vf.mat(0x0f172a));
      for (let d = 0; d < 7; d++) {
        const u = (d + 1) / 8;
        const dx = -0.62 + u * 0.66;
        const dy = 0.88 + 0.56 * 4 * u * (1 - u);
        vf.box(benchGroup, 0.05, 0.05, 0.05, dx, dy, 0.12, trajDotMat, false, false);
      }
      const projBall = new THREE.Mesh(vf.sphereGeo, projBallMat);
      projBall.scale.setScalar(0.13);
      projBall.position.set(-0.3, 1.38, 0.12);
      benchGroup.add(projBall);

      // Right half: 5-ball Swinging Newton's Cradle
      const cradleX = 0.46;
      vf.box(benchGroup, 0.86, 0.07, 0.52, cradleX, 0.78, -0.04, vf.mat(0x1e293b));
      for (const [ax, az] of [
        [cradleX - 0.36, -0.22],
        [cradleX + 0.36, -0.22],
        [cradleX - 0.36, 0.14],
        [cradleX + 0.36, 0.14],
      ]) {
        vf.box(benchGroup, 0.05, 0.64, 0.05, ax, 0.85, az, frameSteel);
      }
      vf.box(benchGroup, 0.78, 0.05, 0.05, cradleX, 1.46, -0.22, frameSteel);
      vf.box(benchGroup, 0.78, 0.05, 0.05, cradleX, 1.46, 0.14, frameSteel);

      const pivots: THREE.Group[] = [];
      for (let b = 0; b < 5; b++) {
        const pivot = new THREE.Group();
        pivot.position.set(cradleX + (b - 2) * 0.13, 1.46, -0.04);
        benchGroup.add(pivot);
        vf.box(pivot, 0.022, 0.36, 0.022, 0, -0.36, 0, frameSteel, false, false);
        const ball = new THREE.Mesh(vf.sphereGeo, chromeMat);
        ball.scale.setScalar(0.13);
        ball.position.set(0, -0.4, 0);
        pivot.add(ball);
        pivots.push(pivot);
      }

      frameUpdaters.push((t, _dt, pulse, reduced) => {
        const swing = reduced ? 0.22 : Math.sin(t * 4.2) * 0.54;
        pivots[0].rotation.z = swing < 0 ? swing : 0;
        pivots[4].rotation.z = swing > 0 ? swing : 0;
        const u = reduced ? 0.45 : (t * 0.78) % 1;
        projBall.position.x = -0.62 + u * 0.66;
        projBall.position.y = 0.88 + 0.56 * 4 * u * (1 - u);
        projBallMat.emissiveIntensity = 0.85 + pulse * 0.5;
      });

      if (rigProp) {
        handledPropIds.add(rigProp.id);
        registerPropHotspot(
          island,
          rigProp,
          islandGroup,
          [projBallMat, trajDotMat, chromeMat],
          1.86,
          [2.0, 1.9, 1.4],
          benchGroup,
        );
      }

      // 2. Michelson Interferometer Laser Table (michelson-laser-table)
      const laserProp = propById.get('michelson-laser-table');
      const lx = laserProp ? laserProp.localPos[0] : -2.0;
      const ly = laserProp ? laserProp.localPos[1] : 0;
      const lz = laserProp ? laserProp.localPos[2] : -1.7;
      const laserGroup = new THREE.Group();
      laserGroup.position.set(lx, ly, lz);
      laserGroup.rotation.y = cozyCamYaw(lx) * 0.5;
      islandGroup.add(laserGroup);

      const breadboardMat = vf.mat(0x1e293b, { roughness: 0.35, metalness: 0.65 });
      vf.box(laserGroup, 1.54, 0.12, 1.54, 0, 0.66, 0, breadboardMat);
      for (const [plx, plz] of [
        [-0.62, -0.62],
        [0.62, -0.62],
        [-0.62, 0.62],
        [0.62, 0.62],
      ]) {
        vf.box(laserGroup, 0.12, 0.66, 0.12, plx, 0, plz, frameSteel);
      }
      // Laser emitter (-X), two end mirrors (+X, -Z), interference screen (+Z), 45° beam-splitter cube
      vf.box(laserGroup, 0.28, 0.16, 0.16, -0.56, 0.78, 0, vf.mat(0x0f172a));
      const mirrorMat = vf.mat(0xe2e8f0, { roughness: 0.1, metalness: 0.92 });
      vf.box(laserGroup, 0.06, 0.24, 0.26, 0.58, 0.78, 0, mirrorMat);
      vf.box(laserGroup, 0.26, 0.24, 0.06, 0, 0.78, -0.58, mirrorMat);
      vf.box(laserGroup, 0.3, 0.26, 0.06, 0, 0.78, 0.58, vf.mat(0x0f172a));

      const splitterMat = vf.uniqueMat(0x67e8f9, {
        emissive: 0x22d3ee,
        emissiveIntensity: 0.7,
        transparent: true,
        opacity: 0.72,
        roughness: 0.12,
      });
      const splitterCube = vf.box(laserGroup, 0.22, 0.22, 0.22, 0, 0.78, 0, splitterMat, false, false);
      splitterCube.rotation.y = Math.PI * 0.25;

      const cyanBeamMat = vf.uniqueMat(0x22d3ee, {
        emissive: 0x22d3ee,
        emissiveIntensity: 1.05,
        roughness: 0.15,
      });
      const emeraldBeamMat = vf.uniqueMat(0x34d399, {
        emissive: 0x10b981,
        emissiveIntensity: 1.05,
        roughness: 0.15,
      });
      // Crossed cyan & emerald laser beams meeting at the 45° beam-splitter cube
      vf.box(laserGroup, 1.02, 0.04, 0.04, 0.05, 0.87, 0, cyanBeamMat, false, false);
      vf.box(laserGroup, 0.04, 0.04, 1.12, 0, 0.87, 0, emeraldBeamMat, false, false);
      vf.box(laserGroup, 0.14, 0.14, 0.025, 0, 0.84, 0.54, emeraldBeamMat, false, false);

      frameUpdaters.push((t, _dt, pulse, reduced) => {
        const osc = reduced ? 0.85 : 0.75 + 0.35 * Math.sin(t * 5.4);
        cyanBeamMat.emissiveIntensity = osc + pulse * 0.45;
        emeraldBeamMat.emissiveIntensity = (reduced ? 0.85 : 0.75 + 0.35 * Math.cos(t * 5.4)) + pulse * 0.45;
        splitterMat.emissiveIntensity = 0.55 + pulse * 0.5;
      });

      if (laserProp) {
        handledPropIds.add(laserProp.id);
        registerPropHotspot(
          island,
          laserProp,
          islandGroup,
          [cyanBeamMat, emeraldBeamMat, splitterMat],
          1.62,
          [1.7, 1.8, 1.7],
          laserGroup,
        );
      }

      // 3. PhysicsNova Web Simulator Monitor Desk (physicsnova-portal)
      const simProp = propById.get('physicsnova-portal') ?? propById.get('crt-physics-terminal');
      const sx = simProp ? simProp.localPos[0] : 2.0;
      const sy = simProp ? simProp.localPos[1] : 0;
      const sz = simProp ? simProp.localPos[2] : 2.0;
      const simGroup = new THREE.Group();
      simGroup.position.set(sx, sy, sz);
      simGroup.rotation.y = cozyCamYaw(sx);
      islandGroup.add(simGroup);

      const bezelMat = vf.mat(0x1e293b, { roughness: 0.4 });
      const canvasMat = vf.mat(0x081c24, { roughness: 0.22 });
      const curveMat = vf.uniqueMat(0x22d3ee, {
        emissive: 0x22d3ee,
        emissiveIntensity: 0.92,
        roughness: 0.2,
      });
      const accentCurveMat = vf.uniqueMat(0xfbbf24, {
        emissive: 0xf59e0b,
        emissiveIntensity: 0.8,
        roughness: 0.2,
      });

      vf.box(simGroup, 1.56, 0.1, 0.96, 0, 0.66, 0, oak);
      for (const [dlx, dlz] of [
        [-0.64, -0.36],
        [0.64, -0.36],
        [-0.64, 0.36],
        [0.64, 0.36],
      ]) {
        vf.box(simGroup, 0.1, 0.66, 0.1, dlx, 0, dlz, frameSteel);
      }
      vf.box(simGroup, 0.36, 0.05, 0.26, 0, 0.76, -0.1, bezelMat);
      vf.box(simGroup, 0.1, 0.18, 0.08, 0, 0.81, -0.12, bezelMat);
      vf.box(simGroup, 1.24, 0.74, 0.07, 0, 0.94, -0.1, bezelMat);
      vf.box(simGroup, 1.12, 0.62, 0.025, 0, 1.0, -0.055, canvasMat);
      vf.box(simGroup, 1.12, 0.06, 0.03, 0, 1.56, -0.05, curveMat, false, false);
      vf.box(simGroup, 0.64, 0.04, 0.22, -0.08, 0.76, 0.24, vf.mat(0xcbd5e1));
      vf.box(simGroup, 0.12, 0.04, 0.16, 0.42, 0.76, 0.24, vf.mat(0xcbd5e1));

      const curveNodes: THREE.Mesh[] = [];
      for (let w = 0; w < 11; w++) {
        const dot = vf.box(
          simGroup,
          0.065,
          0.065,
          0.03,
          (w - 5) * 0.092,
          1.24,
          -0.035,
          w % 3 === 0 ? accentCurveMat : curveMat,
          false,
          false,
        );
        curveNodes.push(dot);
      }
      frameUpdaters.push((t, _dt, pulse, reduced) => {
        for (let w = 0; w < curveNodes.length; w++) {
          const s = reduced ? Math.sin(w * 0.55) : Math.sin(t * 4.4 + w * 0.58);
          curveNodes[w].position.y = 1.25 + s * 0.16;
          curveNodes[w].scale.y = 1 + pulse * 0.5;
        }
      });

      if (simProp) {
        handledPropIds.add(simProp.id);
        registerPropHotspot(
          island,
          simProp,
          islandGroup,
          [curveMat, accentCurveMat],
          1.92,
          [1.7, 1.9, 1.4],
          simGroup,
        );
      }
    } else if (island.id === 'covid-guitar') {
      // Cozy studio rug
      const rugOuter = vf.mat(0x9f3e36, { roughness: 0.92 });
      const rugInner = vf.mat(0xe7c8a9, { roughness: 0.92 });
      const rugPattern = vf.mat(0xd97757, { roughness: 0.9 });
      vf.box(islandGroup, 5.2, 0.026, 5.2, -0.3, 0, -0.1, rugOuter, false, true);
      vf.box(islandGroup, 4.2, 0.032, 4.2, -0.3, 0, -0.1, rugInner, false, true);
      vf.box(islandGroup, 2.5, 0.036, 2.5, -0.3, 0, -0.1, rugPattern, false, true);

      const standMat = vf.mat(0x1e293b, { roughness: 0.5 });

      // 1. Sunburst/Red Voxel Electric Guitar on Stand (voxel-guitar-stand)
      const gProp = propById.get('voxel-guitar-stand');
      const gx = gProp ? gProp.localPos[0] : -2.3;
      const gy = gProp ? gProp.localPos[1] : 0;
      const gz = gProp ? gProp.localPos[2] : -1.8;
      const gGroup = new THREE.Group();
      gGroup.position.set(gx, gy, gz);
      gGroup.rotation.y = cozyCamYaw(gx);
      islandGroup.add(gGroup);

      const bodyMat = vf.uniqueMat(0xdc2626, {
        emissive: 0xf97316,
        emissiveIntensity: 0.18,
        roughness: 0.28,
        metalness: 0.16,
      });
      const sunburstCore = vf.uniqueMat(0xf59e0b, {
        emissive: 0xfbbf24,
        emissiveIntensity: 0.22,
        roughness: 0.3,
      });
      const mapleMat = vf.mat(0xf3d5a5, { roughness: 0.55 });
      const guardMat = vf.mat(0xfafaf9, { roughness: 0.35 });

      vf.box(gGroup, 0.72, 0.07, 0.62, 0, 0, 0, standMat);
      vf.box(gGroup, 0.08, 0.95, 0.08, 0, 0.07, -0.16, standMat);
      const guitarTilt = new THREE.Group();
      guitarTilt.position.set(0, 0.16, 0.04);
      guitarTilt.rotation.x = -0.22;
      gGroup.add(guitarTilt);
      vf.box(guitarTilt, 0.64, 0.68, 0.14, 0, 0.08, 0, bodyMat);
      vf.box(guitarTilt, 0.38, 0.42, 0.146, 0, 0.2, 0, sunburstCore);
      vf.box(guitarTilt, 0.48, 0.24, 0.14, 0, 0.72, 0, bodyMat);
      vf.box(guitarTilt, 0.32, 0.36, 0.03, 0.07, 0.24, 0.08, guardMat);
      vf.box(guitarTilt, 0.13, 0.78, 0.08, 0, 0.92, 0, mapleMat);
      vf.box(guitarTilt, 0.18, 0.24, 0.08, 0.02, 1.68, 0, bodyMat);

      if (gProp) {
        handledPropIds.add(gProp.id);
        registerPropHotspot(
          island,
          gProp,
          islandGroup,
          [bodyMat, sunburstCore],
          2.05,
          [1.45, 1.95, 1.45],
          gGroup,
        );
      }

      // 2. Warm Glowing Tube Amplifier + Home Condenser Mic (warm-tube-amp)
      const ampProp = propById.get('warm-tube-amp');
      const ax = ampProp ? ampProp.localPos[0] : -2.2;
      const ay = ampProp ? ampProp.localPos[1] : 0;
      const az = ampProp ? ampProp.localPos[2] : 1.6;
      const ampGroup = new THREE.Group();
      ampGroup.position.set(ax, ay, az);
      ampGroup.rotation.y = cozyCamYaw(ax);
      islandGroup.add(ampGroup);

      const cabMat = vf.mat(0x292524, { roughness: 0.78 });
      const tweedMat = vf.mat(0x78593a, { roughness: 0.85 });
      const tubeMat = vf.uniqueMat(0xff922b, {
        emissive: 0xff7b00,
        emissiveIntensity: 0.95,
        roughness: 0.2,
      });
      const overdriveJewelMat = vf.uniqueMat(0xffedd5, {
        emissive: 0xff6b00,
        emissiveIntensity: 0.7,
        roughness: 0.16,
      });

      vf.box(ampGroup, 1.22, 0.96, 0.68, -0.12, 0, 0, cabMat);
      vf.box(ampGroup, 1.04, 0.56, 0.06, -0.12, 0.12, 0.33, tweedMat);
      vf.box(
        ampGroup,
        1.04,
        0.18,
        0.06,
        -0.12,
        0.72,
        0.33,
        vf.mat(0xd97706, { metalness: 0.5, roughness: 0.35 }),
      );
      vf.box(ampGroup, 0.075, 0.075, 0.045, -0.52, 0.77, 0.365, overdriveJewelMat, false, false);
      for (const txOff of [-0.42, -0.12, 0.18]) {
        vf.box(ampGroup, 0.12, 0.22, 0.12, txOff, 0.96, -0.08, tubeMat);
      }
      const vuBars: THREE.Mesh[] = [];
      const vuMats: THREE.MeshStandardMaterial[] = [];
      for (let b = 0; b < 6; b++) {
        const c = b < 4 ? 0x4ade80 : b === 4 ? 0xfacc15 : 0xf87171;
        const vm = vf.uniqueMat(c, { emissive: c, emissiveIntensity: 0.85, roughness: 0.25 });
        const bar = vf.box(
          ampGroup,
          0.11,
          0.18,
          0.04,
          -0.12 + (b - 2.5) * 0.15,
          0.22,
          0.37,
          vm,
          false,
          false,
        );
        vuBars.push(bar);
        vuMats.push(vm);
      }
      // Home Condenser Microphone on boom stand next to tube amp
      const micMetal = vf.mat(0xcbd5e1, { roughness: 0.28, metalness: 0.78 });
      vf.box(ampGroup, 0.38, 0.05, 0.38, 0.72, 0, 0.18, standMat);
      vf.box(ampGroup, 0.05, 1.28, 0.05, 0.72, 0.05, 0.18, standMat);
      const boom = vf.box(ampGroup, 0.52, 0.04, 0.04, 0.58, 1.32, 0.2, standMat);
      boom.rotation.z = 0.22;
      vf.box(ampGroup, 0.13, 0.24, 0.13, 0.4, 1.18, 0.2, micMetal);
      vf.box(ampGroup, 0.16, 0.16, 0.03, 0.4, 1.22, 0.31, vf.mat(0x111827));

      // Segmented glowing cyan/amber stage cable snaking from tube amp toward electric stage spot
      const cableNodeMats: THREE.MeshStandardMaterial[] = [];
      const cableSegCount = 7;
      for (let s = 0; s < cableSegCount; s++) {
        const u = s / (cableSegCount - 1);
        const cxSeg = (ax + 0.32) * (1 - u) + -0.88 * u;
        const czSeg = (az - 0.16) * (1 - u) + 0.78 * u + Math.sin(u * Math.PI) * 0.16;
        const segHex = s % 2 === 0 ? 0x22d3ee : 0xf59e0b;
        const cm = vf.uniqueMat(0x1e293b, {
          emissive: segHex,
          emissiveIntensity: 0.16,
          roughness: 0.35,
        });
        cableNodeMats.push(cm);
        const segMesh = vf.box(islandGroup, 0.21, 0.034, 0.068, cxSeg, 0.036, czSeg, cm, false, false);
        segMesh.rotation.y = 0.62 - u * 0.18;
      }

      frameUpdaters.push((t, _dt, pulse, reduced) => {
        const isElecPerf = Boolean(
          performancePose?.active &&
            performancePose.islandIndex === island.index &&
            performancePose.instrument === 'electric-guitar',
        );
        const overdriveWave = isElecPerf
          ? 0.55 + strumKick * 1.15 + (reduced ? 0.15 : 0.28 * Math.abs(Math.sin(t * 9.6)))
          : 0;
        tubeMat.emissiveIntensity =
          0.75 + pulse * 0.65 + overdriveWave + (reduced ? 0 : Math.sin(t * 3.2) * 0.12);
        overdriveJewelMat.emissiveIntensity =
          0.55 + pulse * 0.45 + (isElecPerf ? 0.85 + strumKick * 1.1 : 0);
        for (let b = 0; b < vuBars.length; b++) {
          const idle = reduced ? 0.35 : 0.35 + 0.28 * Math.abs(Math.sin(t * 4.5 + b * 0.7));
          const elecDrive = isElecPerf
            ? 0.32 + strumKick * 0.62 + (reduced ? 0 : 0.18 * Math.abs(Math.sin(t * 11.2 - b * 0.55)))
            : 0;
          const level = clamp(idle + pulse * 0.85 + elecDrive, 0.15, 1.0);
          vuBars[b].scale.y = 0.08 + level * 0.38;
          vuBars[b].position.y = 0.2 + vuBars[b].scale.y * 0.5;
          vuMats[b].emissiveIntensity = 0.4 + level * (isElecPerf ? 1.18 : 0.85);
        }
        for (let s = 0; s < cableNodeMats.length; s++) {
          if (isElecPerf) {
            const wave = reduced
              ? 0.65
              : 0.5 + 0.5 * Math.sin(t * 10.5 + s * 0.9);
            cableNodeMats[s].emissiveIntensity = 0.45 + wave * 0.85 + strumKick * 0.75;
          } else {
            cableNodeMats[s].emissiveIntensity = 0.14 + pulse * 0.18;
          }
        }
      });

      if (ampProp) {
        handledPropIds.add(ampProp.id);
        registerPropHotspot(
          island,
          ampProp,
          islandGroup,
          [tubeMat, overdriveJewelMat, ...vuMats],
          1.72,
          [1.85, 1.9, 1.45],
          ampGroup,
        );
      }

      // 3. Natural Wood Voxel Acoustic Guitar on Stand (acoustic-session-rack)
      const acProp = propById.get('acoustic-session-rack');
      if (acProp) {
        handledPropIds.add(acProp.id);
        const acGroup = new THREE.Group();
        acGroup.position.set(acProp.localPos[0], acProp.localPos[1], acProp.localPos[2]);
        acGroup.rotation.y = cozyCamYaw(acProp.localPos[0]);
        islandGroup.add(acGroup);
        const spruce = vf.uniqueMat(0xdfa05b, {
          emissive: 0xf59e0b,
          emissiveIntensity: 0.12,
          roughness: 0.44,
        });
        const mahogany = vf.mat(0x6c3d20, { roughness: 0.55 });
        vf.box(acGroup, 0.68, 0.07, 0.56, 0, 0, 0, standMat);
        vf.box(acGroup, 0.68, 0.74, 0.18, 0, 0.14, 0, mahogany);
        vf.box(acGroup, 0.64, 0.7, 0.04, 0, 0.16, 0.085, spruce);
        vf.box(acGroup, 0.22, 0.22, 0.05, 0, 0.44, 0.095, standMat);
        vf.box(acGroup, 0.24, 0.06, 0.05, 0, 0.28, 0.095, mahogany);
        vf.box(acGroup, 0.13, 0.78, 0.09, 0, 0.88, 0, mahogany);
        vf.box(acGroup, 0.17, 0.22, 0.09, 0, 1.66, 0, mahogany);
        vf.box(acGroup, 0.46, 0.08, 0.46, 0.74, 0.54, 0.14, spruce);
        vf.box(acGroup, 0.09, 0.54, 0.09, 0.58, 0, 0, standMat);
        vf.box(acGroup, 0.09, 0.54, 0.09, 0.9, 0, 0.28, standMat);
        registerPropHotspot(island, acProp, islandGroup, [spruce], 1.92, [1.6, 1.9, 1.45], acGroup);
      }

      // 4. MACCHINA BOND Retro Boombox / Timeline Radio (macchina-bond-radio)
      const radioProp = propById.get('macchina-bond-radio') ?? propById.get('playlist-radio-milestone');
      if (radioProp) {
        handledPropIds.add(radioProp.id);
        const rGroup = new THREE.Group();
        rGroup.position.set(radioProp.localPos[0], radioProp.localPos[1], radioProp.localPos[2]);
        rGroup.rotation.y = cozyCamYaw(radioProp.localPos[0]);
        islandGroup.add(rGroup);
        const dialMat = vf.uniqueMat(0xfbbf24, {
          emissive: 0xfbbf24,
          emissiveIntensity: 0.75,
          roughness: 0.24,
        });
        const chrome = vf.mat(0xe2e8f0, { roughness: 0.25, metalness: 0.78 });
        vf.box(rGroup, 1.06, 0.44, 0.62, 0, 0, 0, vf.mat(0x78593a));
        vf.box(rGroup, 0.98, 0.48, 0.36, 0, 0.44, 0, vf.mat(0x1e293b));
        vf.box(rGroup, 0.72, 0.06, 0.08, 0, 1.0, 0, chrome);
        vf.box(rGroup, 0.06, 0.1, 0.08, -0.33, 0.92, 0, chrome);
        vf.box(rGroup, 0.06, 0.1, 0.08, 0.33, 0.92, 0, chrome);
        vf.box(rGroup, 0.26, 0.26, 0.05, -0.3, 0.52, 0.18, cabMat);
        vf.box(rGroup, 0.26, 0.26, 0.05, 0.3, 0.52, 0.18, cabMat);
        vf.box(rGroup, 0.1, 0.1, 0.06, -0.3, 0.6, 0.19, chrome);
        vf.box(rGroup, 0.1, 0.1, 0.06, 0.3, 0.6, 0.19, chrome);
        vf.box(rGroup, 0.26, 0.11, 0.05, 0, 0.73, 0.18, dialMat);
        vf.box(rGroup, 0.22, 0.12, 0.05, 0, 0.55, 0.18, vf.mat(0xdc2626));
        const ant = vf.box(rGroup, 0.035, 0.56, 0.035, 0.34, 0.9, -0.08, chrome);
        ant.rotation.z = -0.34;
        registerPropHotspot(island, radioProp, islandGroup, [dialMat], 1.72, [1.5, 1.85, 1.45], rGroup);
      }
    } else if (island.id === 'polimi-milan') {
      // 1. 110/110 Cum Laude Marble & Gold Laurel Plinth (polimi-110l-laurel)
      const laurelProp = propById.get('polimi-110l-laurel');
      const lx = laurelProp ? laurelProp.localPos[0] : -2.1;
      const ly = laurelProp ? laurelProp.localPos[1] : 0;
      const lz = laurelProp ? laurelProp.localPos[2] : -1.8;
      const plinth = new THREE.Group();
      plinth.position.set(lx, ly, lz);
      plinth.rotation.y = cozyCamYaw(lx);
      islandGroup.add(plinth);

      const marble = vf.mat(0xf1f5f9, { roughness: 0.42 });
      const marbleVein = vf.mat(0xcbd5e1, { roughness: 0.48 });
      const polimiTeal = vf.mat(0x0f766e, { roughness: 0.45 });
      const goldLaurel = vf.uniqueMat(0xfbbf24, {
        emissive: 0xf59e0b,
        emissiveIntensity: 0.55,
        roughness: 0.25,
        metalness: 0.65,
      });

      vf.box(plinth, 1.1, 0.14, 1.1, 0, 0, 0, marbleVein);
      vf.box(plinth, 0.88, 0.14, 0.88, 0, 0.14, 0, marble);
      vf.box(plinth, 0.62, 0.68, 0.62, 0, 0.28, 0, marble);
      vf.box(plinth, 0.68, 0.08, 0.68, 0, 0.96, 0, polimiTeal);
      vf.box(plinth, 0.44, 0.26, 0.05, 0, 0.52, 0.31, goldLaurel);

      const wreathGroup = new THREE.Group();
      wreathGroup.position.set(0, 1.38, 0);
      plinth.add(wreathGroup);
      for (let s = 0; s < 9; s++) {
        const ang = -Math.PI * 0.72 + (s / 8) * Math.PI * 1.44;
        const leaf = vf.box(
          wreathGroup,
          0.11,
          0.11,
          0.08,
          Math.sin(ang) * 0.27,
          -Math.cos(ang) * 0.27 - 0.05,
          0,
          goldLaurel,
        );
        leaf.rotation.z = -ang;
      }
      frameUpdaters.push((t, _dt, pulse, reduced) => {
        if (!reduced) {
          wreathGroup.position.y = 1.38 + Math.sin(t * 2.2) * 0.05;
          wreathGroup.rotation.y = Math.sin(t * 1.1) * 0.28;
        }
        goldLaurel.emissiveIntensity = 0.48 + pulse * 0.45;
      });

      if (laurelProp) {
        handledPropIds.add(laurelProp.id);
        registerPropHotspot(island, laurelProp, islandGroup, [goldLaurel], 1.95, [1.5, 2.0, 1.5], plinth);
      }

      // 2. Milan Nights Terrace Table + Warm String-Light Post + Aperitivo Glasses + Laptop (milan-flatmates-table)
      const milanProp = propById.get('milan-flatmates-table');
      const mx = milanProp ? milanProp.localPos[0] : -1.9;
      const my = milanProp ? milanProp.localPos[1] : 0;
      const mz = milanProp ? milanProp.localPos[2] : 1.9;
      const terrace = new THREE.Group();
      terrace.position.set(mx, my, mz);
      terrace.rotation.y = cozyCamYaw(mx);
      islandGroup.add(terrace);

      const ironMat = vf.mat(0x1e293b, { roughness: 0.45, metalness: 0.55 });
      const bistroWood = vf.mat(0x8b5a36, { roughness: 0.62 });
      const bulbMat = vf.uniqueMat(0xfde68a, {
        emissive: 0xf59e0b,
        emissiveIntensity: 0.95,
        roughness: 0.2,
      });
      const spritzMat = vf.uniqueMat(0xf97316, {
        emissive: 0xf97316,
        emissiveIntensity: 0.5,
        transparent: true,
        opacity: 0.88,
        roughness: 0.18,
      });
      const laptopScreen = vf.uniqueMat(0x38bdf8, {
        emissive: 0x38bdf8,
        emissiveIntensity: 0.75,
        roughness: 0.2,
      });

      vf.box(terrace, 0.54, 0.06, 0.54, 0, 0, 0, ironMat);
      vf.box(terrace, 0.12, 0.66, 0.12, 0, 0.06, 0, ironMat);
      vf.box(terrace, 1.24, 0.08, 1.06, 0, 0.72, 0, bistroWood);
      vf.box(terrace, 0.36, 0.42, 0.36, -0.78, 0, 0.06, bistroWood);
      vf.box(terrace, 0.36, 0.42, 0.36, 0.78, 0, 0.06, bistroWood);

      // Shared project laptop
      vf.box(terrace, 0.42, 0.03, 0.3, -0.18, 0.8, 0.08, vf.mat(0x94a3b8, { metalness: 0.6 }));
      const lid = vf.box(terrace, 0.42, 0.28, 0.03, -0.18, 0.82, -0.06, vf.mat(0x64748b));
      lid.rotation.x = -0.2;
      const lScr = vf.box(terrace, 0.36, 0.22, 0.02, -0.18, 0.85, -0.04, laptopScreen, false, false);
      lScr.rotation.x = -0.2;

      // Two Aperol spritz glasses
      for (const [gxOff, gzOff] of [
        [0.28, 0.18],
        [0.42, -0.14],
      ]) {
        vf.box(terrace, 0.08, 0.02, 0.08, gxOff, 0.8, gzOff, marble, false, false);
        vf.box(terrace, 0.03, 0.08, 0.03, gxOff, 0.82, gzOff, marble, false, false);
        vf.box(terrace, 0.11, 0.12, 0.11, gxOff, 0.9, gzOff, spritzMat, false, false);
      }

      // Tall warm string-light post + arching bulbs
      vf.box(terrace, 0.08, 1.95, 0.08, -0.58, 0, -0.44, ironMat);
      vf.box(terrace, 1.18, 0.04, 0.04, 0, 1.92, -0.44, ironMat);
      for (let b = 0; b < 5; b++) {
        const bx = -0.48 + b * 0.24;
        const sag = Math.sin((b / 4) * Math.PI) * 0.11;
        vf.box(terrace, 0.085, 0.1, 0.085, bx, 1.82 - sag, -0.44, bulbMat, false, false);
      }
      frameUpdaters.push((t, _dt, pulse, reduced) => {
        bulbMat.emissiveIntensity = (reduced ? 0.9 : 0.82 + 0.22 * Math.sin(t * 2.8)) + pulse * 0.35;
      });

      if (milanProp) {
        handledPropIds.add(milanProp.id);
        registerPropHotspot(
          island,
          milanProp,
          islandGroup,
          [bulbMat, spritzMat, laptopScreen],
          2.18,
          [1.8, 2.1, 1.5],
          terrace,
        );
      }

      // 3. Green 4-Player Beccaccino Card Table + Glowing RL Bot Halo (beccaccino-rl-table)
      const cardProp = propById.get('beccaccino-rl-table');
      const kx = cardProp ? cardProp.localPos[0] : 2.2;
      const ky = cardProp ? cardProp.localPos[1] : 0;
      const kz = cardProp ? cardProp.localPos[2] : -1.7;
      const tableGroup = new THREE.Group();
      tableGroup.position.set(kx, ky, kz);
      islandGroup.add(tableGroup);

      const walnut = vf.mat(0x5c3622, { roughness: 0.6 });
      const feltMat = vf.uniqueMat(0x15803d, {
        emissive: 0x22c55e,
        emissiveIntensity: 0.18,
        roughness: 0.8,
      });
      const haloMat = vf.uniqueMat(0x22d3ee, {
        emissive: 0x22d3ee,
        emissiveIntensity: 0.95,
        roughness: 0.18,
      });
      const cardWhite = vf.mat(0xffffff, { roughness: 0.3 });
      const cardGold = vf.mat(0xfacc15, { roughness: 0.32 });
      const cardRed = vf.mat(0xef4444, { roughness: 0.35 });

      vf.box(tableGroup, 0.38, 0.64, 0.38, 0, 0, 0, walnut);
      vf.box(tableGroup, 0.82, 0.08, 0.82, 0, 0, 0, walnut);
      vf.box(tableGroup, 1.56, 0.12, 1.56, 0, 0.64, 0, walnut);
      vf.box(tableGroup, 1.34, 0.04, 1.34, 0, 0.76, 0, feltMat);

      for (const [sx, sz, rot] of [
        [0, 1.04, 0],
        [0, -1.04, 0],
        [1.04, 0, Math.PI * 0.5],
        [-1.04, 0, Math.PI * 0.5],
      ] as const) {
        vf.box(tableGroup, 0.38, 0.42, 0.38, sx, 0, sz, walnut);
        const hand = new THREE.Group();
        hand.position.set(sx * 0.44, 0.8, sz * 0.44);
        hand.rotation.y = rot;
        tableGroup.add(hand);
        vf.box(hand, 0.13, 0.02, 0.19, -0.09, 0, 0, cardWhite);
        vf.box(hand, 0.13, 0.024, 0.19, 0.06, 0, 0.02, cardRed);
        vf.box(hand, 0.11, 0.026, 0.17, -0.01, 0, -0.01, cardGold);
      }
      vf.box(tableGroup, 0.15, 0.025, 0.21, -0.06, 0.8, -0.04, cardWhite);
      vf.box(tableGroup, 0.15, 0.03, 0.21, 0.06, 0.8, 0.05, cardGold);

      // Levitating RL PPO Bot Halo above top seat
      const botHalo = new THREE.Group();
      botHalo.position.set(0, 1.18, -1.04);
      tableGroup.add(botHalo);
      vf.box(botHalo, 0.24, 0.24, 0.24, 0, -0.32, 0, vf.mat(0x1e293b));
      for (let h = 0; h < 6; h++) {
        const a = (h / 6) * Math.PI * 2;
        vf.box(botHalo, 0.08, 0.045, 0.08, Math.cos(a) * 0.22, 0.05, Math.sin(a) * 0.22, haloMat, false, false);
      }
      frameUpdaters.push((t, _dt, _pulse, reduced) => {
        if (!reduced) {
          botHalo.rotation.y = t * 1.8;
          botHalo.position.y = 1.18 + Math.sin(t * 2.8) * 0.05;
        }
      });

      if (cardProp) {
        handledPropIds.add(cardProp.id);
        registerPropHotspot(island, cardProp, islandGroup, [feltMat, haloMat], 1.68, [1.9, 1.8, 1.9], tableGroup);
      }
    } else if (island.id === 'tum-munich') {
      // Subtle Bavarian blue-and-white diamond tile trim on deck center
      const bavarianGroup = new THREE.Group();
      bavarianGroup.rotation.y = Math.PI * 0.25;
      islandGroup.add(bavarianGroup);
      const bavBlue = vf.mat(0x0065bd, { roughness: 0.48 });
      const bavWhite = vf.mat(0xf8fafc, { roughness: 0.48 });
      vf.box(bavarianGroup, 2.58, 0.022, 2.58, 0, 0, 0, bavBlue, false, true);
      for (let dx = -2; dx <= 2; dx++) {
        for (let dz = -2; dz <= 2; dz++) {
          const isBlue = (dx + dz + 8) % 2 === 0;
          vf.box(
            bavarianGroup,
            0.46,
            0.03,
            0.46,
            dx * 0.48,
            0,
            dz * 0.48,
            isBlue ? bavBlue : bavWhite,
            false,
            true,
          );
        }
      }

      // 1. TUM Informatics English Exam Desk (tum-english-exams-desk)
      const deskProp = propById.get('tum-english-exams-desk');
      const dx = deskProp ? deskProp.localPos[0] : -2.1;
      const dy = deskProp ? deskProp.localPos[1] : 0;
      const dz = deskProp ? deskProp.localPos[2] : -1.8;
      const tumDesk = new THREE.Group();
      tumDesk.position.set(dx, dy, dz);
      tumDesk.rotation.y = cozyCamYaw(dx);
      islandGroup.add(tumDesk);

      const beech = vf.mat(0xd4a373, { roughness: 0.62 });
      const steel = vf.mat(0x334155, { roughness: 0.42, metalness: 0.5 });
      const tumScreenMat = vf.uniqueMat(0x0065bd, {
        emissive: 0x38bdf8,
        emissiveIntensity: 0.78,
        roughness: 0.22,
      });
      const lampBulb = vf.uniqueMat(0xfde047, {
        emissive: 0xfacc15,
        emissiveIntensity: 0.95,
        roughness: 0.18,
      });

      vf.box(tumDesk, 1.66, 0.1, 0.98, 0, 0.66, 0, beech);
      for (const [lx, lz] of [
        [-0.68, -0.36],
        [0.68, -0.36],
        [-0.68, 0.36],
        [0.68, 0.36],
      ]) {
        vf.box(tumDesk, 0.1, 0.66, 0.1, lx, 0, lz, steel);
      }
      // Tall stack of thick books & white English exam papers on left
      const bookCols = [0x0065bd, 0x991b1b, 0x0f766e, 0x1e3a8a, 0xb45309];
      for (let b = 0; b < bookCols.length; b++) {
        vf.box(
          tumDesk,
          0.42 - b * 0.02,
          0.11,
          0.34,
          -0.52 + (b % 2) * 0.03,
          0.76 + b * 0.11,
          0.08,
          vf.mat(bookCols[b]),
        );
      }
      vf.box(tumDesk, 0.34, 0.05, 0.42, 0.04, 0.76, 0.22, bavWhite);
      vf.box(tumDesk, 0.22, 0.015, 0.02, 0.04, 0.815, 0.16, steel);

      // TUM Blue Monitor at center-right
      vf.box(tumDesk, 0.3, 0.04, 0.22, 0.1, 0.76, -0.16, steel);
      vf.box(tumDesk, 0.08, 0.16, 0.08, 0.1, 0.8, -0.18, steel);
      vf.box(tumDesk, 0.86, 0.56, 0.06, 0.1, 0.92, -0.16, steel);
      vf.box(tumDesk, 0.76, 0.46, 0.025, 0.1, 0.97, -0.12, tumScreenMat, false, false);
      vf.box(tumDesk, 0.24, 0.08, 0.03, -0.1, 1.28, -0.11, bavWhite, false, false);

      // Articulated Desk Lamp on right
      vf.box(tumDesk, 0.22, 0.04, 0.22, 0.62, 0.76, -0.06, steel);
      const lampArm = vf.box(tumDesk, 0.045, 0.48, 0.045, 0.62, 0.8, -0.06, steel);
      lampArm.rotation.z = 0.22;
      vf.box(tumDesk, 0.2, 0.1, 0.18, 0.5, 1.24, -0.02, steel);
      vf.box(tumDesk, 0.12, 0.06, 0.12, 0.5, 1.19, -0.02, lampBulb, false, false);

      if (deskProp) {
        handledPropIds.add(deskProp.id);
        registerPropHotspot(
          island,
          deskProp,
          islandGroup,
          [tumScreenMat, lampBulb],
          1.85,
          [1.8, 1.9, 1.45],
          tumDesk,
        );
      }

      // 2. Oktoberfest Wooden Beer-Garden Bench & Table + 2 Golden Steins + Pretzel (oktoberfest-bench)
      const oktProp = propById.get('oktoberfest-bench');
      const ox = oktProp ? oktProp.localPos[0] : 2.0;
      const oy = oktProp ? oktProp.localPos[1] : 0;
      const oz = oktProp ? oktProp.localPos[2] : 1.8;
      const bierGroup = new THREE.Group();
      bierGroup.position.set(ox, oy, oz);
      bierGroup.rotation.y = cozyCamYaw(ox);
      islandGroup.add(bierGroup);

      const pineWood = vf.mat(0xc98a4b, { roughness: 0.66 });
      const legGreen = vf.mat(0x14532d, { roughness: 0.5, metalness: 0.35 });
      const beerGold = vf.uniqueMat(0xf59e0b, {
        emissive: 0xd97706,
        emissiveIntensity: 0.42,
        transparent: true,
        opacity: 0.9,
        roughness: 0.2,
      });
      const foamMat = vf.uniqueMat(0xffffff, {
        emissive: 0xfef3c7,
        emissiveIntensity: 0.18,
        roughness: 0.55,
      });
      const pretzelMat = vf.mat(0x92400e, { roughness: 0.62 });

      // Biergarten table + twin wooden benches
      vf.box(bierGroup, 1.76, 0.09, 0.68, 0, 0.66, 0, pineWood);
      vf.box(bierGroup, 0.08, 0.66, 0.56, -0.66, 0, 0, legGreen);
      vf.box(bierGroup, 0.08, 0.66, 0.56, 0.66, 0, 0, legGreen);
      for (const bz of [-0.62, 0.62]) {
        vf.box(bierGroup, 1.68, 0.07, 0.32, 0, 0.38, bz, pineWood);
        vf.box(bierGroup, 0.07, 0.38, 0.26, -0.62, 0, bz, legGreen);
        vf.box(bierGroup, 0.07, 0.38, 0.26, 0.62, 0, bz, legGreen);
      }

      // Two golden voxel Beer Steins with white foam tops + side handles
      for (const [sxOff, szOff, handleDir] of [
        [-0.38, -0.06, -1],
        [0.36, 0.08, 1],
      ] as const) {
        vf.box(bierGroup, 0.22, 0.28, 0.22, sxOff, 0.75, szOff, beerGold);
        vf.box(bierGroup, 0.25, 0.11, 0.25, sxOff, 1.02, szOff, foamMat);
        vf.box(bierGroup, 0.14, 0.06, 0.14, sxOff + 0.02, 1.12, szOff, foamMat);
        vf.box(bierGroup, 0.07, 0.18, 0.06, sxOff + handleDir * 0.14, 0.8, szOff, foamMat);
      }

      // Warm Bavarian Pretzel on white plate
      vf.box(bierGroup, 0.38, 0.025, 0.34, -0.01, 0.75, 0.02, bavWhite);
      vf.box(bierGroup, 0.26, 0.05, 0.07, -0.01, 0.775, -0.06, pretzelMat);
      vf.box(bierGroup, 0.07, 0.05, 0.18, -0.11, 0.775, 0.02, pretzelMat);
      vf.box(bierGroup, 0.07, 0.05, 0.18, 0.09, 0.775, 0.02, pretzelMat);
      vf.box(bierGroup, 0.18, 0.055, 0.07, -0.01, 0.78, 0.06, pretzelMat);
      vf.box(bierGroup, 0.03, 0.02, 0.03, -0.05, 0.83, 0.06, bavWhite);
      vf.box(bierGroup, 0.03, 0.02, 0.03, 0.04, 0.83, -0.05, bavWhite);

      if (oktProp) {
        handledPropIds.add(oktProp.id);
        registerPropHotspot(
          island,
          oktProp,
          islandGroup,
          [beerGold, foamMat],
          1.62,
          [1.9, 1.75, 1.65],
          bierGroup,
        );
      }
    } else if (
      island.id === 'eth-zurich' ||
      island.id === 'uni-robotics' ||
      island.category === 'education'
    ) {
      const darkMetal = vf.mat(0x1e293b, { roughness: 0.4, metalness: 0.55 });
      const snowMat = vf.mat(0xf8fafc, { roughness: 0.65 });
      const iceShade = vf.mat(0xdbeafe, { roughness: 0.7 });

      // Snowy Swiss Pine Tree in clearest corner
      const [pxTree, pzTree] = pickClearCorner(island);
      const pine = new THREE.Group();
      pine.position.set(pxTree, 0, pzTree);
      islandGroup.add(pine);
      const needleMat = vf.mat(0x14532d, { roughness: 0.82 });
      vf.box(pine, 1.15, 0.09, 1.15, 0, 0, 0, snowMat);
      vf.box(pine, 0.24, 0.46, 0.24, 0, 0.06, 0, vf.mat(0x5c3622));
      for (const [wTier, yTier] of [
        [1.18, 0.44],
        [0.92, 0.86],
        [0.66, 1.24],
        [0.38, 1.58],
      ] as const) {
        vf.box(pine, wTier, 0.32, wTier, 0, yTier, 0, needleMat);
        vf.box(pine, wTier * 0.92, 0.09, wTier * 0.92, 0, yTier + 0.3, 0, snowMat);
      }

      // 1. Crossed Red/White Alpine Skis in Snow Bank + Steaming Study Mug (alpine-ski-rack)
      const skiProp = propById.get('alpine-ski-rack') ?? propById.get('polimi-tum-eth-crest');
      if (skiProp) {
        handledPropIds.add(skiProp.id);
        const skiGroup = new THREE.Group();
        skiGroup.position.set(skiProp.localPos[0], skiProp.localPos[1], skiProp.localPos[2]);
        skiGroup.rotation.y = cozyCamYaw(skiProp.localPos[0]);
        islandGroup.add(skiGroup);

        const swissRed = vf.uniqueMat(0xdc2626, {
          emissive: 0xef4444,
          emissiveIntensity: 0.22,
          roughness: 0.34,
        });
        vf.box(skiGroup, 1.32, 0.22, 0.92, -0.1, 0, 0, iceShade);
        vf.box(skiGroup, 1.14, 0.16, 0.76, -0.12, 0.2, 0.02, snowMat);

        for (const [sxOff, tiltZ] of [
          [-0.16, -0.28],
          [-0.06, 0.28],
        ] as const) {
          const ski = new THREE.Group();
          ski.position.set(sxOff, 0.24, 0);
          ski.rotation.z = tiltZ;
          skiGroup.add(ski);
          vf.box(ski, 0.14, 1.56, 0.045, 0, 0, 0, swissRed);
          vf.box(ski, 0.142, 0.22, 0.048, 0, 1.15, 0, snowMat);
          vf.box(ski, 0.15, 0.2, 0.08, 0, 0.62, 0.02, darkMetal);
        }
        // Ski poles
        vf.box(skiGroup, 0.035, 1.24, 0.035, -0.52, 0.2, 0.12, darkMetal);
        vf.box(skiGroup, 0.035, 1.24, 0.035, 0.28, 0.2, -0.12, darkMetal);

        // Timber stump + steaming late-night study mug
        vf.box(skiGroup, 0.42, 0.46, 0.42, 0.52, 0, 0.18, vf.mat(0x78593a));
        vf.box(skiGroup, 0.2, 0.22, 0.2, 0.52, 0.46, 0.18, swissRed);
        vf.box(skiGroup, 0.06, 0.14, 0.05, 0.64, 0.5, 0.18, swissRed);
        vf.box(skiGroup, 0.14, 0.03, 0.14, 0.52, 0.66, 0.18, vf.mat(0x3b2316));
        const steamMat = vf.uniqueMat(0xf8fafc, {
          emissive: 0xe0f2fe,
          emissiveIntensity: 0.4,
          transparent: true,
          opacity: 0.72,
        });
        const steamA = vf.box(skiGroup, 0.06, 0.06, 0.06, 0.5, 0.76, 0.18, steamMat, false, false);
        const steamB = vf.box(skiGroup, 0.05, 0.05, 0.05, 0.55, 0.9, 0.18, steamMat, false, false);
        frameUpdaters.push((t, _dt, _pulse, reduced) => {
          if (reduced) return;
          const u1 = (t * 0.7) % 1;
          const u2 = (t * 0.7 + 0.5) % 1;
          steamA.position.y = 0.74 + u1 * 0.34;
          steamB.position.y = 0.74 + u2 * 0.34;
        });

        registerPropHotspot(island, skiProp, islandGroup, [swissRed], 1.98, [1.7, 2.0, 1.45], skiGroup);
      }

      // 2. Articulated ETH Robotics Arm & CVG Lab Monitor (eth-cvg-robot-arm)
      const armProp = propById.get('eth-cvg-robot-arm') ?? propById.get('eth-cvg-terminal');
      const ax = armProp ? armProp.localPos[0] : -0.2;
      const ay = armProp ? armProp.localPos[1] : 0;
      const az = armProp ? armProp.localPos[2] : -1.8;
      const rigGroup = new THREE.Group();
      rigGroup.position.set(ax, ay, az);
      rigGroup.rotation.y = cozyCamYaw(ax);
      islandGroup.add(rigGroup);

      const robotBlue = vf.mat(0x2563eb, { roughness: 0.38, metalness: 0.25 });
      const robotAccent = vf.uniqueMat(0x38bdf8, {
        emissive: 0x38bdf8,
        emissiveIntensity: 0.75,
        roughness: 0.22,
      });

      vf.box(rigGroup, 1.72, 0.18, 1.05, 0, 0, 0, darkMetal);
      const turret = new THREE.Group();
      turret.position.set(-0.36, 0.18, 0);
      rigGroup.add(turret);
      vf.box(turret, 0.58, 0.26, 0.58, 0, 0, 0, robotBlue);

      const shoulder = new THREE.Group();
      shoulder.position.set(0, 0.26, 0);
      turret.add(shoulder);
      vf.box(shoulder, 0.22, 0.86, 0.22, 0, 0, 0, robotBlue);
      vf.box(shoulder, 0.28, 0.2, 0.28, 0, 0.8, 0, darkMetal);

      const forearm = new THREE.Group();
      forearm.position.set(0, 0.9, 0);
      shoulder.add(forearm);
      vf.box(forearm, 0.17, 0.72, 0.17, 0, 0, 0, vf.mat(0xf59e0b, { roughness: 0.4 }));
      vf.box(forearm, 0.26, 0.1, 0.18, 0, 0.72, 0, darkMetal);
      vf.box(forearm, 0.055, 0.2, 0.11, -0.09, 0.82, 0, robotAccent);
      vf.box(forearm, 0.055, 0.2, 0.11, 0.09, 0.82, 0, robotAccent);

      // CVG Lab Monitor mounted beside arm
      vf.box(rigGroup, 0.12, 0.68, 0.12, 0.46, 0.18, -0.08, darkMetal);
      vf.box(rigGroup, 0.78, 0.52, 0.07, 0.46, 0.82, -0.06, darkMetal);
      vf.box(rigGroup, 0.68, 0.42, 0.025, 0.46, 0.87, -0.015, vf.mat(0x091a26));
      vf.box(rigGroup, 0.22, 0.18, 0.03, 0.34, 0.98, 0.0, robotAccent, false, false);
      vf.box(
        rigGroup,
        0.22,
        0.18,
        0.03,
        0.58,
        0.98,
        0.0,
        vf.mat(0xfbbf24, { emissive: 0xf59e0b, emissiveIntensity: 0.65 }),
        false,
        false,
      );

      frameUpdaters.push((t, _dt, _pulse, reduced) => {
        if (reduced) {
          turret.rotation.y = 0.4;
          shoulder.rotation.z = -0.3;
          forearm.rotation.z = 0.66;
          return;
        }
        turret.rotation.y = Math.sin(t * 0.85) * 0.75;
        shoulder.rotation.z = -0.28 + Math.sin(t * 1.3) * 0.22;
        forearm.rotation.z = 0.65 + Math.cos(t * 1.3) * 0.28;
      });

      if (armProp) {
        handledPropIds.add(armProp.id);
        registerPropHotspot(island, armProp, islandGroup, [robotAccent], 2.15, [1.9, 2.1, 1.45], rigGroup);
      }

      // 3. ML Visualization Transformer Attention Tower (ml-viz-portal)
      const mlProp = propById.get('ml-viz-portal');
      if (mlProp) {
        handledPropIds.add(mlProp.id);
        const tower = new THREE.Group();
        tower.position.set(mlProp.localPos[0], mlProp.localPos[1], mlProp.localPos[2]);
        islandGroup.add(tower);

        vf.box(tower, 1.12, 0.22, 1.12, 0, 0, 0, darkMetal);
        vf.box(tower, 0.84, 0.12, 0.84, 0, 0.22, 0, vf.mat(0x0f172a));

        const layerColors = [0x22d3ee, 0xa78bfa, 0xfbbf24, 0x34d399];
        const layerMats: THREE.MeshStandardMaterial[] = [];
        const layerGroups: THREE.Group[] = [];
        for (let l = 0; l < 4; l++) {
          const lg = new THREE.Group();
          lg.position.set(0, 0.56 + l * 0.42, 0);
          tower.add(lg);
          const lm = vf.uniqueMat(layerColors[l], {
            emissive: layerColors[l],
            emissiveIntensity: 0.78,
            transparent: true,
            opacity: 0.74,
            roughness: 0.18,
          });
          layerMats.push(lm);
          vf.box(lg, 0.86 - l * 0.05, 0.07, 0.86 - l * 0.05, 0, 0, 0, lm, false, false);
          layerGroups.push(lg);
        }

        const beamMat = vf.uniqueMat(0x67e8f9, {
          emissive: 0x38bdf8,
          emissiveIntensity: 0.95,
          transparent: true,
          opacity: 0.82,
        });
        const pulseTokens: THREE.Mesh[] = [];
        for (const [bx, bz] of [
          [-0.24, -0.24],
          [0.24, -0.24],
          [-0.24, 0.24],
          [0.24, 0.24],
        ]) {
          vf.box(tower, 0.045, 1.58, 0.045, bx, 0.34, bz, beamMat, false, false);
          const tok = vf.box(tower, 0.11, 0.11, 0.11, bx, 0.6, bz, layerMats[2], false, false);
          pulseTokens.push(tok);
        }
        frameUpdaters.push((t, _dt, pulse, reduced) => {
          for (let l = 0; l < layerGroups.length; l++) {
            if (!reduced) {
              layerGroups[l].rotation.y = Math.sin(t * 0.9 + l * 0.8) * 0.18;
            }
            layerMats[l].emissiveIntensity = 0.68 + pulse * 0.5;
          }
          if (!reduced) {
            for (let i = 0; i < pulseTokens.length; i++) {
              const prog = (t * 0.85 + i * 0.25) % 1;
              pulseTokens[i].position.y = 0.44 + prog * 1.46;
            }
          }
        });

        registerPropHotspot(
          island,
          mlProp,
          islandGroup,
          [beamMat, ...layerMats],
          2.28,
          [1.45, 2.2, 1.45],
          tower,
        );
      }

      // Legacy uni-robotics Beccaccino fallback when running 6-island data
      const legacyCard = propById.get('beccaccino-rl-table');
      if (legacyCard && !handledPropIds.has(legacyCard.id)) {
        handledPropIds.add(legacyCard.id);
        const tg = new THREE.Group();
        tg.position.set(legacyCard.localPos[0], legacyCard.localPos[1], legacyCard.localPos[2]);
        islandGroup.add(tg);
        const walnut = vf.mat(0x5c3622, { roughness: 0.6 });
        const felt = vf.uniqueMat(0x15803d, { emissive: 0x22c55e, emissiveIntensity: 0.18, roughness: 0.8 });
        vf.box(tg, 0.38, 0.64, 0.38, 0, 0, 0, walnut);
        vf.box(tg, 1.52, 0.12, 1.52, 0, 0.64, 0, walnut);
        vf.box(tg, 1.32, 0.04, 1.32, 0, 0.76, 0, felt);
        registerPropHotspot(island, legacyCard, islandGroup, [felt], 1.65, [1.8, 1.8, 1.8], tg);
      }
    } else if (
      island.id === 'amazon-madrid' ||
      island.id === 'amazon-sde' ||
      island.category === 'swe'
    ) {
      const rackMat = vf.mat(0x18181b, { roughness: 0.45, metalness: 0.4 });
      const steel = vf.mat(0x64748b, { roughness: 0.45, metalness: 0.5 });
      const awsOrange = vf.uniqueMat(0xff9900, {
        emissive: 0xff9900,
        emissiveIntensity: 0.58,
        roughness: 0.28,
      });

      // Warm Madrid Sun Orb & Terracotta Palm Planter in clear corner
      const [pcx, pcz] = pickClearCorner(island);
      const palmGroup = new THREE.Group();
      palmGroup.position.set(pcx, 0, pcz);
      islandGroup.add(palmGroup);
      const terracotta = vf.mat(0xc2593f, { roughness: 0.72 });
      const palmLeaf = vf.mat(0x15803d, { roughness: 0.68 });
      const sunMat = vf.uniqueMat(0xfb923c, {
        emissive: 0xf59e0b,
        emissiveIntensity: 0.88,
        roughness: 0.2,
      });
      vf.box(palmGroup, 0.88, 0.44, 0.88, 0, 0, 0, terracotta);
      vf.box(palmGroup, 0.96, 0.09, 0.96, 0, 0.44, 0, terracotta);
      vf.box(palmGroup, 0.22, 1.18, 0.22, 0, 0.52, 0, vf.mat(0x854d0e));
      for (let f = 0; f < 5; f++) {
        const frond = new THREE.Group();
        frond.position.set(0, 1.68, 0);
        frond.rotation.y = (f / 5) * Math.PI * 2;
        frond.rotation.z = -0.32;
        palmGroup.add(frond);
        vf.box(frond, 0.68, 0.07, 0.22, 0.34, 0, 0, palmLeaf);
      }
      const sunOrb = new THREE.Mesh(vf.sphereGeo, sunMat);
      sunOrb.scale.setScalar(0.68);
      sunOrb.position.set(0, 2.45, -0.18);
      palmGroup.add(sunOrb);
      frameUpdaters.push((t, _dt, pulse, reduced) => {
        if (!reduced) sunOrb.position.y = 2.45 + Math.sin(t * 1.6) * 0.08;
        sunMat.emissiveIntensity = 0.78 + pulse * 0.45;
      });

      // 1. Golden "INCLINED ★" Star Trophy Pedestal (madrid-inclined-plaza)
      const starProp = propById.get('madrid-inclined-plaza');
      if (starProp) {
        handledPropIds.add(starProp.id);
        const trophyGroup = new THREE.Group();
        trophyGroup.position.set(starProp.localPos[0], starProp.localPos[1], starProp.localPos[2]);
        trophyGroup.rotation.y = cozyCamYaw(starProp.localPos[0]);
        islandGroup.add(trophyGroup);

        const plazaStone = vf.mat(0xf5ebe0, { roughness: 0.65 });
        const starGold = vf.uniqueMat(0xfbbf24, {
          emissive: 0xf59e0b,
          emissiveIntensity: 0.75,
          roughness: 0.22,
          metalness: 0.7,
        });
        vf.box(trophyGroup, 1.08, 0.16, 1.08, 0, 0, 0, terracotta);
        vf.box(trophyGroup, 0.82, 0.64, 0.82, 0, 0.16, 0, plazaStone);
        vf.box(trophyGroup, 0.56, 0.22, 0.05, 0, 0.38, 0.41, rackMat);
        vf.box(trophyGroup, 0.42, 0.07, 0.06, 0, 0.46, 0.42, awsOrange);
        vf.box(trophyGroup, 0.18, 0.28, 0.18, 0, 0.8, 0, starGold);

        const starHead = new THREE.Group();
        starHead.position.set(0, 1.38, 0);
        trophyGroup.add(starHead);
        vf.box(starHead, 0.34, 0.34, 0.14, 0, -0.17, 0, starGold);
        const starDiag = vf.box(starHead, 0.34, 0.34, 0.12, 0, -0.17, 0, starGold);
        starDiag.rotation.z = Math.PI * 0.25;
        frameUpdaters.push((t, _dt, pulse, reduced) => {
          if (!reduced) {
            starHead.rotation.y = t * 1.4;
            starHead.position.y = 1.4 + Math.sin(t * 2.4) * 0.06;
          }
          starGold.emissiveIntensity = 0.68 + pulse * 0.5;
        });

        registerPropHotspot(
          island,
          starProp,
          islandGroup,
          [starGold, awsOrange],
          1.98,
          [1.5, 2.0, 1.5],
          trophyGroup,
        );
      }

      // 2. AWS Bedrock Server Racks + Animated Deploy Lever (bedrock-agentcore-lever)
      const leverProp = propById.get('bedrock-agentcore-lever');
      const lx = leverProp ? leverProp.localPos[0] : -2.2;
      const ly = leverProp ? leverProp.localPos[1] : 0;
      const lz = leverProp ? leverProp.localPos[2] : -1.8;
      const bedrockGroup = new THREE.Group();
      bedrockGroup.position.set(lx, ly, lz);
      bedrockGroup.rotation.y = cozyCamYaw(lx);
      islandGroup.add(bedrockGroup);

      const ledMats: THREE.MeshStandardMaterial[] = [];
      for (const rxOff of [-0.46, 0.46]) {
        vf.box(bedrockGroup, 0.8, 1.92, 0.68, rxOff, 0, -0.34, rackMat);
        vf.box(bedrockGroup, 0.84, 0.08, 0.72, rxOff, 1.92, -0.34, awsOrange);
        for (let row = 0; row < 5; row++) {
          const ledColor = row % 2 === 0 ? 0x22c55e : 0x38bdf8;
          const lm = vf.uniqueMat(ledColor, { emissive: ledColor, emissiveIntensity: 0.8, roughness: 0.2 });
          ledMats.push(lm);
          vf.box(bedrockGroup, 0.6, 0.2, 0.04, rxOff, 0.24 + row * 0.33, 0.01, vf.mat(0x27272a));
          vf.box(bedrockGroup, 0.11, 0.065, 0.05, rxOff - 0.18, 0.3 + row * 0.33, 0.03, lm, false, false);
          vf.box(bedrockGroup, 0.11, 0.065, 0.05, rxOff + 0.16, 0.3 + row * 0.33, 0.03, awsOrange, false, false);
        }
      }

      // Front Deploy Lever Console
      vf.box(bedrockGroup, 0.88, 0.54, 0.62, 0, 0, 0.36, rackMat);
      vf.box(bedrockGroup, 0.7, 0.11, 0.46, 0, 0.54, 0.36, steel);
      const leverPivot = new THREE.Group();
      leverPivot.position.set(0, 0.64, 0.36);
      leverPivot.rotation.x = -0.45;
      bedrockGroup.add(leverPivot);
      vf.box(leverPivot, 0.09, 0.7, 0.09, 0, 0, 0, steel);
      const knobMat = vf.uniqueMat(0xef4444, {
        emissive: 0xff9900,
        emissiveIntensity: 0.55,
        roughness: 0.25,
      });
      vf.box(leverPivot, 0.24, 0.24, 0.24, 0, 0.66, 0, knobMat);

      frameUpdaters.push((t, _dt, pulse, reduced) => {
        const elapsed = t - deployLeverTriggerTime;
        const activeDeploy = elapsed >= 0 && elapsed < 1.6;
        const targetAngle = activeDeploy ? 0.5 : -0.45;
        leverPivot.rotation.x += (targetAngle - leverPivot.rotation.x) * 0.16;
        for (let i = 0; i < ledMats.length; i++) {
          const blink = reduced ? 0.7 : Math.sin(t * (4.0 + i * 0.6) + i * 1.7) > -0.2 ? 1.0 : 0.2;
          ledMats[i].emissiveIntensity = blink + pulse * 0.3 + (activeDeploy ? 0.7 : 0);
        }
      });

      if (leverProp) {
        handledPropIds.add(leverProp.id);
        registerPropHotspot(
          island,
          leverProp,
          islandGroup,
          [knobMat, awsOrange],
          2.22,
          [1.95, 2.1, 1.65],
          bedrockGroup,
        );
      }

      // 3. Floating Cyan MCP Knowledge-Graph Nodes (mcp-knowledge-graph)
      const mcpProp = propById.get('mcp-knowledge-graph') ?? propById.get('mcp-knowledge-graph-terminal');
      const mx = mcpProp ? mcpProp.localPos[0] : -2.0;
      const my = mcpProp ? mcpProp.localPos[1] : 0;
      const mz = mcpProp ? mcpProp.localPos[2] : 1.9;
      const mcpGroup = new THREE.Group();
      mcpGroup.position.set(mx, my, mz);
      islandGroup.add(mcpGroup);

      vf.box(mcpGroup, 1.08, 0.24, 1.08, 0, 0, 0, rackMat);
      vf.box(mcpGroup, 0.74, 0.14, 0.74, 0, 0.24, 0, vf.mat(0x0f172a));

      const graphNodeMat = vf.uniqueMat(0x22d3ee, {
        emissive: 0x06b6d4,
        emissiveIntensity: 0.98,
        roughness: 0.18,
      });
      const nodeSpecs: Array<[number, number, number]> = [
        [0, 1.14, 0],
        [0.56, 0.9, 0],
        [0.52, 1.34, 1.25],
        [0.58, 0.96, 2.5],
        [0.5, 1.38, 3.75],
        [0.56, 1.04, 5.0],
      ];
      const nodeMeshes = nodeSpecs.map(([_rad, ny, _ph], idx) => {
        const s = idx === 0 ? 0.27 : 0.18;
        const m = vf.box(mcpGroup, s, s, s, 0, ny, 0, idx === 0 ? awsOrange : graphNodeMat, false, false);
        m.rotation.set(0.5, 0.5, 0.2);
        return m;
      });

      const edgePairs = [
        [0, 1],
        [0, 2],
        [0, 3],
        [0, 4],
        [0, 5],
        [1, 2],
        [2, 3],
        [3, 4],
        [4, 5],
        [5, 1],
      ] as const;
      const linePositions = new Float32Array(edgePairs.length * 6);
      const lineGeo = vf.trackGeometry(new THREE.BufferGeometry());
      lineGeo.setAttribute('position', new THREE.BufferAttribute(linePositions, 3));
      const lineMat = vf.trackMaterial(
        new THREE.LineBasicMaterial({ color: 0x67e8f9, transparent: true, opacity: 0.84 }),
      );
      mcpGroup.add(new THREE.LineSegments(lineGeo, lineMat));

      const updateGraphLines = (t: number, reduced: boolean): void => {
        for (let i = 0; i < nodeMeshes.length; i++) {
          const [rad, baseY, ph] = nodeSpecs[i];
          if (i === 0) {
            nodeMeshes[i].position.set(0, baseY + (reduced ? 0 : Math.sin(t * 2.0) * 0.06), 0);
          } else {
            const ang = ph + (reduced ? 0 : t * 0.55);
            const bob = reduced ? 0 : Math.sin(t * 2.3 + i * 1.1) * 0.08;
            nodeMeshes[i].position.set(Math.cos(ang) * rad, baseY + bob, Math.sin(ang) * rad);
          }
          if (!reduced) nodeMeshes[i].rotation.y = t * 0.95 + i;
        }
        const arr = lineGeo.attributes.position.array as Float32Array;
        for (let e = 0; e < edgePairs.length; e++) {
          const a = nodeMeshes[edgePairs[e][0]].position;
          const b = nodeMeshes[edgePairs[e][1]].position;
          const off = e * 6;
          arr[off] = a.x;
          arr[off + 1] = a.y;
          arr[off + 2] = a.z;
          arr[off + 3] = b.x;
          arr[off + 4] = b.y;
          arr[off + 5] = b.z;
        }
        lineGeo.attributes.position.needsUpdate = true;
      };
      updateGraphLines(0, true);
      frameUpdaters.push((t, _dt, _pulse, reduced) => updateGraphLines(t, reduced));

      if (mcpProp) {
        handledPropIds.add(mcpProp.id);
        registerPropHotspot(island, mcpProp, islandGroup, [graphNodeMat], 1.9, [1.5, 1.95, 1.5], mcpGroup);
      }
    } else if (island.id === 'summit-spatial-ai' || island.category === 'research') {
      const chassis = vf.mat(0x111827, { roughness: 0.35, metalness: 0.6 });
      const silver = vf.mat(0x94a3b8, { roughness: 0.3, metalness: 0.7 });

      // 1. 8x H100 GPU Tower + Animated 3D Voxel Hand Manipulating Glowing Object (h100-hand-object-rig)
      const rigProp = propById.get('h100-hand-object-rig') ?? propById.get('spatial-ai-thesis-terminal');
      const thx = rigProp ? rigProp.localPos[0] : -1.8;
      const thy = rigProp ? rigProp.localPos[1] : 0;
      const thz = rigProp ? rigProp.localPos[2] : -2.1;
      const aiGroup = new THREE.Group();
      aiGroup.position.set(thx, thy, thz);
      aiGroup.rotation.y = cozyCamYaw(thx);
      islandGroup.add(aiGroup);

      vf.box(aiGroup, 1.04, 2.32, 0.86, -0.54, 0, -0.1, chassis);
      vf.box(aiGroup, 1.1, 0.08, 0.92, -0.54, 2.32, -0.1, silver);
      const bladeMats: THREE.MeshStandardMaterial[] = [];
      for (let g = 0; g < 8; g++) {
        const bm = vf.uniqueMat(0x34d399, {
          emissive: 0x10b981,
          emissiveIntensity: 0.78,
          roughness: 0.2,
        });
        bladeMats.push(bm);
        vf.box(aiGroup, 0.84, 0.19, 0.06, -0.54, 0.16 + g * 0.26, 0.34, vf.mat(0x1e293b));
        vf.box(aiGroup, 0.66, 0.065, 0.05, -0.54, 0.22 + g * 0.26, 0.37, bm, false, false);
      }

      // Articulated 3D Voxel Hand + Glowing Floating Object
      vf.box(aiGroup, 0.84, 0.52, 0.84, 0.56, 0, 0.12, chassis);
      const handPivot = new THREE.Group();
      handPivot.position.set(0.56, 0.52, 0.12);
      aiGroup.add(handPivot);
      vf.box(handPivot, 0.16, 0.14, 0.16, 0, 0, 0, silver);
      vf.box(handPivot, 0.38, 0.12, 0.34, 0, 0.14, 0, silver);

      const fingerPivots: THREE.Group[] = [];
      for (const [fx, fz, isThumb] of [
        [-0.14, -0.14, false],
        [-0.045, -0.16, false],
        [0.05, -0.16, false],
        [0.145, -0.13, false],
        [-0.2, 0.08, true],
      ] as const) {
        const fp = new THREE.Group();
        fp.position.set(fx, 0.24, fz);
        handPivot.add(fp);
        vf.box(fp, 0.072, isThumb ? 0.22 : 0.3, 0.072, 0, 0, 0, silver);
        vf.box(fp, 0.068, 0.12, 0.068, 0, isThumb ? 0.22 : 0.3, 0.02, vf.mat(0x38bdf8));
        fingerPivots.push(fp);
      }

      const holoMat = vf.uniqueMat(0xa78bfa, {
        emissive: 0x8b5cf6,
        emissiveIntensity: 0.98,
        roughness: 0.15,
        transparent: true,
        opacity: 0.88,
      });
      const holoRingMat = vf.uniqueMat(0x22d3ee, {
        emissive: 0x22d3ee,
        emissiveIntensity: 0.9,
        roughness: 0.18,
      });
      const holoObj = new THREE.Group();
      holoObj.position.set(0.56, 1.34, 0.12);
      aiGroup.add(holoObj);
      vf.box(holoObj, 0.34, 0.34, 0.34, 0, -0.17, 0, holoMat, false, false);
      vf.box(holoObj, 0.5, 0.06, 0.08, 0, -0.03, 0, holoRingMat, false, false);
      vf.box(holoObj, 0.08, 0.06, 0.5, 0, -0.03, 0, holoRingMat, false, false);

      frameUpdaters.push((t, _dt, pulse, reduced) => {
        for (let g = 0; g < bladeMats.length; g++) {
          const wave = reduced ? 0.65 : 0.45 + 0.55 * Math.sin(t * 4.0 - g * 0.55);
          bladeMats[g].emissiveIntensity = wave + pulse * 0.45;
        }
        if (!reduced) {
          holoObj.rotation.x = t * 0.95;
          holoObj.rotation.y = t * 1.3;
          holoObj.position.y = 1.34 + Math.sin(t * 2.4) * 0.08;
          handPivot.rotation.y = Math.sin(t * 1.2) * 0.26;
          for (let f = 0; f < fingerPivots.length; f++) {
            fingerPivots[f].rotation.x = 0.2 + Math.sin(t * 2.2 + f * 0.6) * 0.18;
          }
        }
      });

      if (rigProp) {
        handledPropIds.add(rigProp.id);
        registerPropHotspot(
          island,
          rigProp,
          islandGroup,
          [holoMat, holoRingMat],
          2.56,
          [2.15, 2.5, 1.6],
          aiGroup,
        );
      }

      // 2. Smart Glasses (CNSG) Display Pedestal + Glowing Green Navigation Arrow (smart-glasses-pedestal)
      const glassesProp =
        propById.get('smart-glasses-pedestal') ?? propById.get('smart-glasses-cnsg-portal');
      if (glassesProp) {
        handledPropIds.add(glassesProp.id);
        const gPed = new THREE.Group();
        gPed.position.set(glassesProp.localPos[0], glassesProp.localPos[1], glassesProp.localPos[2]);
        gPed.rotation.y = cozyCamYaw(glassesProp.localPos[0]);
        islandGroup.add(gPed);

        const lensHolo = vf.uniqueMat(0x38bdf8, {
          emissive: 0x22d3ee,
          emissiveIntensity: 0.72,
          transparent: true,
          opacity: 0.68,
          roughness: 0.14,
        });
        const navGreen = vf.uniqueMat(0x4ade80, {
          emissive: 0x22c55e,
          emissiveIntensity: 1.0,
          roughness: 0.18,
        });

        vf.box(gPed, 1.04, 0.16, 0.92, 0, 0, 0, chassis);
        vf.box(gPed, 0.72, 0.72, 0.64, 0, 0.16, 0, vf.mat(0x1e293b));
        vf.box(gPed, 0.8, 0.06, 0.72, 0, 0.88, 0, silver);
        vf.box(gPed, 0.08, 0.24, 0.08, 0, 0.94, -0.06, silver);

        // Sleek Voxel AR / Smart Glasses
        const glassesHead = new THREE.Group();
        glassesHead.position.set(0, 1.18, 0);
        gPed.add(glassesHead);
        vf.box(glassesHead, 0.72, 0.06, 0.07, 0, 0.14, 0.1, chassis);
        vf.box(glassesHead, 0.27, 0.15, 0.04, -0.19, 0, 0.11, lensHolo, false, false);
        vf.box(glassesHead, 0.27, 0.15, 0.04, 0.19, 0, 0.11, lensHolo, false, false);
        vf.box(glassesHead, 0.06, 0.055, 0.48, -0.34, 0.12, -0.12, chassis);
        vf.box(glassesHead, 0.06, 0.055, 0.48, 0.34, 0.12, -0.12, chassis);
        vf.box(glassesHead, 0.05, 0.05, 0.05, 0.33, 0.14, 0.14, navGreen, false, false);

        // Glowing Green Navigation Arrow projected ahead of lenses
        const arrowGroup = new THREE.Group();
        arrowGroup.position.set(0, 1.46, 0.28);
        gPed.add(arrowGroup);
        vf.box(arrowGroup, 0.1, 0.05, 0.24, 0, 0, -0.06, navGreen, false, false);
        const wingL = vf.box(arrowGroup, 0.18, 0.05, 0.07, -0.06, 0, 0.08, navGreen, false, false);
        wingL.rotation.y = 0.65;
        const wingR = vf.box(arrowGroup, 0.18, 0.05, 0.07, 0.06, 0, 0.08, navGreen, false, false);
        wingR.rotation.y = -0.65;

        frameUpdaters.push((t, _dt, pulse, reduced) => {
          if (!reduced) {
            arrowGroup.position.z = 0.28 + Math.sin(t * 3.0) * 0.07;
            arrowGroup.position.y = 1.46 + Math.cos(t * 2.4) * 0.04;
          }
          navGreen.emissiveIntensity = 0.9 + pulse * 0.5;
        });

        registerPropHotspot(
          island,
          glassesProp,
          islandGroup,
          [navGreen, lensHolo],
          1.92,
          [1.45, 1.95, 1.45],
          gPed,
        );
      }

      // 3. Summit Poly-Synth Jam Pad (summit-synth-pad)
      const synthProp = propById.get('summit-synth-pad');
      if (synthProp) {
        handledPropIds.add(synthProp.id);
        const sGroup = new THREE.Group();
        sGroup.position.set(synthProp.localPos[0], synthProp.localPos[1], synthProp.localPos[2]);
        sGroup.rotation.y = cozyCamYaw(synthProp.localPos[0]);
        islandGroup.add(sGroup);

        vf.box(sGroup, 0.12, 0.74, 0.12, -0.5, 0, 0, chassis);
        vf.box(sGroup, 0.12, 0.74, 0.12, 0.5, 0, 0, chassis);
        vf.box(sGroup, 1.38, 0.12, 0.82, 0, 0.74, 0, chassis);
        vf.box(sGroup, 0.08, 0.06, 0.56, -0.58, 0.86, 0, silver);
        const padMats: THREE.MeshStandardMaterial[] = [];
        const padPalette = [0xf472b6, 0x38bdf8, 0xa78bfa, 0x34d399, 0xfbbf24];
        for (let r = 0; r < 2; r++) {
          for (let c = 0; c < 4; c++) {
            const col = padPalette[(c + r * 2) % padPalette.length];
            const pm = vf.uniqueMat(col, { emissive: col, emissiveIntensity: 0.88, roughness: 0.24 });
            padMats.push(pm);
            vf.box(
              sGroup,
              0.22,
              0.055,
              0.22,
              0.06 + (c - 1.5) * 0.27,
              0.86,
              (r - 0.5) * 0.28,
              pm,
              false,
              false,
            );
          }
        }
        frameUpdaters.push((t, _dt, pulse, reduced) => {
          for (let i = 0; i < padMats.length; i++) {
            const beat = reduced ? 0.65 : 0.45 + 0.45 * Math.sin(t * 3.8 + i * 0.9);
            padMats[i].emissiveIntensity = beat + pulse * 0.85;
          }
        });
        registerPropHotspot(island, synthProp, islandGroup, padMats, 1.58, [1.55, 1.9, 1.45], sGroup);
      }

      // 4. Twin Glowing Connect Portals (summit-contact-portals + fallback individual portals)
      const twinProp = propById.get('summit-contact-portals');
      const pillarStone = vf.mat(0x312e81, { roughness: 0.58 });
      if (twinProp) {
        handledPropIds.add(twinProp.id);
        const twinGroup = new THREE.Group();
        twinGroup.position.set(twinProp.localPos[0], twinProp.localPos[1], twinProp.localPos[2]);
        twinGroup.rotation.y = cozyCamYaw(twinProp.localPos[0]);
        islandGroup.add(twinGroup);

        const ghMat = vf.uniqueMat(0xc084fc, {
          emissive: 0xa855f7,
          emissiveIntensity: 0.9,
          transparent: true,
          opacity: 0.64,
          roughness: 0.15,
        });
        const liMat = vf.uniqueMat(0x38bdf8, {
          emissive: 0x0ea5e9,
          emissiveIntensity: 0.9,
          transparent: true,
          opacity: 0.64,
          roughness: 0.15,
        });

        vf.box(twinGroup, 2.08, 0.16, 0.56, 0, 0, 0, pillarStone);
        for (const [archX, fieldMat] of [
          [-0.5, ghMat],
          [0.5, liMat],
        ] as const) {
          vf.box(twinGroup, 0.16, 1.58, 0.24, archX - 0.34, 0.16, 0, pillarStone);
          vf.box(twinGroup, 0.16, 1.58, 0.24, archX + 0.34, 0.16, 0, pillarStone);
          vf.box(twinGroup, 0.88, 0.18, 0.3, archX, 1.74, 0, pillarStone);
          vf.box(twinGroup, 0.52, 1.54, 0.07, archX, 0.18, 0, fieldMat, false, false);
        }
        vf.box(twinGroup, 2.04, 0.08, 0.34, 0, 1.92, 0, silver);

        registerPropHotspot(
          island,
          twinProp,
          islandGroup,
          [ghMat, liMat],
          2.28,
          [2.15, 2.15, 1.3],
          twinGroup,
        );
      }

      for (const prop of island.props) {
        if (prop.kind !== 'portal' || handledPropIds.has(prop.id)) continue;
        handledPropIds.add(prop.id);
        const pGroup = new THREE.Group();
        pGroup.position.set(prop.localPos[0], prop.localPos[1], prop.localPos[2]);
        pGroup.rotation.y = cozyCamYaw(prop.localPos[0]);
        islandGroup.add(pGroup);

        const portalColor = prop.id.includes('github') ? 0xc084fc : 0x38bdf8;
        const fieldMat = vf.uniqueMat(portalColor, {
          emissive: portalColor,
          emissiveIntensity: 0.88,
          transparent: true,
          opacity: 0.62,
          roughness: 0.15,
        });
        vf.box(pGroup, 1.12, 0.14, 0.52, 0, 0, 0, pillarStone);
        vf.box(pGroup, 0.18, 1.56, 0.24, -0.38, 0.14, 0, pillarStone);
        vf.box(pGroup, 0.18, 1.56, 0.24, 0.38, 0.14, 0, pillarStone);
        vf.box(pGroup, 1.08, 0.2, 0.3, 0, 1.7, 0, pillarStone);
        vf.box(pGroup, 0.56, 1.52, 0.07, 0, 0.16, 0, fieldMat, false, false);
        registerPropHotspot(island, prop, islandGroup, [fieldMat], 2.15, [1.35, 2.1, 1.2], pGroup);
      }
    }

    return handledPropIds;
  };

  // Build all Voxel Islands
  for (const island of islands) {
    const [cx, cy, cz] = island.center;
    const [hx, hz] = island.halfSize;
    const w = hx * 2;
    const d = hz * 2;

    const islandGroup = new THREE.Group();
    islandGroup.position.set(cx, cy, cz);
    scene.add(islandGroup);

    const topMat = vf.mat(island.palette.top, { roughness: 0.78, metalness: 0.02 });
    const sideMat = vf.mat(island.palette.side, { roughness: 0.85, metalness: 0.04 });
    const accentMat = vf.mat(island.palette.accent, { roughness: 0.58, metalness: 0.08 });
    const deepRockColor = new THREE.Color(island.palette.side).multiplyScalar(0.68);
    const deepRockMat = vf.mat(deepRockColor.getHex(), { roughness: 0.92 });
    const tileColor = new THREE.Color(island.palette.top).lerp(new THREE.Color(island.palette.accent), 0.12);
    const tileMat = vf.mat(tileColor.getHex(), { roughness: 0.76 });

    // Crisp top walkable deck + rim trim + stepped voxel rocky underside
    vf.box(islandGroup, w, 0.38, d, 0, -0.38, 0, topMat, true, true);
    vf.box(islandGroup, w + 0.12, 0.12, d + 0.12, 0, -0.5, 0, accentMat, true, true);
    vf.box(islandGroup, w * 0.88, 0.56, d * 0.88, 0, -1.06, 0, sideMat, true, true);
    vf.box(islandGroup, w * 0.7, 0.62, d * 0.7, 0.15, -1.68, -0.1, sideMat, true, false);
    vf.box(islandGroup, w * 0.48, 0.68, d * 0.48, -0.12, -2.36, 0.14, deepRockMat, false, false);
    vf.box(islandGroup, w * 0.24, 0.58, d * 0.24, 0.08, -2.94, -0.05, deepRockMat, false, false);

    // Organic rocky corner outcrop cubes underneath
    for (let r = 0; r < 6; r++) {
      const rx = (hash01(island.index * 17 + r * 3) - 0.5) * (w * 0.62);
      const rz = (hash01(island.index * 17 + r * 3 + 1) - 0.5) * (d * 0.62);
      const rw = 0.8 + hash01(island.index * 17 + r * 3 + 2) * 1.1;
      vf.box(islandGroup, rw, 0.55, rw, rx, -1.95 - (r % 2) * 0.45, rz, deepRockMat, false, false);
    }

    // Subtle checkerboard voxel tile accents on deck
    const gridCols = Math.max(2, Math.floor(w - 1.2));
    const gridRows = Math.max(2, Math.floor(d - 1.2));
    for (let gx = 0; gx < gridCols; gx++) {
      for (let gz = 0; gz < gridRows; gz++) {
        if ((gx + gz) % 2 !== 0) continue;
        const tx = (gx - (gridCols - 1) * 0.5) * 0.96;
        const tz = (gz - (gridRows - 1) * 0.5) * 0.96;
        vf.box(islandGroup, 0.86, 0.02, 0.86, tx, 0, tz, tileMat, false, true);
      }
    }

    // 4 Glowing Corner Beacons
    const beaconPedMat = vf.mat(0x334155, { roughness: 0.6 });
    const cornerMat = vf.uniqueMat(island.palette.glow, {
      emissive: island.palette.glow,
      emissiveIntensity: 0.5,
      roughness: 0.25,
    });
    cornerBeaconMats.push({ islandIndex: island.index, mat: cornerMat });
    for (const [sx, sz] of [
      [-hx + 0.28, -hz + 0.28],
      [hx - 0.28, -hz + 0.28],
      [-hx + 0.28, hz - 0.28],
      [hx - 0.28, hz - 0.28],
    ]) {
      vf.box(islandGroup, 0.3, 0.26, 0.3, sx, 0, sz, beaconPedMat);
      vf.box(islandGroup, 0.22, 0.22, 0.22, sx, 0.26, sz, cornerMat, false, false);
    }

    // Bespoke set-pieces + fallback for any remaining props
    const handledProps = buildIslandSetPieces(island, islandGroup);
    for (const prop of island.props) {
      if (handledProps.has(prop.id)) continue;
      const { entry, root } = registerPropHotspot(island, prop, islandGroup, []);
      const mats = buildFallbackPropModel(root, island, prop);
      entry.highlightMats.push(...mats);
      entry.baseEmissive.push(...mats.map((m) => m.emissiveIntensity));
    }
  }

  // Build 3D Voxel Ladders / Bridges between island[i] and island[i+1]
  for (let i = 0; i < Math.max(0, islands.length - 1); i++) {
    const seg = getLadderSegment(islands, i);
    const fromIsland = islands[i];
    const p0 = new THREE.Vector3(...seg.edgeStart);
    const p1 = new THREE.Vector3(...seg.edgeEnd);
    const spanVec = new THREE.Vector3().subVectors(p1, p0);
    const spanLen = Math.max(0.5, spanVec.length());
    const dir = spanVec.clone().normalize();

    // Perpendicular horizontal vector for twin ladder rails
    const sideVec = new THREE.Vector3(-seg.dirXZ[1], 0, seg.dirXZ[0]).normalize();
    const ladderGroup = new THREE.Group();
    scene.add(ladderGroup);

    const railMat = vf.uniqueMat(fromIsland.palette.accent, {
      emissive: fromIsland.palette.glow,
      emissiveIntensity: 0.12,
      roughness: 0.45,
      transparent: true,
      opacity: 0.26,
    });

    const railQuat = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir);
    const mid = p0.clone().addScaledVector(spanVec, 0.5);
    for (const sideSign of [-1, 1]) {
      const rail = new THREE.Mesh(vf.boxGeo, railMat);
      rail.scale.set(0.11, spanLen, 0.14);
      rail.position
        .copy(mid)
        .addScaledVector(sideVec, sideSign * 0.44)
        .add(new THREE.Vector3(0, -0.04, 0));
      rail.quaternion.copy(railQuat);
      rail.castShadow = true;
      ladderGroup.add(rail);
    }

    const rungCount = Math.max(6, Math.round(spanLen * 2.1));
    const rungs: THREE.Mesh[] = [];
    const rungMats: THREE.MeshStandardMaterial[] = [];
    const rungYaw = Math.atan2(seg.dirXZ[0], seg.dirXZ[1]);

    for (let r = 0; r < rungCount; r++) {
      const t = (r + 0.6) / rungCount;
      const rp = p0.clone().addScaledVector(spanVec, t);
      const rm = vf.uniqueMat(fromIsland.palette.top, {
        emissive: fromIsland.palette.glow,
        emissiveIntensity: 0.1,
        roughness: 0.42,
        transparent: true,
        opacity: 0.24,
      });
      const rung = new THREE.Mesh(vf.boxGeo, rm);
      rung.scale.set(0.84, 0.1, 0.24);
      rung.position.set(rp.x, rp.y - 0.03, rp.z);
      rung.rotation.y = rungYaw;
      rung.castShadow = true;
      rung.receiveShadow = true;
      ladderGroup.add(rung);
      rungs.push(rung);
      rungMats.push(rm);
    }

    // Floating padlock + 8-segment timer progress ring at ladder base
    const lockGroup = new THREE.Group();
    lockGroup.position.set(seg.start[0], seg.start[1] + 0.72, seg.start[2]);
    lockGroup.rotation.y = rungYaw;
    scene.add(lockGroup);

    const lockBodyMat = vf.mat(0xfbbf24, { roughness: 0.35, metalness: 0.45 });
    const shackleMat = vf.mat(0xe2e8f0, { roughness: 0.3, metalness: 0.7 });
    vf.box(lockGroup, 0.28, 0.24, 0.14, 0, -0.1, 0, lockBodyMat, false, false);
    vf.box(lockGroup, 0.05, 0.14, 0.06, -0.07, 0.14, 0, shackleMat, false, false);
    vf.box(lockGroup, 0.05, 0.14, 0.06, 0.07, 0.14, 0, shackleMat, false, false);
    vf.box(lockGroup, 0.19, 0.05, 0.06, 0, 0.24, 0, shackleMat, false, false);

    const ringMats: THREE.MeshStandardMaterial[] = [];
    for (let s = 0; s < 8; s++) {
      const ang = (s / 8) * Math.PI * 2 - Math.PI * 0.5;
      const rm = vf.uniqueMat(0x64748b, {
        emissive: 0x38bdf8,
        emissiveIntensity: 0.05,
        roughness: 0.3,
      });
      const segMesh = new THREE.Mesh(vf.boxGeo, rm);
      segMesh.scale.set(0.09, 0.09, 0.06);
      segMesh.position.set(Math.cos(ang) * 0.36, 0.04 + Math.sin(ang) * 0.36, 0);
      lockGroup.add(segMesh);
      ringMats.push(rm);
    }

    ladderVisuals.push({
      ladderIndex: i,
      rungs,
      rungMats,
      railMat,
      lockGroup,
      ringMats,
      unlockAnim: 0,
    });
  }

  // Build Photo-Accurate Voxel Avatar ("Voxel Francesco")
  const avatarRoot = new THREE.Group();
  avatarRoot.position.set(...navState.position);
  scene.add(avatarRoot);

  const shadowMat = vf.uniqueMat(0x090d16, {
    transparent: true,
    opacity: 0.28,
    roughness: 1,
  });
  shadowMat.depthWrite = false;
  const shadowBlob = new THREE.Mesh(vf.circleGeo, shadowMat);
  shadowBlob.rotation.x = -Math.PI * 0.5;
  shadowBlob.position.y = 0.018;
  avatarRoot.add(shadowBlob);

  const avatarBody = new THREE.Group();
  avatarRoot.add(avatarBody);

  const skinMat = vf.mat(0xe2b492, { roughness: 0.64 });
  const skinShadeMat = vf.mat(0xc99673, { roughness: 0.68 });
  const browMat = vf.mat(0x3a2a1e, { roughness: 0.8 });
  const eyeMat = vf.mat(0x3d2516, { roughness: 0.28 });
  const scleraMat = vf.mat(0xf8fafc, { roughness: 0.32 });
  const smileMat = vf.mat(0xb87860, { roughness: 0.6 });
  const hairBase = vf.mat(0x5a402e, { roughness: 0.78 });
  const hairHighlight = vf.mat(0x7b5b42, { roughness: 0.72 });
  const hairShadow = vf.mat(0x3b281c, { roughness: 0.84 });
  const teeMat = vf.mat(0xeef2f7, { roughness: 0.6 });
  const collarMat = vf.mat(0xd5dce6, { roughness: 0.64 });
  const chinoMat = vf.mat(0x233044, { roughness: 0.76 });
  const shoeMat = vf.mat(0xf8fafc, { roughness: 0.48 });
  const soleMat = vf.mat(0x94a3b8, { roughness: 0.68 });
  const slingMat = vf.mat(0x8b5e3c, { roughness: 0.68 });
  const slingTrimMat = vf.mat(0x6b4428, { roughness: 0.72 });
  const buckleMat = vf.mat(0xcbd5e1, { roughness: 0.32, metalness: 0.6 });

  const leftLeg = new THREE.Group();
  leftLeg.position.set(-0.11, 0.35, 0);
  avatarBody.add(leftLeg);
  vf.box(leftLeg, 0.165, 0.255, 0.18, 0, -0.255, 0, chinoMat);
  vf.box(leftLeg, 0.175, 0.065, 0.24, 0, -0.32, 0.03, shoeMat);
  vf.box(leftLeg, 0.18, 0.03, 0.25, 0, -0.35, 0.03, soleMat);

  const rightLeg = new THREE.Group();
  rightLeg.position.set(0.11, 0.35, 0);
  avatarBody.add(rightLeg);
  vf.box(rightLeg, 0.165, 0.255, 0.18, 0, -0.255, 0, chinoMat);
  vf.box(rightLeg, 0.175, 0.065, 0.24, 0, -0.32, 0.03, shoeMat);
  vf.box(rightLeg, 0.18, 0.03, 0.25, 0, -0.35, 0.03, soleMat);

  // Chino waist + crisp cool-white crew-neck t-shirt + ribbed collar + warm leather sling pack
  vf.box(avatarBody, 0.42, 0.045, 0.26, 0, 0.335, 0, chinoMat);
  vf.box(avatarBody, 0.45, 0.42, 0.28, 0, 0.37, 0, teeMat);
  vf.box(avatarBody, 0.26, 0.042, 0.22, 0, 0.78, 0.01, collarMat);
  vf.box(avatarBody, 0.16, 0.032, 0.03, 0, 0.756, 0.136, collarMat);
  vf.box(avatarBody, 0.18, 0.06, 0.17, 0, 0.8, 0, skinShadeMat);

  const chestStrap = vf.box(avatarBody, 0.062, 0.41, 0.025, -0.01, 0.39, 0.145, slingMat);
  chestStrap.rotation.z = 0.52;
  vf.box(avatarBody, 0.072, 0.032, 0.3, -0.125, 0.782, 0, slingMat);
  vf.box(avatarBody, 0.29, 0.33, 0.14, 0.02, 0.42, -0.2, slingMat);
  vf.box(avatarBody, 0.27, 0.085, 0.15, 0.02, 0.67, -0.2, slingTrimMat);
  vf.box(avatarBody, 0.21, 0.14, 0.04, 0.02, 0.45, -0.28, slingTrimMat);
  vf.box(avatarBody, 0.055, 0.048, 0.02, 0.02, 0.56, -0.3, buckleMat);

  // Short white sleeves exposing warm-tan lower arms
  const leftArm = new THREE.Group();
  leftArm.position.set(-0.295, 0.755, 0);
  avatarBody.add(leftArm);
  vf.box(leftArm, 0.145, 0.15, 0.155, 0, -0.15, 0, teeMat);
  vf.box(leftArm, 0.15, 0.025, 0.16, 0, -0.172, 0, collarMat);
  vf.box(leftArm, 0.115, 0.19, 0.115, 0, -0.36, 0, skinMat);
  vf.box(leftArm, 0.12, 0.06, 0.125, 0, -0.415, 0.005, skinShadeMat);

  const rightArm = new THREE.Group();
  rightArm.position.set(0.295, 0.755, 0);
  avatarBody.add(rightArm);
  vf.box(rightArm, 0.145, 0.15, 0.155, 0, -0.15, 0, teeMat);
  vf.box(rightArm, 0.15, 0.025, 0.16, 0, -0.172, 0, collarMat);
  vf.box(rightArm, 0.115, 0.19, 0.115, 0, -0.36, 0, skinMat);
  vf.box(rightArm, 0.12, 0.06, 0.125, 0, -0.415, 0.005, skinShadeMat);

  // Clean-shaven head, no glasses, expressive dark brows, chestnut tousled wavy-curly hair
  const headGroup = new THREE.Group();
  headGroup.position.set(0, 0.84, 0);
  avatarBody.add(headGroup);
  vf.box(headGroup, 0.44, 0.42, 0.42, 0, 0, 0, skinMat);

  // Ears, subtle cheek shading, nose, warm smile
  vf.box(headGroup, 0.048, 0.11, 0.09, -0.235, 0.13, -0.01, skinShadeMat);
  vf.box(headGroup, 0.048, 0.11, 0.09, 0.235, 0.13, -0.01, skinShadeMat);
  vf.box(headGroup, 0.075, 0.045, 0.018, -0.145, 0.115, 0.206, skinShadeMat);
  vf.box(headGroup, 0.075, 0.045, 0.018, 0.145, 0.115, 0.206, skinShadeMat);
  vf.box(headGroup, 0.062, 0.088, 0.042, 0, 0.136, 0.218, skinMat);
  vf.box(headGroup, 0.062, 0.024, 0.036, 0, 0.122, 0.216, skinShadeMat);
  vf.box(headGroup, 0.135, 0.032, 0.022, 0, 0.072, 0.212, smileMat);
  vf.box(headGroup, 0.036, 0.028, 0.02, -0.074, 0.084, 0.211, skinShadeMat);
  vf.box(headGroup, 0.036, 0.028, 0.02, 0.074, 0.084, 0.211, skinShadeMat);

  // Dark-brown eyes + thick dark-brown eyebrows
  vf.box(headGroup, 0.095, 0.055, 0.018, -0.105, 0.185, 0.208, scleraMat);
  vf.box(headGroup, 0.095, 0.055, 0.018, 0.105, 0.185, 0.208, scleraMat);
  vf.box(headGroup, 0.062, 0.058, 0.024, -0.1, 0.185, 0.212, eyeMat);
  vf.box(headGroup, 0.062, 0.058, 0.024, 0.1, 0.185, 0.212, eyeMat);
  const leftBrow = vf.box(headGroup, 0.135, 0.044, 0.032, -0.108, 0.256, 0.214, browMat);
  leftBrow.rotation.z = 0.06;
  const rightBrow = vf.box(headGroup, 0.135, 0.044, 0.032, 0.108, 0.256, 0.214, browMat);
  rightBrow.rotation.z = -0.06;
  vf.box(headGroup, 0.044, 0.034, 0.028, -0.17, 0.246, 0.21, browMat);
  vf.box(headGroup, 0.044, 0.034, 0.028, 0.17, 0.246, 0.21, browMat);

  // Medium chestnut wavy-curly hair: tapered sides, nape curl, high tousled crown & fringe
  vf.box(headGroup, 0.48, 0.11, 0.45, 0, 0.36, -0.01, hairShadow);
  vf.box(headGroup, 0.46, 0.12, 0.44, 0, 0.42, 0.01, hairBase);
  vf.box(headGroup, 0.47, 0.24, 0.13, 0, 0.16, -0.185, hairBase);
  vf.box(headGroup, 0.43, 0.13, 0.11, 0, 0.06, -0.19, hairShadow);
  vf.box(headGroup, 0.33, 0.07, 0.085, 0, 0.015, -0.225, hairBase);
  vf.box(headGroup, 0.11, 0.06, 0.075, -0.11, 0.02, -0.24, hairShadow);
  vf.box(headGroup, 0.11, 0.06, 0.075, 0.12, 0.025, -0.235, hairShadow);
  // Tapered sides
  vf.box(headGroup, 0.088, 0.17, 0.35, -0.23, 0.24, -0.01, hairBase);
  vf.box(headGroup, 0.088, 0.17, 0.35, 0.23, 0.24, -0.01, hairBase);
  vf.box(headGroup, 0.072, 0.1, 0.14, -0.225, 0.17, 0.1, hairShadow);
  vf.box(headGroup, 0.072, 0.1, 0.14, 0.225, 0.17, 0.1, hairShadow);
  vf.box(headGroup, 0.068, 0.11, 0.12, -0.215, 0.08, -0.12, hairShadow);
  vf.box(headGroup, 0.068, 0.11, 0.12, 0.215, 0.08, -0.12, hairShadow);

  // High fluffy tousled crown curls
  const crownCurls: Array<
    [number, number, number, number, number, number, THREE.Material, number, number, number]
  > = [
    [0.19, 0.12, 0.19, -0.13, 0.5, 0.1, hairBase, 0.08, 0.2, -0.1],
    [0.2, 0.13, 0.19, 0.11, 0.51, 0.08, hairHighlight, -0.06, -0.24, 0.08],
    [0.21, 0.135, 0.2, 0, 0.53, -0.02, hairBase, 0.1, 0.15, 0.05],
    [0.18, 0.11, 0.18, -0.14, 0.49, -0.09, hairShadow, -0.08, 0.12, 0.09],
    [0.18, 0.11, 0.18, 0.14, 0.49, -0.1, hairBase, 0.06, -0.16, -0.08],
    [0.22, 0.1, 0.14, 0.01, 0.48, -0.16, hairHighlight, -0.1, 0.08, 0.04],
    [0.15, 0.095, 0.15, -0.07, 0.585, 0.06, hairHighlight, 0.12, 0.34, -0.12],
    [0.14, 0.09, 0.14, 0.09, 0.59, -0.01, hairHighlight, -0.1, -0.28, 0.14],
    [0.12, 0.08, 0.14, -0.17, 0.54, 0, hairHighlight, 0, 0.2, 0.18],
    // Messy textured fringe sitting just above eyebrows (no rigid part)
    [0.13, 0.1, 0.11, -0.08, 0.328, 0.215, hairBase, 0.14, 0.1, -0.08],
    [0.12, 0.1, 0.11, 0.055, 0.324, 0.22, hairHighlight, 0.16, -0.12, 0.09],
    [0.11, 0.095, 0.1, -0.18, 0.315, 0.195, hairShadow, 0.1, 0.2, 0.12],
    [0.115, 0.095, 0.1, 0.165, 0.32, 0.2, hairBase, 0.1, -0.18, -0.1],
    [0.15, 0.09, 0.11, -0.01, 0.4, 0.225, hairHighlight, 0.18, 0.08, 0.05],
  ];
  for (const [cw, ch, cd, cxp, cyp, czp, cmat, rx, ry, rz] of crownCurls) {
    const tuft = vf.box(headGroup, cw, ch, cd, cxp, cyp, czp, cmat);
    tuft.rotation.set(rx, ry, rz);
  }

  const addGuitarStrap = (
    parent: THREE.Group,
    strapMat: THREE.Material,
    pinMat: THREE.Material,
  ): void => {
    vf.box(parent, 0.07, 0.034, 0.306, 0.145, 0.784, 0, strapMat);
    const front = vf.box(parent, 0.058, 0.34, 0.024, 0.175, 0.46, 0.149, strapMat);
    front.rotation.z = 0.22;
    const back = vf.box(parent, 0.058, 0.36, 0.024, 0.06, 0.45, -0.152, strapMat);
    back.rotation.z = -0.34;
    vf.box(parent, 0.032, 0.032, 0.03, 0.22, 0.45, 0.166, pinMat);
  };

  // 1) Held Cherry-Crimson & Sunburst Electric Guitar (`pose.instrument === 'electric-guitar'`)
  const heldElectricGuitarGroup = new THREE.Group();
  heldElectricGuitarGroup.visible = false;
  avatarBody.add(heldElectricGuitarGroup);

  const elecStrapMat = vf.mat('#18181b', { roughness: 0.76 });
  const elecCrimsonMat = vf.mat('#dc2626', {
    emissive: '#dc2626',
    emissiveIntensity: 0.16,
    roughness: 0.28,
    metalness: 0.16,
  });
  const elecSunburstMat = vf.mat('#f59e0b', {
    emissive: '#f59e0b',
    emissiveIntensity: 0.2,
    roughness: 0.3,
  });
  const elecGuardMat = vf.mat('#f8fafc', { roughness: 0.32 });
  const elecPickupMat = vf.mat('#cbd5e1', { roughness: 0.2, metalness: 0.86 });
  const elecChromeMat = vf.mat('#e2e8f0', { roughness: 0.18, metalness: 0.88 });
  const elecMapleNeckMat = vf.mat('#b45309', { roughness: 0.52 });
  const rosewoodMat = vf.mat('#3f1d0b', { roughness: 0.58 });
  const elecCableGlowMat = vf.uniqueMat('#22d3ee', {
    emissive: '#22d3ee',
    emissiveIntensity: 0.85,
    roughness: 0.2,
  });
  const elecCableAmberMat = vf.uniqueMat('#f59e0b', {
    emissive: '#f59e0b',
    emissiveIntensity: 0.8,
    roughness: 0.2,
  });

  addGuitarStrap(heldElectricGuitarGroup, elecStrapMat, elecChromeMat);

  const electricGuitarRig = new THREE.Group();
  electricGuitarRig.position.set(0.055, 0.485, 0.205);
  electricGuitarRig.rotation.set(0.04, 0.08, -0.54);
  heldElectricGuitarGroup.add(electricGuitarRig);

  // Sleek double-cutaway crimson & sunburst solid body + upper/lower Strat horns
  vf.box(electricGuitarRig, 0.23, 0.27, 0.076, 0.13, -0.135, 0, elecCrimsonMat);
  vf.box(electricGuitarRig, 0.15, 0.19, 0.076, 0.005, -0.095, 0, elecCrimsonMat);
  vf.box(electricGuitarRig, 0.14, 0.21, 0.076, -0.1, -0.105, 0, elecCrimsonMat);
  vf.box(electricGuitarRig, 0.13, 0.058, 0.072, -0.185, 0.052, 0, elecCrimsonMat);
  vf.box(electricGuitarRig, 0.095, 0.054, 0.072, -0.16, -0.108, 0, elecCrimsonMat);
  vf.box(electricGuitarRig, 0.16, 0.17, 0.08, 0.11, -0.085, 0.001, elecSunburstMat);
  vf.box(electricGuitarRig, 0.11, 0.12, 0.08, -0.02, -0.06, 0.001, elecSunburstMat);

  // Contoured cream-white pickguard + 2 chrome metallic pickups + silver bridge + whammy bar
  vf.box(electricGuitarRig, 0.19, 0.155, 0.014, -0.015, -0.115, 0.038, elecGuardMat);
  vf.box(electricGuitarRig, 0.092, 0.052, 0.014, -0.12, 0.018, 0.038, elecGuardMat);
  vf.box(electricGuitarRig, 0.044, 0.118, 0.022, -0.065, -0.059, 0.043, elecPickupMat);
  vf.box(electricGuitarRig, 0.044, 0.118, 0.022, 0.042, -0.059, 0.043, elecPickupMat);
  vf.box(electricGuitarRig, 0.048, 0.132, 0.026, 0.145, -0.066, 0.043, elecChromeMat);
  vf.box(electricGuitarRig, 0.024, 0.024, 0.02, 0.085, -0.118, 0.048, elecChromeMat);
  vf.box(electricGuitarRig, 0.024, 0.024, 0.02, 0.135, -0.124, 0.048, elecChromeMat);
  const whammyBar = vf.box(
    electricGuitarRig,
    0.135,
    0.016,
    0.016,
    0.095,
    -0.095,
    0.068,
    elecChromeMat,
    false,
    false,
  );
  whammyBar.rotation.set(0.16, 0.28, -0.2);
  vf.box(electricGuitarRig, 0.026, 0.022, 0.022, 0.032, -0.085, 0.084, elecGuardMat, false, false);

  // Maple neck (`#b45309`) with rosewood fretboard + cream nut + angled headstock
  vf.box(electricGuitarRig, 0.38, 0.068, 0.038, -0.36, -0.034, 0, elecMapleNeckMat);
  vf.box(electricGuitarRig, 0.37, 0.064, 0.016, -0.355, -0.032, 0.024, rosewoodMat);
  vf.box(electricGuitarRig, 0.018, 0.068, 0.048, -0.548, -0.034, 0.01, elecGuardMat);

  const elecHeadstock = new THREE.Group();
  elecHeadstock.position.set(-0.555, 0, 0.01);
  elecHeadstock.rotation.set(0, -0.1, 0.14);
  electricGuitarRig.add(elecHeadstock);
  vf.box(elecHeadstock, 0.145, 0.092, 0.036, -0.072, -0.04, -0.008, elecCrimsonMat);
  vf.box(elecHeadstock, 0.138, 0.028, 0.038, -0.07, 0.032, -0.007, elecMapleNeckMat);
  for (const pegX of [-0.032, -0.074, -0.116]) {
    vf.box(elecHeadstock, 0.02, 0.03, 0.02, pegX, 0.056, -0.006, elecChromeMat);
  }

  // 3 metallic electric strings spanning silver bridge -> chrome pickups -> rosewood fretboard -> nut
  for (const strY of [-0.022, 0, 0.022]) {
    vf.box(
      electricGuitarRig,
      0.695,
      0.01,
      0.01,
      -0.2,
      strY - 0.005,
      0.058,
      elecChromeMat,
      false,
      false,
    );
  }

  // Glowing cyan/amber output jack & stage cable lead at lower bout
  vf.box(electricGuitarRig, 0.032, 0.032, 0.03, 0.235, -0.122, 0.006, elecChromeMat);
  const elecJackLeadA = vf.box(
    electricGuitarRig,
    0.095,
    0.026,
    0.026,
    0.285,
    -0.145,
    0.006,
    elecCableGlowMat,
    false,
    false,
  );
  elecJackLeadA.rotation.z = -0.45;
  const elecJackLeadB = vf.box(
    electricGuitarRig,
    0.095,
    0.024,
    0.024,
    0.34,
    -0.205,
    -0.012,
    elecCableAmberMat,
    false,
    false,
  );
  elecJackLeadB.rotation.z = -0.92;

  // 2) Held Natural Sitka-Spruce & Mahogany Dreadnought Acoustic Guitar (`pose.instrument === 'acoustic-guitar'`)
  const heldAcousticGuitarGroup = new THREE.Group();
  heldAcousticGuitarGroup.visible = false;
  avatarBody.add(heldAcousticGuitarGroup);

  const acLeatherStrapMat = vf.mat('#6b3a19', { roughness: 0.72 });
  const acSpruceMat = vf.mat('#eab308', {
    emissive: '#f59e0b',
    emissiveIntensity: 0.1,
    roughness: 0.44,
  });
  const acHoneySpruceMat = vf.mat('#fde68a', { roughness: 0.42 });
  const acMahoganyMat = vf.mat('#78350f', { roughness: 0.56 });
  const acSoundholeMat = vf.mat('#1c1917', { roughness: 0.9 });
  const acRosetteMat = vf.mat('#fef3c7', { roughness: 0.38 });
  const acBronzeStringMat = vf.mat('#fde68a', { roughness: 0.24, metalness: 0.76 });

  addGuitarStrap(heldAcousticGuitarGroup, acLeatherStrapMat, acBronzeStringMat);

  const acousticGuitarRig = new THREE.Group();
  acousticGuitarRig.position.set(0.05, 0.48, 0.21);
  acousticGuitarRig.rotation.set(0.03, 0.06, -0.44);
  heldAcousticGuitarGroup.add(acousticGuitarRig);

  // Full Dreadnought body: dark mahogany sides/back (`#78350f`) + golden-honey Sitka-spruce top (`#eab308` / `#fde68a`)
  vf.box(acousticGuitarRig, 0.26, 0.31, 0.112, 0.13, -0.155, 0, acMahoganyMat);
  vf.box(acousticGuitarRig, 0.18, 0.255, 0.112, 0, -0.1275, 0, acMahoganyMat);
  vf.box(acousticGuitarRig, 0.21, 0.275, 0.112, -0.125, -0.1375, 0, acMahoganyMat);

  vf.box(acousticGuitarRig, 0.244, 0.292, 0.016, 0.13, -0.146, 0.052, acSpruceMat);
  vf.box(acousticGuitarRig, 0.172, 0.238, 0.016, 0, -0.119, 0.052, acSpruceMat);
  vf.box(acousticGuitarRig, 0.196, 0.258, 0.016, -0.122, -0.129, 0.052, acSpruceMat);
  vf.box(acousticGuitarRig, 0.19, 0.21, 0.008, 0.125, -0.105, 0.062, acHoneySpruceMat);
  vf.box(acousticGuitarRig, 0.145, 0.18, 0.008, -0.115, -0.09, 0.062, acHoneySpruceMat);

  // Deep dark round soundhole (`#1c1917`) with cream rosette ring + teardrop guard + rosewood bridge
  const acRosetteRing = new THREE.Mesh(vf.circleGeo, acRosetteMat);
  acRosetteRing.scale.set(0.162, 0.162, 1);
  acRosetteRing.position.set(-0.032, 0, 0.068);
  acousticGuitarRig.add(acRosetteRing);

  const acRosetteInner = new THREE.Mesh(vf.circleGeo, acMahoganyMat);
  acRosetteInner.scale.set(0.14, 0.14, 1);
  acRosetteInner.position.set(-0.032, 0, 0.069);
  acousticGuitarRig.add(acRosetteInner);

  const acSoundholeDisc = new THREE.Mesh(vf.circleGeo, acSoundholeMat);
  acSoundholeDisc.scale.set(0.124, 0.124, 1);
  acSoundholeDisc.position.set(-0.032, 0, 0.07);
  acousticGuitarRig.add(acSoundholeDisc);

  vf.box(acousticGuitarRig, 0.108, 0.068, 0.008, -0.015, -0.118, 0.067, rosewoodMat);
  vf.box(acousticGuitarRig, 0.048, 0.145, 0.022, 0.145, -0.0725, 0.062, rosewoodMat);
  vf.box(acousticGuitarRig, 0.014, 0.112, 0.026, 0.142, -0.056, 0.066, acRosetteMat);

  // Mahogany neck + rosewood fingerboard + bone nut + mahogany headstock with 3x3 tuning pegs
  vf.box(acousticGuitarRig, 0.35, 0.072, 0.042, -0.375, -0.036, 0.018, acMahoganyMat);
  vf.box(acousticGuitarRig, 0.38, 0.068, 0.016, -0.355, -0.034, 0.052, rosewoodMat);
  vf.box(acousticGuitarRig, 0.018, 0.072, 0.052, -0.552, -0.036, 0.022, acRosetteMat);
  vf.box(acousticGuitarRig, 0.135, 0.104, 0.04, -0.625, -0.052, 0.016, acMahoganyMat);
  for (const pegX of [-0.595, -0.648]) {
    vf.box(acousticGuitarRig, 0.024, 0.032, 0.022, pegX, 0.052, 0.018, acBronzeStringMat);
    vf.box(acousticGuitarRig, 0.024, 0.032, 0.022, pegX, -0.084, 0.018, acBronzeStringMat);
  }

  // 3 warm bronze-gold strings spanning rosewood bridge -> round soundhole -> nut
  for (const strY of [-0.022, 0, 0.022]) {
    vf.box(
      acousticGuitarRig,
      0.695,
      0.011,
      0.011,
      -0.205,
      strY - 0.0055,
      0.078,
      acBronzeStringMat,
      false,
      false,
    );
  }

  // Input, raycasting, and reduced-motion state
  const pressedKeys = new Set<string>();
  let joystickX = 0;
  let joystickY = 0;
  let hoveredEntry: PropVisualEntry | null = null;
  let pointerDownPos: { x: number; y: number } | null = null;
  let activeFloorPianoKey: number | null = null;
  let lastFloorTriggerSec = -10;
  let prevStepIndex = 0;

  const raycaster = new THREE.Raycaster();
  const pointerNdc = new THREE.Vector2();
  const reducedMotionQuery =
    typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      ? window.matchMedia('(prefers-reduced-motion: reduce)')
      : null;
  let reducedMotion = reducedMotionQuery?.matches ?? false;
  const onReducedMotionChange = (e: MediaQueryListEvent): void => {
    reducedMotion = e.matches;
  };
  reducedMotionQuery?.addEventListener('change', onReducedMotionChange);

  // Live 3D Performance Mode state
  let savedAvatarPos: [number, number, number] | null = null;
  let savedAvatarIslandIndex = -1;
  let lastPerfNoteStep = -1;

  const computePerformanceSpot = (
    pose: PerformancePose,
    island: IslandSpec,
  ): { pos: [number, number, number]; yaw: number; noteAnchor: [number, number, number] } => {
    const [cx, cy, cz] = island.center;
    if (pose.instrument === 'piano') {
      const pianoProp = island.props.find((p) => p.id === 'voxel-upright-piano');
      const px = pianoProp ? pianoProp.localPos[0] : -2.2;
      const py = pianoProp ? pianoProp.localPos[1] : 0;
      const pz = pianoProp ? pianoProp.localPos[2] : -2.0;
      const pianoYaw = cozyCamYaw(px);
      const bx = cx + px + Math.sin(pianoYaw) * 0.64;
      const by = cy + py + 0.14;
      const bz = cz + pz + Math.cos(pianoYaw) * 0.64;
      return {
        pos: [bx, by, bz],
        yaw: pianoYaw + Math.PI,
        noteAnchor: [cx + px, cy + py + 1.48, cz + pz],
      };
    }
    if (pose.instrument === 'electric-guitar') {
      return {
        pos: [cx - 0.85, cy, cz + 0.75],
        yaw: Math.PI * 0.25,
        noteAnchor: [cx - 0.72, cy + 1.48, cz + 0.88],
      };
    }
    if (pose.instrument === 'acoustic-guitar') {
      return {
        pos: [cx + 0.55, cy, cz - 0.35],
        yaw: Math.PI * 0.22,
        noteAnchor: [cx + 0.66, cy + 1.44, cz - 0.22],
      };
    }
    const synthProp = island.props.find((p) => p.instrument === 'synth');
    const sx = synthProp ? synthProp.localPos[0] : -2.0;
    const sy = synthProp ? synthProp.localPos[1] : 0;
    const sz = synthProp ? synthProp.localPos[2] : 2.0;
    return {
      pos: [cx + sx, cy + sy, cz + sz - 0.68],
      yaw: 0,
      noteAnchor: [cx + sx, cy + sy + 1.42, cz + sz - 0.15],
    };
  };

  const triggerPerformanceStepVisuals = (pose: PerformancePose): void => {
    const island = islands[pose.islandIndex];
    if (!island) return;
    strumKick = 1.0;
    const { noteAnchor } = computePerformanceSpot(pose, island);
    spawnMusicNotes(noteAnchor[0], noteAnchor[1], noteAnchor[2], 1 + (Math.abs(pose.noteStep) % 2));
    for (const pv of propVisuals) {
      if (
        pv.islandIndex === pose.islandIndex &&
        (pv.prop.id === pose.propId || pv.prop.instrument === pose.instrument)
      ) {
        const boost =
          pose.instrument === 'electric-guitar' && pv.prop.id === 'warm-tube-amp' ? 0.92 : 0.72;
        pv.pulseBoost = Math.max(pv.pulseBoost, boost);
      }
    }
  };

  const resetPerformanceAvatarPose = (restorePosition: boolean): void => {
    heldElectricGuitarGroup.visible = false;
    heldAcousticGuitarGroup.visible = false;
    electricGuitarRig.rotation.set(0.04, 0.08, -0.54);
    acousticGuitarRig.rotation.set(0.03, 0.06, -0.44);
    leftArm.rotation.set(0, 0, 0);
    rightArm.rotation.set(0, 0, 0);
    leftLeg.rotation.set(0, 0, 0);
    rightLeg.rotation.set(0, 0, 0);
    headGroup.rotation.set(0, 0, 0);
    avatarBody.rotation.x = 0;
    avatarBody.rotation.z = 0;

    if (restorePosition) {
      const curIsland = islands[navState.currentIslandIndex];
      if (curIsland) {
        const [cx, cy, cz] = curIsland.center;
        if (savedAvatarPos && savedAvatarIslandIndex === navState.currentIslandIndex) {
          navState.position = [savedAvatarPos[0], cy, savedAvatarPos[2]];
        } else {
          navState.position = [cx, cy, cz];
        }
        navState.mode = 'deck';
        navState.activeLadderIndex = null;
        navState.ladderT = 0;
        navState.climbBob = 0;
        navState.isMoving = false;
        navState.nearbyProp = findNearbyProp(curIsland, navState.position);
      }
    }

    performancePose = null;
    savedAvatarPos = null;
    savedAvatarIslandIndex = -1;
    lastPerfNoteStep = -1;
    strumKick = 0;
  };

  const setPerformanceMode = (pose: PerformancePose | null): void => {
    if (!pose || !pose.active || islands.length === 0) {
      if (performancePose?.active) {
        resetPerformanceAvatarPose(true);
        emitStateIfChanged();
      }
      return;
    }

    const targetIdx = clamp(Math.trunc(pose.islandIndex), 0, islands.length - 1);
    const targetIsland = islands[targetIdx];
    if (!targetIsland) return;

    const wasActive = Boolean(performancePose?.active);
    const switchingIsland = navState.currentIslandIndex !== targetIdx;

    if (!wasActive || switchingIsland || navState.mode !== 'deck') {
      if (switchingIsland || navState.mode !== 'deck') {
        teleportToIsland(navState, islands, targetIdx);
        activeFloorPianoKey = null;
      }
      savedAvatarPos = [...navState.position];
      savedAvatarIslandIndex = targetIdx;
    }

    const normalizedPose: PerformancePose = { ...pose, islandIndex: targetIdx };
    const { pos, yaw } = computePerformanceSpot(normalizedPose, targetIsland);
    navState.mode = 'deck';
    navState.currentIslandIndex = targetIdx;
    navState.activeLadderIndex = null;
    navState.ladderT = 0;
    navState.climbBob = 0;
    navState.isMoving = false;
    navState.position = pos;
    navState.facingYaw = yaw;
    navState.nearbyProp = findNearbyProp(targetIsland, pos);

    performancePose = normalizedPose;
    heldElectricGuitarGroup.visible = normalizedPose.instrument === 'electric-guitar';
    heldAcousticGuitarGroup.visible = normalizedPose.instrument === 'acoustic-guitar';
    if (normalizedPose.instrument !== 'electric-guitar') {
      electricGuitarRig.rotation.set(0.04, 0.08, -0.54);
    }
    if (normalizedPose.instrument !== 'acoustic-guitar') {
      acousticGuitarRig.rotation.set(0.03, 0.06, -0.44);
    }

    if (normalizedPose.noteStep !== lastPerfNoteStep) {
      lastPerfNoteStep = normalizedPose.noteStep;
      triggerPerformanceStepVisuals(normalizedPose);
    }

    emitStateIfChanged();
  };

  const interactWithProp = (
    island: IslandSpec,
    prop: PropHotspot,
    visual?: PropVisualEntry,
    source: 'walk' | 'interact' = 'interact',
  ): void => {
    const newlyUnlocked = recordInteraction(navState, island.index, prop.id);
    if (newlyUnlocked) {
      onLadderUnlock?.(island.index);
    }
    if (prop.id === 'bedrock-agentcore-lever') {
      deployLeverTriggerTime = performance.now() * 0.001;
    }
    if (prop.instrument) {
      spawnMusicNotes(
        island.center[0] + prop.localPos[0],
        island.center[1] + prop.localPos[1] + 1.32,
        island.center[2] + prop.localPos[2],
        2,
      );
    }
    if (visual) {
      visual.pulseBoost = 1.0;
    } else {
      const matched = propVisuals.find(
        (v) => v.islandIndex === island.index && v.prop.id === prop.id,
      );
      if (matched) matched.pulseBoost = 1.0;
    }
    emitStateIfChanged(true);
    onPropInteract(island, prop, source);
  };

  const triggerNearbyProp = (): void => {
    const island = islands[navState.currentIslandIndex];
    const prop = navState.nearbyProp;
    if (!island || !prop) return;
    interactWithProp(island, prop);
  };

  const teleportTo = (islandIndex: number): void => {
    if (performancePose?.active && performancePose.islandIndex !== islandIndex) {
      resetPerformanceAvatarPose(false);
    }
    teleportToIsland(navState, islands, islandIndex);
    activeFloorPianoKey = null;
    emitStateIfChanged(true);
  };

  const pickPropAtClientPos = (
    clientX: number,
    clientY: number,
  ): { entry: PropVisualEntry; floorKey?: FloorPianoKeyVisual } | null => {
    const rect = canvas.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
    pointerNdc.x = ((clientX - rect.left) / rect.width) * 2 - 1;
    pointerNdc.y = -((clientY - rect.top) / rect.height) * 2 + 1;
    raycaster.setFromCamera(pointerNdc, camera);
    const hits = raycaster.intersectObjects(raycastHitboxes, false);
    for (const hit of hits) {
      const data = hit.object.userData as {
        propEntry?: PropVisualEntry;
        floorKey?: FloorPianoKeyVisual;
      };
      if (data.propEntry) {
        return { entry: data.propEntry, floorKey: data.floorKey };
      }
    }
    return null;
  };

  let inputLocked = false;

  const onKeyDown = (e: KeyboardEvent): void => {
    if (inputLocked) return;
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    const active = document.activeElement;
    if (isEditableElement(active)) return;

    const code = e.code;
    if (
      code === 'KeyW' ||
      code === 'KeyA' ||
      code === 'KeyS' ||
      code === 'KeyD' ||
      code === 'ArrowUp' ||
      code === 'ArrowDown' ||
      code === 'ArrowLeft' ||
      code === 'ArrowRight'
    ) {
      if (code.startsWith('Arrow')) e.preventDefault();
      pressedKeys.add(code);
      return;
    }

    if (code === 'Equal' || code === 'NumpadAdd' || e.key === '+' || e.key === '=') {
      e.preventDefault();
      targetZoom = clamp(targetZoom + 0.12, 0.75, 1.55);
      return;
    }

    if (
      code === 'Minus' ||
      code === 'NumpadSubtract' ||
      code === 'KeyQ' ||
      e.key === '-'
    ) {
      e.preventDefault();
      targetZoom = clamp(targetZoom - 0.12, 0.75, 1.55);
      return;
    }

    if (
      (code === 'Space' || code === 'Enter') &&
      !e.repeat &&
      !isInteractiveHudElement(active)
    ) {
      if (navState.nearbyProp) {
        e.preventDefault();
        triggerNearbyProp();
      }
      return;
    }

    if (code.startsWith('Digit') && !e.repeat) {
      const num = Number(code.slice(5));
      if (num >= 1 && num <= Math.min(9, islands.length)) {
        teleportTo(num - 1);
      }
    }
  };

  const onKeyUp = (e: KeyboardEvent): void => {
    pressedKeys.delete(e.code);
  };

  const onWindowBlur = (): void => {
    pressedKeys.clear();
  };

  const onPointerMove = (e: PointerEvent): void => {
    const picked = pickPropAtClientPos(e.clientX, e.clientY);
    hoveredEntry = picked ? picked.entry : null;
    canvas.style.cursor = hoveredEntry ? 'pointer' : '';
  };

  const onPointerDown = (e: PointerEvent): void => {
    if (e.button !== 0 && e.pointerType === 'mouse') return;
    pointerDownPos = { x: e.clientX, y: e.clientY };
  };

  const onPointerUp = (e: PointerEvent): void => {
    if (!pointerDownPos) return;
    const dist = Math.hypot(e.clientX - pointerDownPos.x, e.clientY - pointerDownPos.y);
    pointerDownPos = null;
    if (dist > 10) return;

    const picked = pickPropAtClientPos(e.clientX, e.clientY);
    if (!picked) return;
    if (picked.entry.islandIndex !== navState.currentIslandIndex) {
      picked.entry.pulseBoost = 0.6;
      return;
    }

    if (picked.floorKey) {
      picked.floorKey.depress = 1.0;
    }
    interactWithProp(picked.entry.island, picked.entry.prop, picked.entry);
  };

  const onWheel = (e: WheelEvent): void => {
    e.preventDefault();
    targetZoom = clamp(targetZoom - e.deltaY * 0.0008, 0.75, 1.55);
  };

  window.addEventListener('keydown', onKeyDown);
  window.addEventListener('keyup', onKeyUp);
  window.addEventListener('blur', onWindowBlur);
  window.addEventListener('resize', updateViewport);
  canvas.addEventListener('pointermove', onPointerMove);
  canvas.addEventListener('pointerdown', onPointerDown);
  canvas.addEventListener('pointerup', onPointerUp);
  canvas.addEventListener('wheel', onWheel, { passive: false });

  // Animation loop
  let rafId = 0;
  let disposed = false;
  let lastFrameMs = performance.now();

  emitStateIfChanged(true);

  const tick = (nowMs: number): void => {
    if (disposed) return;
    rafId = window.requestAnimationFrame(tick);

    const dt = Math.min(0.05, Math.max(0.001, (nowMs - lastFrameMs) * 0.001));
    lastFrameMs = nowMs;
    const elapsedSec = nowMs * 0.001;
    const beatPulse = clamp(getBeatPulse(), 0, 1);

    const perf = performancePose;
    const isPerforming = Boolean(perf?.active);
    if (perf?.active && perf.noteStep !== lastPerfNoteStep) {
      lastPerfNoteStep = perf.noteStep;
      triggerPerformanceStepVisuals(perf);
    }
    strumKick = Math.max(0, strumKick - dt * 5.2);

    // Combine keyboard WASD/Arrows + virtual joystick (suspended while performing live on stage)
    if (!isPerforming) {
      let inputX = joystickX;
      let inputY = joystickY;
      const kx =
        (pressedKeys.has('KeyD') || pressedKeys.has('ArrowRight') ? 1 : 0) -
        (pressedKeys.has('KeyA') || pressedKeys.has('ArrowLeft') ? 1 : 0);
      const ky =
        (pressedKeys.has('KeyW') || pressedKeys.has('ArrowUp') ? 1 : 0) -
        (pressedKeys.has('KeyS') || pressedKeys.has('ArrowDown') ? 1 : 0);
      if (kx !== 0 || ky !== 0) {
        inputX = kx;
        inputY = ky;
      }

      const worldVec = screenInputToWorld(inputX, inputY);
      stepAvatar(navState, islands, worldVec, dt);
    }

    const timerUnlocked = advanceIslandTimer(navState, dt);
    if (timerUnlocked !== null) {
      onLadderUnlock?.(timerUnlocked);
    }

    // Footstep callback on stride half-cycles
    const stepIndex = Math.floor(navState.walkPhase / Math.PI);
    if (!isPerforming && navState.isMoving && stepIndex !== prevStepIndex) {
      prevStepIndex = stepIndex;
      onStep?.(navState.mode === 'ladder');
    }

    // Walkable giant floor piano keys on island 0
    let steppedKeyNow: number | null = null;
    if (!isPerforming && navState.mode === 'deck' && navState.currentIslandIndex === 0) {
      const ax = navState.position[0];
      const az = navState.position[2];
      for (const fk of floorPianoKeys) {
        if (Math.abs(ax - fk.worldX) <= fk.halfW && Math.abs(az - fk.worldZ) <= fk.halfD) {
          steppedKeyNow = fk.noteIndex;
          fk.depress = 1.0;
          if (activeFloorPianoKey !== fk.noteIndex && elapsedSec - lastFloorTriggerSec > 0.14) {
            lastFloorTriggerSec = elapsedSec;
            interactWithProp(islands[0], fk.prop, undefined, 'walk');
          }
          break;
        }
      }
    }
    activeFloorPianoKey = steppedKeyNow;

    const pianoPerf = perf?.active && perf.instrument === 'piano' ? perf : null;

    for (const fk of floorPianoKeys) {
      const perfWave = pianoPerf
        ? (reducedMotion ? 0.25 : 0.38 * Math.max(0, Math.sin(elapsedSec * 6.2 - fk.noteIndex * 0.72))) +
          (Math.abs(pianoPerf.noteStep) % 7 === fk.noteIndex ? strumKick * 0.75 : 0)
        : 0;
      const targetDepress = Math.max(steppedKeyNow === fk.noteIndex ? 1.0 : 0, clamp(perfWave, 0, 1));
      fk.depress += (targetDepress - fk.depress) * Math.min(1, dt * 14);
      fk.mesh.position.y = fk.baseY - fk.depress * 0.065;
    }

    // Update Avatar transform & limbs
    heldElectricGuitarGroup.visible = Boolean(
      perf?.active && perf.instrument === 'electric-guitar',
    );
    heldAcousticGuitarGroup.visible = Boolean(
      perf?.active && perf.instrument === 'acoustic-guitar',
    );
    avatarRoot.position.set(navState.position[0], navState.position[1], navState.position[2]);
    avatarBody.rotation.y = lerpAngle(avatarBody.rotation.y, navState.facingYaw, Math.min(1, dt * 14));

    if (perf?.active) {
      const inst = perf.instrument;
      const stepParity = perf.noteStep % 2 === 0 ? 1 : -1;
      if (inst === 'piano') {
        const bodyBob = reducedMotion ? 0 : Math.abs(Math.sin(elapsedSec * 3.6)) * 0.024 + strumKick * 0.018;
        avatarBody.position.y = bodyBob;
        shadowBlob.scale.setScalar(0.92);
        avatarBody.rotation.x = reducedMotion ? 0.04 : 0.05 + Math.sin(elapsedSec * 3.4) * 0.03;
        avatarBody.rotation.z = reducedMotion ? 0 : Math.sin(elapsedSec * 2.1) * 0.068;
        leftLeg.rotation.x = -0.52;
        rightLeg.rotation.x = -0.52 + (reducedMotion ? 0 : Math.sin(elapsedSec * 3.2) * 0.08);
        leftLeg.rotation.z = 0;
        rightLeg.rotation.z = 0;
        leftArm.rotation.x =
          -1.24 +
          (stepParity > 0 ? -strumKick * 0.34 : strumKick * 0.16) +
          (reducedMotion ? 0 : Math.sin(elapsedSec * 7.8) * 0.08);
        rightArm.rotation.x =
          -1.24 +
          (stepParity < 0 ? -strumKick * 0.34 : strumKick * 0.16) +
          (reducedMotion ? 0 : Math.cos(elapsedSec * 7.8) * 0.08);
        const octaveSweep = reducedMotion ? 0 : Math.sin(elapsedSec * 2.5) * 0.09;
        leftArm.rotation.z = 0.08 + octaveSweep;
        rightArm.rotation.z = -0.08 + octaveSweep;
        headGroup.rotation.x = 0.12 + strumKick * 0.09 + (reducedMotion ? 0 : Math.sin(elapsedSec * 4.2) * 0.045);
        headGroup.rotation.y = reducedMotion ? 0 : Math.sin(elapsedSec * 1.9) * 0.06;
        headGroup.rotation.z = reducedMotion ? 0 : Math.sin(elapsedSec * 2.1 + 0.5) * 0.045;
      } else if (inst === 'electric-guitar') {
        const rockBounce = reducedMotion
          ? strumKick * 0.024
          : Math.abs(Math.sin(elapsedSec * 5.6)) * 0.086 + strumKick * 0.055;
        avatarBody.position.y = rockBounce;
        shadowBlob.scale.setScalar(1 - Math.min(0.26, rockBounce * 1.15));
        const kneeGroove = reducedMotion ? 0 : Math.sin(elapsedSec * 5.6) * 0.25;
        leftLeg.rotation.x = kneeGroove - strumKick * 0.16;
        rightLeg.rotation.x = -kneeGroove * 0.78 + strumKick * 0.16;
        leftLeg.rotation.z = -0.09;
        rightLeg.rotation.z = 0.09;
        avatarBody.rotation.x = reducedMotion ? -0.02 : -0.04 + strumKick * 0.075;
        avatarBody.rotation.z = reducedMotion ? 0 : Math.sin(elapsedSec * 2.8) * 0.075;
        const fretShift = reducedMotion
          ? 0
          : Math.sin(elapsedSec * 2.8 + perf.noteStep * 0.52) * 0.085;
        leftArm.rotation.x = -1.18 + fretShift;
        leftArm.rotation.z = 0.26;
        const strumSwing =
          strumKick * stepParity * 0.64 + (reducedMotion ? 0 : Math.sin(elapsedSec * 15.2) * 0.2);
        rightArm.rotation.x = -0.82 + strumSwing;
        rightArm.rotation.z = -0.38 - strumKick * 0.16;
        electricGuitarRig.rotation.z = -0.56 + strumKick * 0.085;
        elecCableGlowMat.emissiveIntensity =
          0.65 + strumKick * 0.95 + (reducedMotion ? 0 : 0.3 * Math.sin(elapsedSec * 9.5));
        elecCableAmberMat.emissiveIntensity =
          0.6 + strumKick * 0.9 + (reducedMotion ? 0 : 0.3 * Math.cos(elapsedSec * 9.5));
        headGroup.rotation.x =
          0.08 + strumKick * 0.15 + (reducedMotion ? 0 : Math.sin(elapsedSec * 5.6) * 0.095);
        headGroup.rotation.y = reducedMotion ? 0 : Math.sin(elapsedSec * 2.2) * 0.1;
        headGroup.rotation.z = reducedMotion ? 0 : Math.sin(elapsedSec * 2.8) * 0.055;
      } else if (inst === 'acoustic-guitar') {
        const warmBounce = reducedMotion
          ? strumKick * 0.015
          : Math.abs(Math.sin(elapsedSec * 3.4)) * 0.036 + strumKick * 0.024;
        avatarBody.position.y = warmBounce;
        shadowBlob.scale.setScalar(1 - Math.min(0.2, warmBounce * 1.1));
        leftLeg.rotation.x = reducedMotion ? 0 : Math.sin(elapsedSec * 3.4) * 0.06;
        rightLeg.rotation.x =
          (reducedMotion ? 0 : -Math.sin(elapsedSec * 3.4) * 0.11) + strumKick * 0.06;
        leftLeg.rotation.z = -0.03;
        rightLeg.rotation.z = 0.03;
        avatarBody.rotation.x = reducedMotion ? 0.02 : 0.03 + Math.sin(elapsedSec * 1.9) * 0.025;
        avatarBody.rotation.z = reducedMotion ? 0 : Math.sin(elapsedSec * 1.9) * 0.048;
        const chordGlide = reducedMotion
          ? 0
          : Math.sin(elapsedSec * 1.8 + perf.noteStep * 0.36) * 0.055;
        leftArm.rotation.x = -1.14 + chordGlide;
        leftArm.rotation.z = 0.22;
        const fingerpickWave =
          strumKick * stepParity * 0.32 + (reducedMotion ? 0 : Math.sin(elapsedSec * 8.6) * 0.11);
        rightArm.rotation.x = -0.86 + fingerpickWave;
        rightArm.rotation.z =
          -0.33 - strumKick * 0.06 + (reducedMotion ? 0 : Math.cos(elapsedSec * 8.6) * 0.06);
        acousticGuitarRig.rotation.z =
          -0.44 + strumKick * 0.035 + (reducedMotion ? 0 : Math.sin(elapsedSec * 2.2) * 0.02);
        headGroup.rotation.x =
          0.09 + strumKick * 0.07 + (reducedMotion ? 0 : Math.sin(elapsedSec * 3.4) * 0.045);
        headGroup.rotation.y = reducedMotion ? 0 : Math.sin(elapsedSec * 1.6) * 0.065;
        headGroup.rotation.z = reducedMotion ? 0 : Math.sin(elapsedSec * 1.9 + 0.4) * 0.04;
      } else {
        const synthBounce = reducedMotion
          ? strumKick * 0.015
          : Math.abs(Math.sin(elapsedSec * 4.6)) * 0.048 + strumKick * 0.03;
        avatarBody.position.y = synthBounce;
        shadowBlob.scale.setScalar(1 - Math.min(0.22, synthBounce * 1.1));
        leftLeg.rotation.x = reducedMotion ? 0 : Math.sin(elapsedSec * 4.6) * 0.14;
        rightLeg.rotation.x = reducedMotion ? 0 : -Math.sin(elapsedSec * 4.6) * 0.14;
        leftLeg.rotation.z = 0;
        rightLeg.rotation.z = 0;
        avatarBody.rotation.x = 0.06;
        avatarBody.rotation.z = reducedMotion ? 0 : Math.sin(elapsedSec * 2.3) * 0.05;
        leftArm.rotation.x =
          -1.12 +
          (stepParity > 0 ? strumKick * 0.36 : -strumKick * 0.14) +
          (reducedMotion ? 0 : Math.sin(elapsedSec * 6.8) * 0.09);
        rightArm.rotation.x =
          -1.12 +
          (stepParity < 0 ? strumKick * 0.36 : -strumKick * 0.14) +
          (reducedMotion ? 0 : Math.cos(elapsedSec * 6.8) * 0.09);
        leftArm.rotation.z = 0.08 + (reducedMotion ? 0 : Math.sin(elapsedSec * 3.1) * 0.1);
        rightArm.rotation.z = -0.08 + (reducedMotion ? 0 : Math.cos(elapsedSec * 3.1) * 0.1);
        headGroup.rotation.x = 0.1 + strumKick * 0.1 + (reducedMotion ? 0 : Math.sin(elapsedSec * 4.6) * 0.055);
        headGroup.rotation.y = reducedMotion ? 0 : Math.sin(elapsedSec * 2.1) * 0.06;
        headGroup.rotation.z = 0;
      }
    } else {
      const hop =
        navState.mode === 'deck' && navState.isMoving
          ? Math.abs(Math.sin(navState.walkPhase)) * (reducedMotion ? 0.04 : 0.15)
          : !reducedMotion && navState.mode === 'deck'
            ? Math.sin(elapsedSec * 2.4) * 0.02
            : 0;
      avatarBody.position.y = Math.max(0, hop);
      shadowBlob.scale.setScalar(1 - Math.max(0, hop) * 1.15);

      const damp = Math.min(1, dt * 12);
      avatarBody.rotation.x *= 1 - damp;
      avatarBody.rotation.z *= 1 - damp;
      leftLeg.rotation.z *= 1 - damp;
      rightLeg.rotation.z *= 1 - damp;
      leftArm.rotation.z *= 1 - damp;
      rightArm.rotation.z *= 1 - damp;
      headGroup.rotation.x *= 1 - damp;
      headGroup.rotation.y *= 1 - damp;
      headGroup.rotation.z *= 1 - damp;

      if (navState.mode === 'ladder') {
        const climbSwing = Math.sin(navState.walkPhase) * 0.7;
        leftLeg.rotation.x = climbSwing * 0.65;
        rightLeg.rotation.x = -climbSwing * 0.65;
        leftArm.rotation.x = -0.95 - climbSwing * 0.55;
        rightArm.rotation.x = -0.95 + climbSwing * 0.55;
      } else if (navState.isMoving) {
        const swing = Math.sin(navState.walkPhase) * 0.62;
        leftLeg.rotation.x = swing;
        rightLeg.rotation.x = -swing;
        leftArm.rotation.x = -swing * 0.75;
        rightArm.rotation.x = swing * 0.75;
      } else {
        leftLeg.rotation.x *= 1 - damp;
        rightLeg.rotation.x *= 1 - damp;
        leftArm.rotation.x *= 1 - damp;
        rightArm.rotation.x *= 1 - damp;
      }
    }

    // Update Ladders (ghosted lock + timer ring -> animated glowing solid rungs)
    for (const lv of ladderVisuals) {
      const unlocked = navState.unlockedLadders[lv.ladderIndex] === true;
      const targetAnim = unlocked ? 1 : 0;
      lv.unlockAnim += (targetAnim - lv.unlockAnim) * Math.min(1, dt * 5.5);

      lv.railMat.opacity = 0.24 + lv.unlockAnim * 0.76;
      lv.railMat.transparent = lv.unlockAnim < 0.99;
      lv.railMat.emissiveIntensity = 0.1 + lv.unlockAnim * (0.38 + beatPulse * 0.25);

      const count = lv.rungs.length;
      for (let r = 0; r < count; r++) {
        const stagger = clamp(lv.unlockAnim * 1.4 - (r / count) * 0.4, 0, 1);
        const s = 0.78 + stagger * 0.22;
        lv.rungs[r].scale.set(0.84 * s, 0.1, 0.24 * s);
        lv.rungMats[r].opacity = 0.22 + stagger * 0.78;
        lv.rungMats[r].transparent = stagger < 0.99;
        lv.rungMats[r].emissiveIntensity = 0.08 + stagger * (0.42 + beatPulse * 0.28);
      }

      lv.lockGroup.visible = lv.unlockAnim < 0.96;
      if (lv.lockGroup.visible) {
        const lockScale = Math.max(0.01, 1 - lv.unlockAnim);
        lv.lockGroup.scale.setScalar(lockScale);
        if (!reducedMotion) {
          lv.lockGroup.position.y =
            islands[lv.ladderIndex].center[1] + 0.74 + Math.sin(elapsedSec * 2.6 + lv.ladderIndex) * 0.07;
        }
        const timerRatio = clamp((navState.islandTimers[lv.ladderIndex] ?? 0) / 5.0, 0, 1);
        const litCount = Math.round(timerRatio * lv.ringMats.length);
        for (let s = 0; s < lv.ringMats.length; s++) {
          const lit = s < litCount;
          lv.ringMats[s].color.setHex(lit ? 0x38bdf8 : 0x475569);
          lv.ringMats[s].emissiveIntensity = lit ? 0.9 : 0.05;
        }
      }
    }

    // Update Prop Hotspots (hover, nearby highlight, beat pulse)
    for (const pv of propVisuals) {
      const isCurrentIsland = pv.islandIndex === navState.currentIslandIndex;
      const isNearby = isCurrentIsland && navState.nearbyProp?.id === pv.prop.id;
      const isHovered = hoveredEntry === pv;
      const targetHover = isHovered || isNearby ? 1 : 0;
      pv.hoverAmount += (targetHover - pv.hoverAmount) * Math.min(1, dt * 12);
      pv.pulseBoost = Math.max(0, pv.pulseBoost - dt * 2.4);

      if (pv.beacon !== pv.hitbox) {
        const bob = reducedMotion ? 0 : Math.sin(elapsedSec * 3.0 + pv.islandIndex) * 0.08;
        pv.beacon.position.y = pv.baseBeaconY + bob + pv.hoverAmount * 0.1;
        if (!reducedMotion) pv.beacon.rotation.y = elapsedSec * 1.5;
        const bScale = 0.17 + pv.hoverAmount * 0.08 + pv.pulseBoost * 0.09;
        pv.beacon.scale.set(bScale, bScale, bScale);
        pv.beaconMat.emissiveIntensity =
          (isCurrentIsland ? 0.65 : 0.25) + pv.hoverAmount * 0.75 + pv.pulseBoost * 0.8 + beatPulse * 0.25;
      }

      if (pv.scalableRoot) {
        const rootScale = 1 + pv.hoverAmount * 0.055 + pv.pulseBoost * 0.07;
        pv.scalableRoot.scale.setScalar(rootScale);
      }

      for (let m = 0; m < pv.highlightMats.length; m++) {
        pv.highlightMats[m].emissiveIntensity =
          pv.baseEmissive[m] + pv.hoverAmount * 0.42 + pv.pulseBoost * 0.75 + beatPulse * 0.18;
      }
    }

    // Shimmer floor piano tiles + upright piano keys (applied after propVisuals emissive pass)
    for (const fk of floorPianoKeys) {
      const waveGlow = pianoPerf
        ? 0.22 + (reducedMotion ? 0.2 : 0.35 * (0.5 + 0.5 * Math.sin(elapsedSec * 6.2 - fk.noteIndex * 0.72)))
        : 0;
      fk.mat.emissiveIntensity = Math.max(
        fk.mat.emissiveIntensity,
        0.04 + fk.depress * 0.92 + waveGlow + beatPulse * 0.08,
      );
    }
    for (const uk of uprightPianoKeys) {
      if (pianoPerf && uk.islandIndex === pianoPerf.islandIndex) {
        const wave = reducedMotion
          ? 0.35
          : 0.5 + 0.5 * Math.sin(elapsedSec * 7.0 - uk.keyIndex * 0.55);
        const isStepKey = Math.abs(pianoPerf.noteStep * 2) % 11 === uk.keyIndex;
        const press = wave * 0.014 + (isStepKey ? strumKick * 0.022 : 0);
        uk.mesh.position.y = uk.baseY - press;
        uk.mat.emissiveIntensity =
          0.18 + wave * 0.55 + (isStepKey ? strumKick * 0.7 : 0) + beatPulse * 0.2;
      } else {
        uk.mesh.position.y += (uk.baseY - uk.mesh.position.y) * Math.min(1, dt * 14);
      }
    }

    // Update floating 3D voxel music note particles
    for (const np of noteParticles) {
      if (!np.active) continue;
      np.age += dt;
      if (np.age >= np.duration) {
        np.active = false;
        np.group.visible = false;
        continue;
      }
      const u = np.age / np.duration;
      const swayAmp = (reducedMotion ? 0.03 : np.swayRadius) * Math.sin(u * Math.PI);
      const ang = np.phase + u * Math.PI * 2.4 * np.spinDir;
      np.group.position.set(
        np.originX + Math.cos(ang) * swayAmp,
        np.originY + u * 1.6,
        np.originZ + Math.sin(ang) * swayAmp,
      );
      np.group.rotation.y = Math.PI * 0.25 + (reducedMotion ? 0 : Math.sin(ang) * 0.35);
      np.group.rotation.z = reducedMotion ? 0 : Math.sin(ang * 1.2) * 0.14;
      const popIn = Math.min(1, u / 0.12);
      const scaleOut = (1 - u) * (1 - u * 0.45);
      np.group.scale.setScalar(Math.max(0.001, popIn * scaleOut * 1.05));
    }

    // Corner beacons react to unlock state & beat pulse
    for (const cb of cornerBeaconMats) {
      const unlocked =
        cb.islandIndex < navState.unlockedLadders.length
          ? navState.unlockedLadders[cb.islandIndex]
          : cb.islandIndex === navState.currentIslandIndex;
      cb.mat.emissiveIntensity = (unlocked ? 0.85 : 0.38) + beatPulse * 0.42;
    }

    for (const fn of frameUpdaters) {
      fn(elapsedSec, dt, beatPulse, reducedMotion);
    }

    // Smoothly track avatar + bias toward stage close-up during live performance
    const curIsland = islands[navState.currentIslandIndex];
    const avatarBias = isPerforming ? 0.88 : 0.68;
    const islandBias = 1 - avatarBias;
    const focusX = curIsland
      ? navState.position[0] * avatarBias + curIsland.center[0] * islandBias
      : navState.position[0];
    const focusY = navState.position[1] + (isPerforming ? 0.85 : 0.65);
    const focusZ = curIsland
      ? navState.position[2] * avatarBias + curIsland.center[2] * islandBias
      : navState.position[2];

    const camAlpha = reducedMotion ? Math.min(1, dt * 14) : Math.min(1, dt * 5.8);
    cameraTarget.x += (focusX - cameraTarget.x) * camAlpha;
    cameraTarget.y += (focusY - cameraTarget.y) * camAlpha;
    cameraTarget.z += (focusZ - cameraTarget.z) * camAlpha;

    const desiredZoom = isPerforming ? Math.max(targetZoom, 1.38) : targetZoom;
    if (Math.abs(desiredZoom - camera.zoom) > 1e-4) {
      camera.zoom += (desiredZoom - camera.zoom) * Math.min(1, dt * (isPerforming ? 6.5 : 8.5));
      camera.updateProjectionMatrix();
    }

    camera.position.copy(cameraTarget).add(cameraOffset);
    camera.lookAt(cameraTarget);

    dirLight.position.copy(cameraTarget).add(sunOffset);
    dirLight.target.position.copy(cameraTarget);

    emitStateIfChanged();
    renderer.render(scene, camera);
  };

  rafId = window.requestAnimationFrame(tick);

  return {
    webglSupported: true,
    setJoystickVector: (x: number, y: number) => {
      joystickX = clamp(x, -1, 1);
      joystickY = clamp(y, -1, 1);
    },
    setInputLocked: (locked: boolean) => {
      inputLocked = locked;
      if (locked) {
        pressedKeys.clear();
        joystickX = 0;
        joystickY = 0;
      }
    },
    setPerformanceMode,
    teleportTo,
    triggerNearbyProp,
    setSoundState: (enabled: boolean, spotify: boolean) => {
      soundEnabled = enabled;
      spotifyPlaying = spotify;
      emitStateIfChanged();
    },
    getState: () => toWorldProgressState(navState, soundEnabled, spotifyPlaying),
    dispose: () => {
      if (disposed) return;
      disposed = true;
      window.cancelAnimationFrame(rafId);
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('blur', onWindowBlur);
      window.removeEventListener('resize', updateViewport);
      resizeObserver?.disconnect();
      canvas.removeEventListener('pointermove', onPointerMove);
      canvas.removeEventListener('pointerdown', onPointerDown);
      canvas.removeEventListener('pointerup', onPointerUp);
      canvas.removeEventListener('wheel', onWheel);
      reducedMotionQuery?.removeEventListener('change', onReducedMotionChange);
      canvas.style.cursor = '';
      vf.dispose();
      renderer.dispose();
    },
  };
}
