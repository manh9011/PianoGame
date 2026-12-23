import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import {
  evaluateZoneModulators,
  parseSF2FromBytes,
  resolveGmPreset,
  SF2_GEN,
} from '../src/modules/audio/sf2Parser.ts'
import {
  computePresetAttenMakeupDb,
  computeZoneEnvelope,
  computeZoneFilter,
  computeZoneLfo,
  computeZoneModEnv,
  computeZonePlaybackRate,
  MAX_ACTIVE_VOICES,
  selectMatchingZones,
  selectVoicesToSteal,
  type VoiceStealCandidate,
} from '../src/modules/audio/sf2Synth.ts'
import {
  cloneEqPreset,
  computeReverbBusGains,
  createDefaultSampleAudioConfig,
  evaluateEqResponseDb,
  evaluateVelocityCurve,
  fillRoomImpulseResponse,
  shapeSampleVelocity,
  validateSampleAudioConfig,
} from '../src/modules/audio/sampleAudioSettings.ts'
import { GM_INSTRUMENTS, getInstrumentByProgram } from '../src/modules/audio/gmInstrumentCatalog.ts'
import {
  BUILTIN_SOUNDFONT_FILE,
  BUILTIN_SOUNDFONT_ID,
  getBuiltInSoundFontUrl,
} from '../src/modules/audio/soundfontSource.ts'

test('parses bundled MS_Basic.sf3 with full GM Bank 0 and percussion Bank 128 coverage', async () => {
  const bytes = new Uint8Array(readFileSync(resolve('public/soundfonts', BUILTIN_SOUNDFONT_FILE)))
  const compiled = await parseSF2FromBytes(bytes, 'MS Basic')

  assert.equal(compiled.hasCompressedSamples, true)
  assert.equal(compiled.presets.length, 309)

  for (let program = 0; program < 128; program += 1) {
    const preset = resolveGmPreset(compiled.presets, program, 0)
    assert.ok(preset, `Missing GM bank 0 program ${program}`)
    assert.equal(preset.bank, 0)
    assert.equal(preset.preset, program)
    assert.ok(preset.zones.length > 0, `GM program ${program} has no zones`)
  }

  const drums = resolveGmPreset(compiled.presets, 0, 128)
  assert.ok(drums, 'Missing percussion kit in bank 128')
  assert.equal(drums.bank, 128)
  assert.ok(drums.zones.length > 0)

  const piano = resolveGmPreset(compiled.presets, 0, 0)!
  const makeupDb = computePresetAttenMakeupDb(piano)
  assert.ok(makeupDb >= 0 && makeupDb <= 8.5)

  const zones = selectMatchingZones(piano.zones, 60, 96)
  assert.ok(zones.length > 0)

  const z = zones[0]
  const rate = computeZonePlaybackRate(z, z.rootKey)
  assert.ok(Math.abs(rate - Math.pow(2, z.tuneCents / 1200)) < 1e-6)

  const mods = z.modulators ? evaluateZoneModulators(z.modulators, { midiVel: 96, midiKey: 60 }) : undefined
  const env = computeZoneEnvelope(z, 60, mods)
  assert.ok(env.attackSec >= 0.002 && env.releaseSec >= 0.02)

  const filter = computeZoneFilter(z, 96 / 127, 0, 60, mods)
  assert.ok(filter.cutoffHz >= 120 && filter.cutoffHz <= 20000)

  const modEnv = computeZoneModEnv(z, 60, mods)
  if (modEnv) {
    assert.ok(modEnv.attackSec >= 0.002)
  }

  const lfo = computeZoneLfo(z, mods)
  if (lfo) {
    assert.ok(lfo.freqModLfoHz > 0 && lfo.freqVibLfoHz > 0)
  }

  // Verify default modulator helper scales velocity properly
  const softMod = evaluateZoneModulators([], { midiVel: 32, midiKey: 60 })
  const loudMod = evaluateZoneModulators([], { midiVel: 127, midiKey: 60 })
  assert.ok((softMod.byDest.get(SF2_GEN.INITIAL_ATTENUATION) ?? 0) > (loudMod.byDest.get(SF2_GEN.INITIAL_ATTENUATION) ?? 0))
})

