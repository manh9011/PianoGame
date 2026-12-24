import type { Midi } from '@tonejs/midi'
import { parseMidi as parseRawMidi } from 'midi-file'
import { getInstrumentByProgram } from '../audio/gmInstrumentCatalog'
import { quantizeTempoTimeline } from '../sheet/sheetTempoQuantizer'
import type { TempoMeasureWindow } from '../sheet/sheetTempoQuantizer'
import { stripIllegalXmlChars } from '../sheet/xmlSanitize'
import type { MidiBookmarkEvent } from './midiTypes'

const DIVISIONS = 24
const DYNAMIC_LABELS = ['pp', 'p', 'mp', 'mf', 'f', 'ff'] as const
const BOILERPLATE_TEXT_RE = /^(created|generated|encoded|copyright|musescore|sibelius|finale|untitled|http|www\.)/i

interface MeasureWindow extends TempoMeasureWindow {
  index: number
  number: number
  startPulse: number
  endPulse: number
  durationPulses: number
}

function decodeMidiText(raw: string): string {
  let hasHighByte = false
  for (let i = 0; i < raw.length; i += 1) {
    const code = raw.charCodeAt(i)
    if (code > 0xff) return stripIllegalXmlChars(raw).trim()
    if (code >= 0x80) hasHighByte = true
  }
  if (!hasHighByte) return stripIllegalXmlChars(raw).trim()
  try {
    const bytes = new Uint8Array(raw.length)
    for (let i = 0; i < raw.length; i += 1) bytes[i] = raw.charCodeAt(i)
    return stripIllegalXmlChars(new TextDecoder('utf-8', { fatal: true }).decode(bytes)).trim()
  } catch {
    return stripIllegalXmlChars(raw).trim()
  }
}

function buildMeasureWindows(midi: Midi, durationPulse: number): MeasureWindow[] {
  const ppq = Math.max(1, midi.header.ppq || 480)
  const timeSigs = (midi.header.timeSignatures.length
    ? [...midi.header.timeSignatures]
    : [{ ticks: 0, timeSignature: [4, 4] }]
  )
    .map(ts => ({
      pulse: Math.max(0, Math.round(ts.ticks)),
      numerator: Math.max(1, Math.round(ts.timeSignature[0] || 4)),
      denominator: Math.max(1, Math.round(ts.timeSignature[1] || 4)),
    }))
    .sort((a, b) => a.pulse - b.pulse)

  const targetPulse = Math.max(durationPulse, ppq * 4)
  const windows: MeasureWindow[] = []
  let tsIdx = 0
  let num = timeSigs[0].numerator
  let den = timeSigs[0].denominator
  let startPulse = 0
  let startUnit = 0
  let index = 0

  while (startPulse < targetPulse) {
    while (tsIdx < timeSigs.length && timeSigs[tsIdx].pulse <= startPulse) {
      num = timeSigs[tsIdx].numerator
      den = timeSigs[tsIdx].denominator
      tsIdx += 1
    }
    const quarterBeats = num * (4 / Math.max(1, den))
    const durationPulses = Math.max(1, Math.round(ppq * quarterBeats))
    const durationUnits = Math.max(DIVISIONS, Math.round(DIVISIONS * quarterBeats))
    windows.push({
      index,
      number: index + 1,
      startPulse,
      endPulse: startPulse + durationPulses,
      durationPulses,
      startUnit,
      endUnit: startUnit + durationUnits,
      durationUnits,
    })
    startPulse += durationPulses
    startUnit += durationUnits
    index += 1
  }

  return windows
}

function findMeasureAt(windows: readonly MeasureWindow[], pulse: number): MeasureWindow {
  let lo = 0
  let hi = windows.length - 1
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1
    if (windows[mid].startPulse <= pulse) lo = mid
    else hi = mid - 1
  }
  return windows[lo]
}

function dynamicTierForVelocity(avgVelocity: number): number {
  if (avgVelocity < 40) return 0
  if (avgVelocity < 56) return 1
  if (avgVelocity < 72) return 2
  if (avgVelocity < 88) return 3
  if (avgVelocity < 104) return 4
  return 5
}

