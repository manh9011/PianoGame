import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { createPinia, setActivePinia } from 'pinia'
import {
  BUILTIN_SYNTH_DEVICE_ID,
  clampDeviceVolumeScale,
  countKeysInRange,
  createDefaultBuiltInSynthOutputConfig,
  createDefaultMidiOutputDeviceConfig,
  formatMidiNoteLabel,
  isHiddenMidiOutputDevice,
  MICROPHONE_DEFAULT_RANGE,
  MICROPHONE_DEVICE_ID,
  migrateMusicDeviceSettings,
  scaleVelocity,
  summarizeOutputConfig,
  VIRTUAL_PIANO_DEFAULT_RANGE,
} from '../src/modules/settings/musicDevices'
import { listOutputs } from '../src/modules/midi/webMidi'
import { AutoNotePlayer } from '../src/modules/audio/autoNotePlayer'
import { MidiAssetPlayer } from '../src/modules/audio/midiAssetPlayer'
import type { SimpleSynth } from '../src/modules/audio/simpleSynth'
import { createPlaySession, type SessionNote } from '../src/modules/game/playSession'
import { createDefaultTrackProperties } from '../src/modules/game/trackProperties'
import { usePlayerStore } from '../src/stores/playerStore'
import { useSettingsStore } from '../src/stores/settingsStore'

function makeNote(partial: Partial<SessionNote> & Pick<SessionNote, 'id' | 'noteId' | 'start' | 'end'>): SessionNote {
  return {
    trackId: 0,
    velocity: 100,
    channel: 0,
    hand: 'left',
    state: 'waiting',
    ...partial,
  }
}

test('isHiddenMidiOutputDevice filters Microsoft GS Wavetable Synth variations', () => {
  assert.equal(isHiddenMidiOutputDevice('Microsoft GS Wavetable Synth'), true)
  assert.equal(isHiddenMidiOutputDevice('  microsoft   gs wavetable synth '), true)
  assert.equal(isHiddenMidiOutputDevice('Digital Piano'), false)
  assert.equal(isHiddenMidiOutputDevice('loopMIDI Port'), false)

  const mockAccess = {
    outputs: new Map([
      ['ms-gs', { id: 'ms-gs', name: 'Microsoft GS Wavetable Synth' }],
      ['piano', { id: 'piano', name: 'Digital Piano' }],
    ]),
  } as unknown as MIDIAccess
  const listed = listOutputs(mockAccess)
  assert.deepEqual(listed, [{ id: 'piano', name: 'Digital Piano' }])
})

test('migrateMusicDeviceSettings handles fresh defaults and legacy settings accurately', () => {
  const fresh = migrateMusicDeviceSettings(undefined)
  assert.equal(fresh.virtualPianoInput.enabled, true)
  assert.deepEqual(fresh.virtualPianoInput.noteRange, VIRTUAL_PIANO_DEFAULT_RANGE)
  assert.equal(fresh.microphoneInput.enabled, false)
  assert.deepEqual(fresh.microphoneInput.noteRange, MICROPHONE_DEFAULT_RANGE)
  assert.equal(fresh.microphoneInput.sensitivity, 55)
  assert.equal(fresh.microphoneInput.a4TuningCents, 0)
  assert.equal(fresh.microphoneInput.monitorAudio, false)
  assert.equal(MICROPHONE_DEVICE_ID, '__microphone__')
  assert.equal(fresh.builtInSynthOutput.enabled, true)
  assert.equal(fresh.builtInSynthOutput.myNotes, true)
  assert.equal(fresh.builtInSynthOutput.backgroundInstruments, true)
  assert.equal(fresh.builtInSynthOutput.percussion, true)
  assert.equal(fresh.builtInSynthOutput.metronome, true)
  assert.deepEqual(fresh.musicInputDevices, {})
  assert.deepEqual(fresh.musicOutputDevices, {})

  const legacy = migrateMusicDeviceSettings({
    midiInputId: 'in-1',
    midiOutputId: 'out-1',
    musicDevicesPreferBuiltInSynth: false,
    advancedMidiZeroVolumeKeyLights: true,
  })
  assert.equal(legacy.musicInputDevices['in-1']?.enabled, true)
  assert.equal(legacy.musicInputDevices['in-1']?.noteRange, null)
  assert.equal(legacy.musicOutputDevices['out-1']?.enabled, true)
  assert.equal(legacy.musicOutputDevices['out-1']?.keyLights, 'zeroVolume')
  assert.equal(legacy.builtInSynthOutput.enabled, false)

  const legacyKeyLightsOff = migrateMusicDeviceSettings({
    midiOutputId: 'out-2',
    musicDevicesPreferBuiltInSynth: true,
    advancedMidiZeroVolumeKeyLights: false,
  })
  assert.equal(legacyKeyLightsOff.musicOutputDevices['out-2']?.keyLights, 'off')
  assert.equal(legacyKeyLightsOff.builtInSynthOutput.enabled, true)

  const channelSettings = migrateMusicDeviceSettings({
    musicOutputDevices: {
      first: { keyLights: 0 } as never,
      last: { keyLights: 15 } as never,
      invalid: { keyLights: 16 } as never,
      legacy: { keyLights: 'zeroVolume' } as never,
    },
  })
  assert.equal(channelSettings.musicOutputDevices.first?.keyLights, 0)
  assert.equal(channelSettings.musicOutputDevices.last?.keyLights, 15)
  assert.equal(channelSettings.musicOutputDevices.invalid?.keyLights, 'off')
  assert.equal(channelSettings.musicOutputDevices.legacy?.keyLights, 'zeroVolume')
})

