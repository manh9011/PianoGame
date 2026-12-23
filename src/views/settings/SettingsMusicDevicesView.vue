<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRoute, useRouter } from 'vue-router'
import SettingsRow from '../../components/settings/ui/SettingsRow.vue'
import SettingsSection from '../../components/settings/ui/SettingsSection.vue'
import SettingsToggle from '../../components/settings/ui/SettingsToggle.vue'
import DevicePreviewKeyboard from '../../components/settings/DevicePreviewKeyboard.vue'
import SoundFontPanel from '../../components/audio/SoundFontPanel.vue'
import BaseButton from '../../components/ui/BaseButton.vue'
import {
  bindInput,
  connectMidi,
  isWebMidiSupported,
  listInputs,
  listOutputs,
  sendNote,
  type MidiAccess,
  type MidiDeviceInfo,
  type MidiFailure,
} from '../../modules/midi/webMidi'
import {
  BUILTIN_SYNTH_DEVICE_ID,
  countKeysInRange,
  formatMidiNoteLabel,
  scaleVelocity,
  summarizeOutputConfig,
  VIRTUAL_PIANO_DEFAULT_RANGE,
  VIRTUAL_PIANO_DEVICE_ID,
} from '../../modules/settings/musicDevices'
import { getVirtualPianoNoteIdFromKey } from '../../modules/render/pianoLabels'
import { sharedSoundFontEngine } from '../../modules/audio/soundfontEngine'
import { useSettingsStore } from '../../stores/settingsStore'
import { useSoundfontStore } from '../../stores/soundfontStore'
import type { KeyboardRange, MusicInputDeviceConfig, MusicOutputDeviceConfig } from '../../types/settings'

interface SelectedDevice {
  kind: 'input' | 'output'
  id: string
  name: string
}

const { t } = useI18n()
const route = useRoute()
const router = useRouter()
const settings = useSettingsStore()
const soundfont = useSoundfontStore()

const supported = isWebMidiSupported()
const inputs = ref<MidiDeviceInfo[]>([])
const outputs = ref<MidiDeviceInfo[]>([])
let access: MidiAccess | null = null
let disposed = false
const loading = ref(true)
const error = ref<MidiFailure | null>(null)

const selectedDevice = ref<SelectedDevice | null>(null)
const channelPicker = ref<'midiChannel' | 'keyLights' | null>(null)
const pickerBackButton = ref<HTMLButtonElement | null>(null)
const keyLightsPickerButton = ref<HTMLButtonElement | null>(null)
const midiChannelPickerButton = ref<HTMLButtonElement | null>(null)
const pickerReturnFocus = ref<'keyLights' | 'midiChannel' | null>(null)
const previewActiveNotes = ref(new Set<number>())
let unbindPreviewInput: (() => void) | null = null
let rangeCaptureFresh = false
let clickedRangeFirstNote: number | null = null
const PREVIEW_OWNER = '__device_preview__'
const activePreviewOutputs = new Map<number, { targetId: string; channel: number }>()
const activeVirtualKeys = new Set<string>()

const currentInputConfig = computed<MusicInputDeviceConfig | null>(() => {
  const sel = selectedDevice.value
  if (!sel || sel.kind !== 'input') return null
  if (sel.id === VIRTUAL_PIANO_DEVICE_ID) return settings.virtualPianoInput
  return settings.getMidiInputConfig(sel.id)
})

const currentOutputConfig = computed<MusicOutputDeviceConfig | null>(() => {
  const sel = selectedDevice.value
  if (!sel || sel.kind !== 'output') return null
  if (sel.id === BUILTIN_SYNTH_DEVICE_ID) return settings.builtInSynthOutput
  return settings.getMidiOutputConfig(sel.id)
})

const isVirtualPianoSelected = computed(() => selectedDevice.value?.id === VIRTUAL_PIANO_DEVICE_ID)
const isBuiltInSynthSelected = computed(() => selectedDevice.value?.id === BUILTIN_SYNTH_DEVICE_ID)
const isExternalOutputSelected = computed(() => selectedDevice.value?.kind === 'output' && !isBuiltInSynthSelected.value)

const virtualPianoSummary = computed(() => {
  const cfg = settings.virtualPianoInput
  if (!cfg.enabled) return t('settings.deviceOff')
  const count = cfg.noteRange ? countKeysInRange(cfg.noteRange) : countKeysInRange(VIRTUAL_PIANO_DEFAULT_RANGE)
  return t('settings.keysCount', { count })
})

