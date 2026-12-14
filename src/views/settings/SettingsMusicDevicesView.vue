<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import SettingsRow from '../../components/settings/ui/SettingsRow.vue'
import SettingsSection from '../../components/settings/ui/SettingsSection.vue'
import SettingsToggle from '../../components/settings/ui/SettingsToggle.vue'
import BaseSelect from '../../components/ui/BaseSelect.vue'
import BaseButton from '../../components/ui/BaseButton.vue'
import { connectMidi, isWebMidiSupported, listInputs, listOutputs, type MidiAccess, type MidiDeviceInfo, type MidiFailure } from '../../modules/midi/webMidi'
import { useSettingsStore } from '../../stores/settingsStore'

const { t } = useI18n()
const settings = useSettingsStore()
const supported = isWebMidiSupported()
const inputs = ref<MidiDeviceInfo[]>([])
const outputs = ref<MidiDeviceInfo[]>([])
let access: MidiAccess | null = null
let disposed = false
const loading = ref(true)
const error = ref<MidiFailure | null>(null)
const status = computed(() => {
  if (loading.value) return t('common.loadingData')
  if (error.value) return t(`settings.${error.value}`)
  if (!inputs.value.length || (settings.midiInputId && !inputs.value.some(input => input.id === settings.midiInputId))) {
    return t('settings.midiNoInput')
  }
  return t('settings.midiInputDescription')
})

function refreshDevices() {
  inputs.value = listInputs(access)
  outputs.value = listOutputs(access)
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
}

onMounted(reconnect)
onUnmounted(() => {
  disposed = true
  access?.removeEventListener('statechange', refreshDevices)
})

function selectInput(id: string) {
  settings.patchSettings({ midiInputId: id })
}

function selectOutput(id: string) {
  settings.patchSettings({ midiOutputId: id })
}
</script>

<template>
  <div class="settings-page">
    <header class="settings-page-title">
      <div>
        <h2>{{ t('settings.musicDevices') }}</h2>
        <p>{{ t('settings.musicDevicesDescription') }}</p>
      </div>
      <span class="settings-pill">{{ supported ? t('settings.webMidi') : t('settings.unavailable') }}</span>
    </header>

    <SettingsSection :title="t('settings.musicInput')" :description="t('settings.musicInputDescription')">
      <SettingsRow :title="t('settings.synthesiaVirtualPiano')" :description="t('settings.virtualPianoDescription')">
        <span class="device-count">{{ t('settings.keys18') }}</span>
      </SettingsRow>
      <SettingsRow :title="t('settings.midiInput')" :description="status">
        <BaseButton v-if="supported" size="sm" :disabled="loading" @click="reconnect">{{ t('sheetMusic.retry') }}</BaseButton>
        <BaseSelect class="settings-control" :disabled="loading || !!error" :model-value="settings.midiInputId" @update:model-value="selectInput($event as string)">
          <option value="">{{ t('settings.noneSelected') }}</option>
          <option v-for="device in inputs" :key="device.id" :value="device.id">{{ device.name }}</option>
        </BaseSelect>
      </SettingsRow>
      <SettingsRow :title="t('settings.autoConnectLastInput')" :description="t('settings.autoConnectLastInputDescription')">
        <SettingsToggle :model-value="settings.musicDevicesAutoConnectInput" @change="settings.patchSettings({ musicDevicesAutoConnectInput: $event })" />
      </SettingsRow>
    </SettingsSection>

    <SettingsSection :title="t('settings.musicOutput')">
      <SettingsRow :title="t('settings.builtInMidiSynthesizer')" :description="t('settings.builtInSynthDescription')">
        <SettingsToggle :model-value="settings.musicDevicesPreferBuiltInSynth" @change="settings.patchSettings({ musicDevicesPreferBuiltInSynth: $event })" />
      </SettingsRow>
      <SettingsRow :title="t('settings.midiOutput')" :description="t('settings.midiOutputDescription')">
        <BaseSelect class="settings-control" :disabled="loading || !!error" :model-value="settings.midiOutputId" @update:model-value="selectOutput($event as string)">
          <option value="">{{ t('settings.builtInMidiSynthesizer') }}</option>
          <option v-for="device in outputs" :key="device.id" :value="device.id">{{ device.name }}</option>
        </BaseSelect>
      </SettingsRow>
      <SettingsRow :title="t('settings.autoConnectLastOutput')" :description="t('settings.autoConnectLastOutputDescription')">
        <SettingsToggle :model-value="settings.musicDevicesAutoConnectOutput" @change="settings.patchSettings({ musicDevicesAutoConnectOutput: $event })" />
      </SettingsRow>
    </SettingsSection>
  </div>
</template>

<style scoped>
.device-count {
  color: var(--color-text-muted);
  font-size: 0.78rem;
}
</style>

