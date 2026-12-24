import test from 'node:test'
import assert from 'node:assert/strict'
import { createPinia, setActivePinia } from 'pinia'
import { writeMidi } from 'midi-file'
import { generateAutoPedalEvents, mergeTemporarySustainPedal } from '../src/modules/game/autoPedal'
import { createPlaySession, type SessionNote } from '../src/modules/game/playSession'
import { createDefaultTrackProperties } from '../src/modules/game/trackProperties'
import { buildMusicXmlFromVoicePlans } from '../src/modules/sheet/voicePlansToMusicXml'
import type { SheetSourceModel, SheetVoicePlan } from '../src/modules/sheet/sheetTypes'
import { usePlayerStore } from '../src/stores/playerStore'
import { useProfileStore } from '../src/stores/profileStore'

function makeNote(partial: Partial<SessionNote> & Pick<SessionNote, 'id' | 'trackId' | 'noteId' | 'start' | 'end' | 'hand'>): SessionNote {
  return {
    velocity: 80,
    channel: 0,
    state: 'waiting',
    ...partial,
  }
}

function makeBaseSession(notes: SessionNote[], options: {
  measureGridUs?: number[]
  beatGridUs?: number[]
  durationUs?: number
  bpm?: number
} = {}) {
  const tracks = createDefaultTrackProperties([
    { trackId: 0, role: 'right' },
    { trackId: 1, role: 'left' },
  ])
  const bpm = options.bpm ?? 120
  const usPerQuarter = Math.round(60_000_000 / bpm)
  const durationUs = options.durationUs ?? Math.max(...notes.map(n => n.end), 4_000_000)
  return createPlaySession(notes, [], tracks, {
    mode: 'listen',
    handSelection: 'both',
    speed: 100,
    leadInDuration: 0,
    zoomPercent: 100,
    octaveShift: 0,
    tempoMap: [{ pulse: 0, microseconds: 0, microsecondsPerQuarter: usPerQuarter }],
    measureGridUs: options.measureGridUs ?? [0, 2_000_000, 4_000_000, 6_000_000],
    metronomeBeatGrid: (options.beatGridUs ?? Array.from({ length: 16 }, (_, i) => i * 500_000)).map((timeUs, idx) => ({
      timeUs,
      firstBeat: idx % 4 === 0,
    })),
    durationUs,
  })
}

test('measure auto pedal presses at each active measure start, skips silent measures, and emits MusicXML pedal lines', () => {
  const notes: SessionNote[] = [
    makeNote({ id: 'm1-c', trackId: 1, hand: 'left', noteId: 48, start: 0, end: 1_900_000 }),
    // Measure 2 (2s..4s) is completely silent
    makeNote({ id: 'm3-g', trackId: 1, hand: 'left', noteId: 55, start: 4_000_000, end: 5_900_000 }),
  ]
  const session = makeBaseSession(notes, {
    measureGridUs: [0, 2_000_000, 4_000_000, 6_000_000],
    durationUs: 6_000_000,
  })

  const result = generateAutoPedalEvents(session, 'measure')
  assert.equal(result.pressCount, 2)
  assert.equal(result.events.length, 4)

  // Measure 1 on/off
  assert.equal(result.events[0].timeUs, 0)
  assert.equal(result.events[0].value, 127)
  assert.ok(result.events[1].timeUs > 1_900_000 && result.events[1].timeUs < 2_000_000)
  assert.equal(result.events[1].value, 0)

  // Measure 3 on/off (measure 2 skipped)
  assert.equal(result.events[2].timeUs, 4_000_000)
  assert.equal(result.events[2].value, 127)
  assert.ok(result.events[3].timeUs > 5_900_000 && result.events[3].timeUs < 6_000_000)
  assert.equal(result.events[3].value, 0)

  // Feed generated pedal into buildMusicXmlFromVoicePlans and verify square-bracket pedal output
  const ppq = 480
  const usToTick = (us: number) => Math.round((us / 500_000) * ppq)
  const controls = result.events.map(ev => ({
    tick: usToTick(ev.timeUs),
    controller: 64,
    value: ev.value,
    channel: 0,
  }))
  const model: SheetSourceModel = {
    ppq,
    name: 'Measure Pedal Test',
    durationTick: usToTick(6_000_000),
    tempos: [{ tick: 0, bpm: 120, microsecondsPerQuarter: 500_000 }],
    timeSignatures: [{ tick: 0, numerator: 4, denominator: 4 }],
    keySignatures: [{ tick: 0, key: 'C', scale: 'major' }],
    tracks: [],
  }
  const plans: SheetVoicePlan[] = [
    {
      id: 0,
      staff: 2,
      clef: 'bass',
      name: 'LH',
      channel: 0,
      program: 0,
      events: [
        { startTick: usToTick(0), endTick: usToTick(1_900_000), channel: 0, velocity: 80, pitches: [48], sourceTrackIndexes: [1] },
        { startTick: usToTick(4_000_000), endTick: usToTick(5_900_000), channel: 0, velocity: 80, pitches: [55], sourceTrackIndexes: [1] },
      ],
      controls,
      programs: [{ tick: 0, program: 0, channel: 0 }],
      pitchBends: [],
    },
  ]
  const xml = buildMusicXmlFromVoicePlans(model, plans)
  assert.match(xml, /<pedal type="start" line="yes" sign="no"\/>/)
  assert.match(xml, /<pedal type="stop" line="yes" sign="no"\/>/)
})

