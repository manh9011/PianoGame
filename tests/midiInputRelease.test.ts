import test from 'node:test'
import assert from 'node:assert/strict'
import { bindInput } from '../src/modules/midi/webMidi'
import { createMidiPianoGestureTracker, isMidiPianoShortcutAction } from '../src/modules/midi/midiPianoShortcuts'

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

test('MIDI piano whitelist accepts playback controls and rejects unrelated UI actions', () => {
  for (const action of ['pauseResume', 'jumpToBeginningSong', 'jumpToBookmark9', 'previousBookmark', 'nextBookmark', 'speedUp', 'speedDown', 'stepForward', 'stepBackward', 'toggleLoopEditingMode']) assert.equal(isMidiPianoShortcutAction(action), true)
  for (const action of ['showGameHelp', 'speedUpSmallStep', 'toggleBookmarkEditingMode', 'toggleLoop', 'shiftInputOctaveUp']) assert.equal(isMidiPianoShortcutAction(action), false)
})
