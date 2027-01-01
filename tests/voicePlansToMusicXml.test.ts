import test from 'node:test'
import assert from 'node:assert/strict'
import { Midi } from '@tonejs/midi'
import { writeMidi } from 'midi-file'
import { createSheetSource, filterSheetSourceTracks } from '../src/modules/sheet/sheetSource'
import { createVoicePlans } from '../src/modules/sheet/voiceStaffPartition'
import { buildMusicXmlFromVoicePlans, spellPitch, spelledPitchToMidi } from '../src/modules/sheet/voicePlansToMusicXml'
import { rewriteMusicXmlWithNoteLabels } from '../src/modules/sheet/sheetNoteLabels'
import { applyMusicXmlExportMetadata } from '../src/modules/musicxml/musicXmlExportMetadata'
import type { SheetSourceModel, SheetVoicePlan } from '../src/modules/sheet/sheetTypes'

function assertMeasureDurationInvariant(xml: string, expectedByMeasure: number[]): void {
  const parts = [...xml.matchAll(/<part\b[^>]*>([\s\S]*?)<\/part>/gi)]
  assert.ok(parts.length > 0, 'expected at least one <part>')

  for (const part of parts) {
    const measures = [...part[1].matchAll(/<measure\b[^>]*number="(\d+)"[^>]*>([\s\S]*?)<\/measure>/gi)]
    assert.equal(measures.length, expectedByMeasure.length, 'measure count mismatch')

    for (let i = 0; i < measures.length; i += 1) {
      const body = measures[i][2]
      const expected = expectedByMeasure[i]
      // Split by <backup>...</backup> to check each rendered voice independently
      const voiceChunks = body.split(/<backup>\s*<duration>\d+<\/duration>\s*<\/backup>/gi)
      for (const chunk of voiceChunks) {
        const noteTags = [...chunk.matchAll(/<note\b[^>]*>([\s\S]*?)<\/note>/gi)]
        let sum = 0
        for (const n of noteTags) {
          if (/<chord\s*\/>/i.test(n[1]) || /<grace\b/i.test(n[1])) continue
          const durMatch = n[1].match(/<duration>(\d+)<\/duration>/i)
          assert.ok(durMatch, `note missing duration in measure ${i + 1}`)
          sum += Number(durMatch[1])
        }
        assert.equal(sum, expected, `measure ${i + 1} voice duration sum ${sum} != expected ${expected}`)
      }
    }
  }
}

function makeModel(overrides: Partial<SheetSourceModel> = {}): SheetSourceModel {
  return {
    ppq: 480,
    name: 'Test Piece',
    durationTick: 0,
    tempos: [{ tick: 0, bpm: 120, microsecondsPerQuarter: 500000 }],
    timeSignatures: [{ tick: 0, numerator: 4, denominator: 4 }],
    keySignatures: [],
    tracks: [],
    ...overrides,
  }
}

test('generates valid grand-staff MusicXML with brace, fixed clefs, chords, rests, and final barline', () => {
  const model = makeModel()
  const plans: SheetVoicePlan[] = [
    {
      id: 1,
      staff: 1,
      clef: 'treble',
      name: 'RH Voice 1',
      channel: 0,
      program: 0,
      events: [
        { startTick: 0, endTick: 480, channel: 0, velocity: 90, pitches: [60, 64, 67], sourceTrackIndexes: [0] },
        { startTick: 960, endTick: 1920, channel: 0, velocity: 85, pitches: [72], sourceTrackIndexes: [0] },
      ],
      controls: [],
      programs: [],
      pitchBends: [],
    },
    {
      id: 1,
      staff: 2,
      clef: 'bass',
      name: 'LH Voice 1',
      channel: 0,
      program: 0,
      events: [
        { startTick: 0, endTick: 1920, channel: 0, velocity: 80, pitches: [48], sourceTrackIndexes: [0] },
      ],
      controls: [],
      programs: [],
      pitchBends: [],
    },
  ]

  const xml = buildMusicXmlFromVoicePlans(model, plans)
  assert.match(xml, /<group-symbol>brace<\/group-symbol>/)
  assert.match(xml, /<clef><sign>G<\/sign><line>2<\/line><\/clef>/)
  assert.match(xml, /<clef><sign>F<\/sign><line>4<\/line><\/clef>/)
  // Should never emit extra clef changes inside later measures
  assert.equal((xml.match(/<clef>/g) ?? []).length, 2)
  assert.match(xml, /<chord\/>/)
  assert.match(xml, /<bar-style>light-heavy<\/bar-style>/)
  assert.match(xml, /<sound tempo="120"\/>/)
  assertMeasureDurationInvariant(xml, [96])
})

test('splits notes crossing barlines and middle of 4/4 with proper ties', () => {
  const model = makeModel()
  const plans: SheetVoicePlan[] = [
    {
      id: 1,
      staff: 1,
      clef: 'treble',
      name: 'RH Voice 1',
      channel: 0,
      program: 0,
      events: [
        // 5/16 note starting at beat 1 (0..600 ticks -> 0..30 units)
        { startTick: 0, endTick: 600, channel: 0, velocity: 90, pitches: [64], sourceTrackIndexes: [0] },
        // Half note starting on beat 4 and crossing barline into measure 2 beat 1 (1440..2400 ticks -> 72..120 units)
        { startTick: 1440, endTick: 2400, channel: 0, velocity: 90, pitches: [67], sourceTrackIndexes: [0] },
      ],
      controls: [],
      programs: [],
      pitchBends: [],
    },
  ]

  const xml = buildMusicXmlFromVoicePlans(model, plans)
  assert.match(xml, /<tie type="start"\/>/)
  assert.match(xml, /<tie type="stop"\/>/)
  assert.match(xml, /<tied type="start"\/>/)
  assert.match(xml, /<tied type="stop"\/>/)
  assertMeasureDurationInvariant(xml, [96, 96])
})

test('handles multi-voice measures with backup, stem directions, hidden voice-2 rests, and skips empty voice 2', () => {
  const model = makeModel()
  const plans: SheetVoicePlan[] = [
    {
      id: 1,
      staff: 1,
      clef: 'treble',
      name: 'RH Voice 1',
      channel: 0,
      program: 0,
      events: [
        { startTick: 0, endTick: 1920, channel: 0, velocity: 90, pitches: [72], sourceTrackIndexes: [0] },
        { startTick: 1920, endTick: 3840, channel: 0, velocity: 90, pitches: [74], sourceTrackIndexes: [0] },
      ],
      controls: [],
      programs: [],
      pitchBends: [],
    },
    {
      id: 2,
      staff: 1,
      clef: 'treble',
      name: 'RH Voice 2',
      channel: 0,
      program: 0,
      events: [
        // Present only in measure 1, offset beat 2
        { startTick: 480, endTick: 960, channel: 0, velocity: 80, pitches: [60], sourceTrackIndexes: [0] },
      ],
      controls: [],
      programs: [],
      pitchBends: [],
    },
  ]

  const xml = buildMusicXmlFromVoicePlans(model, plans)
  const measures = [...xml.matchAll(/<measure\b[^>]*>([\s\S]*?)<\/measure>/gi)]
  assert.equal(measures.length, 2)
  assert.match(measures[0][1], /<backup><duration>96<\/duration><\/backup>/)
  assert.match(measures[0][1], /<stem>up<\/stem>/)
  assert.match(measures[0][1], /<stem>down<\/stem>/)
  assert.match(measures[0][1], /<note print-object="no"><rest\/>/)
  // Measure 2 has no voice 2 notes -> no <backup>
  assert.doesNotMatch(measures[1][1], /<backup>/)
  assertMeasureDurationInvariant(xml, [96, 96])
})

test('handles time signature changes (4/4 -> 3/4 -> 6/8), key signature changes, and accidentals', () => {
  const model = makeModel({
    timeSignatures: [
      { tick: 0, numerator: 4, denominator: 4 },
      { tick: 1920, numerator: 3, denominator: 4 },
      { tick: 3360, numerator: 6, denominator: 8 },
    ],
    keySignatures: [
      { tick: 0, key: 'C', scale: 'major' },
      { tick: 1920, key: 'Db', scale: 'major' },
    ],
    tempos: [
      { tick: 0, bpm: 100, microsecondsPerQuarter: 600000 },
      { tick: 1920, bpm: 84, microsecondsPerQuarter: 714286 },
    ],
  })
  const plans: SheetVoicePlan[] = [
    {
      id: 1,
      staff: 1,
      clef: 'treble',
      name: 'RH Voice 1',
      channel: 0,
      program: 0,
      events: [
        // Measure 1 (4/4, C major): F# then F natural (tests sharp -> natural accidental tracking)
        { startTick: 0, endTick: 480, channel: 0, velocity: 90, pitches: [66], sourceTrackIndexes: [0] },
        { startTick: 480, endTick: 960, channel: 0, velocity: 90, pitches: [65], sourceTrackIndexes: [0] },
        // Measure 2 (3/4, Db major = -5 fifths): Db (no accidental needed)
        { startTick: 1920, endTick: 2880, channel: 0, velocity: 90, pitches: [61], sourceTrackIndexes: [0] },
        // Measure 3 (6/8, Db major): dotted-quarter note
        { startTick: 3360, endTick: 4080, channel: 0, velocity: 90, pitches: [65], sourceTrackIndexes: [0] },
      ],
      controls: [],
      programs: [],
      pitchBends: [],
    },
  ]

  const xml = buildMusicXmlFromVoicePlans(model, plans)
  assert.match(xml, /<accidental>sharp<\/accidental>/)
  assert.match(xml, /<accidental>natural<\/accidental>/)
  assert.match(xml, /<key><fifths>-5<\/fifths><mode>major<\/mode><\/key>/)
  assert.match(xml, /<time><beats>3<\/beats><beat-type>4<\/beat-type><\/time>/)
  assert.match(xml, /<time><beats>6<\/beats><beat-type>8<\/beat-type><\/time>/)
  assert.match(xml, /<sound tempo="100"\/>/)
  assert.match(xml, /<sound tempo="84"\/>/)
  assertMeasureDurationInvariant(xml, [96, 72, 72])
})

test('auto-beams eighth notes, sixteenth notes, dotted rhythms, chords, 6/8 groups, and respects rests', () => {
  // 4/4: beats 1-2 = 4 pure eighths, beat 3 = 4 sixteenths, beat 4 = dotted eighth + sixteenth
  const model44 = makeModel()
  const plans44: SheetVoicePlan[] = [
    {
      id: 1,
      staff: 1,
      clef: 'treble',
      name: 'RH Voice 1',
      channel: 0,
      program: 0,
      events: [
        // Half 1: 4 eighth notes (0..960 ticks) -> beamed as one group of 4
        { startTick: 0, endTick: 240, channel: 0, velocity: 90, pitches: [60, 64], sourceTrackIndexes: [0] },
        { startTick: 240, endTick: 480, channel: 0, velocity: 90, pitches: [62], sourceTrackIndexes: [0] },
        { startTick: 480, endTick: 720, channel: 0, velocity: 90, pitches: [64], sourceTrackIndexes: [0] },
        { startTick: 720, endTick: 960, channel: 0, velocity: 90, pitches: [65], sourceTrackIndexes: [0] },
        // Beat 3: 4 sixteenth notes (960..1440 ticks) -> beam 1 + beam 2
        { startTick: 960, endTick: 1080, channel: 0, velocity: 90, pitches: [67], sourceTrackIndexes: [0] },
        { startTick: 1080, endTick: 1200, channel: 0, velocity: 90, pitches: [69], sourceTrackIndexes: [0] },
        { startTick: 1200, endTick: 1320, channel: 0, velocity: 90, pitches: [71], sourceTrackIndexes: [0] },
        { startTick: 1320, endTick: 1440, channel: 0, velocity: 90, pitches: [72], sourceTrackIndexes: [0] },
        // Beat 4: dotted eighth (360 ticks) + sixteenth (120 ticks) -> backward hook on beam 2
        { startTick: 1440, endTick: 1800, channel: 0, velocity: 90, pitches: [74], sourceTrackIndexes: [0] },
        { startTick: 1800, endTick: 1920, channel: 0, velocity: 90, pitches: [72], sourceTrackIndexes: [0] },
      ],
      controls: [],
      programs: [],
      pitchBends: [],
    },
  ]

  const xml44 = buildMusicXmlFromVoicePlans(model44, plans44)
  assertMeasureDurationInvariant(xml44, [96])
  const notes44 = [...xml44.matchAll(/<note\b[^>]*>([\s\S]*?)<\/note>/gi)].map(m => m[1])
  // Primary chord note (0) has beam 1 begin; <chord/> note (1) has NO beam tag
  assert.match(notes44[0], /<beam number="1">begin<\/beam>/)
  assert.doesNotMatch(notes44[1], /<beam\b/)
  // Remaining 3 eighths of half 1
  assert.match(notes44[2], /<beam number="1">continue<\/beam>/)
  assert.match(notes44[3], /<beam number="1">continue<\/beam>/)
  assert.match(notes44[4], /<beam number="1">end<\/beam>/)
  // Beat 3: 4 sixteenths with dual beams
  assert.match(notes44[5], /<beam number="1">begin<\/beam><beam number="2">begin<\/beam>/)
  assert.match(notes44[6], /<beam number="1">continue<\/beam><beam number="2">continue<\/beam>/)
  assert.match(notes44[7], /<beam number="1">continue<\/beam><beam number="2">continue<\/beam>/)
  assert.match(notes44[8], /<beam number="1">end<\/beam><beam number="2">end<\/beam>/)
  // Beat 4: dotted eighth + sixteenth (backward hook)
  assert.match(notes44[9], /<beam number="1">begin<\/beam>/)
  assert.match(notes44[10], /<beam number="1">end<\/beam><beam number="2">backward hook<\/beam>/)
  // Strict MusicXML child order: <voice> before <type> before <beam> before <notations>
  assert.match(notes44[0], /<duration>12<\/duration><voice>1<\/voice><type>eighth<\/type><beam number="1">begin<\/beam>/)

  // 6/8: two groups of 3 eighth notes (never beam across middle of bar)
  const model68 = makeModel({ timeSignatures: [{ tick: 0, numerator: 6, denominator: 8 }] })
  const plans68: SheetVoicePlan[] = [
    {
      id: 1,
      staff: 1,
      clef: 'treble',
      name: 'RH Voice 1',
      channel: 0,
      program: 0,
      events: Array.from({ length: 6 }, (_, i) => ({
        startTick: i * 240,
        endTick: (i + 1) * 240,
        channel: 0,
        velocity: 90,
        pitches: [60 + i],
        sourceTrackIndexes: [0],
      })),
      controls: [],
      programs: [],
      pitchBends: [],
    },
  ]
  const xml68 = buildMusicXmlFromVoicePlans(model68, plans68)
  assertMeasureDurationInvariant(xml68, [72])
  const beams68 = [...xml68.matchAll(/<beam number="1">([^<]+)<\/beam>/g)].map(m => m[1])
  assert.deepEqual(beams68, ['begin', 'continue', 'end', 'begin', 'continue', 'end'])

  // Rest breaks beam; isolated eighth note emits no beam
  const isolatedPlan: SheetVoicePlan[] = [
    {
      id: 1,
      staff: 1,
      clef: 'treble',
      name: 'RH Voice 1',
      channel: 0,
      program: 0,
      events: [
        { startTick: 240, endTick: 480, channel: 0, velocity: 90, pitches: [64], sourceTrackIndexes: [0] },
        { startTick: 960, endTick: 1200, channel: 0, velocity: 90, pitches: [67], sourceTrackIndexes: [0] },
      ],
      controls: [],
      programs: [],
      pitchBends: [],
    },
  ]
  const xmlIsolated = buildMusicXmlFromVoicePlans(model44, isolatedPlan)
  assert.doesNotMatch(xmlIsolated, /<beam\b/)
  assertMeasureDurationInvariant(xmlIsolated, [96])
})