test('scaleVelocity, formatMidiNoteLabel, countKeysInRange, summarizeOutputConfig', () => {
  assert.equal(clampDeviceVolumeScale(-5), 0)
  assert.equal(clampDeviceVolumeScale(350), 200)
  assert.equal(scaleVelocity(100, 100), 100)
  assert.equal(scaleVelocity(100, 50), 50)
  assert.equal(scaleVelocity(100, 0), 0)
  assert.equal(scaleVelocity(100, 200), 127)
  assert.equal(formatMidiNoteLabel(21), 'A0')
  assert.equal(formatMidiNoteLabel(60), 'C4')
  assert.equal(formatMidiNoteLabel(108), 'C8')
  assert.equal(countKeysInRange(VIRTUAL_PIANO_DEFAULT_RANGE), 18)
  assert.equal(BUILTIN_SYNTH_DEVICE_ID, '__builtin_synth__')

  const synthCfg = createDefaultBuiltInSynthOutputConfig()
  assert.equal(summarizeOutputConfig(synthCfg, false).kind, 'everything')
  assert.equal(summarizeOutputConfig({ ...synthCfg, enabled: false }, false).kind, 'off')
  assert.equal(summarizeOutputConfig({ ...synthCfg, metronome: false }, false).kind, 'custom')
  assert.equal(summarizeOutputConfig(createDefaultMidiOutputDeviceConfig(true, 'zeroVolume'), true).kind, 'custom')
})

