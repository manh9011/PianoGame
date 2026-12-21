export interface MidiDeviceInfo { id: string; name: string }

export type MidiAccess = MIDIAccess
export type MidiFailure = 'midiUnsupported' | 'midiDenied' | 'midiFailed'

export function isWebMidiSupported() { return typeof navigator.requestMIDIAccess === 'function' }

export async function connectMidi(options?: MIDIOptions): Promise<
  { access: MidiAccess; error: null } | { access: null; error: MidiFailure }
> {
  if (!isWebMidiSupported()) return { access: null, error: 'midiUnsupported' }
  try {
    return { access: await navigator.requestMIDIAccess(options), error: null }
  } catch (error) {
    const denied = error instanceof DOMException && ['NotAllowedError', 'SecurityError'].includes(error.name)
    return { access: null, error: denied ? 'midiDenied' : 'midiFailed' }
  }
}

export async function requestMidiAccess(options?: MIDIOptions) {
  return (await connectMidi(options)).access
}

export function listInputs(access: MidiAccess | null): MidiDeviceInfo[] { return access ? [...access.inputs.values()].map(d => ({ id: d.id, name: d.name || d.id })) : [] }
export function listOutputs(access: MidiAccess | null): MidiDeviceInfo[] { return access ? [...access.outputs.values()].map(d => ({ id: d.id, name: d.name || d.id })) : [] }

function listenToInputs(access: MidiAccess | null, id: string | null, onData: (data: Uint8Array) => void, onDisconnect?: () => void) {
  const bound = new Set<MIDIInput>()
  const receive = (event: MIDIMessageEvent) => {
    if (event.data) onData(event.data)
  }
  function sync() {
    for (const port of bound) {
      if (access?.inputs.get(port.id) === port && port.state === 'connected') continue
      port.removeEventListener('midimessage', receive)
      bound.delete(port)
      onDisconnect?.()
    }
    access?.inputs.forEach(port => {
      if ((id !== null && port.id !== id) || port.state !== 'connected' || bound.has(port)) return
      bound.add(port)
      port.addEventListener('midimessage', receive)
    })
  }
  access?.addEventListener('statechange', sync)
  sync()
  return () => {
    access?.removeEventListener('statechange', sync)
    for (const port of bound) port.removeEventListener('midimessage', receive)
    bound.clear()
  }
}

export function bindInput(access: MidiAccess | null, id: string, cb: (note: number, velocity: number, on: boolean) => void, cbCC?: (controller: number, value: number) => void, beforeRelease?: () => void) {
  const held = new Set<number>()
  const pedals = new Set<number>()
  const release = () => {
    beforeRelease?.()
    for (const note of held) cb(note, 0, false)
    for (const controller of pedals) cbCC?.(controller, 0)
    held.clear()
    pedals.clear()
  }
  const stop = listenToInputs(access, id, data => {
    if (data.length < 3) return
    const [status, number, value] = data
    const kind = status & 0xf0
    if (kind === 0x90 || kind === 0x80) {
      const on = kind === 0x90 && value > 0
      if (on) held.add(number)
      else held.delete(number)
      cb(number, value, on)
    } else if (kind === 0xb0 && cbCC) {
      if (number === 64 || number === 66 || number === 67) {
        if (value >= 64) pedals.add(number)
        else pedals.delete(number)
      }
      cbCC(number, value)
    }
  }, release)
  return () => {
    stop()
    release()
  }
}

export function sendNote(access: MidiAccess | null, id: string, note: number, velocity: number, on: boolean, channel = 0) {
  const safeChannel = Math.max(0, Math.min(15, channel))
  access?.outputs.get(id)?.send([(on ? 0x90 : 0x80) | safeChannel, note, velocity])
}

export function sendProgramChange(access: MidiAccess | null, id: string, channel: number, program: number) {
  const safeChannel = Math.max(0, Math.min(15, channel))
  const safeProgram = Math.max(0, Math.min(127, program))
  access?.outputs.get(id)?.send([0xc0 | safeChannel, safeProgram])
}

export function parseMidiSysExOrRealtime(data: Uint8Array): string | null {
  if (!data || data.length === 0) return null

  // System Realtime (1 byte)
  if (data.length === 1) {
    const status = data[0]
    if (status === 0xFA || status === 0xFB) return 'MMC Play'
    if (status === 0xFC) return 'Play/Pause'
  }

  // SysEx (F0 ... F7)
  if (data[0] === 0xF0 && data[data.length - 1] === 0xF7) {
    // MMC Header check: F0 7F <deviceId> 06 <command> F7
    if (data.length >= 6 && data[1] === 0x7F && data[3] === 0x06) {
      const cmd = data[4]
      switch (cmd) {
        case 0x01: return 'Play/Pause'
        case 0x02:
        case 0x03: return 'MMC Play'
        case 0x04: return 'MMC Fast Forward'
        case 0x05: return 'MMC Rewind'
        case 0x06:
        case 0x07: return 'MMC Record'
        case 0x09: return 'Play/Pause'
        case 0x0D: return 'Strobe'
        default: return `MMC (0x${cmd.toString(16).toUpperCase()})`
      }
    }
    return 'SysEx Event'
  }

  return null
}

export function bindMidiMessageListener(
  access: MidiAccess | null,
  onMessage: (name: string, data: Uint8Array) => void
): () => void {
  return listenToInputs(access, null, data => {
    const name = parseMidiSysExOrRealtime(data)
    if (name) onMessage(name, data)
  })
}
