import test from 'node:test'
import assert from 'node:assert/strict'
import { createPinia, setActivePinia } from 'pinia'
import { usePlayerStore } from '../src/stores/playerStore'
import { useProfileStore } from '../src/stores/profileStore'
import { useSettingsStore } from '../src/stores/settingsStore'
import { AutoNotePlayer } from '../src/modules/audio/autoNotePlayer'
import { createPlaySession, type HandSelection, type SessionNote } from '../src/modules/game/playSession'
import { clampTrackVolume, createDefaultTrackProperties, getEffectiveTrackVolume, isTrackMuted, isTrackSounded } from '../src/modules/game/trackProperties'
import { findPlayableWaitingNoteDueBy, isPlayableNote } from '../src/modules/game/hitDetection'
import { MidiPlayerClock } from '../src/modules/midi/midiPlayerClock'

function makeNote(partial: Partial<SessionNote> & Pick<SessionNote, 'id' | 'trackId' | 'noteId' | 'start' | 'hand'>): SessionNote {
  return {
    end: partial.start + 500_000,
    velocity: 80,
    channel: 0,
    state: 'waiting',
    ...partial,
  }
}

function withRafStub(fn: () => void) {
  const prevRaf = globalThis.requestAnimationFrame
  const prevCancel = globalThis.cancelAnimationFrame
  let nextId = 1
  globalThis.requestAnimationFrame = (() => nextId++) as typeof requestAnimationFrame
  globalThis.cancelAnimationFrame = (() => {}) as typeof cancelAnimationFrame
  try {
    fn()
  } finally {
    globalThis.requestAnimationFrame = prevRaf
    globalThis.cancelAnimationFrame = prevCancel
  }
}

function setupPracticePlayer(handSelection: HandSelection) {
  setActivePinia(createPinia())
  const settings = useSettingsStore()
  settings.keyboardRangeMode = '88-keys'
  const player = usePlayerStore()
  const inputCalls: Array<{ key: string; noteId: number; velocity: number }> = []
  const synthLog = {
    noteOns: [] as Array<{ key: string; noteId: number; velocity: number }>,
    noteOffs: [] as string[],
  }
  ;(player.inputSynth as unknown as Record<string, unknown>).noteOn = async (key: string, noteId: number, velocity: number) => {
    inputCalls.push({ key, noteId, velocity })
  }
  ;(player.inputSynth as unknown as Record<string, unknown>).noteOff = () => {}
  ;(player.inputSynth as unknown as Record<string, unknown>).allNotesOff = () => {}
  ;(player.autoPlayer as unknown as { synth: unknown }).synth = {
    start: async () => {},
    setMasterVolume: () => {},
    noteOn: async (key: string, noteId: number, velocity: number) => {
      synthLog.noteOns.push({ key, noteId, velocity })
    },
    noteOff: (key: string) => {
      synthLog.noteOffs.push(key)
    },
    allNotesOff: () => {},
  }
  ;(player.autoPlayer as unknown as { usingSynth: boolean }).usingSynth = true

  const tracks = createDefaultTrackProperties([
    { trackId: 0, role: 'left' },
    { trackId: 1, role: 'right' },
  ])
  const notes: SessionNote[] = [
    makeNote({ id: 'L1', trackId: 0, hand: 'left', noteId: 48, start: 1_000_000 }),
    makeNote({ id: 'R1', trackId: 1, hand: 'right', noteId: 64, start: 1_000_000 }),
    makeNote({ id: 'L2', trackId: 0, hand: 'left', noteId: 52, start: 2_000_000 }),
    makeNote({ id: 'R2', trackId: 1, hand: 'right', noteId: 67, start: 2_000_000 }),
  ]

  player.session = createPlaySession(notes, [], tracks, {
    mode: 'listen',
    handSelection: 'both',
    speed: 100,
    leadInDuration: 0,
    zoomPercent: 100,
    octaveShift: 0,
    durationUs: 5_000_000,
  })
  player.clock = new MidiPlayerClock(
    5_000_000,
    () => 100,
    state => {
      if (!player.session) return
      player.session.currentUs = state.currentUs
      player.playbackRunning = state.running && !state.finished
    },
    { leadInUs: 0 },
  )
  player.configureSession({ mode: 'noteMemory', handSelection, speed: 100 })
  return { player, inputCalls, synthLog }
}

