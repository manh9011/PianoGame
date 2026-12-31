<script setup lang="ts">
import { useI18n } from 'vue-i18n'
import { TRACK_INVISIBLE_COLOR, TRACK_SETTINGS_PALETTE } from '../../../modules/game/trackProperties'

const { t } = useI18n()

const props = defineProps<{
  show: boolean
  currentColor: string
  popupStyle?: { top: string; left: string }
  arrowStyle?: { top: string; left?: string; right?: string }
  arrowPlacement?: 'left' | 'right'
}>()

const emit = defineEmits<{
  select: [color: string]
  close: []
}>()

const colors = TRACK_SETTINGS_PALETTE

function customColorValue(): string {
  return /^#[0-9a-f]{6}$/i.test(props.currentColor) ? props.currentColor : colors[0]
}

function onCustomColorChange(event: Event) {
  const value = (event.target as HTMLInputElement).value
  if (/^#[0-9a-f]{6}$/i.test(value)) selectColor(value)
}

function customColorAriaLabel() {
  return t('trackSettings.color') + ': ' + t('trackSettings.custom')
}

function selectColor(color: string) {
  emit('select', color)
  emit('close')
}

function hideTrack() {
  emit('select', TRACK_INVISIBLE_COLOR)
  emit('close')
}

function close() {
  emit('close')
}
</script>

<template>
  <div v-if="show" class="color-picker-overlay" @click="close">
    <div class="color-picker-dialog" :style="popupStyle" @click.stop>
      <div class="color-picker-arrow" :class="arrowPlacement" :style="arrowStyle"></div>

      <div class="color-picker-shell">
        <button
          v-for="color in colors"
          :key="color"
          class="color-swatch"
          :style="{ backgroundColor: color }"
          :class="{ selected: color === currentColor }"
          @click="selectColor(color)"
        >
          <div v-if="color === currentColor" class="selected-indicator"></div>
        </button>

        <label class="custom-color-btn" :title="customColorAriaLabel()">
          <i class="fas fa-palette" aria-hidden="true"></i>
          <input
            type="color"
            class="custom-color-input"
            :value="customColorValue()"
            :aria-label="customColorAriaLabel()"
            @change="onCustomColorChange"
          />
        </label>

        <button class="close-btn" @click="hideTrack">
          <i class="fas fa-times"></i>
        </button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.color-picker-overlay {
  position: fixed;
  top: 0;
  left: 0;
  right: 0;
  bottom: 0;
  z-index: 1000;
  background: transparent;
}

.color-picker-dialog {
  position: fixed;
  width: 80px;
  background: var(--color-bg-elevated-2);
  border: 1px solid var(--color-border-default);
  border-radius: 8px;
  box-shadow: var(--shadow-lg);
  z-index: 1001;
  overflow: visible;
}

.color-picker-arrow {
  position: absolute;
  width: 14px;
  height: 14px;
  background: var(--color-bg-tertiary);
  border: 1px solid var(--color-border-default);
  transform: rotate(45deg);
  z-index: -1;
}

.color-picker-arrow.right {
  right: -7px;
  border-left: none;
  border-bottom: none;
}

.color-picker-arrow.left {
  left: -7px;
  border-right: none;
  border-top: none;
}

.color-picker-shell > * {
  flex-shrink: 0;
}

.color-picker-shell {
  display: flex;
  flex-direction: column;
  max-height: calc(100vh - 12px);
  overflow-y: auto;
  gap: 6px;
  padding: 6px 8px;
  background: var(--color-bg-elevated-2);
  border-radius: 8px;
}

.color-swatch {
  width: 100%;
  height: 36px;
  border: 0;
  border-radius: 4px;
  padding: 0;
  cursor: pointer;
  position: relative;
  transition: transform 0.15s ease, filter 0.15s ease;
  display: flex;
  align-items: center;
  justify-content: center;
  box-shadow:
    inset 0 1px 0 rgba(255, 255, 255, 0.2),
    0 1px 2px rgba(0, 0, 0, 0.35);
}

.color-swatch:hover {
  filter: brightness(1.08);
}

.color-swatch:active {
  transform: scale(0.96);
}

.color-swatch.selected {
  box-shadow:
    inset 0 0 0 2px rgba(255, 255, 255, 0.3),
    inset 0 1px 0 rgba(255, 255, 255, 0.24),
    0 1px 2px rgba(0, 0, 0, 0.35);
}

.selected-indicator {
  width: 11px;
  height: 11px;
  border-radius: 50%;
  background: #ffffff;
  box-shadow: 0 1px 2px rgba(0, 0, 0, 0.35);
}

.custom-color-btn {
  position: relative;
  width: 100%;
  height: 36px;
  border: 1px solid var(--color-border-default);
  border-radius: 4px;
  background: var(--color-bg-tertiary);
  color: var(--color-text-primary);
  cursor: pointer;
  display: flex;
  align-items: center;
  justify-content: center;
}

.custom-color-btn:focus-within {
  outline: 2px solid var(--color-accent-blue);
  outline-offset: 1px;
}

.custom-color-input {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  margin: 0;
  padding: 0;
  border: 0;
  opacity: 0;
  cursor: pointer;
}

.close-btn {
  width: 100%;
  height: 36px;
  border: 0;
  border-radius: 4px;
  background: linear-gradient(180deg, #7d7d7d, #5a5a5a);
  color: #ef4444;
  font-size: 1.85rem;
  cursor: pointer;
  display: flex;
  align-items: center;
  justify-content: center;
  box-shadow:
    inset 0 1px 0 rgba(255, 255, 255, 0.24),
    0 1px 2px rgba(0, 0, 0, 0.35);
}

.close-btn:hover {
  filter: brightness(1.06);
}
</style>

