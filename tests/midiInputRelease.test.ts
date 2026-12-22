import test from 'node:test'
import assert from 'node:assert/strict'
import { bindInput } from '../src/modules/midi/webMidi'
import { createMidiPianoGestureTracker, getMidiPianoBindings } from '../src/modules/midi/midiPianoShortcuts'

class FakeInput extends EventTarget {
  id = 'piano'
  state: MIDIPortDeviceState = 'connected'
  deliver(data: number[]) {
    const event = new Event('midimessage') as MIDIMessageEvent
    Object.defineProperty(event, 'data', { value: new Uint8Array(data) })
    this.dispatchEvent(event)
  }
}

function makeAccess(input: FakeInput): MIDIAccess {
  const access = new EventTarget() as MIDIAccess
  Object.defineProperty(access, 'inputs', { value: new Map([[input.id, input]]) })
  return access
}

test('unbind resets gesture state before synthetic note and pedal releases', () => {
  const input = new FakeInput()
  const access = makeAccess(input)
  const events: string[] = []
  const fired: string[] = []
  const tracker = createMidiPianoGestureTracker([{ id: 'pause', shortcut: { presses: 1, chord: [36] } }])
  const unbind = bindInput(access, input.id, (note, _velocity, on) => {
    events.push(`note:${note}:${on}`)
    if (on) tracker.noteOn(note, 10)
    else fired.push(...tracker.noteOff(note, 20))
  }, (cc, value) => events.push(`cc:${cc}:${value}`), () => { events.push('reset'); tracker.reset() })
  input.deliver([0x90, 36, 90])
  input.deliver([0xb0, 64, 127])
  unbind()
  assert.deepEqual(events.slice(-3), ['reset', 'note:36:false', 'cc:64:0'])
  assert.deepEqual(fired, [])
})

test('real MIDI note-off triggers tracker; disconnect resets before synthetic release', () => {
  const input = new FakeInput()
  const access = makeAccess(input)
  const events: string[] = []
  const fired: string[] = []
  const tracker = createMidiPianoGestureTracker([{ id: 'pause', shortcut: { presses: 1, chord: [36] } }])
  const unbind = bindInput(access, input.id, (note, _velocity, on) => {
    events.push(`note:${note}:${on}`)
    if (on) tracker.noteOn(note, 10)
    else fired.push(...tracker.noteOff(note, 20))
  }, undefined, () => { events.push('reset'); tracker.reset() })
  input.deliver([0x90, 36, 80])
  input.deliver([0x80, 36, 0])
  assert.deepEqual(fired, ['pause'])
  fired.length = 0
  input.deliver([0x90, 40, 80])
  input.state = 'disconnected'
  access.dispatchEvent(new Event('statechange'))
  assert.deepEqual(events.slice(-2), ['reset', 'note:40:false'])
  assert.deepEqual(fired, [])
  unbind()
})

test('MIDI bindings allow any valid shortcut with a handler in current scope', () => {
  const shortcuts = { play: {
    showGameHelp: ['MidiPiano:1:36'],
    speedUpSmallStep: ['MidiPiano:1:38'],
    toggleLoop: ['MidiPiano:1:40'],
    otherScreenOnly: ['MidiPiano:1:41'],
    malformed: ['MidiPiano:9:42'],
    keyboardOnly: ['Space'],
  } }
  const actions = { showGameHelp: () => {}, speedUpSmallStep: () => {}, toggleLoop: () => {}, malformed: () => {}, keyboardOnly: () => {} }
  const bindings = getMidiPianoBindings(shortcuts, actions)
  assert.deepEqual(bindings.map(binding => binding.id), ['MidiPiano:1:36', 'MidiPiano:1:38', 'MidiPiano:1:40'])
  const tracker = createMidiPianoGestureTracker(bindings)
  assert.deepEqual(tracker.noteOn(38, 100), [])
  assert.deepEqual(tracker.noteOff(38, 150), ['MidiPiano:1:38'])
})

test('MIDI capture follows a hot-plugged selected input and ignores other devices', () => {
  const other = new FakeInput()
  other.id = 'other'
  const input = new FakeInput()
  const access = makeAccess(other)
  const events: [number, boolean][] = []
  const stop = bindInput(access, input.id, (note, _, on) => events.push([note, on]))
  const ports = access.inputs as unknown as Map<string, FakeInput>
  ports.set(input.id, input)
  access.dispatchEvent(new Event('statechange'))
  access.dispatchEvent(new Event('statechange'))
  other.deliver([0x90, 72, 100])
  input.deliver([0x92, 36, 100])
  input.deliver([0x92, 36, 0])
  stop()
  input.deliver([0x90, 40, 90])
  assert.deepEqual(events, [[36, true], [36, false]])
})
