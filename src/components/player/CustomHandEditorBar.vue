<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { CUSTOM_NOTE_ROLE_COLORS, type NoteCustomRole } from '../../modules/game/trackProperties'
import BaseButton from '../ui/BaseButton.vue'

type EditorTool = NoteCustomRole | 'reset'

defineProps<{
  trackId: number
  activeTool: EditorTool
  counts: { left: number; right: number; background: number }
  autoSplitting: boolean
  dirty: boolean
}>()

const emit = defineEmits<{
  selectTool: [tool: EditorTool]
  autoSplit: [kind: 'c4' | 'smart']
  resetAll: []
  cancel: []
  apply: []
}>()

const { t } = useI18n()
const showAutoSplitMenu = ref(false)
const autoSplitWrapRef = ref<HTMLElement | null>(null)

function chooseAutoSplit(kind: 'c4' | 'smart') {
  showAutoSplitMenu.value = false
  emit('autoSplit', kind)
}

function handleDocumentClick(event: MouseEvent) {
  if (!showAutoSplitMenu.value) return
  if (autoSplitWrapRef.value && autoSplitWrapRef.value.contains(event.target as Node)) return
  showAutoSplitMenu.value = false
}

onMounted(() => {
  window.addEventListener('pointerdown', handleDocumentClick, true)
})

onBeforeUnmount(() => {
  window.removeEventListener('pointerdown', handleDocumentClick, true)
})
</script>

<template>
  <div class="custom-hand-bar" role="toolbar" :aria-label="t('trackSettings.customHandEditorTitle')">
    <div class="bar-left">
      <span class="bar-title">
        <i class="fas fa-sliders-h"></i>
        <span>{{ t('trackSettings.customHandEditorTitle') }}</span>
      </span>

      <div class="tool-group" role="radiogroup" :aria-label="t('trackSettings.custom')">
        <button
          type="button"
          class="tool-btn"
          :class="{ active: activeTool === 'left' }"
          :aria-checked="activeTool === 'left'"
          role="radio"
          @click="emit('selectTool', 'left')"
        >
          <span class="role-dot" :style="{ background: CUSTOM_NOTE_ROLE_COLORS.left }"></span>
          <i class="fas fa-hand-paper flipped"></i>
          <span>{{ t('trackSettings.left') }}</span>
          <span class="tool-count">{{ counts.left }}</span>
        </button>
        <button
          type="button"
          class="tool-btn"
          :class="{ active: activeTool === 'right' }"
          :aria-checked="activeTool === 'right'"
          role="radio"
          @click="emit('selectTool', 'right')"
        >
          <span class="role-dot" :style="{ background: CUSTOM_NOTE_ROLE_COLORS.right }"></span>
          <i class="fas fa-hand-paper"></i>
          <span>{{ t('trackSettings.right') }}</span>
          <span class="tool-count">{{ counts.right }}</span>
        </button>
        <button
          type="button"
          class="tool-btn"
          :class="{ active: activeTool === 'background' }"
          :aria-checked="activeTool === 'background'"
          role="radio"
          @click="emit('selectTool', 'background')"
        >
          <span class="role-dot" :style="{ background: CUSTOM_NOTE_ROLE_COLORS.background }"></span>
          <i class="fas fa-cog"></i>
          <span>{{ t('trackSettings.background') }}</span>
          <span class="tool-count">{{ counts.background }}</span>
        </button>
        <button
          type="button"
          class="tool-btn"
          :class="{ active: activeTool === 'reset' }"
          :aria-checked="activeTool === 'reset'"
          role="radio"
          @click="emit('selectTool', 'reset')"
        >
          <i class="fas fa-undo"></i>
          <span>{{ t('trackSettings.customHandResetNote') }}</span>
        </button>
      </div>
    </div>

    <div class="bar-hint">{{ t('trackSettings.customHandHint') }}</div>

    <div class="bar-actions">
      <div ref="autoSplitWrapRef" class="auto-split-wrap">
        <BaseButton
          variant="secondary"
          size="sm"
          :disabled="autoSplitting"
          @click="showAutoSplitMenu = !showAutoSplitMenu"
        >
          <i class="fas fa-magic"></i>
          <span>{{ autoSplitting ? t('trackSettings.customHandApplying') : t('trackSettings.customHandAutoSplit') }}</span>
          <i class="fas fa-chevron-down caret"></i>
        </BaseButton>
        <div v-if="showAutoSplitMenu" class="auto-split-menu">
          <button type="button" class="split-option" @click="chooseAutoSplit('c4')">
            <span class="split-option-title">{{ t('trackSettings.customHandSplitC4') }}</span>
            <span class="split-option-desc">{{ t('trackSettings.customHandSplitC4Desc') }}</span>
          </button>
          <button type="button" class="split-option" @click="chooseAutoSplit('smart')">
            <span class="split-option-title">{{ t('trackSettings.customHandSplitSmart') }}</span>
            <span class="split-option-desc">{{ t('trackSettings.customHandSplitSmartDesc') }}</span>
          </button>
        </div>
      </div>

      <BaseButton variant="secondary" size="sm" @click="emit('resetAll')">
        <i class="fas fa-rotate-left"></i>
        <span>{{ t('trackSettings.customHandResetAll') }}</span>
      </BaseButton>

      <BaseButton variant="secondary" size="sm" @click="emit('cancel')">
        {{ t('common.cancel') }}
      </BaseButton>
      <BaseButton variant="primary" size="sm" @click="emit('apply')">
        <i class="fas fa-check"></i>
        <span>{{ t('trackSettings.customHandApply') }}</span>
      </BaseButton>
    </div>
  </div>
