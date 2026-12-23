<script setup lang="ts">
import { computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { usePlayerStore } from '../../../stores/playerStore'
import { handSizeInfo } from '../../../modules/fingering/pianoFingering'
import { HAND_SIZE_PRESETS, OVERFLOW_VOICE_MODES, type HandSizePreset, type OverflowVoiceMode } from '../../../modules/fingering/fingeringTypes'
import BaseButton from '../../ui/BaseButton.vue'
import BaseSelect from '../../ui/BaseSelect.vue'

interface Props {
  show: boolean
  handSize: HandSizePreset
  overflowVoiceMode: OverflowVoiceMode
  hasAnyFinger?: boolean
}

const props = defineProps<Props>()
const emit = defineEmits<{
  selectHandSize: [size: HandSizePreset]
  selectOverflowVoiceMode: [mode: OverflowVoiceMode]
  clearAllFingers: []
  autoAssign: []
  exportFingers: []
  importFingersFile: [file: File]
}>()

const { t } = useI18n()
const player = usePlayerStore()
const importInputRef = ref<HTMLInputElement | null>(null)

function triggerImport() {
  importInputRef.value?.click()
}

function handleFileChange(event: Event) {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  input.value = ''
  if (file) emit('importFingersFile', file)
}

function sizeDescription(size: HandSizePreset) {
  const info = handSizeInfo(size)
  return t(`fingerDialog.handSizes.${size}`, { span: info.relaxedThumbPinkySpanCm.toFixed(1) })
}

const handSizeOptions = computed(() => HAND_SIZE_PRESETS.map(size => ({
  value: size,
  label: `${size} — ${sizeDescription(size)}`
})))

const overflowVoiceOptions = computed(() => OVERFLOW_VOICE_MODES.map(mode => ({
  value: mode,
  label: t(`fingerDialog.overflowVoiceModes.${mode}`),
  tooltip: t(`fingerDialog.overflowVoiceModes.${mode}Tooltip`),
})))
</script>

<template>
  <Transition name="finger-panel">
    <section v-if="show" class="finger-dialog" @click.stop>
      <div class="top-section control-box">
        <p class="hint">{{ t('fingerDialog.pickNoteHint') }}</p>
        <div class="top-actions">
          <BaseButton
            variant="secondary"
            :disabled="player.fingeringGenerating || !hasAnyFinger"
            :title="t('fingerDialog.exportFingersTooltip')"
            @click="emit('exportFingers')"
          >
            <i class="fas fa-download"></i>
            {{ t('fingerDialog.exportFingers') }}
          </BaseButton>
          <BaseButton
            variant="secondary"
            :disabled="player.fingeringGenerating"
            :title="t('fingerDialog.importFingersTooltip')"
            @click="triggerImport"
          >
            <i class="fas fa-upload"></i>
            {{ t('fingerDialog.importFingers') }}
          </BaseButton>
          <BaseButton variant="danger" :disabled="player.fingeringGenerating" @click="emit('clearAllFingers')">
            <i class="fas fa-trash"></i>
            {{ t('fingerDialog.clearAllFingers') }}
          </BaseButton>
        </div>
        <input
          ref="importInputRef"
          type="file"
          accept=".json,application/json"
          class="hidden-file-input"
          @change="handleFileChange"
        />
      </div>

      <div class="assist-section control-box">
        <div class="size-section">
          <div class="hand-size-row">
            <span class="hand-size-icon" aria-hidden="true">
              <i class="fas fa-hand"></i>
            </span>
            <BaseSelect
              id="finger-hand-size"
              class="hand-size-select"
              :aria-label="t('fingerDialog.handSize')"
              :model-value="handSize"
              :options="handSizeOptions"
              @change="emit('selectHandSize', $event as HandSizePreset)"
            />
          </div>
        </div>
        <div class="overflow-voice-section" :title="t('fingerDialog.overflowVoiceTooltip')">
          <span class="overflow-voice-label">{{ t('fingerDialog.overflowVoiceLabel') }}</span>
          <div class="overflow-voice-group" role="group" :aria-label="t('fingerDialog.overflowVoiceLabel')">
            <button
              v-for="option in overflowVoiceOptions"
              :key="option.value"
              type="button"
              class="overflow-voice-btn"
              :class="{ active: overflowVoiceMode === option.value, [option.value]: true }"
              :aria-pressed="overflowVoiceMode === option.value"
              :title="option.tooltip"
              :disabled="player.fingeringGenerating"
              @click="emit('selectOverflowVoiceMode', option.value)"
            >
              {{ option.label }}
            </button>
          </div>
        </div>
        <BaseButton variant="primary" :disabled="player.fingeringGenerating" @click="emit('autoAssign')">
          <i class="fas fa-wand-magic-sparkles"></i>
          {{ t('fingerDialog.autoAssign') }}
        </BaseButton>
      </div>
    </section>
  </Transition>
</template>

<style scoped>
.finger-dialog {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 0.65rem;
  width: fit-content;
  max-width: calc(100vw - 24px);
  padding: 0;
  color: var(--color-text-primary);
}
.control-box {
  display: flex;
  align-items: center;
  gap: 0.8rem;
  width: fit-content;
  padding: 0.6rem 0.75rem;
  border-radius: 6px;
  background: var(--color-bg-tooltip);
  border: 1px solid var(--color-border-default);
  box-shadow: var(--shadow-md);
}
.top-section { justify-content: space-between; flex-wrap: wrap; }
.top-actions { display: flex; align-items: center; gap: 0.45rem; flex-wrap: wrap; }
.hidden-file-input { display: none; }
.assist-section { justify-content: flex-end; }
.size-section { display: flex; flex-direction: column; align-items: stretch; gap: 0.25rem; min-width: 220px; }
.hand-size-row { display: flex; align-items: center; gap: 0.55rem; }
.hand-size-icon { display: inline-flex; align-items: center; gap: 0.28rem; color: var(--color-text-primary); font-size: 0.95rem; text-shadow: 0 1px 2px rgba(0,0,0,0.9); }
.hand-size-select { width: 100%; border-radius: 4px; border: 1px solid rgba(255,255,255,0.2); background: rgba(104,108,116,0.92); color: #ffffff; padding: 0.42rem 0.55rem; font-size: 0.82rem; box-shadow: inset 0 1px 0 rgba(255,255,255,0.18), 0 3px 8px rgba(0,0,0,0.36); }
.overflow-voice-section { display: flex; align-items: center; gap: 0.45rem; }
.overflow-voice-label { color: rgba(255,255,255,0.82); font-size: 0.78rem; font-weight: 600; white-space: nowrap; text-shadow: 0 1px 2px rgba(0,0,0,0.85); }
.overflow-voice-group { display: inline-flex; align-items: center; gap: 2px; padding: 2px; border-radius: 5px; background: rgba(0,0,0,0.32); border: 1px solid rgba(255,255,255,0.14); }
.overflow-voice-btn { border: 1px solid transparent; background: transparent; color: rgba(255,255,255,0.72); border-radius: 4px; padding: 0.28rem 0.5rem; font-size: 0.75rem; font-weight: 600; line-height: 1.2; cursor: pointer; white-space: nowrap; transition: background 0.14s ease, color 0.14s ease, border-color 0.14s ease; }
.overflow-voice-btn:hover:not(:disabled) { color: #ffffff; background: rgba(255,255,255,0.08); }
.overflow-voice-btn:disabled { opacity: 0.55; cursor: not-allowed; }
.overflow-voice-btn.active.drop { background: rgba(245,158,11,0.28); color: #fde68a; border-color: rgba(251,191,36,0.5); }
.overflow-voice-btn.active.redistribute { background: rgba(14,165,233,0.28); color: #bae6fd; border-color: rgba(56,189,248,0.5); }
.overflow-voice-btn.active.keep { background: rgba(16,185,129,0.28); color: #a7f3d0; border-color: rgba(52,211,153,0.5); }
.hint { margin: 0; color: #ffffff; font-size: 0.9rem; font-weight: 600; line-height: 1.3; white-space: nowrap; text-shadow: 0 1px 2px rgba(0,0,0,0.9); }
.finger-panel-enter-active, .finger-panel-leave-active { transition: opacity 0.16s ease, transform 0.16s ease; }
.finger-panel-enter-from, .finger-panel-leave-to { opacity: 0; transform: translateY(8px); }
@media (max-width: 760px) {
  .finger-dialog { width: calc(100vw - 24px); align-items: stretch; }
  .control-box { width: 100%; flex-wrap: wrap; justify-content: flex-end; }
  .size-section { flex: 1 1 220px; }
}
</style>