test('emits per-note velocity dynamics, smoothed dynamic markings, and horizontal-bracket pedal lines', () => {
  const model = makeModel()
  const plans: SheetVoicePlan[] = [
    {
      id: 1,
      staff: 1,
      clef: 'treble',
      name: 'RH Voice 1',
      channel: 0,
      program: 0,
      events: [
        // Measure 1: soft (vel 44 -> p)
        { startTick: 0, endTick: 480, channel: 0, velocity: 44, pitches: [64], sourceTrackIndexes: [0] },
        { startTick: 480, endTick: 960, channel: 0, velocity: 90, pitches: [67], sourceTrackIndexes: [0] },
        // Measure 2: minor jitter (vel 46 -> stays p, no new marking)
        { startTick: 1920, endTick: 2880, channel: 0, velocity: 46, pitches: [65], sourceTrackIndexes: [0] },
        // Measure 3: big jump (vel 115 -> ff)
        { startTick: 3840, endTick: 4800, channel: 0, velocity: 115, pitches: [72], sourceTrackIndexes: [0] },
      ],
      controls: [],
      programs: [],
      pitchBends: [],
    },
    {
      id: 1,
      staff: 2,
      clef: 'bass',
      name: 'LH Voice 1',
      channel: 0,
      program: 0,
      events: [
        { startTick: 0, endTick: 1920, channel: 0, velocity: 44, pitches: [48], sourceTrackIndexes: [0] },
        { startTick: 1920, endTick: 3840, channel: 0, velocity: 46, pitches: [48], sourceTrackIndexes: [0] },
        { startTick: 3840, endTick: 5760, channel: 0, velocity: 115, pitches: [48], sourceTrackIndexes: [0] },
      ],
      controls: [
        // Press pedal at bar 1 beat 1
        { tick: 0, controller: 64, value: 127, channel: 0 },
        // Quick release + repress at bar 2 beat 1 -> single 'change'
        { tick: 1900, controller: 64, value: 0, channel: 0 },
        { tick: 1920, controller: 64, value: 127, channel: 0 },
        // Release at bar 2 beat 3
        { tick: 2880, controller: 64, value: 0, channel: 0 },
        // Press again at bar 3 beat 1 and leave unclosed -> auto-stopped at song end
        { tick: 3840, controller: 64, value: 127, channel: 0 },
      ],
      programs: [],
      pitchBends: [],
    },
  ]

  const xml = buildMusicXmlFromVoicePlans(model, plans)
  assertMeasureDurationInvariant(xml, [96, 96, 96])

  // Per-note velocity dynamics preserved (velocity 90 -> dynamics="100")
  assert.match(xml, /<note dynamics="100">/)
  // Smoothed dynamic markings on top staff (P1)
  const [p1, p2] = [...xml.matchAll(/<part\b[^>]*>([\s\S]*?)<\/part>/gi)].map(m => m[1])
  assert.match(p1, /<dynamics><mp\/><\/dynamics>/) // bar 1 avg (44+90+44)/3 = 59.3 -> mp
  assert.doesNotMatch(p1, /<pedal\b/)
  assert.match(p1, /<dynamics><ff\/><\/dynamics>/) // bar 3 avg 115 -> ff
  assert.equal((p1.match(/<dynamics>/g) ?? []).length, 2) // bar 2 jitter suppressed

  // Horizontal-bracket pedal lines on bottom staff (P2) ONLY, with sign="no"
  assert.match(p2, /<pedal type="start" line="yes" sign="no"\/>/)
  assert.match(p2, /<pedal type="change" line="yes" sign="no"\/>/)
  assert.match(p2, /<pedal type="stop" line="yes" sign="no"\/>/)
  assert.match(p2, /<sound damper-pedal="yes"\/>/)
  assert.match(p2, /<sound damper-pedal="no"\/>/)
  const stops = p2.match(/<pedal type="stop" line="yes" sign="no"\/>/g) ?? []
  assert.equal(stops.length, 2) // explicit bar 2 stop + auto-closed bar 3 stop

  // Verify sheetNoteLabels still injects fingerings cleanly onto <note dynamics="...">
  const labeled = rewriteMusicXmlWithNoteLabels(xml, 'english')
  assert.match(labeled, /<fingering placement="above">E<\/fingering>/)
  assert.match(labeled, /<fingering placement="below">C<\/fingering>/)
})

test('benchmark: converts 3,000-note / 120-measure dense piano MIDI cleanly in < 250ms', () => {
  const midi = new Midi()
  midi.header.setTempo(120)
  const rh = midi.addTrack()
  const lh = midi.addTrack()
  const ppq = midi.header.ppq
  const measureCount = 120

  // 16 RH notes + 9 LH notes per bar = 3,000 notes total
  for (let m = 0; m < measureCount; m += 1) {
    const barTick = m * ppq * 4
    for (let s = 0; s < 16; s += 1) {
      rh.addNote({
        midi: 64 + ((m + s) % 16),
        ticks: barTick + s * (ppq / 4),
        durationTicks: ppq / 4,
        velocity: 0.75,
      })
    }
    for (let b = 0; b < 4; b += 1) {
      lh.addNote({ midi: 48, ticks: barTick + b * ppq, durationTicks: ppq, velocity: 0.65 })
      lh.addNote({ midi: 55, ticks: barTick + b * ppq, durationTicks: ppq, velocity: 0.65 })
    }
    lh.addNote({ midi: 36, ticks: barTick, durationTicks: ppq * 4, velocity: 0.7 })
  }

  const bytes = midi.toArray()
  const buffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength)

  const t0 = performance.now()
  const source = createSheetSource(buffer)
  const plans = createVoicePlans(source)
  const xml = buildMusicXmlFromVoicePlans(source, plans)
  const elapsedMs = performance.now() - t0

  console.log(`[Benchmark] 3,000 notes / ${measureCount} measures MIDI -> MusicXML: ${elapsedMs.toFixed(2)} ms (${(xml.length / 1024).toFixed(1)} KB)`)
  assert.ok(elapsedMs < 250, `expected < 250ms, got ${elapsedMs.toFixed(2)}ms`)
  assertMeasureDurationInvariant(xml, Array(measureCount).fill(96))
})

function buildMidiBuffer(setup: (midi: Midi, ppq: number) => void): ArrayBuffer {
  const midi = new Midi()
  midi.header.setTempo(120)
  setup(midi, midi.header.ppq)
  const bytes = midi.toArray()
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength)
}

test('preserves eighth-note triplets end-to-end with time-modification, bracket="no", and per-beat beaming', () => {
  const buffer = buildMidiBuffer((midi, ppq) => {
    const track = midi.addTrack()
    const step = ppq / 3
    // Beat 1: 8th-note triplet (0, 1/3, 2/3)
    track.addNote({ midi: 64, ticks: 0, durationTicks: step, velocity: 0.75 })
    track.addNote({ midi: 67, ticks: Math.round(step), durationTicks: step, velocity: 0.75 })
    track.addNote({ midi: 72, ticks: Math.round(step * 2), durationTicks: step, velocity: 0.75 })
    // Beats 2-4: straight quarter notes
    track.addNote({ midi: 71, ticks: ppq, durationTicks: ppq, velocity: 0.75 })
    track.addNote({ midi: 69, ticks: ppq * 2, durationTicks: ppq, velocity: 0.75 })
    track.addNote({ midi: 67, ticks: ppq * 3, durationTicks: ppq, velocity: 0.75 })
  })

  const source = createSheetSource(buffer)
  const plans = createVoicePlans(source)
  const xml = buildMusicXmlFromVoicePlans(source, plans)
  assertMeasureDurationInvariant(xml, [96])

  const notes = [...xml.matchAll(/<note\b[^>]*>([\s\S]*?)<\/note>/gi)].map(m => m[1])
  assert.equal(notes.length, 6)
  for (let i = 0; i < 3; i += 1) {
    assert.match(notes[i], /<duration>8<\/duration>/)
    assert.match(notes[i], /<type>eighth<\/type>/)
    assert.match(notes[i], /<time-modification><actual-notes>3<\/actual-notes><normal-notes>2<\/normal-notes><\/time-modification>/)
  }
  assert.match(notes[0], /<beam number="1">begin<\/beam>/)
  assert.match(notes[1], /<beam number="1">continue<\/beam>/)
  assert.match(notes[2], /<beam number="1">end<\/beam>/)
  assert.match(notes[0], /<tuplet type="start" number="1" bracket="no"\/>/)
  assert.match(notes[2], /<tuplet type="stop" number="1"\/>/)
  // Beats 2-4 remain straight quarters
  for (let i = 3; i < 6; i += 1) {
    assert.match(notes[i], /<duration>24<\/duration>/)
    assert.doesNotMatch(notes[i], /<time-modification>/)
  }
})

test('preserves quarter-note triplets across two beats with bracket="yes"', () => {
  const buffer = buildMidiBuffer((midi, ppq) => {
    const track = midi.addTrack()
    const step = (ppq * 2) / 3
    // Quarter-note triplet spanning beats 1-2
    track.addNote({ midi: 64, ticks: 0, durationTicks: step, velocity: 0.75 })
    track.addNote({ midi: 67, ticks: Math.round(step), durationTicks: step, velocity: 0.75 })
    track.addNote({ midi: 71, ticks: Math.round(step * 2), durationTicks: step, velocity: 0.75 })
    // Half note on beats 3-4
    track.addNote({ midi: 72, ticks: ppq * 2, durationTicks: ppq * 2, velocity: 0.75 })
  })

  const source = createSheetSource(buffer)
  const plans = createVoicePlans(source)
  const xml = buildMusicXmlFromVoicePlans(source, plans)
  assertMeasureDurationInvariant(xml, [96])

  const notes = [...xml.matchAll(/<note\b[^>]*>([\s\S]*?)<\/note>/gi)].map(m => m[1])
  assert.equal(notes.length, 4)
  for (let i = 0; i < 3; i += 1) {
    assert.match(notes[i], /<duration>16<\/duration>/)
    assert.match(notes[i], /<type>quarter<\/type>/)
    assert.match(notes[i], /<time-modification><actual-notes>3<\/actual-notes><normal-notes>2<\/normal-notes><\/time-modification>/)
  }
  assert.match(notes[0], /<tuplet type="start" number="1" bracket="yes"\/>/)
  assert.match(notes[2], /<tuplet type="stop" number="1"\/>/)
  assert.match(notes[3], /<duration>48<\/duration>/)
})

test('emits triplet rests with time-modification and bracket="yes" when a triplet has a middle rest', () => {
  const buffer = buildMidiBuffer((midi, ppq) => {
    const track = midi.addTrack()
    const step = ppq / 3
    track.addNote({ midi: 64, ticks: 0, durationTicks: step, velocity: 0.75 })
    // middle triplet slot left empty (rest)
    track.addNote({ midi: 67, ticks: Math.round(step * 2), durationTicks: step, velocity: 0.75 })
    // beats 2-4
    track.addNote({ midi: 72, ticks: ppq, durationTicks: ppq * 3, velocity: 0.75 })
  })

  const source = createSheetSource(buffer)
  const plans = createVoicePlans(source)
  const xml = buildMusicXmlFromVoicePlans(source, plans)
  assertMeasureDurationInvariant(xml, [96])

  const notes = [...xml.matchAll(/<note\b[^>]*>([\s\S]*?)<\/note>/gi)].map(m => m[1])
  assert.match(notes[0], /<duration>8<\/duration>/)
  assert.match(notes[0], /<tuplet type="start" number="1" bracket="yes"\/>/)
  assert.match(notes[1], /<rest\/><duration>8<\/duration><voice>1<\/voice><type>eighth<\/type><time-modification><actual-notes>3<\/actual-notes><normal-notes>2<\/normal-notes><\/time-modification>/)
  assert.match(notes[2], /<duration>8<\/duration>/)
  assert.match(notes[2], /<tuplet type="stop" number="1"\/>/)
})

test('handles mixed straight 16ths and eighth-note triplets in the same measure', () => {
  const buffer = buildMidiBuffer((midi, ppq) => {
    const track = midi.addTrack()
    // Beat 1: four straight 16ths
    for (let i = 0; i < 4; i += 1) {
      track.addNote({ midi: 60 + i, ticks: i * (ppq / 4), durationTicks: ppq / 4, velocity: 0.75 })
    }
    // Beat 2: three 8th-note triplets
    const tStep = ppq / 3
    for (let i = 0; i < 3; i += 1) {
      track.addNote({ midi: 67 + i, ticks: ppq + Math.round(i * tStep), durationTicks: tStep, velocity: 0.75 })
    }
    // Beats 3-4: half note
    track.addNote({ midi: 72, ticks: ppq * 2, durationTicks: ppq * 2, velocity: 0.75 })
  })

  const source = createSheetSource(buffer)
  const plans = createVoicePlans(source)
  const xml = buildMusicXmlFromVoicePlans(source, plans)
  assertMeasureDurationInvariant(xml, [96])

  const notes = [...xml.matchAll(/<note\b[^>]*>([\s\S]*?)<\/note>/gi)].map(m => m[1])
  assert.equal(notes.length, 8)
  for (let i = 0; i < 4; i += 1) {
    assert.match(notes[i], /<duration>6<\/duration>/)
    assert.match(notes[i], /<type>16th<\/type>/)
    assert.doesNotMatch(notes[i], /<time-modification>/)
  }
  for (let i = 4; i < 7; i += 1) {
    assert.match(notes[i], /<duration>8<\/duration>/)
    assert.match(notes[i], /<type>eighth<\/type>/)
    assert.match(notes[i], /<time-modification>/)
  }
  assert.match(notes[4], /<tuplet type="start" number="1" bracket="no"\/>/)
  assert.match(notes[6], /<tuplet type="stop" number="1"\/>/)
  assert.match(notes[7], /<duration>48<\/duration>/)
})

