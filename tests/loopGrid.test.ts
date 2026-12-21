import test from 'node:test'
import assert from 'node:assert/strict'
import { buildLoopGrid, createLoopRange, moveLoopRange, nearestLoopGridIndex, resizeLoopRange } from '../src/modules/game/loopGrid'
import { createPinia, setActivePinia } from 'pinia'
import { usePlayerStore } from '../src/stores/playerStore'
import { createPlaySession } from '../src/modules/game/playSession'

test('buildLoopGrid selects measure or beat grid and always includes song endpoints', () => {
  assert.deepEqual(buildLoopGrid([400, 800], [200, 400, 600, 800], 1000), [0, 400, 800, 1000])
  assert.deepEqual(buildLoopGrid([400, 800], [200, 400, 600, 800], 1000, true), [0, 200, 400, 600, 800, 1000])
  assert.deepEqual(buildLoopGrid([500, 500, NaN, 1500], [], 1000, true), [0, 500, 1000])
})

test('resizeLoopRange snaps edge and preserves minimum interval', () => {
  const grid = [0, 400, 800, 1000]
  assert.deepEqual(resizeLoopRange(grid, 400, 800, 'start', 900), { startUs: 400, endUs: 800 })
  assert.deepEqual(resizeLoopRange(grid, 430, 810, 'start', 200), { startUs: 0, endUs: 810 })
  assert.deepEqual(resizeLoopRange(grid, 430, 810, 'end', 900), { startUs: 430, endUs: 800 })
  assert.deepEqual(resizeLoopRange(grid, 400, 800, 'end', 100), { startUs: 400, endUs: 800 })
  assert.deepEqual(resizeLoopRange(grid, 400, 800, 'start', -100), { startUs: 0, endUs: 800 })
  assert.deepEqual(resizeLoopRange(grid, 400, 800, 'end', 1200), { startUs: 400, endUs: 1000 })
})

test('nearestLoopGridIndex chooses nearest boundary and resolves midpoint backward', () => {
  assert.equal(nearestLoopGridIndex([0, 400, 800], 300), 1)
  assert.equal(nearestLoopGridIndex([0, 400, 800], 200), 0)
})

test('createLoopRange snaps in either direction and enforces one interval', () => {
  assert.deepEqual(createLoopRange([0, 400, 800, 1000], 430, 810), { startUs: 400, endUs: 800 })
  assert.deepEqual(createLoopRange([0, 400, 800, 1000], 810, 430), { startUs: 400, endUs: 800 })
  assert.deepEqual(createLoopRange([0, 400, 800, 1000], -100, 1500), { startUs: 0, endUs: 1000 })
  assert.deepEqual(createLoopRange([0, 400, 800, 1000], 910, 100), { startUs: 0, endUs: 1000 })
  assert.equal(createLoopRange([0], 0, 0), null)
})

test('moveLoopRange preserves snapped interval length and clamps to song end', () => {
  assert.deepEqual(moveLoopRange([0, 400, 800, 1000], 400, 800, 400), { startUs: 800, endUs: 1000 })
  assert.deepEqual(moveLoopRange([0, 400, 800, 1000], 0, 800, 800), { startUs: 400, endUs: 1000 })
  assert.deepEqual(moveLoopRange([0, 400, 800, 1000], 400, 800, -1000), { startUs: 0, endUs: 400 })
})


test('ensureLoopRegion uses first four measures and preserves saved custom regions', () => {
  setActivePinia(createPinia())
  const player = usePlayerStore()
  player.session = createPlaySession([], [], [], {
    mode: 'listen', handSelection: 'both', speed: 100, leadInDuration: 0,
    zoomPercent: 100, octaveShift: 0,
    measureGridUs: [0, 2_000_000, 4_000_000, 5_500_000, 7_000_000, 8_500_000],
    metronomeBeatGrid: [0, 500_000, 1_000_000, 1_500_000, 2_000_000].map(timeUs => ({ timeUs, firstBeat: timeUs % 2_000_000 === 0 })),
    durationUs: 10_000_000,
  })
  player.loopSnapByBeat = true
  player.ensureLoopRegion()
  assert.deepEqual([player.session.loopState.startUs, player.session.loopState.endUs], [0, 7_000_000])
  assert.equal(player.session.loopState.enabled, true)
  player.setLoopRegion(2_000_000, 5_500_000)
  player.ensureLoopRegion()
  assert.deepEqual([player.session.loopState.startUs, player.session.loopState.endUs], [2_000_000, 5_500_000])
  player.clearLoopRegion()
  assert.equal(player.loopRegionConfigured, false)
  assert.equal(player.session.loopState.enabled, false)
  player.ensureLoopRegion()
  assert.deepEqual([player.session.loopState.startUs, player.session.loopState.endUs], [0, 7_000_000])
  assert.equal(player.session.loopState.enabled, true)
  assert.equal(player.loopSnapByBeat, true)
})

test('ensureLoopRegion clamps short songs and does not configure performance or empty grids', () => {
  setActivePinia(createPinia())
  const player = usePlayerStore()
  player.session = createPlaySession([], [], [], {
    mode: 'listen', handSelection: 'both', speed: 100, leadInDuration: 0,
    zoomPercent: 100, octaveShift: 0,
    measureGridUs: [0, 1_000_000, 2_000_000, 3_000_000, 4_000_000, 5_000_000],
    durationUs: 3_000_000,
  })
  player.ensureLoopRegion()
  assert.deepEqual([player.session.loopState.startUs, player.session.loopState.endUs], [0, 3_000_000])
  player.session = createPlaySession([], [], [], {
    mode: 'performance', handSelection: 'both', speed: 100, leadInDuration: 0,
    zoomPercent: 100, octaveShift: 0, measureGridUs: [0, 1_000_000, 2_000_000], durationUs: 2_000_000,
  })
  player.ensureLoopRegion()
  assert.equal(player.loopRegionConfigured, false)
})