test('AutoNotePlayer routes Built-in Synth and multiple external MIDI outputs independently', async () => {
  const sentA: number[][] = []
  const sentB: number[][] = []
  const synthOns: Array<{ key: string; noteId: number; velocity: number; program: number; volumeScale: number; bank: number }> = []
  const synthOffs: string[] = []

  const mockAccess = {
    outputs: new Map([
      ['out-a', { id: 'out-a', name: 'Digital Piano', send: (d: number[]) => sentA.push([...d]) }],
      ['out-b', { id: 'out-b', name: 'USB Synth', send: (d: number[]) => sentB.push([...d]) }],
      ['ms-gs', { id: 'ms-gs', name: 'Microsoft GS Wavetable Synth', send: () => assert.fail('hidden device must never receive MIDI') }],
    ]),
  } as unknown as MIDIAccess

  const player = new AutoNotePlayer()
  ;(player as unknown as { synth: unknown }).synth = {
    start: async () => {},
    setMasterVolume: () => {},
    noteOn: async (key: string, noteId: number, velocity: number, program: number, volumeScale: number, bank: number) => {
      synthOns.push({ key, noteId, velocity, program, volumeScale, bank })
    },
    noteOff: (key: string) => synthOffs.push(key),
    allNotesOff: () => {},
    preloadPrograms: async () => {},
  }

  await player.configure('', {
    midiAccess: mockAccess,
    routing: {
      builtInSynth: {
        ...createDefaultBuiltInSynthOutputConfig(),
        enabled: true,
        backgroundInstruments: true,
        percussion: false,
        volumeScale: 80,
      },
      midiOutputs: [
        {
          id: 'out-a',
          config: {
            ...createDefaultMidiOutputDeviceConfig(true, 0),
            myNotes: true,
            backgroundInstruments: false,
            percussion: false,
            metronome: false,
            preventLocalNotes: true,
            volumeScale: 50,
            midiChannel: 2, // Channel 3 (0-indexed 2)
          },
        },
        {
          id: 'out-b',
          config: {
            ...createDefaultMidiOutputDeviceConfig(true, 'off'),
            myNotes: false,
            backgroundInstruments: true,
            percussion: true,
            metronome: true,
            volumeScale: 100,
            midiChannel: 'all',
          },
        },
        {
          id: 'ms-gs',
          config: createDefaultMidiOutputDeviceConfig(true, 'off'),
        },
      ],
    },
  })

  // Local control off CC 122 = 0 sent to out-a only
  assert.deepEqual(sentA[0], [0xb0, 122, 0])
  assert.equal(sentB.length, 0)

  const tracks = createDefaultTrackProperties([
    { trackId: 0, role: 'background', instrumentProgram: 4 },
    { trackId: 1, role: 'background', percussion: true },
  ])
  tracks[0].mode = 'playedAutomatically'
  tracks[1].mode = 'playedAutomatically'

  const session = createPlaySession([
    makeNote({ id: 'bg1', trackId: 0, channel: 0, noteId: 60, velocity: 100, start: 0, end: 1_000_000 }),
    makeNote({ id: 'drum1', trackId: 1, channel: 9, noteId: 36, velocity: 100, start: 0, end: 1_000_000 }),
  ], [], tracks, {
    mode: 'listen',
    handSelection: 'both',
    speed: 100,
    leadInDuration: 0,
    zoomPercent: 100,
    octaveShift: 0,
    durationUs: 2_000_000,
  })
  session.setupComplete = true
  session.currentUs = 200_000

  player.tick(session)

  // Built-in synth plays backgroundInstruments (80%) and skips percussion
  assert.equal(synthOns.length, 1)
  assert.equal(synthOns[0].key, 'bg1')
  assert.equal(synthOns[0].volumeScale, 0.8)

  // out-a skips backgroundInstruments & percussion
  assert.equal(sentA.filter(m => (m[0] & 0xf0) === 0x90).length, 0)

  // out-b plays both backgroundInstruments (ch 0) and percussion (ch 9)
  const noteOnsB = sentB.filter(m => (m[0] & 0xf0) === 0x90)
  assert.equal(noteOnsB.length, 2)
  assert.deepEqual(noteOnsB[0], [0x90, 60, 100])
  assert.deepEqual(noteOnsB[1], [0x99, 36, 100])

  // Manual voice (My Notes) goes to out-a (forced ch 2, 50% vel) and skips out-b
  const beforeManualB = sentB.length
  player.noteOnVoiceExternal('v1', 64, 100, 0, 0, 1)
  const manualOnsA = sentA.filter(m => (m[0] & 0xf0) === 0x90)
  assert.deepEqual(manualOnsA, [[0x92, 64, 50]])
  assert.equal(sentB.length, beforeManualB)

  // Key lights use selected channel 1; sound channel 3 remains unchanged.
  player.sendKeyLightsForNotes([makeNote({ id: 'kl1', trackId: 0, channel: 0, noteId: 67, start: 0, end: 500_000 })])
  assert.equal(sentA.some(m => m[0] === 0x90 && m[1] === 67 && m[2] === 1), true)
  assert.equal(sentA.some(m => m[0] === 0x92 && m[1] === 67 && m[2] === 1), false)
  assert.equal(sentB.some(m => m[2] === 1 && m[1] === 67), false)
  player.clearKeyLightsForNotes([makeNote({ id: 'kl1', trackId: 0, channel: 0, noteId: 67, start: 0, end: 500_000 })])
  assert.equal(sentA.some(m => m[0] === 0x80 && m[1] === 67), true)

  // Restore local control sends CC 122 = 127 to out-a
  player.restoreLocalControl()
  assert.deepEqual(sentA[sentA.length - 1], [0xb0, 122, 127])
  player.allNotesOff(session)
  assert.equal(synthOffs.includes('bg1'), true)
})

