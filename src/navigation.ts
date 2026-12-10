import type { IslandSpec, PropHotspot, WorldProgressState } from './types.ts';

export const UNLOCK_TIME_SECONDS = 5.0;
export const DECK_MARGIN = 0.45;
export const LADDER_ENTER_RADIUS = 0.95;
export const PROP_NEARBY_RADIUS = 1.85;
export const AVATAR_MOVE_SPEED = 4.8;
export const LADDER_CLIMB_SPEED = 3.9;

const UNLOCK_EPSILON = 1e-6;

export interface Vec2XZ {
  dx: number;
  dz: number;
}

export interface LadderSegment {
  ladderIndex: number;
  fromIslandIndex: number;
  toIslandIndex: number;
  /** Walkable deck anchor on island[i] */
  start: [number, number, number];
  /** Walkable deck anchor on island[i+1] */
  end: [number, number, number];
  /** Outer rim point on island[i] for visual bridge geometry */
  edgeStart: [number, number, number];
  /** Outer rim point on island[i+1] for visual bridge geometry */
  edgeEnd: [number, number, number];
  /** Unit direction in XZ plane from start to end */
  dirXZ: [number, number];
  /** 3D distance from start to end */
  length: number;
}

export interface NavigationState {
  mode: 'deck' | 'ladder';
  currentIslandIndex: number;
  activeLadderIndex: number | null;
  ladderT: number;
  position: [number, number, number];
  climbBob: number;
  facingYaw: number;
  walkPhase: number;
  isMoving: boolean;
  islandTimers: number[];
  interactionCounts: number[];
  islandInteractions: number[];
  unlockedLadders: boolean[];
  visitedPropIds: Set<string>;
  nearbyProp: PropHotspot | null;
}

function cleanZero(n: number): number {
  return n === 0 ? 0 : n;
}

/**
 * Converts screen-space 2D input (`upRightX` right -1..1, `upRightY` up -1..1)
 * into world XZ velocity direction for a 45-degree isometric camera at offset [+L, +L, +L].
 * Screen-right = normalized [1, 0, -1], screen-up = normalized [-1, 0, -1].
 */
export function screenInputToWorld(upRightX: number, upRightY: number): Vec2XZ {
  const mag = Math.hypot(upRightX, upRightY);
  if (mag < 1e-6) {
    return { dx: 0, dz: 0 };
  }
  const scale = mag > 1 ? 1 / mag : 1;
  const rx = upRightX * scale;
  const uy = upRightY * scale;
  const invSqrt2 = Math.SQRT1_2;
  const dx = cleanZero((rx - uy) * invSqrt2);
  const dz = cleanZero((-rx - uy) * invSqrt2);
  return { dx, dz };
}

function rayRectExitPoint(
  center: readonly [number, number, number],
  halfSize: readonly [number, number],
  dirX: number,
  dirZ: number,
  inset: number,
): [number, number, number] {
  const rx = Math.max(0.2, halfSize[0] - inset);
  const rz = Math.max(0.2, halfSize[1] - inset);
  const sx = Math.abs(dirX) > 1e-6 ? rx / Math.abs(dirX) : Number.POSITIVE_INFINITY;
  const sz = Math.abs(dirZ) > 1e-6 ? rz / Math.abs(dirZ) : Number.POSITIVE_INFINITY;
  const s = Math.min(sx, sz);
  if (!Number.isFinite(s)) {
    return [cleanZero(center[0] + rx), center[1], center[2]];
  }
  return [cleanZero(center[0] + dirX * s), center[1], cleanZero(center[2] + dirZ * s)];
}