function inputDeviceSummary(deviceId: string): string {
  const cfg = settings.getMidiInputConfig(deviceId)
  if (!cfg.enabled) return t('settings.deviceOff')
  if (cfg.noteRange) return t('settings.keysCount', { count: countKeysInRange(cfg.noteRange) })
  return t('settings.deviceEnabled')
}

function outputDeviceSummary(cfg: MusicOutputDeviceConfig, isExternal: boolean): string {
  const summary = summarizeOutputConfig(cfg, isExternal)
  if (summary.kind === 'off') return t('settings.deviceOff')
  if (summary.kind === 'everything') return t('settings.deviceEverything')
  const labels: Record<string, string> = {
    myNotes: t('settings.outputMyNotes'),
    backgroundInstruments: t('settings.outputBackgroundInstruments'),
    percussion: t('settings.outputPercussion'),
    metronome: t('settings.outputMetronome'),
    keyLights: t('settings.outputKeyLights'),
  }
  return summary.enabledKeys.map(k => labels[k]).join(', ')
}

function formatNoteRangeDisplay(range: KeyboardRange | null): string {
  if (!range) return t('settings.noteRangeUnknown')
  return `${formatMidiNoteLabel(range.lowNote)} – ${formatMidiNoteLabel(range.highNote)} (${t('settings.keysCount', { count: countKeysInRange(range) })})`
}

const canResetNoteRange = computed(() => {
  const sel = selectedDevice.value
  const cfg = currentInputConfig.value
  if (!sel || !cfg) return false
  if (sel.id === VIRTUAL_PIANO_DEVICE_ID) {
    return !cfg.noteRange ||
      cfg.noteRange.lowNote !== VIRTUAL_PIANO_DEFAULT_RANGE.lowNote ||
      cfg.noteRange.highNote !== VIRTUAL_PIANO_DEFAULT_RANGE.highNote
  }
  return cfg.noteRange !== null
})

const channelOptions = computed(() => {
  const options: Array<{ value: string; label: string; hint?: string }> = channelPicker.value === 'keyLights'
    ? [{ value: 'off', label: t('settings.keyLightsOff') }]
    : [{ value: 'all', label: t('settings.midiChannelAll'), hint: t('settings.midiChannelDefault') }]
  if (channelPicker.value === 'keyLights' && currentOutputConfig.value?.keyLights === 'zeroVolume') {
    options.push({ value: 'zeroVolume', label: t('settings.keyLightsZeroVolume') })
  }
  options.push(...Array.from({ length: 16 }, (_, idx) => ({
    value: String(idx),
    label: t('settings.midiChannelSingle', { channel: idx + 1 }),
    ...(channelPicker.value === 'keyLights' && idx === 0 ? { hint: t('settings.keyLightsChannel1Hint') } : {}),
    ...(channelPicker.value === 'keyLights' && idx === 2 ? { hint: t('settings.keyLightsChannel3Hint') } : {}),
  })))
  return options
})

const currentPickerValue = computed(() => {
  const cfg = currentOutputConfig.value
  if (!cfg || !channelPicker.value) return ''
  if (channelPicker.value === 'keyLights') return String(cfg.keyLights)
  return cfg.midiChannel === 'all' ? 'all' : String(cfg.midiChannel)
})

function channelLabel(value: string) {
  if (value === 'off') return t('settings.keyLightsOff')
  if (value === 'zeroVolume') return t('settings.keyLightsZeroVolume')
  if (value === 'all') return t('settings.midiChannelAll')
  return t('settings.midiChannelSingle', { channel: Number(value) + 1 })
}

function openChannelPicker(kind: 'midiChannel' | 'keyLights') {
  pickerReturnFocus.value = kind
  stopAllPreviewAudio()
  channelPicker.value = kind
  void nextTick(() => pickerBackButton.value?.focus())
}

function closeChannelPicker() {
  const returnFocus = pickerReturnFocus.value
  channelPicker.value = null
  void nextTick(() => {
    const target = returnFocus === 'keyLights' ? keyLightsPickerButton.value : midiChannelPickerButton.value
    target?.focus()
  })
}

