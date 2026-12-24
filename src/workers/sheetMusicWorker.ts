/// <reference lib="webworker" />

import { createSheetSource, filterSheetSourceTracks } from '../modules/sheet/sheetSource'
import { createVoicePlans } from '../modules/sheet/voiceStaffPartition'
import { buildMusicXmlFromVoicePlans } from '../modules/sheet/voicePlansToMusicXml'
import { SheetMusicError, toSheetMusicError } from '../modules/sheet/sheetTypes'
import type { SheetControlEvent, SheetErrorCode, SheetGenerationStage, SheetMusicArtifact, SheetMessageValues, SheetProgressCode, SheetSourceModel, SheetVoicePlan } from '../modules/sheet/sheetTypes'

declare const self: DedicatedWorkerGlobalScope

interface SheetPedalOverrideEvent {
  timeUs: number
  value: number
}

interface SheetWorkerRequest {
  type: 'generate'
  requestId: number
  cacheKey: string
  buffer: ArrayBuffer
  includedTrackIds?: number[]
  pedalOverride?: SheetPedalOverrideEvent[] | null
}

interface SheetWorkerProgress {
  type: 'progress'
  requestId: number
  stage: SheetGenerationStage
  message: string
  code?: SheetProgressCode
  values?: SheetMessageValues
}

interface SheetWorkerResult {
  type: 'result'
  requestId: number
  artifact: SheetMusicArtifact
}

interface SheetWorkerError {
  type: 'error'
  requestId: number
  message: string
  code?: SheetErrorCode
  values?: SheetMessageValues
}

function postProgress(
  requestId: number,
  stage: SheetGenerationStage,
  message: string,
  code: SheetProgressCode,
  values?: SheetMessageValues,
) {
  const payload: SheetWorkerProgress = { type: 'progress', requestId, stage, message, code, values }
  self.postMessage(payload)
}

function convertPedalOverrideToControls(
  source: SheetSourceModel,
  pedalOverride: readonly SheetPedalOverrideEvent[],
): SheetControlEvent[] {
  const ppq = source.ppq || 480
  const sortedTempos = (source.tempos.length
    ? [...source.tempos]
    : [{ tick: 0, bpm: 120, microsecondsPerQuarter: 500_000 }]
  ).sort((a, b) => a.tick - b.tick)

  const tempoPoints: Array<{ tick: number; us: number; usPerQuarter: number }> = []
  let accUs = 0
  let prevTick = 0
  let prevUsPerQuarter = sortedTempos[0].microsecondsPerQuarter > 0 ? sortedTempos[0].microsecondsPerQuarter : 500_000
  if (sortedTempos[0].tick > 0) {
    tempoPoints.push({ tick: 0, us: 0, usPerQuarter: prevUsPerQuarter })
  }
  for (const t of sortedTempos) {
    const usPerQuarter = t.microsecondsPerQuarter > 0 ? t.microsecondsPerQuarter : prevUsPerQuarter
    accUs += ((t.tick - prevTick) * prevUsPerQuarter) / ppq
    tempoPoints.push({ tick: t.tick, us: accUs, usPerQuarter })
    prevTick = t.tick
    prevUsPerQuarter = usPerQuarter
  }

  const usToTick = (timeUs: number): number => {
    const safeUs = Math.max(0, timeUs)
    let point = tempoPoints[0]
    for (let i = 1; i < tempoPoints.length; i += 1) {
      if (tempoPoints[i].us <= safeUs) point = tempoPoints[i]
      else break
    }
    return Math.max(0, Math.round(point.tick + ((safeUs - point.us) * ppq) / point.usPerQuarter))
  }

  return pedalOverride
    .map(ev => ({
      tick: usToTick(ev.timeUs),
      controller: 64,
      value: ev.value > 0 ? 127 : 0,
      channel: 0,
    }))
    .sort((a, b) => a.tick - b.tick || a.value - b.value)
}

function applyPedalOverrideToSource(source: SheetSourceModel, overrideControls: readonly SheetControlEvent[]) {
  for (const track of source.tracks) {
    track.controls = [
      ...track.controls.filter(control => control.controller !== 64),
      ...overrideControls,
    ].sort((a, b) => a.tick - b.tick || a.controller - b.controller || a.value - b.value)
  }
}

function applyPedalOverrideToPlans(plans: SheetVoicePlan[], overrideControls: readonly SheetControlEvent[]) {
  for (let i = 0; i < plans.length; i += 1) {
    const nonSustain = plans[i].controls.filter(control => control.controller !== 64)
    plans[i].controls = i === 0
      ? [...nonSustain, ...overrideControls].sort((a, b) => a.tick - b.tick || a.controller - b.controller || a.value - b.value)
      : nonSustain
  }
}

async function handleGenerate(request: SheetWorkerRequest) {
  const { requestId, cacheKey, buffer } = request

  postProgress(requestId, 'building-model', 'sheetMusic.progress.analyzingMidi', 'analyzingMidi')
  const source = filterSheetSourceTracks(createSheetSource(buffer), request.includedTrackIds)
  const overrideControls = Array.isArray(request.pedalOverride)
    ? convertPedalOverrideToControls(source, request.pedalOverride)
    : null
  if (overrideControls) {
    applyPedalOverrideToSource(source, overrideControls)
  }
  const plans = createVoicePlans(source)
  if (!plans.length) throw new SheetMusicError('sheetMusic.errors.noVoices', 'noVoices')
  if (overrideControls) {
    applyPedalOverrideToPlans(plans, overrideControls)
  }

  const artifactStats = {
    staffCount: new Set(plans.map(plan => plan.staff)).size,
    voiceCount: plans.length,
    noteCount: plans.reduce((sum, plan) => sum + plan.events.reduce((eventSum, event) => eventSum + event.pitches.length, 0), 0),
  }

  postProgress(requestId, 'converting', 'sheetMusic.progress.generatingMusicXml', 'generatingMusicXml')
  const musicXml = buildMusicXmlFromVoicePlans(source, plans)
  const artifact: SheetMusicArtifact = {
    cacheKey,
    musicXml,
    warnings: [],
    stats: artifactStats,
  }
  const result: SheetWorkerResult = { type: 'result', requestId, artifact }
  self.postMessage(result)
}

self.onmessage = event => {
  const request = event.data as SheetWorkerRequest
  if (request.type !== 'generate') return

  handleGenerate(request).catch(error => {
    const sheetError = toSheetMusicError(error)
    const payload: SheetWorkerError = {
      type: 'error',
      requestId: request.requestId,
      message: sheetError.message,
      code: sheetError.code,
      values: sheetError.values,
    }
    self.postMessage(payload)
  })
}