export function getLadderSegment(
  islands: readonly IslandSpec[],
  ladderIndex: number,
): LadderSegment {
  const fromIsland = islands[ladderIndex];
  const toIsland = islands[ladderIndex + 1];
  if (!fromIsland || !toIsland) {
    throw new RangeError(`Invalid ladder index ${ladderIndex}`);
  }

  let vx = toIsland.center[0] - fromIsland.center[0];
  let vz = toIsland.center[2] - fromIsland.center[2];
  if (Math.hypot(vx, vz) < 1e-6) {
    vx = 1;
    vz = 0;
  }

  const start = rayRectExitPoint(fromIsland.center, fromIsland.halfSize, vx, vz, DECK_MARGIN);
  const end = rayRectExitPoint(toIsland.center, toIsland.halfSize, -vx, -vz, DECK_MARGIN);
  const edgeStart = rayRectExitPoint(fromIsland.center, fromIsland.halfSize, vx, vz, 0.04);
  const edgeEnd = rayRectExitPoint(toIsland.center, toIsland.halfSize, -vx, -vz, 0.04);

  const segX = end[0] - start[0];
  const segY = end[1] - start[1];
  const segZ = end[2] - start[2];
  const xzLen = Math.hypot(segX, segZ);
  const rawLen = Math.hypot(vx, vz);
  const dirXZ: [number, number] =
    xzLen > 1e-6
      ? [cleanZero(segX / xzLen), cleanZero(segZ / xzLen)]
      : [cleanZero(vx / rawLen), cleanZero(vz / rawLen)];

  const length = Math.max(0.5, Math.hypot(segX, segY, segZ));

  return {
    ladderIndex,
    fromIslandIndex: ladderIndex,
    toIslandIndex: ladderIndex + 1,
    start,
    end,
    edgeStart,
    edgeEnd,
    dirXZ,
    length,
  };
}

export function findNearbyProp(
  island: IslandSpec | undefined,
  position: readonly [number, number, number],
  maxRadius = PROP_NEARBY_RADIUS,
): PropHotspot | null {
  if (!island || island.props.length === 0) {
    return null;
  }
  let nearest: PropHotspot | null = null;
  let nearestDist = maxRadius;

  for (const prop of island.props) {
    const px = island.center[0] + prop.localPos[0];
    const pz = island.center[2] + prop.localPos[2];
    const dist = Math.hypot(position[0] - px, position[2] - pz);
    if (dist <= nearestDist) {
      nearestDist = dist;
      nearest = prop;
    }
  }
  return nearest;
}

export function createNavigationState(islands: readonly IslandSpec[]): NavigationState {
  const count = islands.length;
  const ladderCount = Math.max(0, count - 1);
  const firstCenter: [number, number, number] =
    count > 0 ? [islands[0].center[0], islands[0].center[1], islands[0].center[2]] : [0, 0, 0];

  return {
    mode: 'deck',
    currentIslandIndex: 0,
    activeLadderIndex: null,
    ladderT: 0,
    position: firstCenter,
    climbBob: 0,
    facingYaw: 0,
    walkPhase: 0,
    isMoving: false,
    islandTimers: new Array<number>(count).fill(0),
    interactionCounts: new Array<number>(count).fill(0),
    islandInteractions: new Array<number>(count).fill(0),
    unlockedLadders: new Array<boolean>(ladderCount).fill(false),
    visitedPropIds: new Set<string>(),
    nearbyProp: findNearbyProp(islands[0], firstCenter),
  };
}

/**
 * Records an interaction on `islandIndex` (defaults to `state.currentIslandIndex`),
 * immediately unlocking ladder `islandIndex` (soft-gate).
 * Returns true if ladder `islandIndex` transitioned from locked to unlocked.
 */
export function recordInteraction(
  state: NavigationState,
  islandIndex = state.currentIslandIndex,
  propId?: string,
): boolean {
  if (propId) {
    state.visitedPropIds.add(propId);
  }
  if (islandIndex < 0 || islandIndex >= state.islandInteractions.length) {
    return false;
  }
  state.interactionCounts[islandIndex] += 1;
  state.islandInteractions[islandIndex] = Math.max(
    state.islandInteractions[islandIndex] + 1,
    state.interactionCounts[islandIndex],
  );

  if (islandIndex < state.unlockedLadders.length && !state.unlockedLadders[islandIndex]) {
    state.unlockedLadders[islandIndex] = true;
    return true;
  }
  return false;
}

/**
 * Accumulates exploration time on the current island deck.
 * Unlocks ladder `i` once cumulative time reaches 5.0 seconds.
 * Returns the newly unlocked ladder index, or null if no ladder changed state.
 */
