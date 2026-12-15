<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import BasePopover from '../../ui/BasePopover.vue'
import BaseOptionsList, { type BaseOptionItem } from '../../ui/BaseOptionsList.vue'
import BaseToggle from '../../ui/BaseToggle.vue'
import { useSettingsStore } from '../../../stores/settingsStore'
import { usePlayerStore } from '../../../stores/playerStore'
import {
  getCustomRangeCapabilities,
  getKeyboardRange,
  normalizeCustomKeyboardRange,
  shiftCustomKeyboardRange,
  zoomCustomKeyboardRange,
} from '../../../modules/render/keyboardRange'
import type { KeyboardRangeMode } from '../../../types/settings'

const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'] as const

function formatNoteWithOctave(noteId: number): string {
  const name = NOTE_NAMES[((noteId % 12) + 12) % 12]
  const octave = Math.floor(noteId / 12) - 1
  return `${name}${octave}`
}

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
const player = usePlayerStore()

const options = computed<BaseOptionItem<KeyboardRangeMode>[]>(() => [
  { value: '18-keys', label: t('settings.keyboardRangeOptions.keys18'), disabled: false },
  { value: '25-keys', label: t('settings.keyboardRangeOptions.keys25'), disabled: false },
  { value: '49-keys', label: t('settings.keyboardRangeOptions.keys49'), disabled: false },
  { value: '61-keys', label: t('settings.keyboardRangeOptions.keys61'), disabled: false },
  { value: '88-keys', label: t('dialogs.all88'), disabled: false },
  { value: 'song-only', label: t('settings.keyboardRangeOptions.songOnly'), disabled: false },
  { value: 'custom', label: t('settings.keyboardRangeOptions.custom'), disabled: false },
])

const effectiveRange = computed(() => {
  const sessionRange = player.session?.keyboardRange
  const rawRange = sessionRange ?? getKeyboardRange(settings.keyboardRangeMode, player.session?.notes ?? [], settings.customKeyboardRange)
  return normalizeCustomKeyboardRange(rawRange)
})

const capabilities = computed(() => getCustomRangeCapabilities(effectiveRange.value))

const rangeSummary = computed(() => {
  const lowName = formatNoteWithOctave(effectiveRange.value.lowNote)
  const highName = formatNoteWithOctave(effectiveRange.value.highNote)
  return `${lowName} – ${highName} (${capabilities.value.totalKeyCount})`
})

function applyCustomRange(next: { lowNote: number; highNote: number }) {
  const normalized = normalizeCustomKeyboardRange(next)
  if (typeof settings.setCustomKeyboardRange === 'function') {
    settings.setCustomKeyboardRange(normalized)
  } else {
    settings.patchSettings({ customKeyboardRange: normalized, keyboardRangeMode: 'custom' })
  }
  player.refreshKeyboardRange()
  if (player.session) {
    player.session.keyboardRange = normalized
    player.session.keyboardVisualVersion += 1
  }
}

function selectOption(value: KeyboardRangeMode) {
  const opt = options.value.find(o => o.value === value)
  if (!opt || opt.disabled) return
  if (value === 'custom') {
    if (!settings.customKeyboardRange) {
      applyCustomRange(effectiveRange.value)
      return
    }
    settings.setKeyboardRangeMode('custom')
    player.refreshKeyboardRange()
    if (player.session) {
      player.session.keyboardRange = normalizeCustomKeyboardRange(settings.customKeyboardRange)
      player.session.keyboardVisualVersion += 1
    }
    return
  }
  settings.setKeyboardRangeMode(value)
  player.refreshKeyboardRange()
}

function adjustZoom(direction: 'in' | 'out') {
  const next = zoomCustomKeyboardRange(effectiveRange.value, direction, 1)
  applyCustomRange(next)
}

function adjustShift(direction: 'left' | 'right') {
  const next = shiftCustomKeyboardRange(effectiveRange.value, direction, 1)
  applyCustomRange(next)
}
</script>