test('muting practiced hand tracks keeps melody wait mode working and silences MIDI input', () => {
  withRafStub(() => {
    for (const handSelection of ['right', 'left', 'both'] as const) {
      const { player, inputCalls } = setupPracticePlayer(handSelection)
      try {
        const session = player.session!
        if (handSelection === 'right' || handSelection === 'both') player.setTrackMuted(1, true)
        if (handSelection === 'left' || handSelection === 'both') player.setTrackMuted(0, true)

        const targetNotes = session.notes.filter(note =>
          note.start === 1_000_000 && (handSelection === 'both' || note.hand === handSelection),
        )
        assert.ok(targetNotes.length > 0)
        for (const note of targetNotes) {
          assert.equal(isPlayableNote(note, session.tracks, session.handSelection, session), true)
        }

        const due = findPlayableWaitingNoteDueBy(session.notes, session.tracks, session.handSelection, 1_500_000, session).note
        assert.ok(due, `expected wait note for hand=${handSelection}`)

        player.enterMelodyWait(session, due!, 100)
        assert.equal(session.melodyWaitNoteId, due!.id)
        assert.equal(player.clock!.state.running, false)

        // Pressing a wrong/stray key while practiced hand is muted must stay silent
        player.noteInput(72, true, { source: 'midi' })
        assert.equal(inputCalls.length, 0, `stray input should be silent for hand=${handSelection}`)
        player.noteInput(72, false, { source: 'midi' })

        // Pressing the expected muted hand note(s) matches and resumes playback without input synth sound
        for (const note of targetNotes) {
          player.noteInput(note.noteId, true, { source: 'midi' })
        }
        for (const note of targetNotes) {
          assert.equal(note.state, 'hit', `expected ${note.id} to be hit for hand=${handSelection}`)
        }
        assert.equal(inputCalls.length, 0, `matched input should be silent for hand=${handSelection}`)
        assert.equal(session.melodyWaitNoteId, undefined)
        assert.equal(player.clock!.state.running, true)
      } finally {
        player.clock?.stop()
      }
    }
  })
})