export function advanceIslandTimer(state: NavigationState, dt: number): number | null {
  if (dt <= 0 || state.mode !== 'deck') {
    return null;
  }
  const idx = state.currentIslandIndex;
  if (idx < 0 || idx >= state.islandTimers.length) {
    return null;
  }

  state.islandTimers[idx] += dt;
  const wholeSeconds = Math.floor(state.islandTimers[idx] + UNLOCK_EPSILON);
  if (wholeSeconds > state.islandInteractions[idx]) {
    state.islandInteractions[idx] = wholeSeconds;
  }

  if (
    idx < state.unlockedLadders.length &&
    !state.unlockedLadders[idx] &&
    state.islandTimers[idx] >= UNLOCK_TIME_SECONDS - UNLOCK_EPSILON
  ) {
    state.unlockedLadders[idx] = true;
    return idx;
  }
  return null;
}

/**
 * Instant fast-travel to `islandIndex` regardless of prior locks,
 * unlocking all ladders up to `islandIndex`.
 */
export function teleportToIsland(
  state: NavigationState,
  islands: readonly IslandSpec[],
  islandIndex: number,
): NavigationState {
  if (islands.length === 0) {
    return state;
  }
  const clamped = Math.max(0, Math.min(islands.length - 1, Math.trunc(islandIndex)));
  for (let i = 0; i < Math.min(clamped, state.unlockedLadders.length); i++) {
    state.unlockedLadders[i] = true;
  }

  const target = islands[clamped];
  state.mode = 'deck';
  state.currentIslandIndex = clamped;
  state.activeLadderIndex = null;
  state.ladderT = 0;
  state.climbBob = 0;
  state.isMoving = false;
  state.position = [target.center[0], target.center[1], target.center[2]];
  state.nearbyProp = findNearbyProp(target, state.position);
  return state;
}

function clampToDeck(
  island: IslandSpec,
  x: number,
  z: number,
  margin = DECK_MARGIN,
): [number, number] {
  const minX = island.center[0] - Math.max(0.1, island.halfSize[0] - margin);
  const maxX = island.center[0] + Math.max(0.1, island.halfSize[0] - margin);
  const minZ = island.center[2] - Math.max(0.1, island.halfSize[1] - margin);
  const maxZ = island.center[2] + Math.max(0.1, island.halfSize[1] - margin);
  return [
    cleanZero(Math.max(minX, Math.min(maxX, x))),
    cleanZero(Math.max(minZ, Math.min(maxZ, z))),
  ];
}

function enterOrStepLadder(
  state: NavigationState,
  islands: readonly IslandSpec[],
  ladderIndex: number,
  nextT: number,
  alongSign: number,
  dt: number,
): void {
  const seg = getLadderSegment(islands, ladderIndex);
  state.facingYaw =
    alongSign >= 0
      ? Math.atan2(seg.dirXZ[0], seg.dirXZ[1])
      : Math.atan2(-seg.dirXZ[0], -seg.dirXZ[1]);
  state.walkPhase += Math.abs(alongSign) * dt * 11;
  state.isMoving = true;

  if (nextT >= 1) {
    state.mode = 'deck';
    state.activeLadderIndex = null;
    state.ladderT = 0;
    state.climbBob = 0;
    state.currentIslandIndex = ladderIndex + 1;
    state.position = [seg.end[0], seg.end[1], seg.end[2]];
    state.nearbyProp = findNearbyProp(islands[state.currentIslandIndex], state.position);
    return;
  }

  if (nextT <= 0) {
    state.mode = 'deck';
    state.activeLadderIndex = null;
    state.ladderT = 0;
    state.climbBob = 0;
    state.currentIslandIndex = ladderIndex;
    state.position = [seg.start[0], seg.start[1], seg.start[2]];
    state.nearbyProp = findNearbyProp(islands[state.currentIslandIndex], state.position);
    return;
  }

  const bob = Math.abs(Math.sin(nextT * Math.PI * 8)) * 0.12;
  state.mode = 'ladder';
  state.activeLadderIndex = ladderIndex;
  state.ladderT = nextT;
  state.climbBob = bob;
  state.position = [
    cleanZero(seg.start[0] + (seg.end[0] - seg.start[0]) * nextT),
    cleanZero(seg.start[1] + (seg.end[1] - seg.start[1]) * nextT + bob),
    cleanZero(seg.start[2] + (seg.end[2] - seg.start[2]) * nextT),
  ];
  state.nearbyProp = null;
}

/**
 * Advances avatar position on walkable island decks and 3D ladder bridges.
 */