</template>

<style scoped>
.custom-hand-bar {
  position: relative;
  z-index: 35;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px 12px;
  padding: 6px 10px;
  background: var(--color-bg-header);
  border-bottom: 1px solid var(--color-border-strong);
  color: var(--color-text-primary);
  backdrop-filter: blur(10px);
}

.bar-left {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}

.bar-title {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 0.8rem;
  font-weight: 700;
  color: var(--color-accent-amber);
  white-space: nowrap;
}

.tool-group {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px;
}

.tool-btn {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 4px 8px;
  border-radius: 6px;
  border: 1px solid var(--color-border-default);
  background: var(--color-bg-card);
  color: var(--color-text-primary);
  font-size: 0.78rem;
  font-weight: 600;
  cursor: pointer;
  transition: background 0.14s ease, border-color 0.14s ease;
}

.tool-btn:hover {
  background: var(--color-bg-card-hover);
}

.tool-btn.active {
  border-color: var(--color-accent-blue);
  background: var(--color-row-selected);
  color: #ffffff;
}

.role-dot {
  width: 8px;
  height: 8px;
  border-radius: 999px;
  flex-shrink: 0;
}

.tool-count {
  padding: 0 5px;
  border-radius: 999px;
  font-size: 0.7rem;
  background: rgba(0, 0, 0, 0.28);
  font-variant-numeric: tabular-nums;
}

.flipped {
  transform: scaleX(-1);
}

.bar-hint {
  flex: 1 1 200px;
  font-size: 0.74rem;
  color: var(--color-text-secondary);
  text-align: center;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.bar-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
}

.auto-split-wrap {
  position: relative;
}

.caret {
  margin-left: 4px;
  font-size: 0.68rem;
}

.auto-split-menu {
  position: absolute;
  top: calc(100% + 4px);
  right: 0;
  z-index: 60;
  min-width: 260px;
  padding: 6px;
  border-radius: 10px;
  border: 1px solid var(--color-border-default);
  background: var(--color-bg-elevated-2);
  box-shadow: var(--shadow-lg);
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.split-option {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 2px;
  padding: 8px 10px;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: var(--color-text-primary);
  text-align: left;
  cursor: pointer;
}

.split-option:hover {
  background: var(--color-bg-card-hover);
}

.split-option-title {
  font-size: 0.84rem;
  font-weight: 600;
}

.split-option-desc {
  font-size: 0.74rem;
  color: var(--color-text-secondary);
}

@media (max-width: 1120px) {
  .bar-hint {
    display: none;
  }
}
</style>