function selectChannelOption(value: string) {
  if (channelPicker.value === 'midiChannel') {
    if (value === 'all') updateCurrentOutput({ midiChannel: 'all' })
    else updateCurrentOutput({ midiChannel: Number(value) })
  } else if (channelPicker.value === 'keyLights') {
    if (value === 'off' || value === 'zeroVolume') updateCurrentOutput({ keyLights: value })
    else updateCurrentOutput({ keyLights: Number(value) })
  }
}

function refreshDevices() {
  inputs.value = listInputs(access)
  outputs.value = listOutputs(access)
  const sel = selectedDevice.value
  if (sel && sel.id !== VIRTUAL_PIANO_DEVICE_ID && sel.id !== BUILTIN_SYNTH_DEVICE_ID) {
    if (sel.kind === 'input') {
      const found = inputs.value.find(d => d.id === sel.id)
      if (found) sel.name = found.name
    } else {
      const found = outputs.value.find(d => d.id === sel.id)
      if (found) sel.name = found.name
    }
  }
}

async function reconnect() {
  loading.value = true
  access?.removeEventListener('statechange', refreshDevices)
  const result = await connectMidi()
  if (disposed) return
  access = result.access
  error.value = result.error
  access?.addEventListener('statechange', refreshDevices)
  refreshDevices()
  loading.value = false
  syncPreviewInputBinding()
  applyRouteQuerySelection()
}

function applyRouteQuerySelection() {
  const qDevice = typeof route.query.device === 'string' ? route.query.device : ''
  if (!qDevice) return
  if (qDevice === BUILTIN_SYNTH_DEVICE_ID) {
    openOutputDevice(BUILTIN_SYNTH_DEVICE_ID, t('settings.builtInMidiSynthesizer'))
  } else if (qDevice === VIRTUAL_PIANO_DEVICE_ID) {
    openInputDevice(VIRTUAL_PIANO_DEVICE_ID, t('settings.virtualPiano'))
  } else {
    const inDev = inputs.value.find(d => d.id === qDevice)
    if (inDev) {
      openInputDevice(inDev.id, inDev.name)
      return
    }
    const outDev = outputs.value.find(d => d.id === qDevice)
    if (outDev) {
      openOutputDevice(outDev.id, outDev.name)
    }
  }
}

function setActivePreviewNote(noteId: number, on: boolean) {
  const next = new Set(previewActiveNotes.value)
  if (on) next.add(noteId)
  else next.delete(noteId)
  previewActiveNotes.value = next
}

function stopAllPreviewAudio() {
  sharedSoundFontEngine.allNotesOff(PREVIEW_OWNER)
  for (const [noteId, entry] of activePreviewOutputs.entries()) {
    sendNote(access, entry.targetId, noteId, 0, false, entry.channel)
  }
  activePreviewOutputs.clear()
  previewActiveNotes.value = new Set()
  activeVirtualKeys.clear()
}

function cleanupPreviewInput() {
  unbindPreviewInput?.()
  unbindPreviewInput = null
}

function expandRangeWithNote(noteId: number) {
  const sel = selectedDevice.value
  const cfg = currentInputConfig.value
  if (!sel || sel.kind !== 'input' || !cfg) return
  const clamped = Math.max(21, Math.min(108, Math.round(noteId)))
  let nextRange: KeyboardRange
  if (rangeCaptureFresh || !cfg.noteRange) {
    nextRange = { lowNote: clamped, highNote: clamped }
    rangeCaptureFresh = false
  } else {
    nextRange = {
      lowNote: Math.min(cfg.noteRange.lowNote, clamped),
      highNote: Math.max(cfg.noteRange.highNote, clamped),
    }
  }
  updateCurrentInput({ noteRange: nextRange })
}

function syncPreviewInputBinding() {
  cleanupPreviewInput()
  const sel = selectedDevice.value
  if (!sel || sel.kind !== 'input' || sel.id === VIRTUAL_PIANO_DEVICE_ID || !access) return
  unbindPreviewInput = bindInput(access, sel.id, (note, velocity, on) => {
    setActivePreviewNote(note, on)
    if (on) {
      expandRangeWithNote(note)
      if (settings.builtInSynthOutput.enabled) {
        const volScale = (currentInputConfig.value?.volumeScale ?? 100) / 100
        const effScale = Math.max(0, Math.min(1.5, volScale * (settings.builtInSynthOutput.volumeScale / 100)))
        if (effScale > 0) {
          void sharedSoundFontEngine.noteOn(PREVIEW_OWNER, `in-${note}`, note, velocity, 0, effScale, 0)
        }
      }
    } else {
      sharedSoundFontEngine.noteOff(PREVIEW_OWNER, `in-${note}`)
    }
  })
}