test('cross-staff alignment splits mid-bar sustained note on opposite-staff beat boundary', () => {
  const model = makeModel()
  const plans: SheetVoicePlan[] = [
    {
      id: 1,
      staff: 1,
      clef: 'treble',
      name: 'RH Voice 1',
      channel: 0,
      program: 0,
      events: [
        // Quarter beat 1, half note spanning beats 2..3 (24..72), quarter beat 4
        { startTick: 0, endTick: 480, channel: 0, velocity: 85, pitches: [64], sourceTrackIndexes: [0] },
        { startTick: 480, endTick: 1440, channel: 0, velocity: 85, pitches: [67], sourceTrackIndexes: [0] },
        { startTick: 1440, endTick: 1920, channel: 0, velocity: 85, pitches: [72], sourceTrackIndexes: [0] },
      ],
      controls: [],
      programs: [],
      pitchBends: [],
    },
    {
      id: 1,
      staff: 2,
      clef: 'bass',
      name: 'LH Voice 1',
      channel: 0,
      program: 0,
      events: [0, 480, 960, 1440].map(t => ({
        startTick: t,
        endTick: t + 480,
        channel: 0,
        velocity: 75,
        pitches: [48],
        sourceTrackIndexes: [1],
      })),
      controls: [],
      programs: [],
      pitchBends: [],
    },
  ]

  const xml = buildMusicXmlFromVoicePlans(model, plans)
  assertMeasureDurationInvariant(xml, [96])
  const [p1] = [...xml.matchAll(/<part\b[^>]*>([\s\S]*?)<\/part>/gi)].map(m => m[1])
  const rhNotes = [...p1.matchAll(/<note\b[^>]*>([\s\S]*?)<\/note>/gi)].map(m => m[1])
  assert.equal(rhNotes.length, 4) // q + (q ‿ q) + q aligned with LH beats 1,2,3,4
  assert.match(rhNotes[1], /<duration>24<\/duration>/)
  assert.match(rhNotes[1], /<tie type="start"\/>/)
  assert.match(rhNotes[1], /<tied type="start"\/>/)
  assert.match(rhNotes[2], /<duration>24<\/duration>/)
  assert.match(rhNotes[2], /<tie type="stop"\/>/)
  assert.match(rhNotes[2], /<tied type="stop"\/>/)

  const labeled = rewriteMusicXmlWithNoteLabels(xml, 'english')
  const [labeledP1] = [...labeled.matchAll(/<part\b[^>]*>([\s\S]*?)<\/part>/gi)].map(m => m[1])
  const gLabels = labeledP1.match(/<fingering\b[^>]*>G<\/fingering>/g) ?? []
  assert.equal(gLabels.length, 1) // tied continuation must not receive duplicate label
})

test('cross-staff alignment splits off-beat sustained note at opposite-staff beat onset', () => {
  const model = makeModel()
  const plans: SheetVoicePlan[] = [
    {
      id: 1,
      staff: 1,
      clef: 'treble',
      name: 'RH Voice 1',
      channel: 0,
      program: 0,
      events: [
        // Off-beat dotted quarter starting at beat 1.5 (12..48)
        { startTick: 240, endTick: 960, channel: 0, velocity: 85, pitches: [67], sourceTrackIndexes: [0] },
      ],
      controls: [],
      programs: [],
      pitchBends: [],
    },
    {
      id: 1,
      staff: 2,
      clef: 'bass',
      name: 'LH Voice 1',
      channel: 0,
      program: 0,
      events: [0, 480, 960, 1440].map(t => ({
        startTick: t,
        endTick: t + 480,
        channel: 0,
        velocity: 75,
        pitches: [48],
        sourceTrackIndexes: [1],
      })),
      controls: [],
      programs: [],
      pitchBends: [],
    },
  ]

  const xml = buildMusicXmlFromVoicePlans(model, plans)
  assertMeasureDurationInvariant(xml, [96])
  const [p1] = [...xml.matchAll(/<part\b[^>]*>([\s\S]*?)<\/part>/gi)].map(m => m[1])
  const rhPitched = [...p1.matchAll(/<note\b[^>]*>([\s\S]*?)<\/note>/gi)]
    .map(m => m[1])
    .filter(n => !/<rest\b/.test(n))
  assert.equal(rhPitched.length, 2)
  assert.match(rhPitched[0], /<duration>12<\/duration>/)
  assert.match(rhPitched[0], /<tie type="start"\/>/)
  assert.match(rhPitched[1], /<duration>24<\/duration>/)
  assert.match(rhPitched[1], /<tie type="stop"\/>/)
})

test('cross-staff alignment keeps beat-1 whole note intact over busy 8th accompaniment', () => {
  const model = makeModel()
  const plans: SheetVoicePlan[] = [
    {
      id: 1,
      staff: 1,
      clef: 'treble',
      name: 'RH Voice 1',
      channel: 0,
      program: 0,
      events: [
        { startTick: 0, endTick: 1920, channel: 0, velocity: 85, pitches: [72], sourceTrackIndexes: [0] },
      ],
      controls: [],
      programs: [],
      pitchBends: [],
    },
    {
      id: 1,
      staff: 2,
      clef: 'bass',
      name: 'LH Voice 1',
      channel: 0,
      program: 0,
      events: Array.from({ length: 8 }, (_, i) => ({
        startTick: i * 240,
        endTick: (i + 1) * 240,
        channel: 0,
        velocity: 75,
        pitches: [48 + (i % 4) * 2],
        sourceTrackIndexes: [1],
      })),
      controls: [],
      programs: [],
      pitchBends: [],
    },
  ]

  const xml = buildMusicXmlFromVoicePlans(model, plans)
  assertMeasureDurationInvariant(xml, [96])
  const [p1] = [...xml.matchAll(/<part\b[^>]*>([\s\S]*?)<\/part>/gi)].map(m => m[1])
  const rhNotes = [...p1.matchAll(/<note\b[^>]*>([\s\S]*?)<\/note>/gi)].map(m => m[1])
  assert.equal(rhNotes.length, 1) // single untied whole note
  assert.match(rhNotes[0], /<duration>96<\/duration>/)
  assert.match(rhNotes[0], /<type>whole<\/type>/)
  assert.doesNotMatch(rhNotes[0], /<tie\b/)
})

test('cross-staff alignment preserves single-staff whole notes and quarter-note triplets', () => {
  // Single-staff whole note remains untied
  const singleXml = buildMusicXmlFromVoicePlans(makeModel(), [
    {
      id: 1,
      staff: 1,
      clef: 'treble',
      name: 'RH Voice 1',
      channel: 0,
      program: 0,
      events: [{ startTick: 0, endTick: 1920, channel: 0, velocity: 85, pitches: [72], sourceTrackIndexes: [0] }],
      controls: [],
      programs: [],
      pitchBends: [],
    },
  ])
  assert.match(singleXml, /<type>whole<\/type>/)
  assert.doesNotMatch(singleXml, /<tie\b/)
  assertMeasureDurationInvariant(singleXml, [96])

  // Quarter-note triplet over LH quarter notes remains intact (16 + 16 + 16)
  const grandBuffer = buildMidiBuffer((midi, ppq) => {
    const rh = midi.addTrack()
    const step = (ppq * 2) / 3
    rh.addNote({ midi: 64, ticks: 0, durationTicks: step, velocity: 0.75 })
    rh.addNote({ midi: 67, ticks: Math.round(step), durationTicks: step, velocity: 0.75 })
    rh.addNote({ midi: 71, ticks: Math.round(step * 2), durationTicks: step, velocity: 0.75 })
    rh.addNote({ midi: 72, ticks: ppq * 2, durationTicks: ppq * 2, velocity: 0.75 })

    const lh = midi.addTrack()
    for (let b = 0; b < 4; b += 1) {
      lh.addNote({ midi: 48, ticks: b * ppq, durationTicks: ppq, velocity: 0.7 })
    }
  })

  const source = createSheetSource(grandBuffer)
  const plans = createVoicePlans(source)
  const grandXml = buildMusicXmlFromVoicePlans(source, plans)
  assertMeasureDurationInvariant(grandXml, [96])
  const [p1] = [...grandXml.matchAll(/<part\b[^>]*>([\s\S]*?)<\/part>/gi)].map(m => m[1])
  const rhNotes = [...p1.matchAll(/<note\b[^>]*>([\s\S]*?)<\/note>/gi)].map(m => m[1])
  assert.equal(rhNotes.length, 4)
  for (let i = 0; i < 3; i += 1) {
    assert.match(rhNotes[i], /<duration>16<\/duration>/)
    assert.doesNotMatch(rhNotes[i], /<tie\b/)
  }
})

test('collapses on-beat upward rolled chord into a single chord with <arpeggiate> on every note', () => {
  const buffer = buildMidiBuffer((midi) => {
    const track = midi.addTrack()
    // C4, E4, G4, C5 rolled upward at 0, 35, 70, 105 and sustained until 960 (half note)
    const notes: Array<[number, number]> = [
      [60, 0],
      [64, 35],
      [67, 70],
      [72, 105],
    ]
    for (const [pitch, tick] of notes) {
      track.addNote({ midi: pitch, ticks: tick, durationTicks: 960 - tick, velocity: 0.75 })
    }
  })

  const source = createSheetSource(buffer)
  const plans = createVoicePlans(source)
  const xml = buildMusicXmlFromVoicePlans(source, plans)
  assertMeasureDurationInvariant(xml, [96])

  const notes = [...xml.matchAll(/<note\b[^>]*>([\s\S]*?)<\/note>/gi)].map(m => m[1])
  const pitched = notes.filter(n => !/<rest\b/.test(n))
  assert.equal(pitched.length, 4) // 1 chord of 4 noteheads, no 16th/32nd clutter
  for (const n of pitched) {
    assert.match(n, /<duration>48<\/duration>/)
    assert.match(n, /<type>half<\/type>/)
    assert.match(n, /<arpeggiate number="1"\/>/)
  }

  const labeled = rewriteMusicXmlWithNoteLabels(xml, 'english')
  assert.match(labeled, /<arpeggiate number="1"\/>/)
  assert.match(labeled, /<fingering placement="above">C<\/fingering>/)
})

test('anchors pre-beat upward rolled chord onto bar 2 beat 1 with no barline tie', () => {
  const buffer = buildMidiBuffer((midi) => {
    const track = midi.addTrack()
    // Pre-beat roll ending at tick 1920 (bar 2 beat 1), held until 2880 (half note)
    const notes: Array<[number, number]> = [
      [60, 1815],
      [64, 1850],
      [67, 1885],
      [72, 1920],
    ]
    for (const [pitch, tick] of notes) {
      track.addNote({ midi: pitch, ticks: tick, durationTicks: 2880 - tick, velocity: 0.75 })
    }
  })

  const source = createSheetSource(buffer)
  const plans = createVoicePlans(source)
  const xml = buildMusicXmlFromVoicePlans(source, plans)
  assertMeasureDurationInvariant(xml, [96, 96])

  const measures = [...xml.matchAll(/<measure\b[^>]*>([\s\S]*?)<\/measure>/gi)].map(m => m[1])
  assert.match(measures[0], /<rest measure="yes"\/>/)
  assert.doesNotMatch(measures[0], /<tie\b/)
  assert.doesNotMatch(measures[1], /<tie\b/)
  const m2Pitched = [...measures[1].matchAll(/<note\b[^>]*>([\s\S]*?)<\/note>/gi)]
    .map(m => m[1])
    .filter(n => !/<rest\b/.test(n))
  assert.equal(m2Pitched.length, 4)
  for (const n of m2Pitched) {
    assert.match(n, /<duration>48<\/duration>/)
    assert.match(n, /<arpeggiate number="1"\/>/)
  }
})

test('collapses downward rolled chord with direction="down" on every chord note', () => {
  const buffer = buildMidiBuffer((midi) => {
    const track = midi.addTrack()
    const notes: Array<[number, number]> = [
      [72, 0],
      [67, 40],
      [64, 80],
      [60, 120],
    ]
    for (const [pitch, tick] of notes) {
      track.addNote({ midi: pitch, ticks: tick, durationTicks: 960 - tick, velocity: 0.75 })
    }
  })

  const source = createSheetSource(buffer)
  const plans = createVoicePlans(source)
  const xml = buildMusicXmlFromVoicePlans(source, plans)
  assertMeasureDurationInvariant(xml, [96])

  const pitched = [...xml.matchAll(/<note\b[^>]*>([\s\S]*?)<\/note>/gi)]
    .map(m => m[1])
    .filter(n => !/<rest\b/.test(n))
  assert.equal(pitched.length, 4)
  for (const n of pitched) {
    assert.match(n, /<duration>48<\/duration>/)
    assert.match(n, /<arpeggiate number="1" direction="down"\/>/)
  }
})