export function stepAvatar(
  state: NavigationState,
  islands: readonly IslandSpec[],
  inputVec2: Vec2XZ,
  dt: number,
): NavigationState {
  if (islands.length === 0 || dt <= 0) {
    state.isMoving = false;
    return state;
  }

  const rawMag = Math.hypot(inputVec2.dx, inputVec2.dz);
  const scale = rawMag > 1 ? 1 / rawMag : 1;
  const vx = rawMag > 1e-6 ? inputVec2.dx * scale : 0;
  const vz = rawMag > 1e-6 ? inputVec2.dz * scale : 0;
  const hasInput = rawMag > 1e-3;

  if (state.mode === 'ladder' && state.activeLadderIndex !== null) {
    const seg = getLadderSegment(islands, state.activeLadderIndex);
    const along = vx * seg.dirXZ[0] + vz * seg.dirXZ[1];
    if (Math.abs(along) <= 0.05) {
      state.isMoving = false;
      return state;
    }
    const deltaT = (along * LADDER_CLIMB_SPEED * dt) / seg.length;
    enterOrStepLadder(state, islands, state.activeLadderIndex, state.ladderT + deltaT, along, dt);
    return state;
  }

  const idx = state.currentIslandIndex;
  const island = islands[idx];
  if (!island) {
    state.isMoving = false;
    return state;
  }

  if (!hasInput) {
    state.isMoving = false;
    state.nearbyProp = findNearbyProp(island, state.position);
    return state;
  }

  const prevX = state.position[0];
  const prevZ = state.position[2];
  const rawX = prevX + vx * AVATAR_MOVE_SPEED * dt;
  const rawZ = prevZ + vz * AVATAR_MOVE_SPEED * dt;

  // Check exit zone onto unlocked upward ladder (island[i] -> island[i+1])
  if (idx < islands.length - 1 && state.unlockedLadders[idx]) {
    const upSeg = getLadderSegment(islands, idx);
    const pushUp = vx * upSeg.dirXZ[0] + vz * upSeg.dirXZ[1];
    const distCurr = Math.hypot(prevX - upSeg.start[0], prevZ - upSeg.start[2]);
    const distNext = Math.hypot(rawX - upSeg.start[0], rawZ - upSeg.start[2]);
    if (pushUp > 0.2 && Math.min(distCurr, distNext) < LADDER_ENTER_RADIUS) {
      const initialT = Math.max(0.01, (pushUp * AVATAR_MOVE_SPEED * dt) / upSeg.length);
      enterOrStepLadder(state, islands, idx, initialT, pushUp, dt);
      return state;
    }
  }

  // Check entry zone onto downward ladder (island[i-1] <- island[i], always open downward)
  if (idx > 0) {
    const downSeg = getLadderSegment(islands, idx - 1);
    const pushDown = -(vx * downSeg.dirXZ[0] + vz * downSeg.dirXZ[1]);
    const distCurr = Math.hypot(prevX - downSeg.end[0], prevZ - downSeg.end[2]);
    const distNext = Math.hypot(rawX - downSeg.end[0], rawZ - downSeg.end[2]);
    if (pushDown > 0.2 && Math.min(distCurr, distNext) < LADDER_ENTER_RADIUS) {
      const initialT = Math.min(0.99, 1 - (pushDown * AVATAR_MOVE_SPEED * dt) / downSeg.length);
      enterOrStepLadder(state, islands, idx - 1, initialT, -pushDown, dt);
      return state;
    }
  }

  const [clampedX, clampedZ] = clampToDeck(island, rawX, rawZ);
  const movedDist = Math.hypot(clampedX - prevX, clampedZ - prevZ);

  state.facingYaw = Math.atan2(vx, vz);
  state.isMoving = movedDist > 1e-4;
  if (state.isMoving) {
    state.walkPhase += (movedDist / AVATAR_MOVE_SPEED) * 12;
  }
  state.climbBob = 0;
  state.position = [clampedX, island.center[1], clampedZ];
  state.nearbyProp = findNearbyProp(island, state.position);
  return state;
}

export function toWorldProgressState(
  state: NavigationState,
  soundEnabled: boolean,
  spotifyPlaying: boolean,
): WorldProgressState {
  return {
    currentIslandIndex: state.currentIslandIndex,
    islandInteractions: [...state.islandInteractions],
    unlockedLadders: [...state.unlockedLadders],
    visitedPropIds: Array.from(state.visitedPropIds),
    nearbyProp: state.nearbyProp,
    soundEnabled,
    spotifyPlaying,
  };
}