<template>
  <BasePopover
    :show="show"
    :popup-style="popupStyle"
    :arrow-style="arrowStyle"
    :arrow-placement="arrowPlacement"
    width="360px"
    @close="emit('close')"
  >
    <div class="keyboard-range-dialog">
      <p class="instruction-text">
        {{ t('dialogs.keyboardRangeInstruction') }}
      </p>

      <BaseOptionsList
        :options="options"
        :model-value="settings.keyboardRangeMode"
        @update:model-value="selectOption"
      />

      <div class="zoom-toggle-row">
        <span class="zoom-toggle-label">{{ t('settings.zoomKeyboardToRange') }}</span>
        <BaseToggle :model-value="settings.zoomKeyboardToRange" @update:model-value="settings.setZoomKeyboardToRange($event)" />
      </div>

      <div class="custom-range-summary">
        <span>{{ rangeSummary }}</span>
      </div>

      <div class="controls-row">
        <div class="control-group">
          <button
            type="button"
            class="control-button"
            :disabled="!capabilities.canZoomIn"
            :title="t('play.zoomIn')"
            :aria-label="t('play.zoomIn')"
            @click="adjustZoom('in')"
          >
            <i class="fa-solid fa-minus" aria-hidden="true" />
          </button>
          <button
            type="button"
            class="control-button"
            :disabled="!capabilities.canZoomOut"
            :title="t('play.zoomOut')"
            :aria-label="t('play.zoomOut')"
            @click="adjustZoom('out')"
          >
            <i class="fa-solid fa-plus" aria-hidden="true" />
          </button>
        </div>
        <div class="control-group">
          <button
            type="button"
            class="control-button"
            :disabled="!capabilities.canShiftLeft"
            :title="t('scoreLibrary.prev')"
            :aria-label="t('scoreLibrary.prev')"
            @click="adjustShift('left')"
          >
            <i class="fa-solid fa-chevron-left" aria-hidden="true" />
          </button>
          <button
            type="button"
            class="control-button"
            :disabled="!capabilities.canShiftRight"
            :title="t('scoreLibrary.next')"
            :aria-label="t('scoreLibrary.next')"
            @click="adjustShift('right')"
          >
            <i class="fa-solid fa-chevron-right" aria-hidden="true" />
          </button>
        </div>
      </div>
    </div>
  </BasePopover>
</template>

<style scoped>
.keyboard-range-dialog {
  display: flex;
  flex-direction: column;
  gap: 0.5rem;
}

.instruction-text {
  margin: 0;
  color: var(--color-text-secondary);
  font-size: 0.9rem;
  line-height: 1.5;
}

.zoom-toggle-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.75rem;
  padding: 0.6rem 0.75rem;
  border-radius: 8px;
  background: var(--color-bg-subtle);
  border: 1px solid var(--color-border-default);
}

.zoom-toggle-label {
  color: var(--color-text-primary);
  font-size: 0.88rem;
  font-weight: 500;
}

.custom-range-summary {
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 0.3rem 0.6rem;
  border-radius: 6px;
  background: var(--color-bg-subtle);
  color: var(--color-text-secondary);
  font-size: 0.84rem;
  font-weight: 600;
  letter-spacing: 0.02em;
}

.controls-row {
  display: flex;
  gap: 1rem;
  justify-content: space-between;
}

.control-group {
  display: flex;
  gap: 0.75rem;
}

.control-button {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 60px;
  height: 44px;
  padding: 0;
  border: 1px solid var(--color-border-default, rgba(255, 255, 255, 0.2));
  border-radius: 8px;
  background: var(--color-bg-subtle, rgba(0, 0, 0, 0.3));
  color: var(--color-text-primary);
  font-size: 1.05rem;
  cursor: pointer;
  transition: all 0.2s ease;
}

.control-button:not(:disabled):hover {
  background: var(--color-bg-hover, rgba(255, 255, 255, 0.14));
  border-color: var(--color-border-strong, rgba(255, 255, 255, 0.35));
}

.control-button:not(:disabled):active {
  transform: scale(0.95);
}

.control-button:disabled {
  opacity: 0.4;
  cursor: not-allowed;
}
</style>