test('playerStore routes noteInput concurrently and skips loopback on same-named output without preventLocalNotes', async () => {
  setActivePinia(createPinia())
  const settings = useSettingsStore()
  const player = usePlayerStore()

  const sentMidi: number[][] = []
  const inputSynthOns: Array<{ noteId: number; velocity: number; volumeScale: number }> = []
  ;(player.inputSynth as unknown as Record<string, unknown>).start = async () => {}
  ;(player.inputSynth as unknown as Record<string, unknown>).noteOn = async (
    _key: string,
    noteId: number,
    velocity: number,
    _program: number,
    volumeScale: number,
  ) => {
    inputSynthOns.push({ noteId, velocity, volumeScale })
  }
  ;(player.inputSynth as unknown as Record<string, unknown>).noteOff = () => {}

  const mockAccess = {
    outputs: new Map([
      ['loop-out', { id: 'loop-out', name: 'Digital Piano', send: (d: number[]) => sentMidi.push([...d]) }],
    ]),
  } as unknown as MIDIAccess

  settings.updateBuiltInSynthOutput({ enabled: true, myNotes: true, volumeScale: 75 })
  settings.updateMidiOutputDevice('loop-out', { enabled: true, myNotes: true, preventLocalNotes: false, volumeScale: 100 })

  await player.autoPlayer.configure('', {
    midiAccess: mockAccess,
    routing: settings.musicOutputRuntimeConfig,
  })

  const tracks = createDefaultTrackProperties([{ trackId: 0, role: 'right' }])
  player.session = createPlaySession([
    makeNote({ id: 'r1', trackId: 0, hand: 'right', noteId: 60, start: 1_000_000, end: 1_500_000 }),
  ], [], tracks, {
    mode: 'practice',
    handSelection: 'right',
    speed: 100,
    leadInDuration: 0,
    zoomPercent: 100,
    octaveShift: 0,
    durationUs: 3_000_000,
  })
  player.session.setupComplete = true
  player.session.currentUs = 1_000_000

  // Computer input plays BOTH built-in synth (75%) and external MIDI output
  player.noteInput(60, true, { source: 'computer', velocity: 80 })
  assert.equal(inputSynthOns.length, 1)
  assert.equal(inputSynthOns[0].volumeScale, 0.75)
  assert.equal(sentMidi.some(m => m[0] === 0x90 && m[1] === 60 && m[2] === 80), true)

  player.noteInput(60, false, { source: 'computer' })
  const afterComputerCount = sentMidi.length

  // MIDI input from same-named port without preventLocalNotes plays built-in synth and avoids echoing back
  player.noteInput(62, true, { source: 'midi', velocity: 90, inputDeviceName: 'Digital Piano' })
  assert.equal(inputSynthOns.length, 2)
  assert.equal(sentMidi.length, afterComputerCount)

  // Microphone input skips built-in synth & MIDI output when monitorAudio is false (acoustic piano)
  settings.updateMicrophoneInput({ enabled: true, monitorAudio: false })
  player.noteInput(64, true, { source: 'microphone', velocity: 85 })
  assert.equal(inputSynthOns.length, 2)
  assert.equal(sentMidi.length, afterComputerCount)

  // When monitorAudio is explicitly enabled, microphone input routes through synth & outputs
  settings.updateMicrophoneInput({ monitorAudio: true })
  player.noteInput(65, true, { source: 'microphone', velocity: 85 })
  assert.equal(inputSynthOns.length, 3)
  assert.equal(sentMidi.some(m => m[0] === 0x90 && m[1] === 65 && m[2] === 85), true)
})

function stubAchievementFetch() {
  const originalFetch = globalThis.fetch
  const raw = readFileSync(resolve('public/sounds/achievement.mid'))
  globalThis.fetch = (async () => ({
    ok: true,
    status: 200,
    arrayBuffer: async () => raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength),
  })) as unknown as typeof fetch
  return () => {
    globalThis.fetch = originalFetch
  }
}