test('left-pinky auto pedal triggers on every left finger 5 onset, deduplicates chords, and handles silence', () => {
  const noPinkySession = makeBaseSession([
    makeNote({ id: 'n1', trackId: 1, hand: 'left', finger: 3, noteId: 48, start: 0, end: 500_000 }),
  ])
  const emptyResult = generateAutoPedalEvents(noPinkySession, 'left-pinky')
  assert.equal(emptyResult.pressCount, 0)
  assert.deepEqual(emptyResult.events, [])

  const notes: SessionNote[] = [
    // Simultaneous finger-5 octave within 30ms -> single press
    makeNote({ id: 'p1a', trackId: 1, hand: 'left', finger: 5, noteId: 36, start: 0, end: 900_000 }),
    makeNote({ id: 'p1b', trackId: 1, hand: 'left', finger: 5, noteId: 48, start: 15_000, end: 900_000 }),
    // Non-pinky note in between -> ignored
    makeNote({ id: 'other', trackId: 1, hand: 'left', finger: 2, noteId: 55, start: 500_000, end: 950_000 }),
    // Second pinky onset (short gap -> re-pedal right before 1s)
    makeNote({ id: 'p2', trackId: 1, hand: 'left', finger: 5, noteId: 43, start: 1_000_000, end: 1_400_000 }),
    // Long silence (1.4s -> 3.0s) before third pinky onset
    makeNote({ id: 'p3', trackId: 1, hand: 'left', finger: 5, noteId: 41, start: 3_000_000, end: 3_500_000 }),
  ]
  const session = makeBaseSession(notes, { durationUs: 4_000_000 })
  const result = generateAutoPedalEvents(session, 'left-pinky')
  assert.equal(result.pressCount, 3)

  const ons = result.events.filter(e => e.value > 0)
  const offs = result.events.filter(e => e.value === 0)
  assert.deepEqual(ons.map(e => e.timeUs), [0, 1_000_000, 3_000_000])
  // Release before 1_000_000 is just prior to the next onset
  assert.ok(offs[0].timeUs > 900_000 && offs[0].timeUs < 1_000_000)
  // Release across long silence lifts near end of sound (1_400_000), well before 3_000_000
  assert.equal(offs[1].timeUs, 1_400_000)
  // Final release at end of sounding notes
  assert.equal(offs[2].timeUs, 3_500_000)
})

