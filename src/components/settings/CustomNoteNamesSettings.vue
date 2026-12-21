<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useSettingsStore } from '../../stores/settingsStore'
import { parseCustomNoteNames } from '../../modules/render/pianoLabels'
import BaseToggle from '../ui/BaseToggle.vue'

const { t } = useI18n()
const settings = useSettingsStore()
const presets = computed(() => [
  { value: 'standard', label: t('labelsDialog.customNoteNames.standard'), names: 'C,D,E,F,G,A,B' },
  { value: 'solfege', label: t('labelsDialog.customNoteNames.solfege'), names: 'Do,Re,Mi,Fa,Sol,La,Si' },
  { value: 'vietnamese', label: t('labelsDialog.customNoteNames.vietnamese'), names: 'Đô,Rê,Mi,Pha,Sol,La,Si' },
  { value: 'korean', label: t('labelsDialog.customNoteNames.korean'), names: '도,레,미,파,솔,라,시' },
  { value: 'japanese', label: t('labelsDialog.customNoteNames.japanese'), names: 'ド,レ,ミ,ファ,ソ,ラ,シ' },
  { value: 'custom', label: t('labelsDialog.customNoteNames.custom'), names: '' },
])
const draft = ref(settings.customNoteNamesText)
const parsedNames = computed(() => parseCustomNoteNames(draft.value))
const error = computed(() => parsedNames.value ? '' : t('labelsDialog.customNoteNames.error'))
const preview = computed(() => parsedNames.value ?? [])
const selectedPreset = computed(() => presets.value.find(preset => preset.names === draft.value)?.value ?? 'custom')

watch(() => settings.customNoteNamesText, value => { draft.value = value })
function updateText(value: string) {
  draft.value = value
  if (!error.value) settings.setCustomNoteNamesText(value)
}
function choosePreset(value: string) {
  const preset = presets.value.find(item => item.value === value)
  if (preset?.names) updateText(preset.names)
}
</script>

<template>
  <section class="custom-note-names">
    <div class="custom-note-names-heading">
      <span>{{ t('labelsDialog.customNoteNames.title') }}</span>
      <label class="custom-note-names-toggle">
        <span>{{ t('labelsDialog.customNoteNames.toggle') }}</span>
        <BaseToggle :model-value="settings.customNoteNamesEnabled" @update:model-value="(enabled) => settings.setCustomNoteNamesEnabled(enabled)" />
      </label>
    </div>
    <div v-if="settings.customNoteNamesEnabled" class="custom-note-names-fields">
      <label class="custom-note-names-label">
        <span>{{ t('labelsDialog.customNoteNames.preset') }}</span>
        <select :value="selectedPreset" @change="choosePreset(($event.target as HTMLSelectElement).value)">
          <option v-for="preset in presets" :key="preset.value" :value="preset.value">{{ preset.label }}</option>
        </select>
      </label>
      <label class="custom-note-names-label">
        <span>{{ t('labelsDialog.customNoteNames.input') }}</span>
        <input :value="draft" type="text" :aria-invalid="!!error" :aria-describedby="error ? 'custom-note-names-error' : undefined" @input="updateText(($event.target as HTMLInputElement).value)">
      </label>
      <p v-if="error" id="custom-note-names-error" class="custom-note-names-error" role="alert">{{ error }}</p>
      <div v-else class="custom-note-names-preview" aria-live="polite">
        <span>{{ t('labelsDialog.customNoteNames.preview') }}</span>
        <ol><li v-for="(name, index) in preview" :key="index">{{ name }}</li></ol>
      </div>
    </div>
  </section>
</template>

<style scoped>
.custom-note-names { display: flex; flex-direction: column; gap: 0.55rem; padding: 0.7rem; border: 1px solid var(--color-border-subtle); border-radius: 8px; }
.custom-note-names-heading, .custom-note-names-toggle { display: flex; align-items: center; justify-content: space-between; gap: 0.7rem; }
.custom-note-names-heading { color: var(--color-text-primary); font-weight: 600; }
.custom-note-names-toggle { font-size: 0.88rem; font-weight: 400; }
.custom-note-names-fields { display: grid; gap: 0.55rem; }
.custom-note-names-label { display: grid; gap: 0.3rem; color: var(--color-text-secondary); font-size: 0.85rem; }
.custom-note-names-label input, .custom-note-names-label select { width: 100%; min-width: 0; box-sizing: border-box; padding: 0.5rem; border: 1px solid var(--color-border-input); border-radius: 6px; background: var(--color-bg-input); color: var(--color-text-primary); }
.custom-note-names-label input[aria-invalid="true"] { border-color: var(--color-danger, #d44); }
.custom-note-names-error { margin: 0; color: var(--color-danger, #d44); font-size: 0.82rem; }
.custom-note-names-preview { display: grid; gap: 0.3rem; color: var(--color-text-secondary); font-size: 0.82rem; }
.custom-note-names-preview ol { display: grid; grid-template-columns: repeat(6, minmax(0, 1fr)); gap: 0.25rem; margin: 0; padding: 0; list-style: none; }
.custom-note-names-preview li { overflow: hidden; padding: 0.25rem; border-radius: 4px; background: var(--color-bg-input); color: var(--color-text-primary); text-align: center; text-overflow: ellipsis; white-space: nowrap; }
</style>
