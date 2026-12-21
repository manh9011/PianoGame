<script setup lang="ts">
import { computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import type { FingerBadgeShape, KeyIndicatorShape, KeyOpacityPreviewMode, LabelMode } from '../../../types/settings'
import { useSettingsStore } from '../../../stores/settingsStore'
import { fingerBadgeColor } from '../../../modules/render/pianoLabels'
import BasePopover from '../../ui/BasePopover.vue'
import BaseToggle from '../../ui/BaseToggle.vue'
import BaseSlider from '../../ui/BaseSlider.vue'
import BaseTabs from '../../ui/BaseTabs.vue'
import BaseOptionsList, { type BaseOptionItem } from '../../ui/BaseOptionsList.vue'
import CustomNoteNamesSettings from '../../settings/CustomNoteNamesSettings.vue'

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
const activeTab = ref('key')
const settings = useSettingsStore()

function toggleFinger(finger: number) {
  const selected = settings.visibleFingers
  settings.patchSettings({
    visibleFingers: selected.includes(finger) ? selected.filter(value => value !== finger) : [...selected, finger],
  })
}

const tabOptions = computed(() => [
  { id: 'key', label: t('labelsDialog.keyLabels') },
  { id: 'note', label: t('labelsDialog.noteLabels') }
])

type LabelOptionValue = LabelMode | 'none'

const keyLabelOptions = computed<BaseOptionItem<LabelOptionValue>[]>(() => [
  { value: 'none', label: t('labelsDialog.noLabels') },
  { value: 'octaves', label: t('labelsDialog.options.octaves') },
  { value: 'finger-hint', label: t('labelsDialog.options.fingerHint') },
  { value: 'virtual-piano', label: t('labelsDialog.options.virtualPiano') },
  { value: 'english', label: t('labelsDialog.options.english') },
  { value: 'fixed-do', label: t('labelsDialog.options.fixedDo') },
  { value: 'movable-do', label: t('labelsDialog.options.movableDo') },
  { value: 'scale-number', label: t('labelsDialog.options.scaleNumber') },
  { value: 'simple', label: t('labelsDialog.options.simple') },
  { value: 'simple-all', label: t('labelsDialog.options.simpleAll') },
])

const noteLabelOptions = keyLabelOptions

const selectedKeyLabel = computed<LabelOptionValue>(() => settings.showKeyLabels ? settings.keyLabelMode : 'none')

const selectedNoteLabel = computed<LabelOptionValue>(() => settings.showNoteLabels ? settings.noteLabelMode : 'none')

const keyShapeOptions = computed<{ value: KeyIndicatorShape; label: string }[]>(() => [
  { value: 'circle', label: t('labelsDialog.shapes.circle') },
  { value: 'square', label: t('labelsDialog.shapes.square') },
])

const opacityModeOptions = computed<{ value: KeyOpacityPreviewMode; label: string }[]>(() => [
  { value: 'distance', label: t('labelsDialog.opacityModes.distance') },
  { value: 'arpeggio', label: t('labelsDialog.opacityModes.arpeggio') },
])

const fingerShapeOptions = computed<{ value: FingerBadgeShape; label: string }[]>(() => [
  { value: 'auto', label: t('labelsDialog.shapes.auto') },
  { value: 'circle', label: t('labelsDialog.shapes.circle') },
  { value: 'square', label: t('labelsDialog.shapes.square') },
])

function selectKeyLabel(value: LabelOptionValue) {
  if (value === 'none') {
    settings.setShowKeyLabels(false)
    return
  }

  settings.setKeyLabelMode(value)
}

function selectNoteLabel(value: LabelOptionValue) {
  if (value === 'none') {
    settings.setShowNoteLabels(false)
    return
  }

  settings.setNoteLabelMode(value)
}
</script>

<template>
  <BasePopover
    :show="show"
    :popup-style="popupStyle"
    :arrow-style="arrowStyle"
    :arrow-placement="arrowPlacement"
    width="430px"
    @close="emit('close')"
  >
    <div class="labels-dialog">
      <BaseTabs :tabs="tabOptions" v-model="activeTab" />

      <div v-if="activeTab === 'key'" class="tab-content">
        <BaseOptionsList
          :options="keyLabelOptions"
          :model-value="selectedKeyLabel"
          @update:model-value="selectKeyLabel"
        />
        <CustomNoteNamesSettings />

        <div class="toggles-grid">
          <div class="toggle-row compact">
            <span class="toggle-label">{{ t('labelsDialog.showBadgeLabels') }}</span>
            <BaseToggle :model-value="settings.showKeyBadgeLabels" @update:model-value="(v) => settings.setShowKeyBadgeLabels(v)" />
          </div>

          <div class="toggle-row compact">
            <span class="toggle-label">{{ t('labelsDialog.showTintLabels') }}</span>
            <BaseToggle :model-value="settings.showKeyTintLabels" @update:model-value="(v) => settings.setShowKeyTintLabels(v)" />
          </div>
        </div>

        <div class="toggle-row" role="group" :aria-label="t('labelsDialog.badgeShape')">
          <span class="toggle-label">{{ t('labelsDialog.badgeShape') }}</span>
          <div class="segmented-group">
            <button
              v-for="option in keyShapeOptions"
              :key="option.value"
              type="button"
              class="segmented-btn"
              :class="{ active: settings.keyIndicatorShape === option.value }"
              :aria-pressed="settings.keyIndicatorShape === option.value"
              @click="settings.setKeyIndicatorShape(option.value)"
            >{{ option.label }}</button>
          </div>
        </div>

        <div class="preview-box">
          <div class="preview-row">
            <div class="preview-toggle-group">
              <span class="toggle-label">{{ t('labelsDialog.keyOpacityPreview') }}</span>
              <BaseToggle
                :model-value="settings.keyOpacityPreviewEnabled"
                @update:model-value="(v) => settings.setKeyOpacityPreviewEnabled(v)"
              />
            </div>
            <div class="preview-mode-group" role="group" :aria-label="t('labelsDialog.opacityMode')">
              <span class="preview-mode-caption">{{ t('labelsDialog.opacityMode') }}</span>
              <div class="segmented-group">
                <button
                  v-for="option in opacityModeOptions"
                  :key="option.value"
                  type="button"
                  class="segmented-btn"
                  :class="{ active: settings.keyOpacityPreviewMode === option.value }"
                  :aria-pressed="settings.keyOpacityPreviewMode === option.value"
                  @click="settings.setKeyOpacityPreviewMode(option.value)"
                >{{ option.label }}</button>
              </div>
            </div>
          </div>

          <BaseSlider
            v-if="settings.keyOpacityPreviewEnabled || settings.showKeyTintLabels"
            :model-value="settings.keyOpacityPreviewLevel"
            @update:model-value="(v: number) => settings.setKeyOpacityPreviewLevel(v)"
            :min="10"
            :max="100"
            :step="5"
            :label="t('labelsDialog.opacityLevel')"
            show-value
            :format-value="(v: number) => `${v}%`"
          />
        </div>

        <div class="slider-row">
          <div class="slider-section-header">
            <span class="slider-section-title">{{ t('labelsDialog.appearanceSection') }}</span>
            <button type="button" class="reset-link" @click="settings.resetKeyLabelAppearance()">{{ t('labelsDialog.resetAppearance') }}</button>
          </div>
          <BaseSlider
            :model-value="settings.keyIndicatorOutlineThickness"
            @update:model-value="(v: number) => settings.setKeyIndicatorOutlineThickness(v)"
            :min="0"
            :max="8"
            :step="1"
            :label="t('labelsDialog.outlineThickness')"
            show-value
            :format-value="(v: number) => v === 0 ? t('labelsDialog.outlineOff') : `${v}px`"
          />
          <BaseSlider
            :model-value="settings.keyIndicatorSize"
            @update:model-value="(v: number) => settings.setKeyIndicatorSize(v)"
            :min="-6"
            :max="12"
            :step="1"
            :label="t('labelsDialog.keyIndicatorSize')"
            show-value
            :format-value="(v: number) => v > 0 ? '+' + v : String(v)"
          />
          <BaseSlider
            :model-value="settings.blackKeyIndicatorY"
            @update:model-value="(v: number) => settings.setBlackKeyIndicatorY(v)"
            :min="-35"
            :max="35"
            :step="1"
            :label="t('labelsDialog.blackKeyYPosition')"
            show-value
            :format-value="(v: number) => v > 0 ? `+${v}%` : `${v}%`"
          />
          <BaseSlider
            :model-value="settings.whiteKeyIndicatorY"
            @update:model-value="(v: number) => settings.setWhiteKeyIndicatorY(v)"
            :min="-35"
            :max="35"
            :step="1"
            :label="t('labelsDialog.whiteKeyYPosition')"
            show-value
            :format-value="(v: number) => v > 0 ? `+${v}%` : `${v}%`"
          />
          <BaseSlider :model-value="settings.keyLabelSize" @update:model-value="(v: number) => settings.setKeyLabelSize(v)" :min="-10" :max="25" :step="1" :label="t('labelsDialog.labelSize')" show-value :format-value="(v: number) => v > 0 ? '+' + v : String(v)" />
        </div>
      </div>

      <div v-else class="tab-content">
        <BaseOptionsList
          :options="noteLabelOptions"
          :model-value="selectedNoteLabel"
          @update:model-value="selectNoteLabel"
        />

        <div class="toggles-grid">
          <div class="toggle-row compact">
            <span class="toggle-label">{{ t('labelsDialog.showFingerHints') }}</span>
            <BaseToggle :model-value="settings.showFingerHints" @update:model-value="(v) => settings.setShowFingerHints(v)" />
          </div>

          <div class="toggle-row compact">
            <span class="toggle-label">{{ t('settings.coloredFingerHints') }}</span>
            <BaseToggle :model-value="settings.showColoredFingerHints" @update:model-value="(v) => settings.setShowColoredFingerHints(v)" />
          </div>
        </div>

        <div class="toggle-row">
          <span class="toggle-label">{{ t('labelsDialog.directFingerEdit') }}</span>
          <BaseToggle :model-value="settings.directFingerEdit" @update:model-value="(v) => settings.setDirectFingerEdit(v)" />
        </div>

        <div class="toggle-row finger-filter" role="group" :aria-label="t('labelsDialog.visibleFingers')">
          <span class="toggle-label">{{ t('labelsDialog.visibleFingers') }}</span>
          <div class="finger-buttons" :class="{ square: settings.fingerBadgeShape === 'square' }">
            <button
              v-for="finger in 5" :key="finger" type="button"
              :aria-label="t('fingerDialog.currentFinger', { finger })"
              :aria-pressed="settings.visibleFingers.includes(finger)"
              :style="{ '--finger-color': fingerBadgeColor(finger, settings.showColoredFingerHints) }"
              @click="toggleFinger(finger)"
            >{{ finger }}</button>
          </div>
        </div>

        <div class="toggle-row" role="group" :aria-label="t('labelsDialog.fingerShape')">
          <span class="toggle-label">{{ t('labelsDialog.fingerShape') }}</span>
          <div class="segmented-group">
            <button
              v-for="option in fingerShapeOptions"
              :key="option.value"
              type="button"
              class="segmented-btn"
              :class="{ active: settings.fingerBadgeShape === option.value }"
              :aria-pressed="settings.fingerBadgeShape === option.value"
              @click="settings.setFingerBadgeShape(option.value)"
            >{{ option.label }}</button>
          </div>
        </div>

        <div class="slider-row">
          <div class="slider-section-header">
            <span class="slider-section-title">{{ t('labelsDialog.appearanceSection') }}</span>
            <button type="button" class="reset-link" @click="settings.resetNoteLabelAppearance()">{{ t('labelsDialog.resetAppearance') }}</button>
          </div>
          <BaseSlider
            :model-value="settings.fingerBadgeSize"
            @update:model-value="(v: number) => settings.setFingerBadgeSize(v)"
            :min="-6"
            :max="12"
            :step="1"
            :label="t('labelsDialog.fingersSize')"
            show-value
            :format-value="(v: number) => v > 0 ? '+' + v : String(v)"
          />
          <BaseSlider
            :model-value="settings.fingerBadgeOffsetY"
            @update:model-value="(v: number) => settings.setFingerBadgeOffsetY(v)"
            :min="-30"
            :max="30"
            :step="1"
            :label="t('labelsDialog.fingersYPosition')"
            show-value
            :format-value="(v: number) => v > 0 ? `+${v}px` : `${v}px`"
          />
          <BaseSlider :model-value="settings.noteLabelSize" @update:model-value="(v: number) => settings.setNoteLabelSize(v)" :min="-10" :max="25" :step="1" :label="t('labelsDialog.labelSize')" show-value :format-value="(v: number) => v > 0 ? '+' + v : String(v)" />
        </div>
      </div>
    </div>
  </BasePopover>
</template>

<style scoped>
.labels-dialog { display: flex; flex-direction: column; gap: 0.42rem; }
.tab-content { display: flex; flex-direction: column; gap: 0.42rem; }
.toggles-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 0.42rem; }
.toggle-row { display: flex; align-items: center; justify-content: space-between; gap: 0.75rem; padding: 0.6rem 0.75rem; border-radius: 8px; background: var(--color-bg-subtle); border: 1px solid var(--color-border-default); }
.toggle-row.compact { min-width: 0; }
.finger-filter { flex-wrap: wrap; gap: 0.4rem; }
.finger-buttons { display: flex; gap: 0.45rem; }
.finger-buttons button {
  width: 2rem;
  height: 2rem;
  padding: 0;
  border-radius: 50%;
  border: 1px solid var(--color-border-default);
  background: transparent;
  color: var(--color-text-muted);
  font-size: 0.95rem;
  font-weight: 700;
  text-decoration: line-through;
  cursor: pointer;
}
.finger-buttons button[aria-pressed="true"] {
  background: var(--finger-color);
  color: #111827;
  text-decoration: none;
}
.finger-buttons.square button { border-radius: 6px; }
.segmented-group {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  padding: 2px;
  border-radius: 7px;
  background: rgba(0, 0, 0, 0.24);
  border: 1px solid var(--color-border-default);
}
.segmented-btn {
  border: 0;
  padding: 0.28rem 0.58rem;
  border-radius: 5px;
  background: transparent;
  color: var(--color-text-secondary);
  font-size: 0.8rem;
  font-weight: 600;
  cursor: pointer;
  transition: background-color 0.15s ease, color 0.15s ease;
}
.segmented-btn.active {
  background: var(--color-accent-green);
  color: #111827;
}
.segmented-btn:focus-visible { outline: 2px solid var(--color-accent-green); outline-offset: 1px; }
.finger-buttons button:focus-visible { outline: 2px solid var(--color-accent-green); outline-offset: 2px; }
.toggle-label { color: var(--color-text-primary); font-size: 0.88rem; font-weight: 500; line-height: 1.25; }
.slider-row { display: flex; flex-direction: column; gap: 0.55rem; padding: 0.6rem 0.75rem; border-radius: 8px; background: var(--color-bg-subtle); border: 1px solid var(--color-border-default); }
.preview-box { display: flex; flex-direction: column; gap: 0.55rem; padding: 0.6rem 0.75rem; border-radius: 8px; background: var(--color-bg-subtle); border: 1px solid var(--color-border-default); }
.preview-row { display: flex; flex-direction: column; gap: 0.5rem; }
.preview-toggle-group { width: 100%; display: flex; align-items: center; justify-content: space-between; gap: 0.75rem; }
.preview-mode-group { width: 100%; display: flex; align-items: center; justify-content: space-between; gap: 0.75rem; }
.preview-mode-caption { color: var(--color-text-secondary); font-size: 0.78rem; font-weight: 600; }
.slider-section-header { display: flex; align-items: center; justify-content: space-between; gap: 0.5rem; }
.slider-section-title { color: var(--color-text-muted); font-size: 0.76rem; font-weight: 600; text-transform: uppercase; letter-spacing: 0.04em; }
.reset-link { border: 0; padding: 0.1rem 0.35rem; border-radius: 4px; background: transparent; color: var(--color-accent-green); font-size: 0.78rem; font-weight: 600; cursor: pointer; }
.reset-link:hover { background: rgba(255, 255, 255, 0.08); }
@media (max-width: 520px) {
  .toggles-grid { grid-template-columns: 1fr; }
}
</style>

