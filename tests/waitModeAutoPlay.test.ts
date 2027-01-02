import test from 'node:test'
import assert from 'node:assert/strict'
import { AutoNotePlayer } from '../src/modules/audio/autoNotePlayer'
import { collectDueAutoPlayReleases, computeAutoPlayReleaseUs } from '../src/modules/game/hitDetection'
import { createPlaySession, type SessionNote } from '../src/modules/game/playSession'
import { createDefaultTrackProperties } from '../src/modules/game/trackProperties'

interface SynthCallLog {
  noteOns: Array<{ key: string; noteId: number; velocity: number }>
  noteOffs: string[]
  allNotesOffCount: number
}

function attachStubSynth(player: AutoNotePlayer): SynthCallLog {
  const log: SynthCallLog = { noteOns: [], noteOffs: [], allNotesOffCount: 0 }
  ;(player as unknown as { synth: unknown }).synth = {
    start: async () => {},
    setMasterVolume: () => {},
    noteOn: async (key: string, noteId: number, velocity: number) => {
      log.noteOns.push({ key, noteId, velocity })
    },
    noteOff: (key: string) => {
      log.noteOffs.push(key)
    },
    allNotesOff: () => {
      log.allNotesOffCount += 1
    },
  }
  ;(player as unknown as { usingSynth: boolean }).usingSynth = true
  return log
}

function makeNote(partial: Partial<SessionNote> & Pick<SessionNote, 'id' | 'noteId' | 'start' | 'end'>): SessionNote {
  return {
    trackId: 0,
    velocity: 80,
    channel: 0,
    hand: 'left',
    state: 'waiting',
    ...partial,
  }
}

test('pauseForMelodyWait sustains held auto-played notes across wait stops without retriggering', () => {
  const tracks = createDefaultTrackProperties([
    { trackId: 0, role: 'left' },
    { trackId: 1, role: 'right' },
  ])
  tracks[0].mode = 'playedAutomatically'
  tracks[1].mode = 'youPlay'

  const notes: SessionNote[] = [
    makeNote({ id: 'L0', trackId: 0, hand: 'left', noteId: 48, start: 0, end: 1_000_000 }),
    makeNote({ id: 'L1', trackId: 0, hand: 'left', noteId: 52, start: 0, end: 2_000_000 }),
    makeNote({ id: 'R1', trackId: 1, hand: 'right', noteId: 64, start: 0, end: 1_000_000 }),
    makeNote({ id: 'R2', trackId: 1, hand: 'right', noteId: 67, start: 1_000_000, end: 2_000_000 }),
    makeNote({ id: 'L2', trackId: 0, hand: 'left', noteId: 55, start: 1_000_000, end: 2_000_000 }),
  ]

  const session = createPlaySession(notes, [], tracks, {
    mode: 'noteMemory',
    handSelection: 'right',
    speed: 100,
    leadInDuration: 0,
    zoomPercent: 100,
    octaveShift: 0,
    durationUs: 2_000_000,
  })
  session.setupComplete = true

  const player = new AutoNotePlayer()
  const log = attachStubSynth(player)

  // At t = 500ms, both L0 and L1 auto-play notes start once
  session.currentUs = 500_000
  player.tick(session)
  assert.equal(log.noteOns.filter(e => e.key === 'L1').length, 1)
  assert.equal(log.noteOns.filter(e => e.key === 'L0').length, 1)
  assert.equal(session.autoActiveNotes.has(52), true)

  // Wait stop arrives at R2 (t = 1_000_000): L0 ended at 1_000_000 so it turns off, L1 spans across waitUs so it stays active!
  player.pauseForMelodyWait(session, 1_000_000)
  assert.deepEqual(log.noteOffs, ['L0'])
  assert.equal(log.allNotesOffCount, 0)
  assert.equal(session.autoActiveNotes.has(52), true)
  assert.equal(session.autoActiveNotes.has(48), false)

  // Player hits R2 and playback resumes at t = 1_000_000 and 1_500_000: L1 must NOT retrigger!
  session.currentUs = 1_000_000
  player.tick(session)
  session.currentUs = 1_500_000
  player.tick(session)

  assert.equal(log.noteOns.filter(e => e.key === 'L1').length, 1, 'held half note L1 must only be triggered once')
  assert.equal(log.noteOns.filter(e => e.key === 'L2').length, 1, 'next left-hand note L2 triggers once')

  // At t = 2_000_000, both L1 and L2 end naturally
  session.currentUs = 2_000_000
  player.tick(session)
  assert.equal(log.noteOffs.includes('L1'), true)
  assert.equal(log.noteOffs.includes('L2'), true)
  assert.equal(session.autoActiveNotes.has(52), false)
})