function openInputDevice(id: string, name: string) {
  stopAllPreviewAudio()
  channelPicker.value = null
  rangeCaptureFresh = id !== VIRTUAL_PIANO_DEVICE_ID
  clickedRangeFirstNote = null
  selectedDevice.value = { kind: 'input', id, name }
  syncPreviewInputBinding()
}

function openOutputDevice(id: string, name: string) {
  channelPicker.value = null
  cleanupPreviewInput()
  stopAllPreviewAudio()
  rangeCaptureFresh = false
  clickedRangeFirstNote = null
  selectedDevice.value = { kind: 'output', id, name }
}

function backToList() {
  channelPicker.value = null
  cleanupPreviewInput()
  stopAllPreviewAudio()
  selectedDevice.value = null
  if (route.query.device) {
    void router.replace({ name: 'settings-music-devices' })
  }
}

function updateCurrentInput(patch: Partial<MusicInputDeviceConfig>) {
  const sel = selectedDevice.value
  if (!sel || sel.kind !== 'input') return
  if (sel.id === VIRTUAL_PIANO_DEVICE_ID) {
    settings.updateVirtualPianoInput(patch)
  } else {
    settings.updateMidiInputDevice(sel.id, patch)
  }
}

function updateCurrentOutput(patch: Partial<MusicOutputDeviceConfig>) {
  const sel = selectedDevice.value
  if (!sel || sel.kind !== 'output') return
  if (sel.id === BUILTIN_SYNTH_DEVICE_ID) {
    settings.updateBuiltInSynthOutput(patch)
  } else {
    settings.updateMidiOutputDevice(sel.id, patch)
  }
}

function resetNoteRange() {
  const sel = selectedDevice.value
  if (!sel || sel.kind !== 'input') return
  clickedRangeFirstNote = null
  if (sel.id === VIRTUAL_PIANO_DEVICE_ID) {
    settings.updateVirtualPianoInput({ noteRange: { ...VIRTUAL_PIANO_DEFAULT_RANGE } })
    rangeCaptureFresh = false
  } else {
    settings.updateMidiInputDevice(sel.id, { noteRange: null })
    rangeCaptureFresh = true
  }
}

function handlePreviewNoteOn(noteId: number) {
  setActivePreviewNote(noteId, true)
  const sel = selectedDevice.value
  if (!sel) return

  if (sel.kind === 'input') {
    if (clickedRangeFirstNote === null) {
      clickedRangeFirstNote = noteId
      updateCurrentInput({ noteRange: { lowNote: noteId, highNote: noteId } })
      rangeCaptureFresh = false
    } else {
      const lowNote = Math.min(clickedRangeFirstNote, noteId)
      const highNote = Math.max(clickedRangeFirstNote, noteId)
      updateCurrentInput({ noteRange: { lowNote, highNote } })
      clickedRangeFirstNote = null
    }
    if (settings.builtInSynthOutput.enabled) {
      const volScale = (currentInputConfig.value?.volumeScale ?? 100) / 100
      const effScale = Math.max(0, Math.min(1.5, volScale * (settings.builtInSynthOutput.volumeScale / 100)))
      if (effScale > 0) {
        void sharedSoundFontEngine.noteOn(PREVIEW_OWNER, `click-${noteId}`, noteId, 88, 0, effScale, 0)
      }
    }
    return
  }

  const outCfg = currentOutputConfig.value
  if (!outCfg) return
  if (sel.id === BUILTIN_SYNTH_DEVICE_ID) {
    const scale = Math.max(0, Math.min(1.5, outCfg.volumeScale / 100))
    if (scale > 0) {
      void sharedSoundFontEngine.noteOn(PREVIEW_OWNER, `out-${noteId}`, noteId, 90, 0, scale, 0)
    }
  } else {
    const channel = outCfg.midiChannel === 'all' ? 0 : outCfg.midiChannel
    const velocity = scaleVelocity(90, outCfg.volumeScale)
    if (velocity > 0) {
      sendNote(access, sel.id, noteId, velocity, true, channel)
      activePreviewOutputs.set(noteId, { targetId: sel.id, channel })
    }
  }
}

