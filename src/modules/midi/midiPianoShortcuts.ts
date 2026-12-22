export function getMidiPianoBindings(
  shortcuts: Record<string, Record<string, string[]>>,
  actions: Record<string, unknown>,
): MidiPianoGestureBinding[] {
  const bindings: MidiPianoGestureBinding[] = []
  for (const category of Object.values(shortcuts)) {
    for (const [action, tokens] of Object.entries(category)) {
      if (!Object.prototype.hasOwnProperty.call(actions, action)) continue
      for (const id of tokens) {
        const shortcut = parseMidiPianoShortcut(id)
        if (shortcut) bindings.push({ id, shortcut })
      }
    }
  }
  return bindings
}

export interface MidiPianoShortcut {
  presses: number
  chord: number[]
}

export interface MidiPianoGestureBinding {
  id: string
  shortcut: MidiPianoShortcut
}

export interface MidiPianoGestureTracker {
  noteOn(noteId: number, nowMs: number): string[]
  noteOff(noteId: number, nowMs: number): string[]
  reset(): void
}

const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'] as const

function isMidiNote(note: number): boolean {
  return Number.isInteger(note) && note >= 0 && note <= 127
}

export function formatMidiPianoShortcut(presses: number, chord: readonly number[]): string | null {
  if (!Number.isInteger(presses) || presses < 1 || presses > 3 || chord.length < 1 || chord.length > 3 || chord.some(note => !isMidiNote(note))) return null
  const sorted = [...chord].sort((a, b) => a - b)
  if (new Set(sorted).size !== sorted.length) return null
  return `MidiPiano:${presses}:${sorted.join(',')}`
}

export function parseMidiPianoShortcut(token: string): MidiPianoShortcut | null {
  const match = /^MidiPiano:([1-3]):([0-9]+(?:,[0-9]+){0,2})$/.exec(token)
  if (!match) return null
  const chord = match[2].split(',').map(Number)
  if (chord.some(note => !isMidiNote(note)) || new Set(chord).size !== chord.length) return null
  chord.sort((a, b) => a - b)
  if (formatMidiPianoShortcut(Number(match[1]), chord) !== token) return null
  return { presses: Number(match[1]), chord }
}

export function formatMidiPianoShortcutLabel(chord: readonly number[]): string | null {
  if (chord.length < 1 || chord.length > 3 || chord.some(note => !isMidiNote(note)) || new Set(chord).size !== chord.length) return null
  return [...chord].sort((a, b) => a - b).map(note => `${NOTE_NAMES[note % 12]}${Math.floor(note / 12) - 1}`).join(' + ')
}

export function createMidiPianoGestureTracker(bindings: readonly MidiPianoGestureBinding[]): MidiPianoGestureTracker {
  const validBindings = bindings.filter(({ shortcut }) => {
    const chord = shortcut.chord
    return Number.isInteger(shortcut.presses) && shortcut.presses >= 1 && shortcut.presses <= 3
      && chord.length >= 1 && chord.length <= 3 && chord.every(isMidiNote)
      && new Set(chord).size === chord.length
  }).map(({ id, shortcut }) => ({
    id,
    presses: shortcut.presses,
    chord: new Set(shortcut.chord),
    completed: 0,
    previousOnset: 0,
  }))

  let held = new Set<number>()
  let strike = new Set<number>()
  let overlapped = new Set<string>()
  let strikeStart = 0
  let strikeInvalid = false

  function reset(): void {
    held.clear()
    strike.clear()
    overlapped.clear()
    strikeStart = 0
    strikeInvalid = false
    for (const binding of validBindings) {
      binding.completed = 0
      binding.previousOnset = 0
    }
  }

  function noteOn(noteId: number, nowMs: number): string[] {
    if (!isMidiNote(noteId) || !Number.isFinite(nowMs)) return []
    if (held.has(noteId)) return []
    if (held.size === 0) {
      strike.clear()
      overlapped.clear()
      strikeStart = nowMs
      strikeInvalid = false
    } else if (nowMs - strikeStart > 100) {
      strikeInvalid = true
    }
    held.add(noteId)
    strike.add(noteId)
    return []
  }

  function noteOff(noteId: number, nowMs: number): string[] {
    if (!Number.isFinite(nowMs) || !held.has(noteId)) return []
    for (const binding of validBindings) {
      if ([...binding.chord].every(note => held.has(note))) overlapped.add(binding.id)
    }
    held.delete(noteId)
    if (held.size !== 0) return []
    const fired: string[] = []
    if (!strikeInvalid) {
      for (const binding of validBindings) {
        const matches = strike.size === binding.chord.size
          && [...binding.chord].every(note => strike.has(note))
          && overlapped.has(binding.id)
        if (!matches) {
          binding.completed = 0
          continue
        }
        binding.completed = binding.completed > 0 && strikeStart - binding.previousOnset <= 400
          ? binding.completed + 1
          : 1
        binding.previousOnset = strikeStart
        if (binding.completed === binding.presses) {
          fired.push(binding.id)
          binding.completed = 0
        }
      }
    } else {
      for (const binding of validBindings) binding.completed = 0
    }
    strike.clear()
    overlapped.clear()
    strikeInvalid = false
    return fired
  }

  return { noteOn, noteOff, reset }
}