test('pauseForMelodyWait stops overshot auto notes starting >= waitUs while keeping earlier sustained notes', () => {
  const tracks = createDefaultTrackProperties([
    { trackId: 0, role: 'left' },
    { trackId: 1, role: 'right' },
  ])
  tracks[0].mode = 'playedAutomatically'
  tracks[1].mode = 'youPlay'

  const notes: SessionNote[] = [
    makeNote({ id: 'L1', trackId: 0, hand: 'left', noteId: 52, start: 0, end: 2_000_000 }),
    makeNote({ id: 'L2', trackId: 0, hand: 'left', noteId: 55, start: 1_000_000, end: 2_000_000 }),
  ]

  const session = createPlaySession(notes, [], tracks, {
    mode: 'noteMemory',
    handSelection: 'right',
    speed: 100,
    leadInDuration: 0,
    zoomPercent: 100,
    octaveShift: 0,
    durationUs: 2_000_000,
  })
  session.setupComplete = true

  const player = new AutoNotePlayer()
  const log = attachStubSynth(player)

  // Simulate clock tick overshooting slightly to 1_005_000 before waitNote rewind to 1_000_000
  session.currentUs = 1_005_000
  player.tick(session)
  assert.equal(log.noteOns.filter(e => e.key === 'L1').length, 1)
  assert.equal(log.noteOns.filter(e => e.key === 'L2').length, 1)

  player.pauseForMelodyWait(session, 1_000_000)
  assert.equal(log.noteOffs.includes('L2'), true, 'overshot note starting at waitUs is stopped')
  assert.equal(log.noteOffs.includes('L1'), false, 'sustained note starting before waitUs stays active')

  // Manual allNotesOff still stops everything
  player.allNotesOff(session)
  assert.equal(log.noteOffs.includes('L1'), true)
  assert.equal(log.allNotesOffCount, 1)
  assert.equal(session.autoActiveNotes.size, 0)
})

test('MIDI noteOff does not cut off sustained same-pitch note on same channel during pauseForMelodyWait', () => {
  const tracks = createDefaultTrackProperties([
    { trackId: 0, role: 'left' },
    { trackId: 1, role: 'left' },
  ])
  tracks[0].mode = 'playedAutomatically'
  tracks[1].mode = 'playedAutomatically'

  const notes: SessionNote[] = [
    makeNote({ id: 'short-c3', trackId: 0, hand: 'left', channel: 0, noteId: 48, start: 0, end: 1_000_000 }),
    makeNote({ id: 'long-c3', trackId: 1, hand: 'left', channel: 0, noteId: 48, start: 0, end: 2_000_000 }),
  ]

  const session = createPlaySession(notes, [], tracks, {
    mode: 'noteMemory',
    handSelection: 'right',
    speed: 100,
    leadInDuration: 0,
    zoomPercent: 100,
    octaveShift: 0,
    durationUs: 2_000_000,
  })
  session.setupComplete = true

  const sentMessages: number[][] = []
  const player = new AutoNotePlayer()
  ;(player as unknown as { usingSynth: boolean }).usingSynth = false
  ;(player as unknown as { midiOutputId: string }).midiOutputId = 'mock-out'
  ;(player as unknown as { midiAccess: unknown }).midiAccess = {
    outputs: new Map([['mock-out', { send: (data: number[]) => sentMessages.push([...data]) }]]),
  }

  session.currentUs = 500_000
  player.tick(session)
  const beforePauseMessages = sentMessages.length

  // At waitUs = 1_000_000, short-c3 ends while long-c3 still spans waitUs -> NO MIDI note-off (0x80) should be sent!
  player.pauseForMelodyWait(session, 1_000_000)
  const pauseMessages = sentMessages.slice(beforePauseMessages)
  assert.equal(
    pauseMessages.some(msg => (msg[0] & 0xf0) === 0x80 && msg[1] === 48),
    false,
    'MIDI note-off must not be sent while long-c3 is still active on channel 0',
  )

  // At t = 2_000_000, long-c3 ends -> MIDI note-off IS sent once
  session.currentUs = 2_000_000
  player.tick(session)
  assert.equal(
    sentMessages.some(msg => (msg[0] & 0xf0) === 0x80 && msg[1] === 48),
    true,
  )
})