function handlePreviewNoteOff(noteId: number) {
  setActivePreviewNote(noteId, false)
  sharedSoundFontEngine.noteOff(PREVIEW_OWNER, `click-${noteId}`)
  sharedSoundFontEngine.noteOff(PREVIEW_OWNER, `out-${noteId}`)
  const entry = activePreviewOutputs.get(noteId)
  if (entry) {
    activePreviewOutputs.delete(noteId)
    sendNote(access, entry.targetId, noteId, 0, false, entry.channel)
  }
}

function isTypingTarget(target: EventTarget | null) {
  if (!(target instanceof Element)) return false
  const tagName = target.tagName.toLowerCase()
  if (tagName === 'input' || tagName === 'textarea' || tagName === 'select') return true
  const editable = target.closest('[contenteditable]')
  return editable !== null && editable.getAttribute('contenteditable') !== 'false'
}

function handleWindowKeyDown(event: KeyboardEvent) {
  if (!isVirtualPianoSelected.value || isTypingTarget(event.target) || event.repeat || event.ctrlKey || event.altKey || event.metaKey) return
  const key = event.key.toLowerCase()
  const noteId = getVirtualPianoNoteIdFromKey(key)
  if (noteId === null || activeVirtualKeys.has(key)) return
  activeVirtualKeys.add(key)
  setActivePreviewNote(noteId, true)
  if (settings.builtInSynthOutput.enabled) {
    const scale = Math.max(0, Math.min(1.5, (settings.virtualPianoInput.volumeScale / 100) * (settings.builtInSynthOutput.volumeScale / 100)))
    if (scale > 0) {
      void sharedSoundFontEngine.noteOn(PREVIEW_OWNER, `vp-${noteId}`, noteId, 86, 0, scale, 0)
    }
  }
}

function handleWindowKeyUp(event: KeyboardEvent) {
  const key = event.key.toLowerCase()
  if (!activeVirtualKeys.has(key)) return
  activeVirtualKeys.delete(key)
  const noteId = getVirtualPianoNoteIdFromKey(key)
  if (noteId === null) return
  setActivePreviewNote(noteId, false)
  sharedSoundFontEngine.noteOff(PREVIEW_OWNER, `vp-${noteId}`)
}

watch(() => route.query.device, () => {
  applyRouteQuerySelection()
})

onMounted(() => {
  void reconnect()
  window.addEventListener('keydown', handleWindowKeyDown)
  window.addEventListener('keyup', handleWindowKeyUp)
})

onBeforeUnmount(() => {
  disposed = true
  cleanupPreviewInput()
  stopAllPreviewAudio()
  access?.removeEventListener('statechange', refreshDevices)
  window.removeEventListener('keydown', handleWindowKeyDown)
  window.removeEventListener('keyup', handleWindowKeyUp)
})
</script>