test('gmInstrumentCatalog covers all 128 GM programs and built-in SoundFont constants', () => {
  assert.equal(GM_INSTRUMENTS.length, 128)
  for (let program = 0; program < 128; program += 1) {
    assert.equal(getInstrumentByProgram(program).program, program)
  }
  assert.equal(getInstrumentByProgram(undefined).program, 0)
  assert.equal(getInstrumentByProgram(999).program, 0)
  assert.equal(BUILTIN_SOUNDFONT_ID, 'builtin:ms-basic')
  assert.ok(getBuiltInSoundFontUrl().endsWith('soundfonts/MS_Basic.sf3'))
})

test('sampleAudioSettings validates config, curves, EQ, and reverb IR deterministically', () => {
  const def = createDefaultSampleAudioConfig()
  const validated = validateSampleAudioConfig({
    gainDb: 99,
    transpose: -99,
    reverbRoomType: 'invalid',
    eqPreset: 'bright',
    eqBands: cloneEqPreset('bright'),
    velocityCurve: [{ x: 0, y: 0 }, { x: 0.5, y: 0.7 }, { x: 1, y: 1 }],
  })

  assert.equal(validated.gainDb, 12)
  assert.equal(validated.transpose, -12)
  assert.equal(validated.reverbRoomType, def.reverbRoomType)
  assert.ok(evaluateVelocityCurve(validated.velocityCurve, 0.5) > 0.65)
  assert.ok(shapeSampleVelocity(0.5, validated) > 0.6)

  const brightDbHigh = evaluateEqResponseDb(validated.eqBands, 10000)
  assert.ok(brightDbHigh > 1.0)

  const disabledRev = computeReverbBusGains({ ...def, reverbEnabled: false })
  assert.equal(disabledRev.wetGain, 0)

  const activeRev = computeReverbBusGains({ ...def, reverbEnabled: true, reverbAmount: 0.6 })
  assert.ok(activeRev.wetGain > 0)

  const l = new Float32Array(4096)
  const r = new Float32Array(4096)
  fillRoomImpulseResponse(l, r, 48000, def)
  let energy = 0
  for (let i = 0; i < l.length; i += 1) energy += Math.abs(l[i]) + Math.abs(r[i])
  assert.ok(energy > 1)
})

test('MAX_ACTIVE_VOICES provides headroom for multi-zone SF3 presets', () => {
  assert.ok(MAX_ACTIVE_VOICES >= 256)
})

test('selectVoicesToSteal trims stopping tails first and protects held long notes', () => {
  const make = (id: string, partial: Partial<VoiceStealCandidate>): VoiceStealCandidate & { id: string } => ({
    id,
    held: false,
    sustained: false,
    stopping: false,
    fastStopping: false,
    startedAt: 0,
    ...partial,
  })

  // Stopping tails must be stolen before sustained or held notes
  const voices1 = [
    make('held-old', { held: true, startedAt: 1 }),
    make('sus-mid', { sustained: true, startedAt: 2 }),
    make('stop-new', { stopping: true, startedAt: 3, stoppingAt: 10 }),
    make('stop-old', { stopping: true, startedAt: 4, stoppingAt: 5 }),
  ]
  const stolen1 = selectVoicesToSteal(voices1, 2, 4)
  assert.deepEqual(stolen1.map(v => v.id), ['stop-old', 'stop-new'])

  // fastStopping voices must not count toward budget (prevents cascading steals)
  const voices2 = [
    make('held-1', { held: true, startedAt: 1 }),
    make('held-2', { held: true, startedAt: 2 }),
    make('draining-1', { stopping: true, fastStopping: true, startedAt: 0, stoppingAt: 0 }),
    make('draining-2', { stopping: true, fastStopping: true, startedAt: 0, stoppingAt: 0 }),
  ]
  assert.deepEqual(selectVoicesToSteal(voices2, 2, 4), [])

  // When no stopping voices remain, steal sustained voices before held notes
  const voices3 = [
    make('held-oldest', { held: true, startedAt: 1 }),
    make('sus-newer', { sustained: true, startedAt: 5 }),
    make('sus-older', { sustained: true, startedAt: 3 }),
    make('held-newest', { held: true, startedAt: 6 }),
  ]
  const stolen3 = selectVoicesToSteal(voices3, 2, 4)
  assert.deepEqual(stolen3.map(v => v.id), ['sus-older', 'sus-newer'])

  // Only steal held notes as a last resort, oldest first
  const voices4 = [
    make('held-b', { held: true, startedAt: 2 }),
    make('held-a', { held: true, startedAt: 1 }),
    make('held-c', { held: true, startedAt: 3 }),
  ]
  const stolen4 = selectVoicesToSteal(voices4, 1, 3)
  assert.deepEqual(stolen4.map(v => v.id), ['held-a'])
})
