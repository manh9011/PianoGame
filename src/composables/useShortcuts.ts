import { computed, inject, onMounted, onUnmounted, ref, watch } from 'vue'
import { useSettingsStore } from '../stores/settingsStore'
import { requestMidiAccess, bindMidiMessageListener, bindMultipleInputs } from '../modules/midi/webMidi'
import { createMidiPianoGestureTracker, getMidiPianoBindings } from '../modules/midi/midiPianoShortcuts'


export type ShortcutActionMap = Record<string, (e?: Event | string) => void>

// Global pause flag for shortcuts (e.g. when capturing keys)
export const isShortcutsPaused = ref(false)

export function useShortcuts(actions: ShortcutActionMap, externalMidiInput: boolean | (() => boolean) = false) {
  const settingsStore = useSettingsStore()
  const midiActions = externalMidiInput === true
    ? { ...inject<ShortcutActionMap>('globalShortcutActions', {}), ...actions }
    : actions
  
  let unbindMidi: (() => void) | null = null
  let disposed = false
  const midiBindings = computed(() => settingsStore.midiPianoShortcutsEnabled && settingsStore.enabledMidiInputIds.length ? getMidiPianoBindings(settingsStore.shortcuts, midiActions) : [])
  const gestureTracker = computed(() => createMidiPianoGestureTracker(midiBindings.value))

  const isFocusInInput = (target: EventTarget | null) => {
    if (!target) return false
    const el = target as HTMLElement
    const tagName = el.tagName?.toLowerCase()
    return tagName === 'input' || tagName === 'textarea' || tagName === 'select' || el.isContentEditable
  }

  const triggerAction = (keyStr: string, originalEvent?: Event) => {
    if (isShortcutsPaused.value) return false
    
    const config = settingsStore.shortcuts
    if (!config) return false

    const handlers = keyStr.startsWith('MidiPiano:') ? midiActions : actions
    for (const category in config) {
      const categoryActions = config[category as keyof typeof config]
      for (const actionName in categoryActions) {
        if (categoryActions[actionName].includes(keyStr) && handlers[actionName]) {
          handlers[actionName](originalEvent || keyStr)
          return true
        }
      }
    }
    return false
  }

  function resetMidiNotes() { gestureTracker.value.reset() }
  watch(isShortcutsPaused, resetMidiNotes, { flush: 'sync' })

  function handleMidiNote(note: number, _velocity: number, on: boolean) {
    if (!midiBindings.value.length || isShortcutsPaused.value || isFocusInInput(document.activeElement)) { gestureTracker.value.reset(); return }
    const fired = on ? gestureTracker.value.noteOn(note, performance.now()) : gestureTracker.value.noteOff(note, performance.now())
    for (const token of fired) triggerAction(token)
  }

  watch(() => {
    const external = typeof externalMidiInput === 'function' ? externalMidiInput() : externalMidiInput
    return !external && midiBindings.value.length ? settingsStore.enabledMidiInputIds.join('\0') : ''
  }, async (joinedIds, _previous, onCleanup) => {
    if (!joinedIds) return
    const ids = joinedIds.split('\0').filter(Boolean)
    if (!ids.length) return
    let cancelled = false
    let stop: (() => void) | undefined
    onCleanup(() => { cancelled = true; stop?.() })
    const access = await requestMidiAccess()
    if (access && !cancelled) stop = bindMultipleInputs(access, ids, (note, velocity, on) => handleMidiNote(note, velocity, on), undefined, resetMidiNotes)
  }, { immediate: true })

  const handleKeydown = (event: KeyboardEvent) => {
    if (isFocusInInput(event.target)) return
    if (event.defaultPrevented) return

    // Extract shortcut string
    if (['Control', 'Shift', 'Alt', 'Meta'].includes(event.key)) {
      return
    }

    const parts: string[] = []
    if (event.ctrlKey) parts.push('Ctrl')
    if (event.altKey) parts.push('Alt')
    if (event.shiftKey) parts.push('Shift')
    if (event.metaKey) parts.push('Meta')

    let keyName = event.key
    if (event.code === 'Space' || keyName === ' ') keyName = 'Space'
    else if (keyName === 'ArrowUp') keyName = 'Up'
    else if (keyName === 'ArrowDown') keyName = 'Down'
    else if (keyName === 'ArrowLeft') keyName = 'Left'
    else if (keyName === 'ArrowRight') keyName = 'Right'
    else if (keyName === 'PageUp') keyName = 'Page Up'
    else if (keyName === 'PageDown') keyName = 'Page Down'
    else if (keyName === 'Backspace') keyName = 'Backspace'
    else if (keyName === 'Enter') keyName = 'Enter'
    else if (keyName === 'Tab') keyName = 'Tab'
    else if (keyName === 'MediaPlayPause') keyName = 'Play/Pause'
    else if (keyName === 'MediaTrackPrevious') keyName = 'Previous Track'
    else if (keyName === 'MediaTrackNext') keyName = 'Next Track'
    else if (keyName === 'BrowserForward') keyName = 'Forward'
    else if (keyName === 'BrowserBack') keyName = 'Back'
    else if (keyName.length === 1) {
      keyName = keyName.toUpperCase()
    }

    if (!parts.includes(keyName)) {
      parts.push(keyName)
    }

    const keyStr = parts.join('+')
    if (triggerAction(keyStr, event)) {
      event.preventDefault()
    }
  }

  const handleWheel = (event: WheelEvent) => {
    if (isFocusInInput(event.target)) return
    if (event.defaultPrevented) return

    const parts: string[] = []
    if (event.ctrlKey) parts.push('Ctrl')
    if (event.altKey) parts.push('Alt')
    if (event.shiftKey) parts.push('Shift')
    if (event.metaKey) parts.push('Meta')

    const baseName = 'Mouse Wheel'
    if (!parts.includes(baseName)) {
      parts.push(baseName)
    }

    const keyStr = parts.join('+')
    if (triggerAction(keyStr, event)) {
      event.preventDefault()
    }
  }

  onMounted(async () => {
    window.addEventListener('keydown', handleKeydown)
    window.addEventListener('wheel', handleWheel, { passive: false })
    
    try {
      const sysex = settingsStore.advancedMidiSysEx
      const permission = await navigator.permissions?.query({ name: 'midi', sysex } as PermissionDescriptor)
      if (disposed || permission?.state !== 'granted') return
      const access = await requestMidiAccess({ sysex })
      if (access && !disposed) {
        unbindMidi = bindMidiMessageListener(access, (mappedName) => {
          triggerAction(mappedName)
        })
      }
    } catch {
      // Ignore if MIDI not supported
    }
  })

  onUnmounted(() => {
    disposed = true
    window.removeEventListener('keydown', handleKeydown)
    window.removeEventListener('wheel', handleWheel)
    if (unbindMidi) unbindMidi()
  })

  return { triggerAction, isFocusInInput, midiBindings, handleMidiNote, resetMidiNotes }
}