<template>
  <div class="settings-page music-devices-page">
    <!-- View A: Grouped Device List -->
    <template v-if="!selectedDevice">
      <SettingsSection :title="t('settings.musicInput')">
        <button
          type="button"
          class="device-list-row"
          @click="openInputDevice(VIRTUAL_PIANO_DEVICE_ID, t('settings.virtualPiano'))"
        >
          <span class="device-row-name">{{ t('settings.virtualPiano') }}</span>
          <span class="device-row-status">
            <span>{{ virtualPianoSummary }}</span>
            <i class="fa-solid fa-chevron-right" aria-hidden="true" />
          </span>
        </button>

        <button
          v-for="device in inputs"
          :key="`in-${device.id}`"
          type="button"
          class="device-list-row"
          @click="openInputDevice(device.id, device.name)"
        >
          <span class="device-row-name">{{ device.name }}</span>
          <span class="device-row-status">
            <span>{{ inputDeviceSummary(device.id) }}</span>
            <i class="fa-solid fa-chevron-right" aria-hidden="true" />
          </span>
        </button>
      </SettingsSection>

      <SettingsSection :title="t('settings.musicOutput')">
        <button
          type="button"
          class="device-list-row"
          @click="openOutputDevice(BUILTIN_SYNTH_DEVICE_ID, t('settings.builtInMidiSynthesizer'))"
        >
          <span class="device-row-name">{{ t('settings.builtInMidiSynthesizer') }}</span>
          <span class="device-row-status">
            <span>{{ outputDeviceSummary(settings.builtInSynthOutput, false) }}</span>
            <i class="fa-solid fa-chevron-right" aria-hidden="true" />
          </span>
        </button>

        <button
          v-for="device in outputs"
          :key="`out-${device.id}`"
          type="button"
          class="device-list-row"
          @click="openOutputDevice(device.id, device.name)"
        >
          <span class="device-row-name">{{ device.name }}</span>
          <span class="device-row-status">
            <span>{{ outputDeviceSummary(settings.getMidiOutputConfig(device.id), true) }}</span>
            <i class="fa-solid fa-chevron-right" aria-hidden="true" />
          </span>
        </button>
      </SettingsSection>

      <button
        type="button"
        class="refresh-devices-card"
        :disabled="loading"
        @click="reconnect"
      >
        <i class="fa-solid fa-rotate" :class="{ 'fa-spin': loading }" aria-hidden="true" />
        <span>{{ t('settings.refreshDevices') }}</span>
      </button>

      <p v-if="!supported || error" class="device-hint-error">
        {{ t(`settings.${error || 'midiUnsupported'}`) }}
      </p>
    </template>

    <!-- View B: Input Device Detail -->
    <template v-else-if="selectedDevice.kind === 'input' && currentInputConfig">
      <header class="device-detail-header">
        <button type="button" class="device-back-btn" @click="backToList">
          <i class="fa-solid fa-chevron-left" aria-hidden="true" />
          <span>{{ t('settings.musicDevices') }}</span>
        </button>
        <h2>{{ selectedDevice.name }}</h2>
        <span class="device-detail-spacer" />
      </header>

      <SettingsSection>
        <SettingsRow :title="t('settings.useInputFromDevice')">
          <SettingsToggle
            :model-value="currentInputConfig.enabled"
            @change="updateCurrentInput({ enabled: $event })"
          />
        </SettingsRow>
      </SettingsSection>

      <SettingsSection :title="t('settings.inputDeviceSettings')" :note="t('settings.inputVolumeScaleCaption')">
        <SettingsRow :title="t('settings.volumeScale')">
          <div class="volume-scale-control">
            <i class="fa-solid fa-volume-low" aria-hidden="true" />
            <input
              type="range"
              min="0"
              max="200"
              step="1"
              class="volume-range-slider"
              :value="currentInputConfig.volumeScale"
              @input="updateCurrentInput({ volumeScale: Number(($event.target as HTMLInputElement).value) })"
            />
            <i class="fa-solid fa-volume-high" aria-hidden="true" />
            <span class="volume-scale-value">{{ currentInputConfig.volumeScale }}%</span>
          </div>
        </SettingsRow>
      </SettingsSection>

      <SettingsSection :note="t('settings.noteRangeCaption')">
        <SettingsRow :title="t('settings.noteRange')">
          <div class="note-range-control">
            <span class="note-range-value">{{ formatNoteRangeDisplay(currentInputConfig.noteRange) }}</span>
            <BaseButton v-if="canResetNoteRange" size="sm" @click="resetNoteRange">
              {{ t('settings.resetRange') }}
            </BaseButton>
          </div>
        </SettingsRow>
      </SettingsSection>

      <DevicePreviewKeyboard
        :active-notes="previewActiveNotes"
        :note-range="currentInputConfig.noteRange"
        @note-on="handlePreviewNoteOn"
        @note-off="handlePreviewNoteOff"
      />
    </template>

    <!-- Output channel picker -->
    <template v-else-if="selectedDevice.kind === 'output' && currentOutputConfig && channelPicker">
      <header class="device-detail-header">
        <button ref="pickerBackButton" type="button" class="device-back-btn" @click="closeChannelPicker">
          <i class="fa-solid fa-chevron-left" aria-hidden="true" />
          <span>{{ t('common.back') }}</span>
        </button>
        <h2>{{ selectedDevice.name }} · {{ t(channelPicker === 'keyLights' ? 'settings.outputKeyLights' : 'settings.midiChannel') }}</h2>
        <span class="device-detail-spacer" />
      </header>

      <SettingsSection>
        <button
          v-for="option in channelOptions"
          :key="option.value"
          type="button"
          class="device-list-row picker-option-row"
          :aria-pressed="currentPickerValue === option.value"
          @click="selectChannelOption(option.value)"
        >
          <span>{{ option.label }}</span>
          <span class="picker-option-end">
            <span v-if="option.hint" class="picker-option-hint">{{ option.hint }}</span>
            <i v-if="currentPickerValue === option.value" class="fa-solid fa-check picker-check" aria-hidden="true" />
          </span>
        </button>
      </SettingsSection>
    </template>

    <!-- View C: Output Device Detail -->
    <template v-else-if="selectedDevice.kind === 'output' && currentOutputConfig">
      <header class="device-detail-header">
        <button type="button" class="device-back-btn" @click="backToList">
          <i class="fa-solid fa-chevron-left" aria-hidden="true" />
          <span>{{ t('settings.musicDevices') }}</span>
        </button>
        <h2>{{ selectedDevice.name }}</h2>
        <span class="device-detail-spacer" />
      </header>

      <SettingsSection>
        <SettingsRow :title="t('settings.sendOutputToDevice')">
          <SettingsToggle
            :model-value="currentOutputConfig.enabled"
            @change="updateCurrentOutput({ enabled: $event })"
          />
        </SettingsRow>
      </SettingsSection>

      <SettingsSection
        :title="t('settings.useDeviceFor')"
        :note="isExternalOutputSelected ? t('settings.preventLocalNotesCaption') : undefined"
      >
        <SettingsRow :title="t('settings.outputMyNotes')">
          <SettingsToggle
            :model-value="currentOutputConfig.myNotes"
            @change="updateCurrentOutput({ myNotes: $event })"
          />
        </SettingsRow>
        <SettingsRow :title="t('settings.outputBackgroundInstruments')">
          <SettingsToggle
            :model-value="currentOutputConfig.backgroundInstruments"
            @change="updateCurrentOutput({ backgroundInstruments: $event })"
          />
        </SettingsRow>
        <SettingsRow :title="t('settings.outputPercussion')">
          <SettingsToggle
            :model-value="currentOutputConfig.percussion"
            @change="updateCurrentOutput({ percussion: $event })"
          />
        </SettingsRow>
        <SettingsRow :title="t('settings.outputMetronome')">
          <SettingsToggle
            :model-value="currentOutputConfig.metronome"
            @change="updateCurrentOutput({ metronome: $event })"
          />
        </SettingsRow>
        <template v-if="isExternalOutputSelected">
          <button ref="keyLightsPickerButton" type="button" class="device-list-row channel-choice-row" @click="openChannelPicker('keyLights')">
            <span class="device-row-name">{{ t('settings.outputKeyLights') }}</span>
            <span class="device-row-status">
              <span>{{ channelLabel(String(currentOutputConfig.keyLights)) }}</span>
              <i class="fa-solid fa-chevron-right" aria-hidden="true" />
            </span>
          </button>
          <SettingsRow :title="t('settings.preventLocalNotes')">
            <SettingsToggle
              :model-value="currentOutputConfig.preventLocalNotes"
              @change="updateCurrentOutput({ preventLocalNotes: $event })"
            />
          </SettingsRow>
        </template>
      </SettingsSection>

      <SettingsSection :note="t('settings.outputVolumeScaleCaption')">
        <SettingsRow :title="t('settings.volumeScale')">
          <div class="volume-scale-control">
            <i class="fa-solid fa-volume-low" aria-hidden="true" />
            <input
              type="range"
              min="0"
              max="200"
              step="1"
              class="volume-range-slider"
              :value="currentOutputConfig.volumeScale"
              @input="updateCurrentOutput({ volumeScale: Number(($event.target as HTMLInputElement).value) })"
            />
            <i class="fa-solid fa-volume-high" aria-hidden="true" />
            <span class="volume-scale-value">{{ currentOutputConfig.volumeScale }}%</span>
          </div>
        </SettingsRow>
      </SettingsSection>

      <SettingsSection v-if="isExternalOutputSelected" :note="t('settings.midiChannelCaption')">
        <button ref="midiChannelPickerButton" type="button" class="device-list-row channel-choice-row" @click="openChannelPicker('midiChannel')">
          <span class="device-row-name">{{ t('settings.midiChannel') }}</span>
          <span class="device-row-status">
            <span>{{ channelLabel(currentOutputConfig.midiChannel === 'all' ? 'all' : String(currentOutputConfig.midiChannel)) }}</span>
            <i class="fa-solid fa-chevron-right" aria-hidden="true" />
          </span>
        </button>
      </SettingsSection>

      <DevicePreviewKeyboard
        :active-notes="previewActiveNotes"
        @note-on="handlePreviewNoteOn"
        @note-off="handlePreviewNoteOff"
      />

      <SettingsSection
        v-if="isBuiltInSynthSelected"
        :title="t('settings.soundFont')"
        :description="soundfont.activeFont?.name || t('settings.soundFontDescription')"
      >
        <div class="embedded-soundfont-wrap">
          <SoundFontPanel />
        </div>
      </SettingsSection>
    </template>
  </div>