test('AutoNotePlayer skips muted tracks and stopNotesForTrack silences active notes', () => {
  const tracks = createDefaultTrackProperties([
    { trackId: 0, role: 'left' },
    { trackId: 1, role: 'right' },
  ])
  tracks[0].mode = 'playedAutomatically'
  tracks[1].mode = 'playedAutomatically'
  tracks[1].muted = true

  const notes: SessionNote[] = [
    makeNote({ id: 'L1', trackId: 0, hand: 'left', noteId: 48, start: 0 }),
    makeNote({ id: 'R1', trackId: 1, hand: 'right', noteId: 64, start: 0 }),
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
  session.currentUs = 100_000

  const autoPlayer = new AutoNotePlayer()
  const noteOns: string[] = []
  const noteOffs: string[] = []
  ;(autoPlayer as unknown as { synth: unknown }).synth = {
    start: async () => {},
    setMasterVolume: () => {},
    noteOn: async (key: string) => { noteOns.push(key) },
    noteOff: (key: string) => { noteOffs.push(key) },
    allNotesOff: () => {},
  }
  ;(autoPlayer as unknown as { usingSynth: boolean }).usingSynth = true

  autoPlayer.tick(session)
  assert.deepEqual(noteOns, ['L1'])
  assert.equal(session.autoActiveNotes.has(48), true)
  assert.equal(session.autoActiveNotes.has(64), false)

  autoPlayer.stopNotesForTrack(0, session)
  assert.deepEqual(noteOffs, ['L1'])
  assert.equal(session.autoActiveNotes.has(48), false)
})

test('setTrackMuted unmuting a legacy notPlayed track restores playable role mode and track helpers agree', () => {
  withRafStub(() => {
    const { player } = setupPracticePlayer('right')
    const session = player.session!
    const rightTrack = session.tracks.find(t => t.trackId === 1)!
    rightTrack.mode = 'notPlayed'
    rightTrack.muted = undefined
    assert.equal(isTrackMuted(rightTrack), true)
    assert.equal(isTrackSounded(rightTrack), false)

    player.setTrackMuted(1, false)
    assert.equal(rightTrack.muted, false)
    assert.equal(rightTrack.mode, 'youPlay')
    assert.equal(isTrackMuted(rightTrack), false)
    assert.equal(isTrackSounded(rightTrack), true)
    player.clock?.stop()
  })
})

test('profile store saves track muted flag alongside track mode', () => {
  setActivePinia(createPinia())
  const profiles = useProfileStore()
  const tracks = createDefaultTrackProperties([{ trackId: 1, role: 'right' }])
  tracks[0].muted = true
  profiles.saveTrackSettings('song-1', tracks)
  const saved = profiles.trackSettingsFor('song-1')
  assert.equal(saved?.tracks[0]?.muted, true)
  assert.equal(saved?.tracks[0]?.mode, 'playedAutomatically')
})

test('clampTrackVolume and getEffectiveTrackVolume enforce bounds and mute semantics', () => {
  assert.equal(clampTrackVolume(undefined), 100)
  assert.equal(clampTrackVolume(Number.NaN), 100)
  assert.equal(clampTrackVolume(-10), 0)
  assert.equal(clampTrackVolume(150), 100)
  assert.equal(clampTrackVolume(42.6), 43)

  const track = createDefaultTrackProperties([{ trackId: 0, role: 'left' }])[0]
  assert.equal(getEffectiveTrackVolume(track), 100)
  track.volume = 65
  assert.equal(getEffectiveTrackVolume(track), 65)
  track.muted = true
  assert.equal(getEffectiveTrackVolume(track), 0)
  assert.equal(isTrackMuted(track), true)
  assert.equal(isTrackSounded(track), false)
})

test('setTrackVolume syncs mute state, restores previous level on unmute, and scales audio output', () => {
  withRafStub(() => {
    const { player } = setupPracticePlayer('right')
    const inputCalls: Array<{ key: string; noteId: number; velocity: number; instrument?: string; volumeScale?: number }> = []
    ;(player.inputSynth as unknown as Record<string, unknown>).noteOn = async (
      key: string,
      noteId: number,
      velocity: number,
      instrument?: string,
      volumeScale?: number,
    ) => {
      inputCalls.push({ key, noteId, velocity, instrument, volumeScale })
    }

    const session = player.session!
    const rightTrack = session.tracks.find(t => t.trackId === 1)!

    // Set volume to 80% -> sounded at 80%
    player.setTrackVolume(1, 80)
    assert.equal(rightTrack.volume, 80)
    assert.equal(rightTrack.muted, false)
    assert.equal(getEffectiveTrackVolume(rightTrack), 80)

    // Mute -> unmute restores 80%
    player.setTrackMuted(1, true)
    assert.equal(rightTrack.muted, true)
    assert.equal(rightTrack.volume, 80)
    player.setTrackMuted(1, false)
    assert.equal(rightTrack.muted, false)
    assert.equal(rightTrack.volume, 80)

    // Drag slider to 0% -> automatically muted; unmuting restores 100%
    player.setTrackVolume(1, 0)
    assert.equal(rightTrack.volume, 0)
    assert.equal(rightTrack.muted, true)
    player.setTrackMuted(1, false)
    assert.equal(rightTrack.volume, 100)
    assert.equal(rightTrack.muted, false)

    // Playing right-hand note at 40% passes 0.4 volumeScale to inputSynth
    player.setTrackVolume(1, 40)
    const rightNote = session.notes.find(n => n.id === 'R1')!
    player.enterMelodyWait(session, rightNote, 100)
    player.noteInput(rightNote.noteId, true, { source: 'midi' })
    assert.equal(inputCalls.length, 1)
    assert.equal(inputCalls[0].volumeScale, 0.4)
    player.clock?.stop()
  })
})

test('AutoNotePlayer scales synth noteOn volumeScale by track volume', () => {
  const tracks = createDefaultTrackProperties([
    { trackId: 0, role: 'left' },
    { trackId: 1, role: 'right' },
  ])
  tracks[0].mode = 'playedAutomatically'
  tracks[0].volume = 35
  tracks[1].mode = 'playedAutomatically'
  tracks[1].volume = 0

  const notes: SessionNote[] = [
    makeNote({ id: 'L1', trackId: 0, hand: 'left', noteId: 48, start: 0 }),
    makeNote({ id: 'R1', trackId: 1, hand: 'right', noteId: 64, start: 0 }),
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
  session.currentUs = 100_000

  const autoPlayer = new AutoNotePlayer()
  const noteOns: Array<{ key: string; volumeScale?: number }> = []
  ;(autoPlayer as unknown as { synth: unknown }).synth = {
    start: async () => {},
    setMasterVolume: () => {},
    noteOn: async (key: string, _noteId: number, _velocity: number, _instrument?: string, volumeScale?: number) => {
      noteOns.push({ key, volumeScale })
    },
    noteOff: () => {},
    allNotesOff: () => {},
  }
  ;(autoPlayer as unknown as { usingSynth: boolean }).usingSynth = true

  autoPlayer.tick(session)
  assert.deepEqual(noteOns, [{ key: 'L1', volumeScale: 0.35 }])
})

test('muting background track 0 in listen mode keeps unmuted tracks playing and input audible', () => {
  withRafStub(() => {
    setActivePinia(createPinia())
    const settings = useSettingsStore()
    settings.keyboardRangeMode = '88-keys'
    const player = usePlayerStore()
    const inputCalls: Array<{ key: string; noteId: number; volumeScale?: number }> = []
    const autoNoteOns: Array<{ key: string; volumeScale?: number }> = []

    ;(player.inputSynth as unknown as Record<string, unknown>).noteOn = async (
      key: string,
      noteId: number,
      _velocity: number,
      _instrument?: string,
      volumeScale?: number,
    ) => {
      inputCalls.push({ key, noteId, volumeScale })
    }
    ;(player.inputSynth as unknown as Record<string, unknown>).noteOff = () => {}
    ;(player.inputSynth as unknown as Record<string, unknown>).allNotesOff = () => {}
    ;(player.autoPlayer as unknown as { synth: unknown }).synth = {
      start: async () => {},
      setMasterVolume: () => {},
      noteOn: async (key: string, _noteId: number, _velocity: number, _instrument?: string, volumeScale?: number) => {
        autoNoteOns.push({ key, volumeScale })
      },
      noteOff: () => {},
      allNotesOff: () => {},
    }
    ;(player.autoPlayer as unknown as { usingSynth: boolean }).usingSynth = true

    const tracks = createDefaultTrackProperties([
      { trackId: 0, role: 'background' },
      { trackId: 1, role: 'left' },
      { trackId: 2, role: 'right' },
    ])
    const notes: SessionNote[] = [
      makeNote({ id: 'BG1', trackId: 0, channel: 1, hand: 'unknown', noteId: 55, start: 0 }),
      makeNote({ id: 'L1', trackId: 1, channel: 0, hand: 'left', noteId: 48, start: 0 }),
      makeNote({ id: 'R1', trackId: 2, channel: 0, hand: 'right', noteId: 64, start: 0 }),
    ]

    player.session = createPlaySession(notes, [], tracks, {
      mode: 'listen',
      handSelection: 'both',
      speed: 100,
      leadInDuration: 0,
      zoomPercent: 100,
      octaveShift: 0,
      durationUs: 2_000_000,
    })
    player.session.setupComplete = true
    player.session.currentUs = 100_000

    // Mute track 0 (Nền / Kênh 2) while leaving Left and Right at 100%
    player.setTrackMuted(0, true)

    // Auto-playback skips muted track 0 and still plays tracks 1 & 2 at full volume
    player.autoPlayer.tick(player.session)
    assert.deepEqual(autoNoteOns, [
      { key: 'L1', volumeScale: 1 },
      { key: 'R1', volumeScale: 1 },
    ])

    // Manual input in listen mode falls back to an unmuted track instead of muted track 0
    player.noteInput(60, true, { source: 'pointer' })
    player.noteInput(60, false, { source: 'pointer' })
    player.noteInput(62, true, { source: 'midi' })
    player.noteInput(62, false, { source: 'midi' })
    assert.deepEqual(inputCalls, [
      { key: '60', noteId: 60, volumeScale: 1 },
      { key: '62', noteId: 62, volumeScale: 1 },
    ])
    assert.equal(player.session.activeNoteTrackIds.size, 0)

    // When ALL tracks are muted in listen mode, input is silent
    player.setTrackMuted(1, true)
    player.setTrackMuted(2, true)
    player.noteInput(64, true, { source: 'pointer' })
    assert.equal(inputCalls.length, 2)
  })
})