test('allNotesOff sends MIDI Note-Off for single and overlapping active notes on hardware MIDI output', () => {
  const tracks = createDefaultTrackProperties([
    { trackId: 0, role: 'left' },
    { trackId: 1, role: 'right' },
  ])
  tracks[0].mode = 'playedAutomatically'
  tracks[1].mode = 'playedAutomatically'

  const notes: SessionNote[] = [
    makeNote({ id: 'a1', trackId: 0, hand: 'left', channel: 0, noteId: 48, start: 0, end: 2_000_000 }),
    makeNote({ id: 'a2', trackId: 1, hand: 'right', channel: 0, noteId: 48, start: 0, end: 2_000_000 }),
    makeNote({ id: 'b1', trackId: 0, hand: 'left', channel: 0, noteId: 60, start: 0, end: 2_000_000 }),
  ]

  const session = createPlaySession(notes, [], tracks, {
    mode: 'listen',
    handSelection: 'both',
    speed: 100,
    leadInDuration: 0,
    zoomPercent: 100,
    octaveShift: 0,
    durationUs: 2_000_000,
  })
  session.setupComplete = true

  const sentMessages: number[][] = []
  const player = new AutoNotePlayer()
  ;(player as unknown as { usingSynth: boolean }).usingSynth = false
  ;(player as unknown as { midiOutputId: string }).midiOutputId = 'mock-out'
  ;(player as unknown as { midiAccess: unknown }).midiAccess = {
    outputs: new Map([['mock-out', { send: (data: number[]) => sentMessages.push([...data]) }]]),
  }

  session.currentUs = 500_000
  player.tick(session)
  const beforeAllOff = sentMessages.length

  player.allNotesOff(session)
  const offMessages = sentMessages.slice(beforeAllOff).filter(msg => (msg[0] & 0xf0) === 0x80)
  assert.equal(offMessages.some(msg => msg[1] === 48), true, 'overlapping pitch 48 must receive MIDI Note-Off')
  assert.equal(offMessages.some(msg => msg[1] === 60), true, 'single pitch 60 must receive MIDI Note-Off')
  assert.equal(offMessages.filter(msg => msg[1] === 48).length, 1, 'overlapping pitch 48 sends exactly one final Note-Off')
})

test('pauseForMelodyWait preserves sustained MIDI note when clearing overlapping key light and keeps surviving note hand metadata', () => {
  const tracks = createDefaultTrackProperties([
    { trackId: 0, role: 'left' },
    { trackId: 1, role: 'right' },
    { trackId: 2, role: 'right' },
  ])
  tracks[0].mode = 'playedAutomatically'
  tracks[1].mode = 'playedAutomatically'
  tracks[2].mode = 'youPlay'

  const notes: SessionNote[] = [
    makeNote({ id: 'short-left', trackId: 0, hand: 'left', channel: 0, noteId: 60, start: 0, end: 1_000_000 }),
    makeNote({ id: 'long-right', trackId: 1, hand: 'right', channel: 0, noteId: 60, start: 0, end: 2_000_000 }),
    makeNote({ id: 'guide-c4', trackId: 2, hand: 'right', channel: 0, noteId: 60, start: 0, end: 1_000_000 }),
  ]

  const session = createPlaySession(notes, [], tracks, {
    mode: 'noteMemory',
    handSelection: 'right',
    speed: 100,
    leadInDuration: 0,
    zoomPercent: 100,
    octaveShift: 0,
    durationUs: 2_000_000,
  })
  session.setupComplete = true

  const sentMessages: number[][] = []
  const player = new AutoNotePlayer()
  ;(player as unknown as { usingSynth: boolean }).usingSynth = false
  ;(player as unknown as { zeroVolumeKeyLights: boolean }).zeroVolumeKeyLights = true
  ;(player as unknown as { midiOutputId: string }).midiOutputId = 'mock-out'
  ;(player as unknown as { midiAccess: unknown }).midiAccess = {
    outputs: new Map([['mock-out', { send: (data: number[]) => sentMessages.push([...data]) }]]),
  }

  session.currentUs = 500_000
  player.tick(session)
  const beforePause = sentMessages.length

  player.pauseForMelodyWait(session, 1_000_000)
  const pauseMessages = sentMessages.slice(beforePause)
  assert.equal(
    pauseMessages.some(msg => (msg[0] & 0xf0) === 0x80 && msg[1] === 60),
    false,
    'clearing key light on pitch 60 must not send MIDI Note-Off while long-right sustains',
  )
  assert.equal(session.autoActiveNotes.has(60), true)
  assert.equal(session.autoActiveNoteHands.get(60), 'right', 'surviving long-right hand metadata must remain intact')
  assert.equal(session.autoActiveNoteTrackIds.get(60), 1, 'surviving long-right trackId metadata must remain intact')
})

test('auto-play release scheduling keeps long tied notes held past 15s until note end', () => {
  const releases = new Map<number, number>()
  const longC4 = makeNote({ id: 'C4-tied', trackId: 0, hand: 'right', noteId: 60, start: 0, end: 92_000_000 })
  const shortCSharp4 = makeNote({ id: 'Cs4-q1', trackId: 0, hand: 'right', noteId: 61, start: 4_000_000, end: 5_000_000 })

  releases.set(60, computeAutoPlayReleaseUs(longC4, 0))
  releases.set(61, computeAutoPlayReleaseUs(shortCSharp4, 4_000_000))

  assert.equal(releases.get(60), 92_000_000)
  assert.deepEqual(collectDueAutoPlayReleases(releases, 5_000_000), [61])
  assert.equal(releases.has(60), true, 'long tied C4 stays held at 5s')
  assert.deepEqual(collectDueAutoPlayReleases(releases, 15_000_000), [])
  assert.deepEqual(collectDueAutoPlayReleases(releases, 36_000_000), [])
  assert.deepEqual(collectDueAutoPlayReleases(releases, 91_999_999), [])
  assert.deepEqual(collectDueAutoPlayReleases(releases, 92_000_000), [60])
  assert.equal(releases.size, 0)
})