</template>

<style scoped>
.music-devices-page {
  gap: 1rem;
}

.device-list-row {
  width: 100%;
  min-height: 2.85rem;
  padding: 0.62rem 0.9rem;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 1rem;
  border: 0;
  border-bottom: 1px solid var(--color-border-subtle);
  background: transparent;
  color: var(--color-text-primary);
  text-align: left;
  cursor: pointer;
  transition: background-color 0.14s ease;
}

.device-list-row:last-child {
  border-bottom: 0;
}

.device-list-row:hover {
  background: var(--color-bg-hover, rgba(255, 255, 255, 0.06));
}

.device-row-name {
  font-size: 0.95rem;
  font-weight: 500;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.device-row-status {
  display: inline-flex;
  align-items: center;
  gap: 0.55rem;
  color: var(--color-text-muted);
  font-size: 0.88rem;
  flex-shrink: 0;
}

.device-row-status i {
  font-size: 0.72rem;
  opacity: 0.8;
}

.channel-choice-row {
  padding-inline-start: 0.62rem;
}

.refresh-devices-card {
  width: 100%;
  min-height: 2.95rem;
  padding: 0.65rem 1rem;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 0.65rem;
  border: 1px solid var(--color-border-default);
  border-radius: 0.62rem;
  background: var(--color-bg-card);
  box-shadow: inset 0 1px 0 var(--color-border-subtle), var(--shadow-sm);
  color: var(--color-text-primary);
  font-size: 0.95rem;
  font-weight: 500;
  cursor: pointer;
  transition: background-color 0.14s ease, border-color 0.14s ease;
}

.refresh-devices-card:hover:not(:disabled) {
  background: var(--color-bg-hover, rgba(255, 255, 255, 0.08));
  border-color: var(--color-border-input);
}

.refresh-devices-card:disabled {
  opacity: 0.65;
  cursor: default;
}

.device-hint-error {
  margin: 0;
  text-align: center;
  color: var(--color-text-muted);
  font-size: 0.8rem;
}

.device-detail-header {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr) auto;
  align-items: center;
  gap: 0.75rem;
  padding: 0.15rem 0.1rem;
}

