import { computed, inject, onMounted, onUnmounted, ref, watch } from 'vue'
import { useSettingsStore } from '../stores/settingsStore'
import { requestMidiAccess, bindMidiMessageListener, bindMultipleInputs } from '../modules/midi/webMidi'
import { createMidiPianoGestureTracker, getMidiPianoBindings } from '../modules/midi/midiPianoShortcuts'
import {
  normalizeKeyboardShortcutCandidates,
  resolveShortcutAction,
  type ShortcutCategory,
} from '../modules/settings/shortcutMatcher'


export type ShortcutActionMap = Record<string, (e?: Event | string) => void>

export interface UseShortcutsOptions {
  categoryPriority?: () => readonly ShortcutCategory[]
  isCategoryActive?: (category: ShortcutCategory) => boolean
}

// Global pause flag for shortcuts (e.g. when capturing keys)
export const isShortcutsPaused = ref(false)

export function useShortcuts(
  actions: ShortcutActionMap,
  externalMidiInput: boolean | (() => boolean) = false,
  options?: UseShortcutsOptions,
) {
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

  const triggerAction = (keyStrOrCandidates: string | readonly string[], originalEvent?: Event) => {
    if (isShortcutsPaused.value) return false

    const config = settingsStore.shortcuts
    if (!config) return false

    const candidates = typeof keyStrOrCandidates === 'string' ? [keyStrOrCandidates] : keyStrOrCandidates
    if (!candidates.length) return false

    const handlers = candidates[0].startsWith('MidiPiano:') ? midiActions : actions
    const match = resolveShortcutAction(config, candidates, handlers, {
      categoryPriority: options?.categoryPriority?.(),
      isCategoryActive: options?.isCategoryActive,
    })
    if (!match) return false

    handlers[match.actionName](originalEvent || match.matchedKey)
    return true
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

    const candidates = normalizeKeyboardShortcutCandidates(event)
    if (candidates.length && triggerAction(candidates, event)) {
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
