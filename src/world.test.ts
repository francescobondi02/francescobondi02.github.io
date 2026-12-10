interface NodeTestModule {
  describe(name: string, fn: () => void | Promise<void>): void;
  it(name: string, fn: () => void | Promise<void>): void;
}

interface NodeAssertStrict {
  ok(value: unknown, message?: string): asserts value;
  equal<T>(actual: T, expected: T, message?: string): void;
  deepEqual<T>(actual: T, expected: T, message?: string): void;
}

async function importBuiltin<T>(specifier: string): Promise<T> {
  return (await import(/* @vite-ignore */ specifier)) as T;
}

const { describe, it }: NodeTestModule = await importBuiltin<NodeTestModule>('node:test');
const assert: NodeAssertStrict = (
  await importBuiltin<{ default: NodeAssertStrict }>('node:assert/strict')
).default;

import { ISLANDS } from './data.ts';
import {
  DECK_MARGIN,
  advanceIslandTimer,
  createNavigationState,
  getLadderSegment,
  recordInteraction,
  screenInputToWorld,
  stepAvatar,
  teleportToIsland,
} from './navigation.ts';
import type { IslandSpec } from './types.ts';

function makeTestIslands(): IslandSpec[] {
  const basePalette = {
    top: '#38bdf8',
    side: '#1e293b',
    accent: '#fbbf24',
    glow: '#67e8f9',
  };

  return [0, 1, 2, 3, 4, 5].map((index) => ({
    index,
    id: `island-${index}`,
    shortTitle: `Island ${index}`,
    title: `Milestone ${index}`,
    period: `202${index}`,
    location: 'Zürich',
    category: 'swe',
    badge: `0${index + 1}`,
    center: [index * 10, index * 2.5, 0],
    halfSize: [3.5, 3.5],
    palette: basePalette,
    bgmRootHz: 220 + index * 20,
    summary: `Summary ${index}`,
    highlights: [`Highlight ${index}`],
    sequencePrompt: 'Explore or interact',
    sequenceGoalCount: 1,
    props: [
      {
        id: `prop-${index}`,
        label: `Prop ${index}`,
        actionHint: 'Inspect',
        localPos: [-1.2, 0, 1.0],
        kind: 'milestone',
      },
    ],
  }));
}