test('aligns grand-staff two-hand upward roll onto beat 1 with no rest before RH', () => {
  const buffer = buildMidiBuffer((midi) => {
    const rh = midi.addTrack()
    const lh = midi.addTrack()
    const lhNotes: Array<[number, number]> = [
      [36, 0],
      [43, 35],
      [48, 70],
    ]
    const rhNotes: Array<[number, number]> = [
      [64, 105],
      [67, 140],
      [72, 175],
    ]
    for (const [pitch, tick] of lhNotes) {
      lh.addNote({ midi: pitch, ticks: tick, durationTicks: 1920 - tick, velocity: 0.7 })
    }
    for (const [pitch, tick] of rhNotes) {
      rh.addNote({ midi: pitch, ticks: tick, durationTicks: 1920 - tick, velocity: 0.75 })
    }
  })

  const source = createSheetSource(buffer)
  const plans = createVoicePlans(source)
  const xml = buildMusicXmlFromVoicePlans(source, plans)
  assertMeasureDurationInvariant(xml, [96])

  const [p1, p2] = [...xml.matchAll(/<part\b[^>]*>([\s\S]*?)<\/part>/gi)].map(m => m[1])
  assert.doesNotMatch(p1, /<rest\b/)
  assert.doesNotMatch(p2, /<rest\b/)
  for (const part of [p1, p2]) {
    const notes = [...part.matchAll(/<note\b[^>]*>([\s\S]*?)<\/note>/gi)].map(m => m[1])
    assert.equal(notes.length, 3)
    for (const n of notes) {
      assert.match(n, /<duration>96<\/duration>/)
      assert.match(n, /<type>whole<\/type>/)
      assert.match(n, /<arpeggiate number="1"\/>/)
    }
  }
})

test('does not collapse written 16th-note broken chords or fast non-overlapping 32nd scales', () => {
  // Written 16th-note broken chord
  const brokenBuffer = buildMidiBuffer((midi, ppq) => {
    const track = midi.addTrack()
    const step = ppq / 4
    const pitches = [60, 64, 67, 72]
    pitches.forEach((pitch, i) => {
      track.addNote({ midi: pitch, ticks: i * step, durationTicks: step, velocity: 0.75 })
    })
  })
  const brokenSource = createSheetSource(brokenBuffer)
  const brokenXml = buildMusicXmlFromVoicePlans(brokenSource, createVoicePlans(brokenSource))
  assert.doesNotMatch(brokenXml, /<arpeggiate\b/)
  const brokenPitched = [...brokenXml.matchAll(/<note\b[^>]*>([\s\S]*?)<\/note>/gi)]
    .map(m => m[1])
    .filter(n => !/<rest\b/.test(n))
  assert.equal(brokenPitched.length, 4)
  for (const n of brokenPitched) {
    assert.match(n, /<type>16th<\/type>/)
  }

  // Fast 32nd-note non-overlapping diatonic scale
  const scaleBuffer = buildMidiBuffer((midi) => {
    const track = midi.addTrack()
    const scale: Array<[number, number, number]> = [
      [60, 0, 60],
      [62, 60, 60],
      [64, 120, 60],
      [65, 180, 300],
    ]
    for (const [pitch, tick, dur] of scale) {
      track.addNote({ midi: pitch, ticks: tick, durationTicks: dur, velocity: 0.75 })
    }
  })
  const scaleSource = createSheetSource(scaleBuffer)
  const scaleXml = buildMusicXmlFromVoicePlans(scaleSource, createVoicePlans(scaleSource))
  assert.doesNotMatch(scaleXml, /<arpeggiate\b/)
})

test('emits <arpeggiate> only on initial attack when chord is tied across barline', () => {
  const buffer = buildMidiBuffer((midi) => {
    const track = midi.addTrack()
    const notes: Array<[number, number]> = [
      [60, 1440],
      [64, 1475],
      [67, 1510],
      [72, 1545],
    ]
    for (const [pitch, tick] of notes) {
      track.addNote({ midi: pitch, ticks: tick, durationTicks: 2400 - tick, velocity: 0.75 })
    }
  })

  const source = createSheetSource(buffer)
  const plans = createVoicePlans(source)
  const xml = buildMusicXmlFromVoicePlans(source, plans)
  assertMeasureDurationInvariant(xml, [96, 96])

  const measures = [...xml.matchAll(/<measure\b[^>]*>([\s\S]*?)<\/measure>/gi)].map(m => m[1])
  const m1Pitched = [...measures[0].matchAll(/<note\b[^>]*>([\s\S]*?)<\/note>/gi)]
    .map(m => m[1])
    .filter(n => !/<rest\b/.test(n))
  const m2Pitched = [...measures[1].matchAll(/<note\b[^>]*>([\s\S]*?)<\/note>/gi)]
    .map(m => m[1])
    .filter(n => !/<rest\b/.test(n))
  assert.equal(m1Pitched.length, 4)
  assert.equal(m2Pitched.length, 4)
  for (const n of m1Pitched) {
    assert.match(n, /<tie type="start"\/>/)
    assert.match(n, /<arpeggiate number="1"\/>/)
  }
  for (const n of m2Pitched) {
    assert.match(n, /<tie type="stop"\/>/)
    assert.doesNotMatch(n, /<arpeggiate\b/)
  }
})

test('detects named MuseScore chord track, emits <harmony> above staff, and omits chord notes from staves', () => {
  const buffer = buildMidiBuffer((midi, ppq) => {
    const rh = midi.addTrack()
    rh.name = 'Piano RH'
    const lh = midi.addTrack()
    lh.name = 'Piano LH'
    const chords = midi.addTrack()
    chords.name = 'Chord Symbols'

    // 2 measures of 4/4
    for (let i = 0; i < 8; i += 1) {
      rh.addNote({ midi: 64 + (i % 5), ticks: i * ppq, durationTicks: ppq, velocity: 0.75 })
    }
    lh.addNote({ midi: 48, ticks: 0, durationTicks: ppq * 4, velocity: 0.65 })
    lh.addNote({ midi: 43, ticks: ppq * 4, durationTicks: ppq * 4, velocity: 0.65 })

    // Chord Symbols track: C, Am7 (bar 1), Fmaj7, G7/B (bar 2)
    const chordDefs: Array<[number, number[]]> = [
      [0, [60, 64, 67]],
      [ppq * 2, [57, 60, 64, 67]],
      [ppq * 4, [53, 57, 60, 64]],
      [ppq * 6, [47, 53, 55, 62]],
    ]
    for (const [tick, pitches] of chordDefs) {
      for (const p of pitches) {
        chords.addNote({ midi: p, ticks: tick, durationTicks: ppq * 2, velocity: 0.6 })
      }
    }
  })

  const source = createSheetSource(buffer)
  assert.equal(source.tracks[2].isChordTrack, true)
  const plans = createVoicePlans(source)
  const xml = buildMusicXmlFromVoicePlans(source, plans)
  assertMeasureDurationInvariant(xml, [96, 96])

  const [p1, p2] = [...xml.matchAll(/<part\b[^>]*>([\s\S]*?)<\/part>/gi)].map(m => m[1])
  // Chord track omitted from staves (RH has 4 quarter notes per measure, LH has 1 whole note per measure)
  assert.equal((p1.match(/<note\b/g) ?? []).length, 8)
  assert.equal((p2.match(/<note\b/g) ?? []).length, 2)

  // Normalized <harmony placement="above"> emitted on Part 1
  assert.match(p1, /<harmony placement="above"><root><root-step>C<\/root-step><\/root><kind text="">major<\/kind><\/harmony>/)
  assert.match(p1, /<harmony placement="above"><root><root-step>A<\/root-step><\/root><kind text="m7">minor-seventh<\/kind><\/harmony>/)
  assert.match(p1, /<harmony placement="above"><root><root-step>F<\/root-step><\/root><kind text="maj7">major-seventh<\/kind><\/harmony>/)
  assert.match(p1, /<harmony placement="above"><root><root-step>G<\/root-step><\/root><kind text="7">dominant<\/kind><bass><bass-step>B<\/bass-step><\/bass><\/harmony>/)
  assert.doesNotMatch(p2, /<harmony\b/)
})

test('detects unnamed MuseScore block-chord track without misclassifying normal 3-track arrangements', () => {
  // Unnamed constant-velocity block-chord track with slow harmonic rhythm
  const chordTrackBuf = buildMidiBuffer((midi, ppq) => {
    const rh = midi.addTrack()
    const lh = midi.addTrack()
    const unnamedChords = midi.addTrack()
    for (let i = 0; i < 16; i += 1) {
      rh.addNote({ midi: 64 + (i % 7), ticks: i * (ppq / 2), durationTicks: ppq / 2, velocity: 0.55 + (i % 4) * 0.1 })
      lh.addNote({ midi: 48 + (i % 5), ticks: i * (ppq / 2), durationTicks: ppq / 2, velocity: 0.5 + (i % 3) * 0.1 })
    }
    const blocks: Array<[number, number[]]> = [
      [0, [60, 64, 67]],
      [ppq * 2, [57, 60, 64]],
      [ppq * 4, [53, 57, 60]],
      [ppq * 6, [55, 59, 62]],
    ]
    for (const [tick, pitches] of blocks) {
      for (const p of pitches) {
        unnamedChords.addNote({ midi: p, ticks: tick, durationTicks: ppq * 2, velocity: 0.63 })
      }
    }
  })
  const detectedSource = createSheetSource(chordTrackBuf)
  assert.equal(detectedSource.tracks[2].isChordTrack, true)
  assert.equal((detectedSource.harmonies ?? []).length, 4)

  // Normal 3-track arrangement (varied velocity & active rhythm) must NOT be misclassified
  const normalBuf = buildMidiBuffer((midi, ppq) => {
    const t0 = midi.addTrack()
    const t1 = midi.addTrack()
    const t2 = midi.addTrack()
    for (let i = 0; i < 8; i += 1) {
      t0.addNote({ midi: 72 + (i % 5), ticks: i * ppq, durationTicks: ppq, velocity: 0.6 + (i % 3) * 0.12 })
      t1.addNote({ midi: 60 + (i % 4), ticks: i * ppq, durationTicks: ppq, velocity: 0.5 + (i % 4) * 0.08 })
      t2.addNote({ midi: 48 + (i % 3), ticks: i * ppq, durationTicks: ppq, velocity: 0.55 + (i % 3) * 0.1 })
    }
  })
  const normalSource = createSheetSource(normalBuf)
  assert.ok(normalSource.tracks.every(t => !t.isChordTrack))
})

test('detects MuseScore unnamed chord track with multiple dynamic levels, wide span, and prefers diatonic slash chord F#/A# over A#m#5', () => {
  const buf = buildMidiBuffer((midi, ppq) => {
    const rh = midi.addTrack()
    rh.name = 'Piano'
    const chords = midi.addTrack()
    chords.channel = 1
    const lh = midi.addTrack()
    lh.name = 'Piano'

    for (let i = 0; i < 16; i += 1) {
      rh.addNote({ midi: 71 + (i % 5), ticks: i * (ppq / 2), durationTicks: ppq / 2, velocity: 0.55 + (i % 4) * 0.08 })
      lh.addNote({ midi: 47 + (i % 4), ticks: i * (ppq / 2), durationTicks: ppq / 2, velocity: 0.45 + (i % 3) * 0.08 })
    }

    // 4 chords with 3 dynamic velocities (64/127, 80/127, 96/127) and 34-semitone span (37..71)
    const chordDefs: Array<[number, number[], number, number]> = [
      [0, [44, 63, 68, 71], ppq * 2, 64 / 127],       // G#m
      [ppq * 2, [37, 61, 65, 68], ppq * 2, 80 / 127], // C#
      [ppq * 4, [47, 59, 63, 66], ppq * 2, 96 / 127], // B
      [ppq * 6, [46, 61, 66], ppq * 2, 80 / 127],     // F#/A# (must NOT be A#m#5)
    ]
    for (const [tick, pitches, dur, vel] of chordDefs) {
      for (const p of pitches) {
        chords.addNote({ midi: p, ticks: tick, durationTicks: dur, velocity: vel })
      }
    }
  })

  const source = createSheetSource(buf)
  assert.equal(source.tracks[0].isChordTrack, undefined)
  assert.equal(source.tracks[1].isChordTrack, true)
  assert.equal(source.tracks[2].isChordTrack, undefined)

  const xml = buildMusicXmlFromVoicePlans(source, createVoicePlans(source))
  assertMeasureDurationInvariant(xml, [96, 96])
  // Under C major (default header), [46, 61, 66] resolves cleanly to slash major F#/Bb (NOT A#m#5 / Bbm#5)
  assert.match(xml, /<harmony placement="above"><root><root-step>F<\/root-step><root-alter>1<\/root-alter><\/root><kind text="">major<\/kind><bass><bass-step>B<\/bass-step><bass-alter>-1<\/bass-alter><\/bass>/)
  assert.doesNotMatch(xml, /<kind text="m#5">/)
})

test('extracts single (pre-beat & on-beat) and double grace notes with strict MusicXML order', () => {
  // Pre-beat acciaccatura (beat 1 truncated to 440, grace 440..480, main beat 2 480..960)
  // On-beat acciaccatura (beat 3 grace 960..1000, main beat 3 1000..1440)
  const singleGraceBuf = buildMidiBuffer((midi, ppq) => {
    const track = midi.addTrack()
    track.addNote({ midi: 64, ticks: 0, durationTicks: ppq - 40, velocity: 0.75 })
    track.addNote({ midi: 69, ticks: ppq - 40, durationTicks: 40, velocity: 0.6 })
    track.addNote({ midi: 67, ticks: ppq, durationTicks: ppq, velocity: 0.8 })
    track.addNote({ midi: 71, ticks: ppq * 2, durationTicks: 40, velocity: 0.6 })
    track.addNote({ midi: 72, ticks: ppq * 2 + 40, durationTicks: ppq - 40, velocity: 0.8 })
    track.addNote({ midi: 69, ticks: ppq * 3, durationTicks: ppq, velocity: 0.75 })
  })

  const sSource = createSheetSource(singleGraceBuf)
  const sXml = buildMusicXmlFromVoicePlans(sSource, createVoicePlans(sSource))
  assertMeasureDurationInvariant(sXml, [96])
  assert.equal((sXml.match(/<grace slash="yes"\/>/g) ?? []).length, 2)
  // Grace notes carry no <duration>
  const singleGraceNotes = [...sXml.matchAll(/<note\b[^>]*>([\s\S]*?)<\/note>/gi)]
    .map(m => m[1])
    .filter(n => /<grace\b/i.test(n))
  assert.equal(singleGraceNotes.length, 2)
  for (const g of singleGraceNotes) {
    assert.doesNotMatch(g, /<duration>/)
  }
  const labeledGrace = rewriteMusicXmlWithNoteLabels(sXml, 'english')
  assert.match(labeledGrace, /<grace slash="yes"\/>/)

  // Double grace note before a half note
  const doubleGraceBuf = buildMidiBuffer((midi, ppq) => {
    const track = midi.addTrack()
    track.addNote({ midi: 64, ticks: 0, durationTicks: ppq - 80, velocity: 0.75 })
    track.addNote({ midi: 65, ticks: ppq - 80, durationTicks: 40, velocity: 0.6 })
    track.addNote({ midi: 66, ticks: ppq - 40, durationTicks: 40, velocity: 0.65 })
    track.addNote({ midi: 67, ticks: ppq, durationTicks: ppq * 2, velocity: 0.8 })
    track.addNote({ midi: 64, ticks: ppq * 3, durationTicks: ppq, velocity: 0.75 })
  })
  const dSource = createSheetSource(doubleGraceBuf)
  const dXml = buildMusicXmlFromVoicePlans(dSource, createVoicePlans(dSource))
  assertMeasureDurationInvariant(dXml, [96])
  const dGraces = [...dXml.matchAll(/<note\b[^>]*>([\s\S]*?)<\/note>/gi)]
    .map(m => m[1])
    .filter(n => /<grace\s*\/>/i.test(n))
  assert.equal(dGraces.length, 2)
  assert.match(dGraces[0], /<type>16th<\/type>.*<beam number="1">begin<\/beam><beam number="2">begin<\/beam>/)
  assert.match(dGraces[1], /<type>16th<\/type>.*<beam number="1">end<\/beam><beam number="2">end<\/beam>/)
})

