<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import type { SheetMusicNoteLabelMode } from '../../../types/settings'
import { useSettingsStore } from '../../../stores/settingsStore'
import BasePopover from '../../ui/BasePopover.vue'
import BaseToggle from '../../ui/BaseToggle.vue'
import BaseSlider from '../../ui/BaseSlider.vue'
import BaseSelect from '../../ui/BaseSelect.vue'

interface Props {
  show: boolean
  popupStyle?: { top: string; left: string }
  arrowStyle?: { top: string; left?: string; right?: string }
  arrowPlacement?: 'left' | 'right'
}

defineProps<Props>()
const emit = defineEmits<{
  close: []
}>()

const { t } = useI18n()
const settings = useSettingsStore()

const sheetNoteLabelModes = computed<Array<{ value: SheetMusicNoteLabelMode; label: string }>>(() => [
  { value: 'auto', label: t('settings.sheetMusicNoteLabelModes.auto') },
  { value: 'english', label: t('settings.sheetMusicNoteLabelModes.english') },
  { value: 'solfege', label: t('settings.sheetMusicNoteLabelModes.solfege') },
  { value: 'scale-number', label: t('settings.sheetMusicNoteLabelModes.scaleNumber') },
  { value: 'finger-hint', label: t('settings.sheetMusicNoteLabelModes.fingerHint') },
])
</script>

<template>
  <BasePopover
    :show="show"
    :popup-style="popupStyle"
    :arrow-style="arrowStyle"
    :arrow-placement="arrowPlacement"
    width="320px"
    @close="emit('close')"
  >
    <div class="sheet-music-settings">
      <div class="setting-item">
        <span class="setting-label">{{ t('settings.sheetMusic') }}</span>
        <BaseToggle :model-value="settings.showSheetMusic" @update:model-value="(v) => settings.patchSettings({ showSheetMusic: v })" />
      </div>

      <div v-if="settings.showSheetMusic" class="setting-item">
        <span class="setting-label">{{ t('settings.sheetMusicCentered') }}</span>
        <BaseToggle :model-value="settings.sheetMusicCentered" @update:model-value="(v) => { settings.sheetMusicCentered = v; settings.persist() }" />
      </div>

      <div v-if="settings.showSheetMusic" class="setting-item setting-item--stack">
        <div class="setting-row-top">
          <span class="setting-label">{{ t('settings.sheetMusicZoom') }}</span>
          <span class="setting-value">{{ settings.sheetMusicZoomPercent }}%</span>
        </div>
        <BaseSlider class="compact" :min="70" :max="220" :step="10" :model-value="settings.sheetMusicZoomPercent" @update:model-value="settings.setSheetMusicZoomPercent($event)" />
      </div>

      <div v-if="settings.showSheetMusic" class="setting-item">
        <span class="setting-label">{{ t('settings.sheetMusicNoteLabels') }}</span>
        <BaseToggle :model-value="settings.showSheetMusicNoteLabels" @update:model-value="(v) => settings.setShowSheetMusicNoteLabels(v)" />
      </div>

      <div v-if="settings.showSheetMusic && settings.showSheetMusicNoteLabels" class="setting-item setting-item--stack">
        <BaseSelect
          :label="t('settings.sheetMusicNoteLabelMode')"
          :model-value="settings.sheetMusicNoteLabelMode"
          :options="sheetNoteLabelModes"
          @update:model-value="(v) => settings.setSheetMusicNoteLabelMode(v as SheetMusicNoteLabelMode)"
        />
      </div>

      <div class="setting-item">
        <span class="setting-label">{{ t('settings.sheetMusicOnly') }}</span>
        <BaseToggle :model-value="settings.sheetMusicOnly" @update:model-value="settings.setSheetMusicOnly($event)" />
      </div>

      <div v-if="settings.showSheetMusic && (settings.sheetMusicOnly || !settings.showFallingNotes)" class="setting-item">
        <span class="setting-label">{{ t('settings.hideKeyboardInSheetOnly') }}</span>
        <BaseToggle :model-value="settings.hideKeyboardInSheetOnly" @update:model-value="settings.setHideKeyboardInSheetOnly($event)" />
      </div>
    </div>
  </BasePopover>
</template>

<style scoped>
.sheet-music-settings {
  display: flex;
  flex-direction: column;
  gap: 0.5rem;
}

.setting-item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 1rem;
  padding: 0.75rem;
  border-radius: 8px;
  background: var(--color-bg-subtle);
  border: 1px solid var(--color-border-default);
}

.setting-label {
  color: var(--color-text-primary);
  font-size: 0.95rem;
  font-weight: 500;
}

.setting-item--stack {
  flex-direction: column;
  align-items: stretch;
  gap: 0.5rem;
}

.setting-row-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.5rem;
}

.setting-value {
  color: var(--color-text-secondary);
  font-size: 0.85rem;
  font-weight: 600;
}
</style>