describe('navigation & ladder state', () => {
  it('maps W/Up and D/Right accurately in 45° isometric screenInputToWorld', () => {
    const up = screenInputToWorld(0, 1);
    assert.ok(Math.abs(up.dx - -Math.SQRT1_2) < 1e-9);
    assert.ok(Math.abs(up.dz - -Math.SQRT1_2) < 1e-9);

    const right = screenInputToWorld(1, 0);
    assert.ok(Math.abs(right.dx - Math.SQRT1_2) < 1e-9);
    assert.ok(Math.abs(right.dz - -Math.SQRT1_2) < 1e-9);

    const diag = screenInputToWorld(1, 1);
    assert.ok(Math.abs(Math.hypot(diag.dx, diag.dz) - 1) < 1e-9);
    assert.equal(diag.dx, 0);
    assert.ok(Math.abs(diag.dz - -1) < 1e-9);

    assert.deepEqual(screenInputToWorld(0, 0), { dx: 0, dz: 0 });
  });

  it('clamps avatar inside island deck bounds when ladder is locked', () => {
    const islands = makeTestIslands();
    const state = createNavigationState(islands);
    assert.equal(state.unlockedLadders[0], false);

    // Push strongly toward island 1 (+X) and past +Z edge while ladder 0 is locked
    for (let i = 0; i < 40; i++) {
      stepAvatar(state, islands, { dx: 1, dz: 0 }, 0.1);
    }
    assert.equal(state.mode, 'deck');
    assert.equal(state.currentIslandIndex, 0);
    assert.ok(Math.abs(state.position[0] - (3.5 - DECK_MARGIN)) < 1e-6);

    for (let i = 0; i < 40; i++) {
      stepAvatar(state, islands, { dx: 0, dz: 1 }, 0.1);
    }
    assert.ok(Math.abs(state.position[2] - (3.5 - DECK_MARGIN)) < 1e-6);
  });

  it('unlocks soft-gated ladder after 5.0s timer OR immediately via prop interaction', () => {
    const islands = makeTestIslands();

    // Path A: 5.0s cumulative exploration timer
    const timerState = createNavigationState(islands);
    for (let i = 0; i < 49; i++) {
      assert.equal(advanceIslandTimer(timerState, 0.1), null);
    }
    assert.equal(timerState.unlockedLadders[0], false);
    const unlockedIdx = advanceIslandTimer(timerState, 0.1);
    assert.equal(unlockedIdx, 0);
    assert.equal(timerState.unlockedLadders[0], true);

    // Path B: Immediate prop interaction
    const interactState = createNavigationState(islands);
    assert.equal(interactState.unlockedLadders[0], false);
    const changed = recordInteraction(interactState, 0);
    assert.equal(changed, true);
    assert.equal(interactState.unlockedLadders[0], true);
    assert.equal(interactState.islandInteractions[0], 1);
    // Second interaction does not re-emit newly unlocked
    assert.equal(recordInteraction(interactState, 0), false);
    assert.equal(interactState.islandInteractions[0], 2);
  });

  it('climbs across unlocked ladder from island 0 to island 1 and descends back', () => {
    const islands = makeTestIslands();
    const state = createNavigationState(islands);
    recordInteraction(state, 0);

    const seg = getLadderSegment(islands, 0);
    assert.equal(seg.dirXZ[0], 1);
    assert.equal(seg.dirXZ[1], 0);

    // Walk right (+X) onto ladder 0 and climb onto island 1
    let sawLadderMode = false;
    for (let i = 0; i < 60; i++) {
      stepAvatar(state, islands, { dx: 1, dz: 0 }, 0.08);
      if (state.mode === 'ladder') {
        sawLadderMode = true;
        assert.equal(state.activeLadderIndex, 0);
        assert.ok(state.position[1] > islands[0].center[1]);
      }
      if (state.currentIslandIndex === 1 && state.mode === 'deck') {
        break;
      }
    }
    assert.equal(sawLadderMode, true);
    assert.equal(state.mode, 'deck');
    assert.equal(state.currentIslandIndex, 1);
    assert.equal(state.position[1], islands[1].center[1]);

    // Descend back (-X) onto island 0
    let sawDescentLadder = false;
    for (let i = 0; i < 60; i++) {
      stepAvatar(state, islands, { dx: -1, dz: 0 }, 0.08);
      if (state.mode === 'ladder') {
        sawDescentLadder = true;
      }
      if (state.currentIslandIndex === 0 && state.mode === 'deck') {
        break;
      }
    }
    assert.equal(sawDescentLadder, true);
    assert.equal(state.mode, 'deck');
    assert.equal(state.currentIslandIndex, 0);
    assert.equal(state.position[1], islands[0].center[1]);
  });

  it('supports instant fast-travel teleport to island 4 even when prior ladders were locked', () => {
    const islands = makeTestIslands();
    const state = createNavigationState(islands);
    assert.deepEqual(state.unlockedLadders, [false, false, false, false, false]);

    teleportToIsland(state, islands, 4);
    assert.equal(state.currentIslandIndex, 4);
    assert.equal(state.mode, 'deck');
    assert.deepEqual(state.position, islands[4].center);
    assert.deepEqual(state.unlockedLadders, [true, true, true, true, false]);
    assert.equal(state.nearbyProp?.id, 'prop-4');
  });

  it('traverses all production ISLANDS ladders end-to-end cleanly', () => {
    const state = createNavigationState(ISLANDS);
    for (let idx = 0; idx < ISLANDS.length - 1; idx++) {
      recordInteraction(state, idx);
      const seg = getLadderSegment(ISLANDS, idx);
      // Walk to ladder exit anchor and climb onto next island
      for (let step = 0; step < 120; step++) {
        const toStartX = seg.start[0] - state.position[0];
        const toStartZ = seg.start[2] - state.position[2];
        const distToStart = Math.hypot(toStartX, toStartZ);
        const dir =
          state.mode === 'ladder' || distToStart < 0.4
            ? { dx: seg.dirXZ[0], dz: seg.dirXZ[1] }
            : { dx: toStartX / distToStart, dz: toStartZ / distToStart };
        stepAvatar(state, ISLANDS, dir, 0.06);
        if (state.mode === 'deck' && state.currentIslandIndex === idx + 1) {
          break;
        }
      }
      assert.equal(state.currentIslandIndex, idx + 1);
      assert.equal(state.mode, 'deck');
    }
  });
});