.device-detail-header h2 {
  margin: 0;
  text-align: center;
  font-size: 1.12rem;
  font-weight: 600;
  color: var(--color-text-primary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.device-back-btn {
  display: inline-flex;
  align-items: center;
  gap: 0.4rem;
  min-height: 2rem;
  padding: 0.34rem 0.72rem;
  border: 1px solid var(--color-border-default);
  border-radius: 0.42rem;
  background: var(--color-btn-secondary-bg);
  color: var(--color-btn-secondary-text);
  font-size: 0.85rem;
  cursor: pointer;
}

.device-back-btn:hover {
  background: var(--color-btn-secondary-hover);
}

.device-detail-spacer {
  min-width: 2rem;
}

.volume-scale-control {
  display: flex;
  align-items: center;
  gap: 0.6rem;
  min-width: min(19rem, 100%);
}

.volume-scale-control i {
  color: var(--color-text-muted);
  font-size: 0.82rem;
}

.volume-range-slider {
  flex: 1;
  min-width: 8rem;
  accent-color: #22c55e;
  cursor: pointer;
}

.volume-scale-value {
  min-width: 3rem;
  text-align: right;
  font-size: 0.88rem;
  font-variant-numeric: tabular-nums;
  color: var(--color-text-muted);
}

.note-range-control {
  display: inline-flex;
  align-items: center;
  gap: 0.65rem;
}

.note-range-value {
  font-size: 0.88rem;
  color: var(--color-text-muted);
}

.embedded-soundfont-wrap {
  padding: 0.6rem;
}
.picker-option-end {
  display: inline-flex;
  align-items: center;
  justify-content: flex-end;
  gap: 0.5rem;
  flex: 0 1 auto;
  min-width: 0;
  text-align: right;
}

.picker-option-hint {
  color: var(--color-text-muted);
  font-size: 0.82rem;
  font-weight: 400;
  white-space: normal;
  line-height: 1.25;
}

.picker-check {
  color: var(--color-accent-amber);
}
</style>