test('smart-harmony changes on harmony shift, holds on same-root octave jump, lifts on low stepwise run and silence', () => {
  const notes: SessionNote[] = [
    // Beat 1 (0..500ms): C major chord with C2 bass
    makeNote({ id: 'c-bass1', trackId: 1, hand: 'left', noteId: 36, start: 0, end: 500_000 }),
    makeNote({ id: 'c-e', trackId: 0, hand: 'right', noteId: 64, start: 0, end: 1_000_000 }),
    makeNote({ id: 'c-g', trackId: 0, hand: 'right', noteId: 67, start: 0, end: 1_000_000 }),
    // Beat 2 (500ms..1000ms): same-root octave jump C3 (should NOT re-pedal!)
    makeNote({ id: 'c-bass2', trackId: 1, hand: 'left', noteId: 48, start: 500_000, end: 1_000_000 }),
    // Beat 3 (1000ms..1800ms): mid-bar harmony change to G major
    makeNote({ id: 'g-bass', trackId: 1, hand: 'left', noteId: 43, start: 1_000_000, end: 1_800_000 }),
    makeNote({ id: 'g-b', trackId: 0, hand: 'right', noteId: 59, start: 1_000_000, end: 1_800_000 }),
    makeNote({ id: 'g-d', trackId: 0, hand: 'right', noteId: 62, start: 1_000_000, end: 1_800_000 }),
    // Silence from 1.8s to 2.5s
    // Low-register stepwise run starting at 2.5s (C2 -> D2 -> E2 -> F2)
    makeNote({ id: 'run1', trackId: 1, hand: 'left', noteId: 36, start: 2_500_000, end: 2_700_000 }),
    makeNote({ id: 'run2', trackId: 1, hand: 'left', noteId: 38, start: 2_700_000, end: 2_900_000 }),
    makeNote({ id: 'run3', trackId: 1, hand: 'left', noteId: 40, start: 2_900_000, end: 3_100_000 }),
    makeNote({ id: 'run4', trackId: 1, hand: 'left', noteId: 41, start: 3_100_000, end: 3_300_000 }),
    // Final sustained chord at 3.5s
    makeNote({ id: 'end-c', trackId: 1, hand: 'left', noteId: 48, start: 3_500_000, end: 4_500_000 }),
    makeNote({ id: 'end-e', trackId: 0, hand: 'right', noteId: 64, start: 3_500_000, end: 4_500_000 }),
  ]

  const session = makeBaseSession(notes, {
    measureGridUs: [0, 2_000_000, 4_000_000, 6_000_000],
    durationUs: 5_000_000,
  })
  const result = generateAutoPedalEvents(session, 'smart-harmony')
  const ons = result.events.filter(e => e.value > 0).map(e => e.timeUs)
  const offs = result.events.filter(e => e.value === 0).map(e => e.timeUs)

  // Should press at 0, hold through octave jump at 500_000, re-pedal at 1_000_000 (G major)
  assert.ok(ons.includes(0), `expected press at 0, got ${ons}`)
  assert.ok(!ons.includes(500_000), `should not re-pedal on same-root octave jump at 500ms, got ${ons}`)
  assert.ok(ons.includes(1_000_000), `expected harmony change press at 1000ms, got ${ons}`)

  // Should lift during silence after 1.8s and NOT press during the low-register stepwise run (2.5s..3.1s)
  assert.ok(offs.some(t => t >= 1_800_000 && t <= 2_500_000), `expected silence lift, got ${offs}`)
  assert.ok(!ons.some(t => t >= 2_500_000 && t <= 2_900_000), `should stay lifted during low stepwise run, got ${ons}`)
  assert.ok(ons.includes(3_500_000), `expected press for final chord at 3500ms, got ${ons}`)
})

test('playerStore.applyTemporaryPedal preserves non-CC64 events, leaves song metadata untouched, and restores original', () => {
  setActivePinia(createPinia())
  const player = usePlayerStore()
  const originalSong = {
    id: 'song-1',
    title: 'Test Song',
    hash: 'abc123hash',
    playbackHash: 'abc123hash',
    data: 'ORIGINAL_BASE64',
    noteCount: 2,
    durationMs: 4000,
    trackCount: 1,
    addedAt: 0,
  } as any
  player.song = originalSong

  const originalCc = [
    { id: 'cc64-orig', timeUs: 100_000, trackId: 0, channel: 0, controllerNumber: 64, value: 127 },
    { id: 'cc66-orig', timeUs: 250_000, trackId: 0, channel: 0, controllerNumber: 66, value: 127 },
    { id: 'cc67-orig', timeUs: 300_000, trackId: 0, channel: 0, controllerNumber: 67, value: 127 },
  ]
  player.originalControlChanges = originalCc.map(cc => ({ ...cc }))
  player.session = makeBaseSession([
    makeNote({ id: 'm1', trackId: 1, hand: 'left', noteId: 48, start: 0, end: 1_900_000 }),
    makeNote({ id: 'm2', trackId: 1, hand: 'left', noteId: 55, start: 2_000_000, end: 3_900_000 }),
  ], {
    measureGridUs: [0, 2_000_000, 4_000_000],
    durationUs: 4_000_000,
  })
  player.session.controlChanges = originalCc.map(cc => ({ ...cc }))
  player.session.currentUs = 500_000

  const applied = player.applyTemporaryPedal('measure')
  assert.equal(applied.applied, true)
  assert.equal(applied.pressCount, 2)
  assert.equal(player.temporaryPedalMode, 'measure')
  assert.equal(player.temporaryPedalVersion, 1)
  assert.equal(player.pedalState.sustain, true)

  // Non-CC64 events preserved
  assert.equal(player.session.controlChanges.some(cc => cc.controllerNumber === 66 && cc.timeUs === 250_000), true)
  assert.equal(player.session.controlChanges.some(cc => cc.controllerNumber === 67 && cc.timeUs === 300_000), true)
  // Original CC64 replaced with generated CC64
  assert.equal(player.session.controlChanges.some(cc => cc.id === 'cc64-orig'), false)
  // Song data / hash completely untouched
  assert.equal(player.song.data, 'ORIGINAL_BASE64')
  assert.equal(player.song.hash, 'abc123hash')

  // Restore original
  const restored = player.applyTemporaryPedal('original')
  assert.equal(restored.applied, true)
  assert.equal(player.temporaryPedalMode, 'original')
  assert.equal(player.temporaryPedalVersion, 2)
  assert.equal(player.session.controlChanges.some(cc => cc.id === 'cc64-orig'), true)
  assert.equal(player.session.controlChanges.some(cc => cc.id.startsWith('auto-pedal:')), false)

  // Also sanity-check merge helper ordering on identical timestamps (off before on)
  const merged = mergeTemporarySustainPedal(
    [{ id: 'soft', timeUs: 100, trackId: 0, channel: 0, controllerNumber: 67, value: 127 }],
    [
      { id: 'on', timeUs: 500, trackId: -1, channel: 0, controllerNumber: 64, value: 127 },
      { id: 'off', timeUs: 500, trackId: -1, channel: 0, controllerNumber: 64, value: 0 },
    ],
  )
  assert.deepEqual(merged.map(m => m.id), ['soft', 'off', 'on'])
})

