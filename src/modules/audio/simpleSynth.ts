import { sharedSoundFontEngine } from './soundfontEngine'

let nextOwnerSeq = 1

export class SimpleSynth {
  private readonly ownerId = `synth-${nextOwnerSeq++}`

  async start() {
    await sharedSoundFontEngine.start()
  }

  async noteOn(
    voiceIdOrNoteId: string | number,
    noteIdOrVelocity?: number,
    velocityOrProgram = 80,
    program = 0,
    volumeScale = 1,
    bank = 0,
  ) {
    const legacyCall = typeof voiceIdOrNoteId === 'number'
    const voiceId = legacyCall ? String(voiceIdOrNoteId) : voiceIdOrNoteId
    const noteId = legacyCall ? voiceIdOrNoteId : noteIdOrVelocity ?? 0
    const velocity = legacyCall ? noteIdOrVelocity ?? 80 : velocityOrProgram
    await sharedSoundFontEngine.noteOn(this.ownerId, voiceId, noteId, velocity, program, volumeScale, bank)
  }

  preloadPrograms(entries: ReadonlyArray<{ program: number; bank?: number }>) {
    return sharedSoundFontEngine.preloadPrograms(entries)
  }

  noteOff(voiceIdOrNoteId: string | number) {
    sharedSoundFontEngine.noteOff(this.ownerId, String(voiceIdOrNoteId))
  }

  allNotesOff() {
    sharedSoundFontEngine.allNotesOff(this.ownerId)
  }

  setMasterVolume(volume: number) {
    sharedSoundFontEngine.setOwnerVolume(this.ownerId, volume)
  }
}

export function midiToFrequency(noteId: number) {
  return 440 * 2 ** ((noteId - 69) / 12)
}