test('MidiAssetPlayer plays achievement.mid concurrently on built-in synth and all enabled non-hidden MIDI outputs', async () => {
  const restoreFetch = stubAchievementFetch()
  const sentA: number[][] = []
  const sentB: number[][] = []
  const synthStarts: number[] = []
  const synthOns: Array<{ key: string; noteId: number; velocity: number; program: number; volumeScale: number; bank: number }> = []
  const synthOffs: string[] = []

  const mockSynth = {
    start: async () => { synthStarts.push(1) },
    noteOn: async (key: string, noteId: number, velocity: number, program: number, volumeScale: number, bank: number) => {
      synthOns.push({ key, noteId, velocity, program, volumeScale, bank })
    },
    noteOff: (key: string) => { synthOffs.push(key) },
    allNotesOff: () => {},
  } as unknown as SimpleSynth

  const mockAccess = {
    outputs: new Map([
      ['out-a', { id: 'out-a', name: 'Digital Piano', send: (d: number[]) => sentA.push([...d]) }],
      ['out-b', { id: 'out-b', name: 'USB Synth', send: (d: number[]) => sentB.push([...d]) }],
      ['ms-gs', { id: 'ms-gs', name: 'Microsoft GS Wavetable Synth', send: () => assert.fail('hidden device must never receive MIDI') }],
    ]),
  } as unknown as MIDIAccess

  const player = new MidiAssetPlayer()
  try {
    const playback = await player.play({
      url: '/sounds/achievement.mid',
      synth: mockSynth,
      midiAccess: mockAccess,
      routing: {
        builtInSynth: {
          ...createDefaultBuiltInSynthOutputConfig(),
          enabled: true,
          volumeScale: 75,
        },
        midiOutputs: [
          {
            id: 'out-a',
            config: { ...createDefaultMidiOutputDeviceConfig(true), volumeScale: 50, midiChannel: 'all' },
          },
          {
            id: 'out-b',
            config: { ...createDefaultMidiOutputDeviceConfig(true), volumeScale: 100, midiChannel: 2 },
          },
          {
            id: 'ms-gs',
            config: { ...createDefaultMidiOutputDeviceConfig(true), volumeScale: 100, midiChannel: 'all' },
          },
        ],
      },
    })

    assert.ok(playback.durationMs > 0)
    assert.equal(synthStarts.length, 1)
    assert.deepEqual(sentA.slice(0, 1), [[0xc0, 0]])
    assert.deepEqual(sentB.slice(0, 1), [[0xc2, 0]])

    await new Promise(resolveWait => setTimeout(resolveWait, 120))

    assert.ok(synthOns.some(n => n.noteId === 48 && n.volumeScale === 0.75))
    assert.ok(sentA.some(m => m[0] === 0x90 && m[1] === 48 && m[2] === 20))
    assert.ok(sentB.some(m => m[0] === 0x92 && m[1] === 48 && m[2] === 40))

    const noteOnsA = sentA.filter(m => m[0] === 0x90)
    const noteOnsB = sentB.filter(m => m[0] === 0x92)
    player.stop()

    assert.equal(synthOffs.length, synthOns.length)
    for (const on of noteOnsA) {
      assert.ok(sentA.some(m => m[0] === 0x80 && m[1] === on[1] && m[2] === 0))
    }
    for (const on of noteOnsB) {
      assert.ok(sentB.some(m => m[0] === 0x82 && m[1] === on[1] && m[2] === 0))
    }
  } finally {
    player.stop()
    restoreFetch()
  }
})

test('MidiAssetPlayer skips built-in synth when disabled while still playing achievement.mid on external MIDI', async () => {
  const restoreFetch = stubAchievementFetch()
  const sentMidi: number[][] = []
  let synthStartCalled = false
  let synthNoteOnCalled = false

  const mockSynth = {
    start: async () => { synthStartCalled = true },
    noteOn: async () => { synthNoteOnCalled = true },
    noteOff: () => {},
    allNotesOff: () => { assert.fail('allNotesOff should not be called when synth was not started') },
  } as unknown as SimpleSynth

  const mockAccess = {
    outputs: new Map([
      ['piano', { id: 'piano', name: 'Digital Piano', send: (d: number[]) => sentMidi.push([...d]) }],
    ]),
  } as unknown as MIDIAccess

  const player = new MidiAssetPlayer()
  try {
    await player.play({
      url: '/sounds/achievement.mid',
      synth: mockSynth,
      midiAccess: mockAccess,
      routing: {
        builtInSynth: { ...createDefaultBuiltInSynthOutputConfig(), enabled: false },
        midiOutputs: [
          {
            id: 'piano',
            config: { ...createDefaultMidiOutputDeviceConfig(true), volumeScale: 100, midiChannel: 'all' },
          },
        ],
      },
    })

    await new Promise(resolveWait => setTimeout(resolveWait, 120))

    assert.equal(synthStartCalled, false)
    assert.equal(synthNoteOnCalled, false)
    assert.deepEqual(sentMidi[0], [0xc0, 0])
    assert.ok(sentMidi.some(m => m[0] === 0x90 && m[1] === 48 && m[2] === 40))

    player.stop()
    assert.ok(sentMidi.some(m => m[0] === 0x80 && m[1] === 48 && m[2] === 0))
  } finally {
    player.stop()
    restoreFetch()
  }
})

test('AchievementCelebration routes achievement.mid through settings.musicOutputRuntimeConfig', () => {
  const source = readFileSync(resolve('src/components/player/AchievementCelebration.vue'), 'utf8')
  assert.match(source, /routing:\s*settings\.musicOutputRuntimeConfig/)
  assert.doesNotMatch(source, /settings\.builtInSynthOutput\.enabled\s*\?\s*''/)
})