test('applyTemporaryPedal persists per-song mode in profileStore and restores on loadSong (including left-pinky after fingering)', async () => {
  setActivePinia(createPinia())
  const player = usePlayerStore()
  const profiles = useProfileStore()

  const ppq = 480
  const midiBytes = writeMidi({
    header: { format: 1, numTracks: 1, ticksPerBeat: ppq },
    tracks: [[
      { deltaTime: 0, meta: true, type: 'setTempo', microsecondsPerBeat: 500000 },
      { deltaTime: 0, channel: 0, type: 'noteOn', noteNumber: 48, velocity: 80 },
      { deltaTime: ppq * 2, channel: 0, type: 'noteOff', noteNumber: 48, velocity: 0 },
      { deltaTime: 0, channel: 0, type: 'noteOn', noteNumber: 43, velocity: 80 },
      { deltaTime: ppq * 2, channel: 0, type: 'noteOff', noteNumber: 43, velocity: 0 },
      { deltaTime: 0, meta: true, type: 'endOfTrack' },
    ]],
  })
  const base64 = Buffer.from(midiBytes).toString('base64')
  const song = {
    id: 'song-persist-pedal',
    title: 'Persist Pedal Test',
    hash: 'persist-hash',
    playbackHash: 'persist-hash',
    data: base64,
    noteCount: 2,
    durationMs: 2000,
    trackCount: 1,
    addedAt: 0,
  } as any

  await player.loadSong(song)
  assert.equal(profiles.autoPedalFor(song.id), 'original')
  assert.equal(player.temporaryPedalMode, 'original')

  // Apply smart-harmony -> persists under active profile
  const smartRes = player.applyTemporaryPedal('smart-harmony')
  assert.equal(smartRes.applied, true)
  assert.equal(profiles.autoPedalFor(song.id), 'smart-harmony')
  assert.equal(song.hash, 'persist-hash')

  // Re-load song -> automatically restores smart-harmony
  await player.loadSong(song)
  assert.equal(player.temporaryPedalMode, 'smart-harmony')
  assert.equal(player.session?.controlChanges.some(cc => cc.id.startsWith('auto-pedal:')), true)

  // Save left-pinky fingering and select left-pinky pedal
  const firstNote = player.session!.notes[0]
  profiles.saveFingering(song.id, [{ noteId: firstNote.id, hand: 'left', finger: 5, source: 'manual' }])
  player.setNoteFinger(firstNote.id, 5, 'left')
  const pinkyRes = player.applyTemporaryPedal('left-pinky')
  assert.equal(pinkyRes.applied, true)
  assert.equal(profiles.autoPedalFor(song.id), 'left-pinky')

  // Re-load song -> fingering restored BEFORE left-pinky pedal runs
  await player.loadSong(song)
  assert.equal(player.temporaryPedalMode, 'left-pinky')
  assert.equal(player.session?.controlChanges.some(cc => cc.id.startsWith('auto-pedal:')), true)

  // Restore original -> clears saved entry back to original
  const origRes = player.applyTemporaryPedal('original')
  assert.equal(origRes.applied, true)
  assert.equal(profiles.autoPedalFor(song.id), 'original')
  assert.equal(profiles.activeProfile.autoPedalsBySongId?.[song.id], undefined)
  player.clock?.stop()
})