export function extractMidiAndMetadataBookmarks(
  buffer: ArrayBuffer,
  midi: Midi,
  durationPulse: number,
): MidiBookmarkEvent[] {
  const ppq = Math.max(1, midi.header.ppq || 480)
  const windows = buildMeasureWindows(midi, durationPulse)
  const totalEndUnit = windows[windows.length - 1]?.endUnit ?? DIVISIONS * 4
  const trackNames = new Set(
    midi.tracks
      .map(t => t.name?.trim().toLowerCase())
      .filter((name): name is string => Boolean(name)),
  )

  const midiMarkers: MidiBookmarkEvent[] = []
  const metadataCandidates: Array<{ event: MidiBookmarkEvent; priority: number }> = []

  // Scan raw MIDI tracks for markers, cue points, meaningful text, and mid-song program changes
  let raw: ReturnType<typeof parseRawMidi> | null = null
  try {
    raw = parseRawMidi(new Uint8Array(buffer))
  } catch {
    raw = null
  }

  const hasExplicitSectionLabels: boolean[] = [false]
  const rawProgramChanges: Array<{ pulse: number; program: number }> = []

  if (raw) {
    const totalMeasures = Math.max(1, windows.length)
    for (const track of raw.tracks) {
      let pulse = 0
      const trackTexts: Array<{ pulse: number; text: string }> = []
      const noteOnPulses: number[] = []
      const programEvents: Array<{ pulse: number; channel: number; programNumber: number }> = []

      for (const ev of track) {
        pulse += ev.deltaTime
        if (ev.type === 'marker') {
          const text = decodeMidiText(ev.text)
          if (text) {
            midiMarkers.push({ pulse, source: 'midiMarker', label: text, metaType: 'marker' })
            hasExplicitSectionLabels[0] = true
          }
        } else if (ev.type === 'cuePoint') {
          const text = decodeMidiText(ev.text)
          if (text && !text.startsWith('@') && !/^[/\\]/.test(text)) {
            metadataCandidates.push({
              event: { pulse, source: 'metadata', label: text, metaType: 'cuePoint' },
              priority: 3,
            })
            hasExplicitSectionLabels[0] = true
          }
        } else if (ev.type === 'text') {
          const text = decodeMidiText(ev.text)
          if (text) trackTexts.push({ pulse, text })
        } else if (ev.type === 'noteOn' && (ev.velocity ?? 0) > 0) {
          noteOnPulses.push(pulse)
        } else if (ev.type === 'programChange') {
          programEvents.push({ pulse, channel: ev.channel, programNumber: ev.programNumber })
        }
      }

      // Skip karaoke lyric tracks encoded as dense short text events
      if (trackTexts.length > 0) {
        const avgLen = trackTexts.reduce((sum, item) => sum + item.text.length, 0) / trackTexts.length
        const isKaraokeLike = trackTexts.length >= 4 && avgLen <= 12 && (trackTexts.length / totalMeasures) > 0.4
        if (!isKaraokeLike) {
          for (const item of trackTexts) {
            const { pulse: tPulse, text } = item
            if (text.startsWith('@') || /^[/\\]/.test(text)) continue
            if (tPulse === 0 && (BOILERPLATE_TEXT_RE.test(text) || trackNames.has(text.toLowerCase()))) continue
            if (text.length > 48) continue
            metadataCandidates.push({
              event: { pulse: tPulse, source: 'metadata', label: text, metaType: 'text' },
              priority: 3,
            })
            hasExplicitSectionLabels[0] = true
          }
        }
      }

      // Mid-song program changes on non-percussion tracks with subsequent notes
      if (noteOnPulses.length > 0 && programEvents.length > 0) {
        const lastNotePulse = noteOnPulses[noteOnPulses.length - 1]
        const initThreshold = Math.round(ppq / 4)
        let currentProgram: number | null = null
        for (const pe of programEvents) {
          if (pe.channel === 9) continue
          if (pe.pulse <= initThreshold) {
            currentProgram = pe.programNumber
            continue
          }
          if (pe.programNumber !== currentProgram && pe.pulse <= lastNotePulse) {
            rawProgramChanges.push({ pulse: pe.pulse, program: pe.programNumber })
            currentProgram = pe.programNumber
          }
        }
      }
    }
  }

  // Dedupe mid-song program changes within 1 beat across tracks
  rawProgramChanges.sort((a, b) => a.pulse - b.pulse || a.program - b.program)
  let lastProgramPulse = -Infinity
  let lastProgramValue = -1
  for (const pc of rawProgramChanges) {
    if (pc.pulse - lastProgramPulse < ppq && pc.program === lastProgramValue) continue
    const name = getInstrumentByProgram(pc.program).name
    midiMarkers.push({ pulse: pc.pulse, source: 'midiMarker', label: name, metaType: 'programChange' })
    lastProgramPulse = pc.pulse
    lastProgramValue = pc.program
  }

  // A2. Quantized mid-song Tempo changes
  if (midi.header.tempos.length > 1) {
    const rawTempos = midi.header.tempos
      .map(t => ({
        unit: Math.round((Math.max(0, t.ticks) / ppq) * DIVISIONS),
        bpm: Math.max(20, Math.min(400, Math.round(t.bpm * 100) / 100)),
      }))
      .sort((a, b) => a.unit - b.unit)
    const quantizedTempos = quantizeTempoTimeline(rawTempos, windows, totalEndUnit)
    let lastTempoPulse = -Infinity
    let lastTempoKind: string | null = null

    for (const item of quantizedTempos) {
      if (item.unit <= 0 || !item.visual) continue
      const pulse = Math.round((item.unit / DIVISIONS) * ppq)
      const barPulses = findMeasureAt(windows, pulse).durationPulses
      const isRamp = item.visual.kind === 'rit' || item.visual.kind === 'accel'
      const prevWasRamp = lastTempoKind === 'rit' || lastTempoKind === 'accel'
      const minGap = isRamp && prevWasRamp ? barPulses * 2 : barPulses
      if (pulse - lastTempoPulse < minGap) continue

      const label = item.visual.kind === 'metronome'
        ? `♩ = ${item.visual.displayBpm ?? Math.round(item.bpm)}`
        : item.visual.kind === 'rit'
          ? 'rit.'
          : item.visual.kind === 'accel'
            ? 'accel.'
            : 'a tempo'
      midiMarkers.push({ pulse, source: 'midiMarker', label, metaType: 'tempo' })
      lastTempoPulse = pulse
      lastTempoKind = item.visual.kind
    }
  }

  // A3. Mid-song Time Signature changes
  if (midi.header.timeSignatures.length > 1) {
    const sortedTs = [...midi.header.timeSignatures].sort((a, b) => a.ticks - b.ticks)
    let prevNum = Math.max(1, Math.round(sortedTs[0].timeSignature[0] || 4))
    let prevDen = Math.max(1, Math.round(sortedTs[0].timeSignature[1] || 4))
    for (let i = 1; i < sortedTs.length; i += 1) {
      const pulse = Math.max(0, Math.round(sortedTs[i].ticks))
      const num = Math.max(1, Math.round(sortedTs[i].timeSignature[0] || 4))
      const den = Math.max(1, Math.round(sortedTs[i].timeSignature[1] || 4))
      if (pulse > 0 && (num !== prevNum || den !== prevDen)) {
        midiMarkers.push({ pulse, source: 'midiMarker', label: `${num}/${den}`, metaType: 'timeSignature' })
      }
      prevNum = num
      prevDen = den
    }
  }

  // Collect per-measure velocity & pitch span stats across non-percussion tracks
  const velSum = new Array<number>(windows.length).fill(0)
  const velCount = new Array<number>(windows.length).fill(0)
  const minMidi = new Array<number>(windows.length).fill(Infinity)
  const maxMidi = new Array<number>(windows.length).fill(-Infinity)
  const allIntervals: Array<[number, number]> = []

  for (const track of midi.tracks) {
    if (track.instrument?.percussion || track.channel === 9) continue
    for (const note of track.notes) {
      const start = Math.max(0, Math.round(note.ticks))
      const end = Math.max(start + 1, Math.round(note.ticks + note.durationTicks))
      allIntervals.push([start, end])
      const mw = findMeasureAt(windows, start)
      velSum[mw.index] += Math.round(note.velocity * 127)
      velCount[mw.index] += 1
      if (note.midi < minMidi[mw.index]) minMidi[mw.index] = note.midi
      if (note.midi > maxMidi[mw.index]) maxMidi[mw.index] = note.midi
    }
  }

  // B2. Major dynamic shifts (>= 2 tiers jump, or climax entry into ff)
  let lastTier = -1
  let lastDynamicMeasure = -999
  for (let m = 0; m < windows.length; m += 1) {
    if (velCount[m] === 0) continue
    const avgVel = velSum[m] / velCount[m]
    const tier = dynamicTierForVelocity(avgVel)
    if (lastTier === -1) {
      lastTier = tier
      continue
    }
    if (m - lastDynamicMeasure < 4) continue
    const majorJump = Math.abs(tier - lastTier) >= 2
    const climaxEntry = tier === 5 && lastTier <= 3 && avgVel >= 106
    if (majorJump || climaxEntry) {
      metadataCandidates.push({
        event: {
          pulse: windows[m].startPulse,
          source: 'metadata',
          label: DYNAMIC_LABELS[tier],
          metaType: 'dynamic',
        },
        priority: 1,
      })
      lastTier = tier
      lastDynamicMeasure = m
    }
  }

  // B3. Structural section landmarks (only when file has no explicit section labels)
  if (!hasExplicitSectionLabels[0] && allIntervals.length > 0) {
    // 1. Long silence -> new section re-entry
    allIntervals.sort((a, b) => a[0] - b[0] || a[1] - b[1])
    let curEnd = allIntervals[0][1]
    const lastMeasureStart = windows[windows.length - 1]?.startPulse ?? 0
    for (let i = 1; i < allIntervals.length; i += 1) {
      const [s, e] = allIntervals[i]
      if (s > curEnd) {
        const mw = findMeasureAt(windows, s)
        const minGap = Math.max(mw.durationPulses, ppq * 3)
        if (s - curEnd >= minGap && s < lastMeasureStart) {
          metadataCandidates.push({
            event: {
              pulse: s,
              source: 'metadata',
              label: `§ m.${mw.number}`,
              metaType: 'section',
            },
            priority: 2,
          })
        }
      }
      if (e > curEnd) curEnd = e
    }

    // 2. Solo / narrow intro -> full 2-hand entry
    let narrowCount = 0
    for (let m = 0; m < windows.length - 1; m += 1) {
      if (velCount[m] === 0) continue
      const span = maxMidi[m] - minMidi[m]
      if (narrowCount >= 2) {
        const nextSpan = velCount[m + 1] > 0 ? maxMidi[m + 1] - minMidi[m + 1] : 0
        if (span >= 22 && velCount[m] >= 4 && nextSpan >= 22 && velCount[m + 1] >= 4) {
          metadataCandidates.push({
            event: {
              pulse: windows[m].startPulse,
              source: 'metadata',
              label: `§ m.${windows[m].number}`,
              metaType: 'section',
            },
            priority: 2,
          })
        }
        break
      }
      if (span <= 14) narrowCount += 1
      else break
    }
  }

  // B4. Coalesce metadata candidates by priority (explicit > section > dynamic) with 2-measure spacing
  metadataCandidates.sort((a, b) => b.priority - a.priority || a.event.pulse - b.event.pulse)
  const keptMetadata: MidiBookmarkEvent[] = []
  for (const cand of metadataCandidates) {
    const candM = findMeasureAt(windows, cand.event.pulse).index
    const tooClose = keptMetadata.some(existing => {
      const exM = findMeasureAt(windows, existing.pulse).index
      return Math.abs(candM - exM) <= 2
    })
    if (!tooClose) keptMetadata.push(cand.event)
  }

  return [...midiMarkers, ...keptMetadata]
}
