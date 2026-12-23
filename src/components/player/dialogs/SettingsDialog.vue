<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import type { SheetMusicNoteLabelMode } from '../../../types/settings'
import { useSettingsStore } from '../../../stores/settingsStore'
import { usePlayerStore } from '../../../stores/playerStore'
import BaseToggle from '../../ui/BaseToggle.vue'
import BaseSlider from '../../ui/BaseSlider.vue'

interface Props {
  show: boolean
  popupStyle?: { top: string; left: string }
  arrowStyle?: { top: string; left?: string; right?: string }
  arrowPlacement?: 'left' | 'right'
}

const props = withDefaults(defineProps<Props>(), {
  popupStyle: () => ({ top: '0px', left: '0px' }),
  arrowStyle: () => ({ top: '0px', right: '-7px' }),
  arrowPlacement: 'right'
})

const emit = defineEmits<{
  close: []
}>()

const { t } = useI18n()
const settings = useSettingsStore()
const player = usePlayerStore()
const sheetNoteLabelModes = computed<Array<{ value: SheetMusicNoteLabelMode; label: string }>>(() => [
  { value: 'auto', label: t('settings.sheetMusicNoteLabelModes.auto') },
  { value: 'english', label: t('settings.sheetMusicNoteLabelModes.english') },
  { value: 'solfege', label: t('settings.sheetMusicNoteLabelModes.solfege') },
  { value: 'scale-number', label: t('settings.sheetMusicNoteLabelModes.scaleNumber') },
])

function handleClickOutside(event: MouseEvent) {
  const target = event.target as HTMLElement
  if (target.closest('.settings-dialog-container')) return
  emit('close')
}
</script>

<template>
  <Teleport to="body">
    <Transition name="settings-dialog">
      <div v-if="show" class="settings-dialog-wrapper" @click="handleClickOutside">
        <div
          class="settings-dialog-container"
          :style="popupStyle"
          @click.stop
        >
          <div class="settings-dialog-content" :style="{ maxHeight: `calc(100dvh - ${popupStyle.top} - 10px)` }">
            <div class="setting-item">
              <span class="setting-label">{{ t('settings.fallingNotes') }}</span>
              <BaseToggle :model-value="settings.showFallingNotes" @update:model-value="(v) => { settings.showFallingNotes = v; settings.persist() }" />
            </div>

            <div class="setting-item">
              <span class="setting-label">{{ t('settings.fallingMeasureLines') }}</span>
              <BaseToggle :model-value="settings.showGrid" @update:model-value="(v) => { settings.showGrid = v; settings.persist() }" />
            </div>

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
              <span class="setting-label">{{ t('settings.sheetMusicNoteLabelMode') }}</span>
              <div class="sheet-label-modes" role="group" :aria-label="t('settings.sheetMusicNoteLabelMode')">
                <button
                  v-for="mode in sheetNoteLabelModes"
                  :key="mode.value"
                  type="button"
                  class="sheet-label-mode-btn"
                  :class="{ active: settings.sheetMusicNoteLabelMode === mode.value }"
                  :aria-pressed="settings.sheetMusicNoteLabelMode === mode.value"
                  @click="settings.setSheetMusicNoteLabelMode(mode.value)"
                >{{ mode.label }}</button>
              </div>
            </div>

            <div class="setting-item">
              <span class="setting-label">{{ t('settings.sheetMusicOnly') }}</span>
              <BaseToggle :model-value="settings.sheetMusicOnly" @update:model-value="settings.setSheetMusicOnly($event)" />
            </div>

            <div v-if="settings.showSheetMusic && (settings.sheetMusicOnly || !settings.showFallingNotes)" class="setting-item">
              <span class="setting-label">{{ t('settings.hideKeyboardInSheetOnly') }}</span>
              <BaseToggle :model-value="settings.hideKeyboardInSheetOnly" @update:model-value="settings.setHideKeyboardInSheetOnly($event)" />
            </div>

            <div class="setting-item">
              <span class="setting-label">{{ t('settings.karaokeSub') }}</span>
              <BaseToggle :model-value="settings.showKaraokeSub" @update:model-value="(v) => { settings.showKaraokeSub = v; settings.persist() }" />
            </div>

            <div class="setting-item">
              <span class="setting-label">{{ t('settings.floatingPlaybackController') }}</span>
              <BaseToggle :model-value="settings.floatingPlaybackController" @update:model-value="(v) => settings.setFloatingPlaybackController(v)" />
            </div>

            <div v-if="player.session?.mode === 'noteMemory'" class="setting-item">
              <span class="setting-label">{{ t('settings.waitModeRolledChords') }}</span>
              <BaseToggle :model-value="settings.waitModeRolledChords" @update:model-value="(v) => settings.setWaitModeRolledChords(v)" />
            </div>
          </div>
          <div
            class="settings-dialog-arrow"
            :class="arrowPlacement"
            :style="arrowStyle"
          ></div>
        </div>
      </div>
    </Transition>
  </Teleport>
</template>

<style scoped>
.settings-dialog-wrapper {
  position: fixed;
  inset: 0;
  z-index: 100;
}

.settings-dialog-container {
  position: absolute;
  display: flex;
  flex-direction: column;
  width: 280px;
  border-radius: 12px;
  background: var(--color-bg-elevated);
  border: 1px solid var(--color-border-default);
  box-shadow: var(--shadow-lg);
  overflow: visible;
  z-index: 100;
}

.settings-dialog-content {
  overflow-y: auto;
  padding: 1.25rem;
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

.sheet-label-modes {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 0.35rem;
}

.sheet-label-mode-btn {
  padding: 0.35rem 0.45rem;
  border-radius: 6px;
  border: 1px solid var(--color-border-default);
  background: var(--color-bg-elevated);
  color: var(--color-text-secondary);
  font-size: 0.78rem;
  font-weight: 600;
  cursor: pointer;
  transition: background 0.15s ease, color 0.15s ease, border-color 0.15s ease;
}

.sheet-label-mode-btn.active {
  background: var(--color-accent-primary, #2563eb);
  border-color: var(--color-accent-primary, #2563eb);
  color: #ffffff;
}


.settings-dialog-arrow {
  position: absolute;
  width: 14px;
  height: 14px;
  background: var(--color-bg-elevated);
  border: 1px solid var(--color-border-default);
  transform: rotate(45deg);
  pointer-events: none;
}

.settings-dialog-arrow.right {
  border-left: none;
  border-bottom: none;
}

.settings-dialog-arrow.left {
  border-right: none;
  border-bottom: none;
}

.settings-dialog-enter-active,
.settings-dialog-leave-active {
  transition: transform 0.2s ease, opacity 0.2s ease;
}

.settings-dialog-enter-from,
.settings-dialog-leave-to {
  transform: scale(0.95);
  opacity: 0;
}
</style>