test('parses UTF-8 Vietnamese and hyphenated MIDI lyrics into MusicXML <lyric> in valid DTD order', () => {
  const toRawBytesStr = (text: string) =>
    String.fromCharCode(...new TextEncoder().encode(text))

  const ppq = 480
  const midiBytes = writeMidi({
    header: { format: 1, numTracks: 1, ticksPerBeat: ppq },
    tracks: [[
      { deltaTime: 0, meta: true, type: 'setTempo', microsecondsPerBeat: 500000 },
      { deltaTime: 0, meta: true, type: 'lyrics', text: toRawBytesStr('Mùa') },
      { deltaTime: 0, channel: 0, type: 'noteOn', noteNumber: 60, velocity: 90 },
      { deltaTime: ppq, channel: 0, type: 'noteOff', noteNumber: 60, velocity: 0 },
      { deltaTime: 0, meta: true, type: 'lyrics', text: toRawBytesStr('xuân') },
      { deltaTime: 0, channel: 0, type: 'noteOn', noteNumber: 62, velocity: 90 },
      { deltaTime: ppq, channel: 0, type: 'noteOff', noteNumber: 62, velocity: 0 },
      { deltaTime: 0, meta: true, type: 'lyrics', text: 'hel-' },
      { deltaTime: 0, channel: 0, type: 'noteOn', noteNumber: 64, velocity: 90 },
      { deltaTime: ppq, channel: 0, type: 'noteOff', noteNumber: 64, velocity: 0 },
      { deltaTime: 0, meta: true, type: 'lyrics', text: 'lo' },
      { deltaTime: 0, channel: 0, type: 'noteOn', noteNumber: 65, velocity: 90 },
      { deltaTime: ppq, channel: 0, type: 'noteOff', noteNumber: 65, velocity: 0 },
      { deltaTime: 0, meta: true, type: 'endOfTrack' },
    ]],
  })
  const rawArr = new Uint8Array(midiBytes)
  const buffer = rawArr.buffer.slice(rawArr.byteOffset, rawArr.byteOffset + rawArr.byteLength)

  const source = createSheetSource(buffer)
  const xml = buildMusicXmlFromVoicePlans(source, createVoicePlans(source))
  assertMeasureDurationInvariant(xml, [96])

  assert.match(xml, /<lyric number="1"><syllabic>single<\/syllabic><text>Mùa<\/text><\/lyric>/)
  assert.match(xml, /<lyric number="1"><syllabic>single<\/syllabic><text>xuân<\/text><\/lyric>/)
  assert.match(xml, /<lyric number="1"><syllabic>begin<\/syllabic><text>hel<\/text><\/lyric>/)
  assert.match(xml, /<lyric number="1"><syllabic>end<\/syllabic><text>lo<\/text><\/lyric>/)

  // Verify rewriteMusicXmlWithNoteLabels keeps <notations> strictly before <lyric>
  const labeled = rewriteMusicXmlWithNoteLabels(xml, 'english')
  assert.match(labeled, /<notations><technical><fingering[^>]*>C<\/fingering><\/technical><\/notations><lyric number="1">/)
})

test('strips illegal XML 1.0 control characters including NUL bytes from MIDI metadata and lyrics', () => {
  const ppq = 480
  const midiBytes = writeMidi({
    header: { format: 1, numTracks: 1, ticksPerBeat: ppq },
    tracks: [[
      { deltaTime: 0, meta: true, type: 'trackName', text: 'Piano\u0000\u0007' },
      { deltaTime: 0, meta: true, type: 'setTempo', microsecondsPerBeat: 500000 },
      { deltaTime: 0, meta: true, type: 'lyrics', text: 'La\u0000\u000B' },
      { deltaTime: 0, channel: 0, type: 'noteOn', noteNumber: 60, velocity: 80 },
      { deltaTime: ppq * 4, channel: 0, type: 'noteOff', noteNumber: 60, velocity: 0 },
      { deltaTime: 0, meta: true, type: 'endOfTrack' },
    ]],
  })
  const rawArr = new Uint8Array(midiBytes)
  const buffer = rawArr.buffer.slice(rawArr.byteOffset, rawArr.byteOffset + rawArr.byteLength)

  const source = createSheetSource(buffer)
  assert.equal(source.name, 'Piano')
  assert.equal(source.tracks[0].name, 'Piano')

  const dirtyModel = makeModel({ name: 'Piano\u0000\u0008\uFFFE' })
  const xml = buildMusicXmlFromVoicePlans(dirtyModel, createVoicePlans(source))
  assert.doesNotMatch(xml, /[\x00-\x08\x0B\x0C\x0E-\x1F\uFFFE\uFFFF]/)
  assert.match(xml, /<work><work-title>Piano<\/work-title><\/work>/)
  assertMeasureDurationInvariant(xml, [96])

  const labeled = rewriteMusicXmlWithNoteLabels(`${xml}\u0000`, 'english')
  assert.doesNotMatch(labeled, /[\x00-\x08\x0B\x0C\x0E-\x1F\uFFFE\uFFFF]/)
})

test('preserves CC64 sustain pedal when filterSheetSourceTracks removes an intermediate chord track', () => {
  const ppq = 480
  const midiBytes = writeMidi({
    header: { format: 1, numTracks: 3, ticksPerBeat: ppq },
    tracks: [
      // Track 0: RH melody
      [
        { deltaTime: 0, meta: true, type: 'setTempo', microsecondsPerBeat: 500000 },
        { deltaTime: 0, channel: 0, type: 'noteOn', noteNumber: 72, velocity: 85 },
        { deltaTime: ppq * 4, channel: 0, type: 'noteOff', noteNumber: 72, velocity: 0 },
        { deltaTime: 0, channel: 0, type: 'noteOn', noteNumber: 74, velocity: 85 },
        { deltaTime: ppq * 4, channel: 0, type: 'noteOff', noteNumber: 74, velocity: 0 },
        { deltaTime: 0, meta: true, type: 'endOfTrack' },
      ],
      // Track 1: excluded background/chord track
      [
        { deltaTime: 0, channel: 1, type: 'noteOn', noteNumber: 60, velocity: 60 },
        { deltaTime: ppq * 4, channel: 1, type: 'noteOff', noteNumber: 60, velocity: 0 },
        { deltaTime: 0, meta: true, type: 'endOfTrack' },
      ],
      // Track 2: LH bass + CC64 sustain pedal events
      [
        { deltaTime: 0, channel: 0, type: 'controller', controllerType: 64, value: 127 },
        { deltaTime: 0, channel: 0, type: 'noteOn', noteNumber: 48, velocity: 75 },
        { deltaTime: ppq * 4 - 1, channel: 0, type: 'noteOff', noteNumber: 48, velocity: 0 },
        { deltaTime: 1, channel: 0, type: 'controller', controllerType: 64, value: 0 },
        { deltaTime: 1, channel: 0, type: 'controller', controllerType: 64, value: 127 },
        { deltaTime: 0, channel: 0, type: 'noteOn', noteNumber: 50, velocity: 75 },
        { deltaTime: ppq * 4 - 2, channel: 0, type: 'noteOff', noteNumber: 50, velocity: 0 },
        { deltaTime: 1, channel: 0, type: 'controller', controllerType: 64, value: 0 },
        { deltaTime: 0, meta: true, type: 'endOfTrack' },
      ],
    ],
  })
  const rawArr = new Uint8Array(midiBytes)
  const buffer = rawArr.buffer.slice(rawArr.byteOffset, rawArr.byteOffset + rawArr.byteLength)

  const filtered = filterSheetSourceTracks(createSheetSource(buffer), [0, 2])
  const plans = createVoicePlans(filtered)
  const xml = buildMusicXmlFromVoicePlans(filtered, plans)
  assertMeasureDurationInvariant(xml, [96, 96])
  assert.match(xml, /<pedal type="start" line="yes" sign="no"\/>/)
  assert.match(xml, /<pedal type="change" line="yes" sign="no"\/>/)
  assert.match(xml, /<pedal type="stop" line="yes" sign="no"\/>/)
})

test('preserves CC64 sustain pedal from an excluded 0-note conductor track', () => {
  const source: SheetSourceModel = {
    ...makeModel(),
    tracks: [
      {
        index: 0,
        name: 'Conductor',
        channel: 0,
        instrument: { program: 0, name: 'acoustic grand piano', family: 'piano' },
        notes: [],
        controls: [
          { tick: 0, controller: 64, value: 127, channel: 0 },
          { tick: 1920, controller: 64, value: 0, channel: 0 },
        ],
        programs: [],
        pitchBends: [],
      },
      {
        index: 1,
        name: 'Piano',
        channel: 0,
        instrument: { program: 0, name: 'acoustic grand piano', family: 'piano' },
        notes: [
          {
            sourceTrackIndex: 1,
            sourceNoteIndex: 0,
            channel: 0,
            pitch: 60,
            velocity: 80,
            startTick: 0,
            endTick: 1920,
            notationStartTick: 0,
            notationEndTick: 1920,
            staff: 1,
          },
        ],
        controls: [],
        programs: [],
        pitchBends: [],
      },
    ],
  }

  const filtered = filterSheetSourceTracks(source, [1])
  assert.equal(filtered.tracks.length, 1)
  assert.equal(filtered.tracks[0].controls.filter(c => c.controller === 64).length, 2)

  const xml = buildMusicXmlFromVoicePlans(filtered, createVoicePlans(filtered))
  assertMeasureDurationInvariant(xml, [96])
  assert.match(xml, /<pedal type="start" line="yes" sign="no"\/>/)
  assert.match(xml, /<pedal type="stop" line="yes" sign="no"\/>/)
})

test('tempo quantizer emits initial metronome, rit./a tempo, accel., section tempo, and suppresses brief dips', () => {
  const model: SheetSourceModel = {
    ...makeModel(),
    tempos: [
      { tick: 0, bpm: 120, microsecondsPerQuarter: 500000 },
      // Measure 2 (tick 1920): brief ornament/fermata dip 120 -> 67 -> 120 (8th note = 240 ticks)
      { tick: 1920, bpm: 67, microsecondsPerQuarter: 895522 },
      { tick: 2160, bpm: 120, microsecondsPerQuarter: 500000 },
      // Measure 3 (tick 3840): small 2-beat rubato 120 -> 116 -> 120
      { tick: 3840, bpm: 116, microsecondsPerQuarter: 517241 },
      { tick: 4800, bpm: 120, microsecondsPerQuarter: 500000 },
      // Measures 4-5 (ticks 5760..7200): gradual slowdown ramp (rit.)
      { tick: 5760, bpm: 112, microsecondsPerQuarter: 535714 },
      { tick: 6240, bpm: 104, microsecondsPerQuarter: 576923 },
      { tick: 6720, bpm: 96, microsecondsPerQuarter: 625000 },
      { tick: 7200, bpm: 88, microsecondsPerQuarter: 681818 },
      // Measure 6 (tick 7680): return to base tempo (a tempo)
      { tick: 7680, bpm: 120, microsecondsPerQuarter: 500000 },
      // Measures 8-9 (ticks 13440..14880): gradual speedup ramp (accel.)
      { tick: 13440, bpm: 126, microsecondsPerQuarter: 476190 },
      { tick: 13920, bpm: 134, microsecondsPerQuarter: 447761 },
      { tick: 14400, bpm: 142, microsecondsPerQuarter: 422535 },
      { tick: 14880, bpm: 150, microsecondsPerQuarter: 400000 },
      // Measure 10 (tick 17280): sustained new section tempo (held 3 bars)
      { tick: 17280, bpm: 90, microsecondsPerQuarter: 666667 },
    ],
  }
  const plans: SheetVoicePlan[] = [
    {
      id: 1,
      staff: 1,
      clef: 'treble',
      name: 'RH Voice 1',
      channel: 0,
      program: 0,
      events: Array.from({ length: 12 }, (_, m) => ({
        startTick: m * 1920,
        endTick: (m + 1) * 1920,
        channel: 0,
        velocity: 80,
        pitches: [60 + (m % 7)],
        sourceTrackIndexes: [0],
      })),
      controls: [],
      programs: [],
      pitchBends: [],
    },
  ]

  const xml = buildMusicXmlFromVoicePlans(model, plans)
  assertMeasureDurationInvariant(xml, Array(12).fill(96))

  const visualMarks = [...xml.matchAll(/<measure number="(\d+)">[\s\S]*?<\/measure>/g)]
    .flatMap(m => [...m[0].matchAll(/<metronome[^>]*><beat-unit>[^<]+<\/beat-unit><per-minute>(\d+)<\/per-minute><\/metronome>|<words font-style="italic">([^<]+)<\/words>/g)]
      .map(t => `m${m[1]}:${t[1] ? '♩=' + t[1] : t[2]}`))

  assert.deepEqual(visualMarks, [
    'm1:♩=120',
    'm4:rit.',
    'm5:a tempo',
    'm8:accel.',
    'm10:♩=90',
  ])
  // All raw tempo sound events preserved for playback alignment
  assert.equal((xml.match(/<sound tempo="/g) || []).length, 15)
})

test('constant tempo emits only initial metronome mark with rounded BPM', () => {
  const model: SheetSourceModel = {
    ...makeModel(),
    tempos: [{ tick: 0, bpm: 130.00013, microsecondsPerQuarter: 461538 }],
  }
  const plans: SheetVoicePlan[] = [
    {
      id: 1,
      staff: 1,
      clef: 'treble',
      name: 'RH',
      channel: 0,
      program: 0,
      events: [
        { startTick: 0, endTick: 1920, channel: 0, velocity: 80, pitches: [60], sourceTrackIndexes: [0] },
        { startTick: 1920, endTick: 3840, channel: 0, velocity: 80, pitches: [62], sourceTrackIndexes: [0] },
      ],
      controls: [],
      programs: [],
      pitchBends: [],
    },
  ]
  const xml = buildMusicXmlFromVoicePlans(model, plans)
  assert.equal((xml.match(/<metronome\b/g) || []).length, 1)
  assert.match(xml, /<per-minute>130<\/per-minute>/)
})

test('detects staccato only on short unpedaled notes and avoids duplicating on <chord/> notes', () => {
  const ppq = 480
  const buffer = buildMidiBuffer((midi) => {
    const t = midi.addTrack()
    // 8 normal notes (95% gate = 456/480) to establish baselineGate ~0.95
    for (let i = 0; i < 8; i += 1) {
      t.addNote({ midi: 60 + (i % 4), ticks: i * ppq, durationTicks: 456, velocity: 0.65 })
    }
    // Crisp staccato dyad (160/480 = 0.33) at bar 3 beat 1 (no pedal)
    t.addNote({ midi: 64, ticks: 8 * ppq, durationTicks: 160, velocity: 0.65 })
    t.addNote({ midi: 67, ticks: 8 * ppq, durationTicks: 160, velocity: 0.65 })
    // Short note under active sustain pedal (should NOT be marked staccato)
    // Note: @tonejs/midi expects normalized CC value in [0, 1]
    t.addCC({ number: 64, ticks: 9 * ppq - 10, value: 1 })
    t.addNote({ midi: 69, ticks: 9 * ppq, durationTicks: 160, velocity: 0.65 })
    t.addCC({ number: 64, ticks: 10 * ppq, value: 0 })
    // Normal ending note
    t.addNote({ midi: 72, ticks: 10 * ppq, durationTicks: 456, velocity: 0.65 })
  })

  const source = createSheetSource(buffer)
  const plans = createVoicePlans(source)
  const xml = buildMusicXmlFromVoicePlans(source, plans)
  assert.equal((xml.match(/<staccato\/>/g) || []).length, 1)
  // Confirm <chord/> note does NOT carry <staccato/>
  const notes = [...xml.matchAll(/<note\b[^>]*>([\s\S]*?)<\/note>/gi)].map(m => m[1])
  const chordStaccato = notes.filter(n => /<chord\b/.test(n) && /<staccato\/>/.test(n))
  assert.equal(chordStaccato.length, 0)
})

test('detects local velocity peak as accent while ignoring sustained p -> f dynamic plateau', () => {
  const ppq = 480
  const buffer = buildMidiBuffer((midi) => {
    const t = midi.addTrack()
    // 6 soft notes (p)
    for (let i = 0; i < 6; i += 1) {
      t.addNote({ midi: 60 + (i % 3), ticks: i * ppq, durationTicks: 450, velocity: 55 / 127 })
    }
    // 6 loud plateau notes (f) -> should NOT be accented
    for (let i = 6; i < 12; i += 1) {
      t.addNote({ midi: 64 + (i % 3), ticks: i * ppq, durationTicks: 450, velocity: 96 / 127 })
    }
    // 1 isolated accent peak (120) amidst 96s
    t.addNote({ midi: 72, ticks: 12 * ppq, durationTicks: 450, velocity: 120 / 127 })
    // 5 more loud plateau notes (f)
    for (let i = 13; i < 18; i += 1) {
      t.addNote({ midi: 67 + (i % 3), ticks: i * ppq, durationTicks: 450, velocity: 96 / 127 })
    }
  })

  const source = createSheetSource(buffer)
  const plans = createVoicePlans(source)
  const xml = buildMusicXmlFromVoicePlans(source, plans)
  assert.equal((xml.match(/<accent\/>/g) || []).length, 1)
})

test('detects overlapping legato slurs and keeps MusicXML 4.0 DTD order after fingering injection', () => {
  const ppq = 480
  const buffer = buildMidiBuffer((midi) => {
    const t = midi.addTrack()
    // 4 overlapping legato notes -> should produce 1 balanced slur
    const pitches = [60, 62, 64, 65]
    for (let i = 0; i < pitches.length; i += 1) {
      t.addNote({
        midi: pitches[i],
        ticks: i * ppq,
        durationTicks: i < pitches.length - 1 ? ppq + 60 : ppq - 30,
        velocity: 0.7,
      })
    }
    // 4 detached normal notes (95% gate)
    for (let i = 4; i < 8; i += 1) {
      t.addNote({ midi: 67 + (i % 2), ticks: i * ppq, durationTicks: 456, velocity: 0.7 })
    }
    // One accented + staccato note to test DTD ordering with technical/fingering
    t.addNote({ midi: 72, ticks: 8 * ppq, durationTicks: 150, velocity: 120 / 127 })
    for (let i = 9; i < 13; i += 1) {
      t.addNote({ midi: 64 + (i % 3), ticks: i * ppq, durationTicks: 456, velocity: 0.65 })
    }
  })

  const source = createSheetSource(buffer)
  const plans = createVoicePlans(source)
  const xml = buildMusicXmlFromVoicePlans(source, plans)
  assert.equal((xml.match(/<slur type="start" number="1"\/>/g) || []).length, 1)
  assert.equal((xml.match(/<slur type="stop" number="1"\/>/g) || []).length, 1)

  const labeled = rewriteMusicXmlWithNoteLabels(xml, 'english')
  // Verify strict DTD order inside every <notations> block:
  // tied -> slur -> tuplet -> technical -> articulations -> arpeggiate
  const order = ['tied', 'slur', 'tuplet', 'technical', 'articulations', 'arpeggiate']
  for (const m of labeled.matchAll(/<notations\b[^>]*>([\s\S]*?)<\/notations>/gi)) {
    const body = m[1]
    const tags = [...body.matchAll(/<([a-z-]+)\b/gi)]
      .map(t => t[1].toLowerCase())
      .filter(t => order.includes(t))
    for (let i = 1; i < tags.length; i += 1) {
      assert.ok(
        order.indexOf(tags[i]) >= order.indexOf(tags[i - 1]),
        `Out-of-order <notations> children: ${tags.join(' -> ')} in ${body}`,
      )
    }
  }
})

test('applyMusicXmlExportMetadata embeds pianogame.vercel.app copyright domain', () => {
  const xml = buildMusicXmlFromVoicePlans(makeModel(), [
    {
      id: 1,
      staff: 1,
      clef: 'treble',
      name: 'RH',
      channel: 0,
      program: 0,
      events: [{ startTick: 0, endTick: 1920, channel: 0, velocity: 80, pitches: [60], sourceTrackIndexes: [0] }],
      controls: [],
      programs: [],
      pitchBends: [],
    },
  ])
  const exported = applyMusicXmlExportMetadata(xml, 'Test Song')
  assert.match(exported, /<creator type="arranger">manh9011<\/creator>/)
  assert.match(exported, /<rights>pianogame\.vercel\.app<\/rights>/)
  assert.doesNotMatch(exported, /pianogame\.vercel\.io/)
})

test('assigns two high-register piano tracks to separate grand-staff staves', () => {
  const ppq = 480
  const buffer = buildMidiBuffer((midi) => {
    // Track 0: high register (avgPitch ~85, like La Campanella RH)
    const rh = midi.addTrack()
    rh.name = 'Piano'
    const rhPitches = [84, 86, 87, 83, 84, 87, 86, 84]
    rhPitches.forEach((p, i) => {
      rh.addNote({ midi: p, ticks: i * ppq, durationTicks: ppq - 20, velocity: 0.75 })
    })

    // Track 1: also above middle C on average (avgPitch ~62, like La Campanella LH)
    const lh = midi.addTrack()
    lh.name = 'Piano'
    const lhPitches = [60, 62, 64, 62, 60, 63, 62, 63]
    lhPitches.forEach((p, i) => {
      lh.addNote({ midi: p, ticks: i * ppq, durationTicks: ppq - 20, velocity: 0.7 })
    })
  })

  const source = createSheetSource(buffer)
  const plans = createVoicePlans(source)
  const staff1Plans = plans.filter(p => p.staff === 1)
  const staff2Plans = plans.filter(p => p.staff === 2)
  assert.ok(staff1Plans.length > 0, 'expected voice plans on staff 1')
  assert.ok(staff2Plans.length > 0, 'expected voice plans on staff 2')
  assert.ok(staff1Plans.every(p => p.clef === 'treble'))
  assert.ok(staff2Plans.every(p => p.clef === 'bass'))
  assert.ok(staff1Plans.every(p => p.events.every(e => e.sourceTrackIndexes.every(idx => idx === 0))))
  assert.ok(staff2Plans.every(p => p.events.every(e => e.sourceTrackIndexes.every(idx => idx === 1))))

  const xml = buildMusicXmlFromVoicePlans(source, plans)
  assert.match(xml, /<group-symbol>brace<\/group-symbol>/)
  assert.match(xml, /<part id="P1">/)
  assert.match(xml, /<part id="P2">/)
  assert.match(xml, /<clef><sign>G<\/sign><line>2<\/line><\/clef>/)
  assert.match(xml, /<clef><sign>F<\/sign><line>4<\/line><\/clef>/)
})

test('emits double barline (light-light) before key signature changes with different fifths', () => {
  const model = makeModel({
    keySignatures: [
      { tick: 0, key: 'C', scale: 'major' },      // 0 fifths (m1)
      { tick: 1920, key: 'Db', scale: 'major' },  // -5 fifths (m2) -> double barline at end of m1
      { tick: 3840, key: 'C', scale: 'major' },   // 0 fifths (m3) -> double barline at end of m2
      { tick: 5760, key: 'a', scale: 'minor' },   // 0 fifths (m4) -> same fifths, NO double barline at end of m3
    ],
  })
  const plans: SheetVoicePlan[] = [
    {
      id: 1,
      staff: 1,
      clef: 'treble',
      name: 'RH Voice 1',
      channel: 0,
      program: 0,
      events: [
        { startTick: 0, endTick: 1920, channel: 0, velocity: 80, pitches: [60], sourceTrackIndexes: [0] },
        { startTick: 1920, endTick: 3840, channel: 0, velocity: 80, pitches: [61], sourceTrackIndexes: [0] },
        { startTick: 3840, endTick: 5760, channel: 0, velocity: 80, pitches: [60], sourceTrackIndexes: [0] },
        { startTick: 5760, endTick: 7680, channel: 0, velocity: 80, pitches: [69], sourceTrackIndexes: [0] },
      ],
      controls: [],
      programs: [],
      pitchBends: [],
    },
    {
      id: 1,
      staff: 2,
      clef: 'bass',
      name: 'LH Voice 1',
      channel: 0,
      program: 0,
      events: [
        { startTick: 0, endTick: 1920, channel: 0, velocity: 75, pitches: [48], sourceTrackIndexes: [1] },
        { startTick: 1920, endTick: 3840, channel: 0, velocity: 75, pitches: [49], sourceTrackIndexes: [1] },
        { startTick: 3840, endTick: 5760, channel: 0, velocity: 75, pitches: [48], sourceTrackIndexes: [1] },
        { startTick: 5760, endTick: 7680, channel: 0, velocity: 75, pitches: [45], sourceTrackIndexes: [1] },
      ],
      controls: [],
      programs: [],
      pitchBends: [],
    },
  ]

  const xml = buildMusicXmlFromVoicePlans(model, plans)
  const parts = [...xml.matchAll(/<part id="P([12])">([\s\S]*?)<\/part>/g)]
  assert.equal(parts.length, 2)
  for (const part of parts) {
    const measures = [...part[2].matchAll(/<measure number="(\d+)">([\s\S]*?)<\/measure>/g)]
    assert.equal(measures.length, 4)
    assert.match(measures[0][2], /<barline location="right"><bar-style>light-light<\/bar-style><\/barline>$/)
    assert.match(measures[1][2], /<barline location="right"><bar-style>light-light<\/bar-style><\/barline>$/)
    assert.doesNotMatch(measures[2][2], /light-light/)
    assert.match(measures[3][2], /<barline location="right"><bar-style>light-heavy<\/bar-style><\/barline>$/)
  }
})

test('spellPitch preserves exact MIDI pitch across all 128 MIDI notes and 15 key signatures including Cb/B# boundaries', () => {
  for (let fifths = -7; fifths <= 7; fifths += 1) {
    for (let midi = 0; midi <= 127; midi += 1) {
      const spelled = spellPitch(midi, fifths)
      assert.equal(
        spelledPitchToMidi(spelled),
        midi,
        `pitch round-trip failed for midi=${midi}, fifths=${fifths}: got ${spelled.step}${spelled.alter}@${spelled.octave}`,
      )
    }
  }

  assert.deepEqual(spellPitch(59, -5), { step: 'C', alter: -1, octave: 4 }) // Cb4 = MIDI 59 (not Cb3)
  assert.deepEqual(spellPitch(60, 6), { step: 'B', alter: 1, octave: 3 }) // B#3 = MIDI 60 (not B#4)
  assert.deepEqual(spellPitch(60, -7), { step: 'D', alter: -2, octave: 4 }) // Dbb4 = MIDI 60
  assert.deepEqual(spellPitch(64, -5), { step: 'F', alter: -1, octave: 4 }) // Fb4 = MIDI 64
  assert.deepEqual(spellPitch(65, 5), { step: 'E', alter: 1, octave: 4 }) // E#4 = MIDI 65
})

test('emitted MusicXML preserves exact octave for Cb in Db major and B# in F# major', () => {
  const STEPS: Record<string, number> = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 }
  const parseXmlMidis = (xml: string): number[] =>
    [...xml.matchAll(/<pitch><step>([A-G])<\/step>(?:<alter>(-?\d+)<\/alter>)?<octave>(-?\d+)<\/octave><\/pitch>/gi)]
      .map(m => (Number(m[3]) + 1) * 12 + STEPS[m[1]] + (m[2] ? Number(m[2]) : 0))

  const dbModel = makeModel({
    keySignatures: [{ tick: 0, key: 'Db', scale: 'major' }],
  })
  const dbPlans: SheetVoicePlan[] = [
    {
      id: 1,
      staff: 1,
      clef: 'treble',
      name: 'RH Voice 1',
      channel: 0,
      program: 0,
      events: [
        { startTick: 0, endTick: 1920, channel: 0, velocity: 85, pitches: [59, 63, 66, 70], sourceTrackIndexes: [0] },
      ],
      controls: [],
      programs: [],
      pitchBends: [],
    },
  ]
  const dbXml = buildMusicXmlFromVoicePlans(dbModel, dbPlans)
  assert.match(dbXml, /<pitch><step>C<\/step><alter>-1<\/alter><octave>4<\/octave><\/pitch>/)
  assert.deepEqual(parseXmlMidis(dbXml), [59, 63, 66, 70])

  const fsModel = makeModel({
    keySignatures: [{ tick: 0, key: 'F#', scale: 'major' }],
  })
  const fsPlans: SheetVoicePlan[] = [
    {
      id: 1,
      staff: 1,
      clef: 'treble',
      name: 'RH Voice 1',
      channel: 0,
      program: 0,
      events: [
        { startTick: 0, endTick: 1920, channel: 0, velocity: 85, pitches: [60, 64, 67], sourceTrackIndexes: [0] },
      ],
      controls: [],
      programs: [],
      pitchBends: [],
    },
  ]
  const fsXml = buildMusicXmlFromVoicePlans(fsModel, fsPlans)
  assert.match(fsXml, /<pitch><step>B<\/step><alter>1<\/alter><octave>3<\/octave><\/pitch>/)
  assert.deepEqual(parseXmlMidis(fsXml), [60, 64, 67])
})

test('quantizes 8-note 32nd-note runs into a single voice with 4+4 secondary beaming', () => {
  const buf = buildMidiBuffer((midi, ppq) => {
    const track = midi.addTrack()
    // Slightly humanized 32nd-note scale across beat 1 (ppq=480, ideal slot = 60 ticks)
    const offsets = [0, 58, 118, 177, 238, 297, 357, 416]
    const pitches = [60, 62, 64, 65, 67, 69, 71, 72]
    for (let i = 0; i < offsets.length; i += 1) {
      track.addNote({ midi: pitches[i], ticks: offsets[i], durationTicks: 54, velocity: 0.78 })
    }
    track.addNote({ midi: 74, ticks: ppq, durationTicks: ppq * 3, velocity: 0.8 })
  })

  const source = createSheetSource(buf)
  const plans = createVoicePlans(source)
  const rhPlans = plans.filter(p => p.staff === 1)
  assert.equal(rhPlans.length, 1, '32nd-note run must stay in 1 single voice without jumping voices')

  const xml = buildMusicXmlFromVoicePlans(source, plans)
  assertMeasureDurationInvariant(xml, [96])
  const pitched = [...xml.matchAll(/<note\b[^>]*>([\s\S]*?)<\/note>/gi)]
    .map(m => m[1])
    .filter(n => !/<rest\b/.test(n))
  assert.equal(pitched.length, 9)

  for (let i = 0; i < 8; i += 1) {
    assert.match(pitched[i], /<duration>3<\/duration>/)
    assert.match(pitched[i], /<type>32nd<\/type>/)
  }

  // Primary beam 1 stays connected across all 8 thirty-second notes
  assert.match(pitched[0], /<beam number="1">begin<\/beam><beam number="2">begin<\/beam><beam number="3">begin<\/beam>/)
  assert.match(pitched[3], /<beam number="1">continue<\/beam><beam number="2">end<\/beam><beam number="3">end<\/beam>/)
  assert.match(pitched[4], /<beam number="1">continue<\/beam><beam number="2">begin<\/beam><beam number="3">begin<\/beam>/)
  assert.match(pitched[7], /<beam number="1">end<\/beam><beam number="2">end<\/beam><beam number="3">end<\/beam>/)
})

test('preserves mixed 16th/32nd and dotted-16th/32nd rhythms in one voice without grace-note swallowing', () => {
  const buf = buildMidiBuffer((midi, ppq) => {
    const track = midi.addTrack()
    // Beat 1: [0, 0.25, 0.5, 0.75, 0.875] -> 16th, 16th, 16th, 32nd, 32nd
    track.addNote({ midi: 60, ticks: 0, durationTicks: 115, velocity: 0.75 })
    track.addNote({ midi: 62, ticks: 120, durationTicks: 115, velocity: 0.75 })
    track.addNote({ midi: 64, ticks: 240, durationTicks: 115, velocity: 0.75 })
    track.addNote({ midi: 65, ticks: 360, durationTicks: 55, velocity: 0.75 })
    track.addNote({ midi: 67, ticks: 420, durationTicks: 55, velocity: 0.75 })
    // Beat 2: dotted-16th + 32nd + eighth ([0, 0.375, 0.5])
    track.addNote({ midi: 69, ticks: ppq, durationTicks: 175, velocity: 0.78 })
    track.addNote({ midi: 71, ticks: ppq + 180, durationTicks: 55, velocity: 0.78 })
    track.addNote({ midi: 72, ticks: ppq + 240, durationTicks: 230, velocity: 0.8 })
    // Beats 3-4: half note
    track.addNote({ midi: 74, ticks: ppq * 2, durationTicks: ppq * 2, velocity: 0.8 })
  })

  const source = createSheetSource(buf)
  const plans = createVoicePlans(source)
  const rhPlans = plans.filter(p => p.staff === 1)
  assert.equal(rhPlans.length, 1, 'mixed 16th/32nd rhythm must stay in 1 voice')

  const xml = buildMusicXmlFromVoicePlans(source, plans)
  assertMeasureDurationInvariant(xml, [96])
  assert.doesNotMatch(xml, /<grace\b/)
  const pitched = [...xml.matchAll(/<note\b[^>]*>([\s\S]*?)<\/note>/gi)]
    .map(m => m[1])
    .filter(n => !/<rest\b/.test(n))
  assert.equal(pitched.length, 9)
  assert.match(pitched[3], /<type>32nd<\/type>/)
  assert.match(pitched[4], /<type>32nd<\/type>/)
  assert.match(pitched[5], /<type>16th<\/type><dot\/>/)
  assert.match(pitched[6], /<type>32nd<\/type>/)
})

test('does not over-quantize humanized straight 16ths into 32nd notes', () => {
  const buf = buildMidiBuffer((midi, ppq) => {
    const track = midi.addTrack()
    // Slightly swung/humanized straight 16ths (0, 0.27, 0.49, 0.77)
    const ticks = [0, 130, 235, 370]
    const pitches = [60, 62, 64, 65]
    for (let i = 0; i < ticks.length; i += 1) {
      track.addNote({ midi: pitches[i], ticks: ticks[i], durationTicks: 100, velocity: 0.75 })
    }
    track.addNote({ midi: 67, ticks: ppq, durationTicks: ppq * 3, velocity: 0.8 })
  })

  const source = createSheetSource(buf)
  const xml = buildMusicXmlFromVoicePlans(source, createVoicePlans(source))
  assertMeasureDurationInvariant(xml, [96])
  assert.doesNotMatch(xml, /<type>32nd<\/type>/)
  assert.equal((xml.match(/<type>16th<\/type>/g) ?? []).length, 4)
})

function extractPartXml(xml: string, partId: string): string {
  const match = xml.match(new RegExp(`<part id="${partId}">([\\s\\S]*?)<\\/part>`))
  assert.ok(match, `expected part ${partId}`)
  return match[1]
}

function extractPitchMidis(xml: string): number[] {
  const stepToSemitone: Record<string, number> = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 }
  return [...xml.matchAll(/<pitch><step>([A-G])<\/step>(?:<alter>(-?\d+)<\/alter>)?<octave>(-?\d+)<\/octave><\/pitch>/g)]
    .map(m => (Number(m[3]) + 1) * 12 + stepToSemitone[m[1]] + (m[2] ? Number(m[2]) : 0))
}

function assertBalancedOctaveShifts(partXml: string, label: string): void {
  const tokens = [...partXml.matchAll(/<clef><sign>([GF])<\/sign><line>(\d)<\/line><\/clef>|<direction(?:\s+placement="(above|below)")?><direction-type><octave-shift type="(down|up|stop)" size="8" number="1"\/><\/direction-type><staff>1<\/staff><\/direction>/g)]
  let openCount = 0
  let starts = 0
  let stops = 0
  for (const tok of tokens) {
    if (tok[1]) {
      assert.equal(openCount, 0, `${label}: octave-shift must be closed before clef change`)
    } else if (tok[4] === 'down' || tok[4] === 'up') {
      assert.equal(openCount, 0, `${label}: nested octave-shift start without stop`)
      openCount += 1
      starts += 1
    } else if (tok[4] === 'stop') {
      assert.equal(openCount, 1, `${label}: octave-shift stop without active start`)
      openCount -= 1
      stops += 1
    }
  }
  assert.equal(openCount, 0, `${label}: octave-shift left open at end of part`)
  assert.equal(starts, stops, `${label}: mismatched octave-shift start/stop counts`)
}

test('switches LH clef from bass to treble for sustained high passage and back', () => {
  const ppq = 480
  const events: SheetVoicePlan['events'] = []
  const expectedPitches: number[] = []
  // 2 bars low bass (C3=48), 4 bars high LH (G4=67..E5=76), 2 bars low bass (C3=48)
  const barPitches = [
    [48, 48, 48, 48],
    [48, 48, 48, 48],
    [67, 69, 71, 72],
    [74, 72, 71, 69],
    [67, 72, 74, 76],
    [74, 72, 69, 67],
    [48, 48, 48, 48],
    [48, 48, 48, 48],
  ]
  for (let b = 0; b < barPitches.length; b += 1) {
    for (let i = 0; i < 4; i += 1) {
      const pitch = barPitches[b][i]
      events.push({ startTick: (b * 4 + i) * ppq, endTick: (b * 4 + i + 1) * ppq, channel: 0, velocity: 75, pitches: [pitch], sourceTrackIndexes: [1] })
      expectedPitches.push(pitch)
    }
  }
  const xml = buildMusicXmlFromVoicePlans(makeModel(), [
    {
      id: 1,
      staff: 1,
      clef: 'treble',
      name: 'RH',
      channel: 0,
      program: 0,
      events: barPitches.map((_, b) => ({ startTick: b * 4 * ppq, endTick: (b + 1) * 4 * ppq, channel: 0, velocity: 80, pitches: [72], sourceTrackIndexes: [0] })),
      controls: [],
      programs: [],
      pitchBends: [],
    },
    { id: 1, staff: 2, clef: 'bass', name: 'LH', channel: 0, program: 0, events, controls: [], programs: [], pitchBends: [] },
  ])

  const p2 = extractPartXml(xml, 'P2')
  const clefs = [...p2.matchAll(/<clef><sign>([GF])<\/sign><line>(\d)<\/line><\/clef>/g)].map(m => `${m[1]}${m[2]}`)
  assert.deepEqual(clefs, ['F4', 'G2', 'F4'])
  assert.equal((p2.match(/<octave-shift\b/g) ?? []).length, 0)
  assert.deepEqual(extractPitchMidis(p2), expectedPitches)
  assertMeasureDurationInvariant(xml, Array(8).fill(96))
})

test('switches RH clef from treble to bass for sustained low passage and back', () => {
  const ppq = 480
  const events: SheetVoicePlan['events'] = []
  const expectedPitches: number[] = []
  // 2 bars C5 (72), 4 bars low RH (G2=43..E3=52), 2 bars C5 (72)
  const barPitches = [
    [72, 72, 72, 72],
    [72, 72, 72, 72],
    [43, 45, 47, 48],
    [50, 48, 47, 45],
    [43, 48, 50, 52],
    [50, 48, 45, 43],
    [72, 72, 72, 72],
    [72, 72, 72, 72],
  ]
  for (let b = 0; b < barPitches.length; b += 1) {
    for (let i = 0; i < 4; i += 1) {
      const pitch = barPitches[b][i]
      events.push({ startTick: (b * 4 + i) * ppq, endTick: (b * 4 + i + 1) * ppq, channel: 0, velocity: 80, pitches: [pitch], sourceTrackIndexes: [0] })
      expectedPitches.push(pitch)
    }
  }
  const xml = buildMusicXmlFromVoicePlans(makeModel(), [
    { id: 1, staff: 1, clef: 'treble', name: 'RH', channel: 0, program: 0, events, controls: [], programs: [], pitchBends: [] },
    {
      id: 1,
      staff: 2,
      clef: 'bass',
      name: 'LH',
      channel: 0,
      program: 0,
      events: barPitches.map((_, b) => ({ startTick: b * 4 * ppq, endTick: (b + 1) * 4 * ppq, channel: 0, velocity: 75, pitches: [48], sourceTrackIndexes: [1] })),
      controls: [],
      programs: [],
      pitchBends: [],
    },
  ])

  const p1 = extractPartXml(xml, 'P1')
  const clefs = [...p1.matchAll(/<clef><sign>([GF])<\/sign><line>(\d)<\/line><\/clef>/g)].map(m => `${m[1]}${m[2]}`)
  assert.deepEqual(clefs, ['G2', 'F4', 'G2'])
  assert.equal((p1.match(/<octave-shift\b/g) ?? []).length, 0)
  assert.deepEqual(extractPitchMidis(p1), expectedPitches)
  assertMeasureDurationInvariant(xml, Array(8).fill(96))
})

test('uses 8va instead of clef switch for short localized high excursion in LH', () => {
  const ppq = 480
  const events: SheetVoicePlan['events'] = []
  const expectedPitches: number[] = []
  // 2 bars C3, 1 bar with 3 high notes (B4=71, C5=72, D5=74) + rest/low, 2 bars C3
  const seq = [
    48, 48, 48, 48,
    48, 48, 48, 48,
    71, 72, 74, 48,
    48, 48, 48, 48,
    48, 48, 48, 48,
  ]
  seq.forEach((pitch, idx) => {
    events.push({ startTick: idx * ppq, endTick: (idx + 1) * ppq, channel: 0, velocity: 75, pitches: [pitch], sourceTrackIndexes: [1] })
    expectedPitches.push(pitch)
  })
  const xml = buildMusicXmlFromVoicePlans(makeModel(), [
    { id: 1, staff: 2, clef: 'bass', name: 'LH', channel: 0, program: 0, events, controls: [], programs: [], pitchBends: [] },
  ])

  const p2 = extractPartXml(xml, 'P2')
  assert.equal((p2.match(/<clef>/g) ?? []).length, 1, 'should not switch clef for 3 localized notes')
  assert.match(p2, /<direction placement="above"><direction-type><octave-shift type="down" size="8" number="1"\/><\/direction-type><staff>1<\/staff><\/direction>/)
  assert.match(p2, /<direction><direction-type><octave-shift type="stop" size="8" number="1"\/><\/direction-type><staff>1<\/staff><\/direction>/)
  assertBalancedOctaveShifts(p2, 'P2 localized 8va')
  assert.deepEqual(extractPitchMidis(p2), expectedPitches)
  assertMeasureDurationInvariant(xml, Array(5).fill(96))
})

test('emits 8va for high treble passage while preserving true sounding MIDI pitch', () => {
  const ppq = 480
  const pitches = [60, 64, 67, 72, 88, 91, 93, 96, 95, 91, 88, 84, 72, 67, 64, 60]
  const events: SheetVoicePlan['events'] = pitches.map((pitch, idx) => ({
    startTick: idx * ppq,
    endTick: (idx + 1) * ppq,
    channel: 0,
    velocity: 85,
    pitches: [pitch],
    sourceTrackIndexes: [0],
  }))
  const xml = buildMusicXmlFromVoicePlans(makeModel(), [
    { id: 1, staff: 1, clef: 'treble', name: 'RH', channel: 0, program: 0, events, controls: [], programs: [], pitchBends: [] },
  ])

  const p1 = extractPartXml(xml, 'P1')
  assert.equal((p1.match(/<clef>/g) ?? []).length, 1)
  assert.match(p1, /<direction placement="above"><direction-type><octave-shift type="down" size="8" number="1"\/><\/direction-type><staff>1<\/staff><\/direction>/)
  assertBalancedOctaveShifts(p1, 'P1 8va')
  assert.deepEqual(extractPitchMidis(p1), pitches)
  assertMeasureDurationInvariant(xml, Array(4).fill(96))
})

test('emits 8ba for deep bass passage while preserving true sounding MIDI pitch', () => {
  const ppq = 480
  const pitches = [48, 45, 43, 40, 36, 33, 31, 29, 31, 33, 36, 40, 43, 45, 48, 48]
  const events: SheetVoicePlan['events'] = pitches.map((pitch, idx) => ({
    startTick: idx * ppq,
    endTick: (idx + 1) * ppq,
    channel: 0,
    velocity: 80,
    pitches: [pitch],
    sourceTrackIndexes: [0],
  }))
  const xml = buildMusicXmlFromVoicePlans(makeModel(), [
    { id: 1, staff: 2, clef: 'bass', name: 'LH', channel: 0, program: 0, events, controls: [], programs: [], pitchBends: [] },
  ])

  const p2 = extractPartXml(xml, 'P2')
  assert.equal((p2.match(/<clef>/g) ?? []).length, 1)
  assert.match(p2, /<direction placement="below"><direction-type><octave-shift type="up" size="8" number="1"\/><\/direction-type><staff>1<\/staff><\/direction>/)
  assertBalancedOctaveShifts(p2, 'P2 8ba')
  assert.deepEqual(extractPitchMidis(p2), pitches)
  assertMeasureDurationInvariant(xml, Array(4).fill(96))
})

test('closes open octave-shift before a clef change and at end of piece', () => {
  const ppq = 480
  // RH plays 2 bars high (E6..C7 -> 8va), then 3 bars low (G2..C3 -> bass clef)
  const barPitches = [
    [88, 91, 93, 96],
    [95, 93, 91, 88],
    [43, 45, 47, 48],
    [45, 43, 40, 43],
    [48, 47, 45, 43],
  ]
  const events: SheetVoicePlan['events'] = []
  const expectedPitches: number[] = []
  for (let b = 0; b < barPitches.length; b += 1) {
    for (let i = 0; i < 4; i += 1) {
      const pitch = barPitches[b][i]
      events.push({ startTick: (b * 4 + i) * ppq, endTick: (b * 4 + i + 1) * ppq, channel: 0, velocity: 82, pitches: [pitch], sourceTrackIndexes: [0] })
      expectedPitches.push(pitch)
    }
  }
  const xml = buildMusicXmlFromVoicePlans(makeModel(), [
    { id: 1, staff: 1, clef: 'treble', name: 'RH', channel: 0, program: 0, events, controls: [], programs: [], pitchBends: [] },
  ])

  const p1 = extractPartXml(xml, 'P1')
  const clefs = [...p1.matchAll(/<clef><sign>([GF])<\/sign><line>(\d)<\/line><\/clef>/g)].map(m => `${m[1]}${m[2]}`)
  assert.deepEqual(clefs, ['G2', 'F4'])
  assert.match(p1, /<octave-shift type="down" size="8" number="1"\/>/)
  assertBalancedOctaveShifts(p1, 'P1 8va then bass clef')
  assert.deepEqual(extractPitchMidis(p1), expectedPitches)
  assertMeasureDurationInvariant(xml, Array(5).fill(96))
})

test('keeps full-bar and half-bar sustained/arpeggiated chords intact in 12/8 while splitting non-compound durations', () => {
  const ppq = 480
  const barTicks = ppq * 6 // 12/8 = 6 quarter notes = 144 units
  const model = makeModel({ timeSignatures: [{ tick: 0, numerator: 12, denominator: 8 }] })

  // Busy RH eighth notes in every bar to ensure compound-meter rules still avoid unnecessary ties
  const rhEvents: SheetVoicePlan['events'] = []
  for (let bar = 0; bar < 4; bar += 1) {
    const base = bar * barTicks
    for (let i = 0; i < 12; i += 1) {
      rhEvents.push({
        startTick: base + i * (ppq / 2),
        endTick: base + (i + 1) * (ppq / 2),
        channel: 0,
        velocity: 80,
        pitches: [77 + (i % 3)],
        sourceTrackIndexes: [0],
      })
    }
  }

  const lhEvents: SheetVoicePlan['events'] = [
    // Bar 1: full-bar arpeggiated chord (0..144 units) -> 1 dotted whole, 0 ties
    { startTick: 0, endTick: barTicks, channel: 0, velocity: 78, pitches: [42, 44, 49], arpeggiate: 'up', sourceTrackIndexes: [1] },
    // Bar 2: two half-bar chords (0..72, 72..144) -> 2 dotted halves, 0 ties
    { startTick: barTicks, endTick: barTicks + ppq * 3, channel: 0, velocity: 78, pitches: [42, 46, 48], arpeggiate: 'up', sourceTrackIndexes: [1] },
    { startTick: barTicks + ppq * 3, endTick: barTicks * 2, channel: 0, velocity: 78, pitches: [41, 46, 48], arpeggiate: 'up', sourceTrackIndexes: [1] },
    // Bar 3: 3 compound beats (0..108 units) -> splits at midpoint 72 into dotted half + dotted quarter + dotted quarter rest
    { startTick: barTicks * 2, endTick: barTicks * 2 + ppq * 4.5, channel: 0, velocity: 78, pitches: [44], sourceTrackIndexes: [1] },
    // Bar 4: non-compound-aligned 4 eighths (0..48 units) -> splits at compound beat 2 (36) into dotted quarter + eighth
    { startTick: barTicks * 3, endTick: barTicks * 3 + ppq * 2, channel: 0, velocity: 78, pitches: [44], sourceTrackIndexes: [1] },
  ]

  const xml = buildMusicXmlFromVoicePlans(model, [
    { id: 1, staff: 1, clef: 'treble', name: 'RH', channel: 0, program: 0, events: rhEvents, controls: [], programs: [], pitchBends: [] },
    { id: 1, staff: 2, clef: 'bass', name: 'LH', channel: 0, program: 0, events: lhEvents, controls: [], programs: [], pitchBends: [] },
  ])
  assertMeasureDurationInvariant(xml, [144, 144, 144, 144])

  const p2 = extractPartXml(xml, 'P2')
  const p2Measures = [...p2.matchAll(/<measure\b[^>]*>([\s\S]*?)<\/measure>/gi)].map(m => m[1])
  const summarizePrimary = (measureXml: string) =>
    [...measureXml.matchAll(/<note\b[^>]*>([\s\S]*?)<\/note>/gi)]
      .filter(n => !/<chord\s*\/>/.test(n[1]))
      .map(n => {
        const isRest = /<rest\b/.test(n[1])
        const dur = n[1].match(/<duration>(\d+)<\/duration>/)?.[1]
        const type = n[1].match(/<type>([^<]+)<\/type>/)?.[1]
        const dot = /<dot\/>/.test(n[1]) ? '.' : ''
        const ties = [...n[1].matchAll(/<tie type="([^"]+)"\/>/g)].map(t => t[1]).join('+')
        const arp = /<arpeggiate\b/.test(n[1]) ? 'ARP' : ''
        return `${isRest ? 'R' : 'N'}:${type}${dot}(${dur})${ties ? `[${ties}]` : ''}${arp}`
      })

  assert.deepEqual(summarizePrimary(p2Measures[0]), ['N:whole.(144)ARP'])
  assert.deepEqual(summarizePrimary(p2Measures[1]), ['N:half.(72)ARP', 'N:half.(72)ARP'])
  assert.deepEqual(summarizePrimary(p2Measures[2]), ['N:half.(72)[start]', 'N:quarter.(36)[stop]', 'R:quarter.(36)'])
  assert.deepEqual(summarizePrimary(p2Measures[3]), ['N:quarter.(36)[start]', 'N:eighth(12)[stop]', 'R:quarter(24)', 'R:half.(72)'])
})

test('preserves clean compound durations in 9/8 and 6/8', () => {
  const ppq = 480
  const summarizePrimary = (measureXml: string) =>
    [...measureXml.matchAll(/<note\b[^>]*>([\s\S]*?)<\/note>/gi)]
      .filter(n => !/<chord\s*\/>/.test(n[1]))
      .map(n => {
        const isRest = /<rest\b/.test(n[1])
        const dur = n[1].match(/<duration>(\d+)<\/duration>/)?.[1]
        const type = n[1].match(/<type>([^<]+)<\/type>/)?.[1]
        const dot = /<dot\/>/.test(n[1]) ? '.' : ''
        const ties = [...n[1].matchAll(/<tie type="([^"]+)"\/>/g)].map(t => t[1]).join('+')
        return `${isRest ? 'R' : 'N'}:${type}${dot}(${dur})${ties ? `[${ties}]` : ''}`
      })

  // 9/8 (108 units/bar): bar 1 full-bar (0..108 -> 72+36), bar 2 beats 1-2 (0..72 -> 72) + rest (36)
  const bar98 = ppq * 4.5
  const xml98 = buildMusicXmlFromVoicePlans(
    makeModel({ timeSignatures: [{ tick: 0, numerator: 9, denominator: 8 }] }),
    [{
      id: 1, staff: 1, clef: 'treble', name: 'RH', channel: 0, program: 0,
      events: [
        { startTick: 0, endTick: bar98, channel: 0, velocity: 80, pitches: [60], sourceTrackIndexes: [0] },
        { startTick: bar98, endTick: bar98 + ppq * 3, channel: 0, velocity: 80, pitches: [62], sourceTrackIndexes: [0] },
      ],
      controls: [], programs: [], pitchBends: [],
    }],
  )
  assertMeasureDurationInvariant(xml98, [108, 108])
  const m98 = [...extractPartXml(xml98, 'P1').matchAll(/<measure\b[^>]*>([\s\S]*?)<\/measure>/gi)].map(m => m[1])
  assert.deepEqual(summarizePrimary(m98[0]), ['N:half.(72)[start]', 'N:quarter.(36)[stop]'])
  assert.deepEqual(summarizePrimary(m98[1]), ['N:half.(72)', 'R:quarter.(36)'])

  // 6/8 (72 units/bar): full-bar stays single dotted half with 0 ties
  const bar68 = ppq * 3
  const xml68 = buildMusicXmlFromVoicePlans(
    makeModel({ timeSignatures: [{ tick: 0, numerator: 6, denominator: 8 }] }),
    [{
      id: 1, staff: 1, clef: 'treble', name: 'RH', channel: 0, program: 0,
      events: [{ startTick: 0, endTick: bar68, channel: 0, velocity: 80, pitches: [64], sourceTrackIndexes: [0] }],
      controls: [], programs: [], pitchBends: [],
    }],
  )
  assertMeasureDurationInvariant(xml68, [72])
  const m68 = [...extractPartXml(xml68, 'P1').matchAll(/<measure\b[^>]*>([\s\S]*?)<\/measure>/gi)].map(m => m[1])
  assert.deepEqual(summarizePrimary(m68[0]), ['N:half.(72)'])
})

test('infers lead-sheet <harmony> chords on Part 1 when a MIDI has no chord track', () => {
  const buffer = buildMidiBuffer((midi, ppq) => {
    const piano = midi.addTrack()
    piano.name = 'Piano'
    const bars: number[][] = [
      [48, 55, 60, 64, 67], // C
      [45, 52, 57, 60, 64], // Am
      [41, 48, 53, 57, 60], // F
      [43, 50, 55, 59, 62], // G
    ]
    bars.forEach((pitches, bar) => {
      const start = bar * ppq * 4
      for (const p of pitches) {
        piano.addNote({ midi: p, ticks: start, durationTicks: ppq * 4, velocity: 0.72 })
      }
    })
  })
  const source = createSheetSource(buffer)
  assert.ok((source.harmonies ?? []).length >= 4)
  assert.deepEqual(source.harmonies!.map(h => h.symbol), ['C', 'Am', 'F', 'G'])

  const plans = createVoicePlans(source)
  const xml = buildMusicXmlFromVoicePlans(source, plans)
  const [p1, p2] = [...xml.matchAll(/<part\b[^>]*>([\s\S]*?)<\/part>/gi)].map(m => m[1])
  assert.match(p1, /<harmony placement="above"><root><root-step>C<\/root-step><\/root><kind text="">major<\/kind><\/harmony>/)
  assert.match(p1, /<harmony placement="above"><root><root-step>A<\/root-step><\/root><kind text="m">minor<\/kind><\/harmony>/)
  assert.match(p1, /<harmony placement="above"><root><root-step>F<\/root-step><\/root><kind text="">major<\/kind><\/harmony>/)
  assert.match(p1, /<harmony placement="above"><root><root-step>G<\/root-step><\/root><kind text="">major<\/kind><\/harmony>/)
  assert.doesNotMatch(p2, /<harmony\b/)
})
