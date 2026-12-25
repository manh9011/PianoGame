<script setup lang="ts">
import { computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { usePlayerStore } from '../../stores/playerStore'

interface Props {
  center: number
  rangeLabel: string
  timeLabel?: string
}

const props = defineProps<Props>()
const quickPanelExpanded = ref(false)
const positionStyle = computed(() => ({ '--loop-center': `${props.center}%` }))

const { t } = useI18n()
const player = usePlayerStore()
const session = computed(() => player.session)
const loopState = computed(() => session.value?.loopState)
const durationUs = computed(() => player.clock?.seekableDurationUs ?? 0)
const canClearLoop = computed(() => !!session.value && session.value.mode !== 'performance' && hasLoopRegion.value)

function toggleQuickPanel() {
  quickPanelExpanded.value = !quickPanelExpanded.value
}

function handleClearLoop() {
  if (!canClearLoop.value) return
  player.clearLoopRegion()
}

const delayBetweenLoops = computed({
  get: () => loopState.value?.delayBetweenLoops ?? 0,
  set: (v: number) => player.setLoopDelay(v),
})

const restartLoopAfterErrors = computed({
  get: () => loopState.value?.restartAfterErrors ?? 0,
  set: (v: number) => player.setLoopRestartAfterErrors(v),
})

const restartLabel = computed(() => {
  return restartLoopAfterErrors.value === 0 ? t('dialogs.disabled') : t('dialogs.loopErrorLimitValue', { count: restartLoopAfterErrors.value })
})

const delaySliderStyle = computed(() => ({ '--slider-progress': `${Math.min(100, Math.max(0, delayBetweenLoops.value / 8 * 100))}%` }))
const restartSliderStyle = computed(() => ({ '--slider-progress': `${Math.min(100, Math.max(0, restartLoopAfterErrors.value / 30 * 100))}%` }))

const hasLoopRegion = computed(() => player.loopRegionConfigured)

const canShiftStartBackward = computed(() => {
  if (!loopState.value || !hasLoopRegion.value) return false
  return loopState.value.startUs > 0
})

const canShiftStartForward = computed(() => {
  if (!loopState.value || !session.value || !hasLoopRegion.value) return false
  const nextMeasure = player.findNextMeasure(loopState.value.startUs + 1000)
  return nextMeasure < loopState.value.endUs
})

const canShiftEndBackward = computed(() => {
  if (!loopState.value || !session.value || !hasLoopRegion.value) return false
  const prevMeasure = player.findPrevMeasure(loopState.value.endUs - 1000)
  return prevMeasure > loopState.value.startUs
})

const canShiftEndForward = computed(() => {
  if (!loopState.value || !hasLoopRegion.value) return false
  return loopState.value.endUs < durationUs.value
})

const canShiftEntireBackward = computed(() => {
  if (!loopState.value || !hasLoopRegion.value) return false
  return loopState.value.startUs > 0
})

const canShiftEntireForward = computed(() => {
  if (!loopState.value || !hasLoopRegion.value) return false
  return loopState.value.endUs < durationUs.value
})

function shiftLoopStartBackward() {
  if (canShiftStartBackward.value) player.shiftLoopStart(-1)
}

function shiftLoopStartForward() {
  if (canShiftStartForward.value) player.shiftLoopStart(1)
}

function shiftLoopEndBackward() {
  if (canShiftEndBackward.value) player.shiftLoopEnd(-1)
}

function shiftLoopEndForward() {
  if (canShiftEndForward.value) player.shiftLoopEnd(1)
}

function shiftEntireLoopBackward() {
  if (canShiftEntireBackward.value) player.shiftEntireLoop(-1)
}

function shiftEntireLoopForward() {
  if (canShiftEntireForward.value) player.shiftEntireLoop(1)
}

</script>

<template>
  <div
    v-if="rangeLabel"
    class="loop-control"
    :class="{ 'is-expanded': quickPanelExpanded }"
    :style="positionStyle"
    aria-live="polite"
    @pointerdown.stop
    @click.stop
  >
    <div class="loop-control-header">
      <div class="loop-control-summary">
        <i class="fas fa-repeat loop-active-icon" aria-hidden="true" />
        <span class="loop-active-label">{{ t('dialogs.loopActive') }}:</span>
        <strong class="loop-range-value" dir="ltr">{{ rangeLabel }}</strong>
        <span v-if="timeLabel" class="loop-time-label" dir="ltr">[{{ timeLabel }}]</span>
      </div>
      <div class="loop-control-actions">
        <button
          type="button"
          class="loop-header-btn loop-expand-btn"
          :aria-expanded="quickPanelExpanded"
          :title="quickPanelExpanded ? t('dialogs.loopQuickCollapse') : t('dialogs.loopQuickExpand')"
          :aria-label="quickPanelExpanded ? t('dialogs.loopQuickCollapse') : t('dialogs.loopQuickExpand')"
          @click="toggleQuickPanel"
        >
          <i class="fas" :class="quickPanelExpanded ? 'fa-chevron-up' : 'fa-chevron-down'" aria-hidden="true" />
        </button>
        <button
          type="button"
          class="loop-header-btn loop-clear-btn"
          :disabled="!canClearLoop"
          :title="t('dialogs.clearLoop')"
          @click="handleClearLoop"
        >
          <span>{{ t('dialogs.clearLoop') }}</span>
          <i class="fas fa-xmark" aria-hidden="true" />
        </button>
      </div>
    </div>
    <div v-if="quickPanelExpanded" class="loop-control-body">
      <label class="quick-slider-row">
        <span class="quick-slider-label">{{ t('dialogs.delayBetweenLoops') }}</span>
        <input
          v-model.number="delayBetweenLoops"
          type="range"
          min="0"
          max="8"
          step="0.5"
          class="slider quick-slider"
          :style="delaySliderStyle"
          :aria-label="t('dialogs.delayBetweenLoops')"
        />
        <span class="quick-slider-value">{{ delayBetweenLoops }}s</span>
      </label>
      <label class="quick-slider-row">
        <span class="quick-slider-label">{{ t('dialogs.restartLoopAfterErrors') }}</span>
        <input
          v-model.number="restartLoopAfterErrors"
          type="range"
          min="0"
          max="30"
          step="1"
          class="slider quick-slider"
          :style="restartSliderStyle"
          :aria-label="t('dialogs.restartLoopAfterErrors')"
        />
        <span class="quick-slider-value">{{ restartLabel }}</span>
      </label>
      <i18n-t keypath="dialogs.loopQuickDragHint" tag="p" class="loop-control-hint">
        <template #handles>
          <span class="hint-handles" dir="ltr">◀/▶</span>
        </template>
      </i18n-t>
    </div>
  </div>
  <Teleport to="body">
    <div class="loop-overlay">
      <div class="loop-bar" @click.stop>
        <div class="control-box clear-box">
          <p class="instruction-text">{{ hasLoopRegion ? t('dialogs.loopInstruction') : t('dialogs.loopEmptyInstruction') }}</p>
          <div class="panel-actions">
            <div class="snap-control" role="group" :aria-label="t('dialogs.loopSnap')">
              <span>{{ t('dialogs.loopSnap') }}</span>
              <div class="snap-options">
                <button type="button" :aria-pressed="!player.loopSnapByBeat" @click="player.loopSnapByBeat = false">{{ t('dialogs.loopMeasure') }}</button>
                <button type="button" :aria-pressed="player.loopSnapByBeat" @click="player.loopSnapByBeat = true">{{ t('dialogs.loopBeat') }}</button>
              </div>
            </div>
            <button class="loop-action" type="button" :disabled="!session || session.mode === 'performance' || !session.loopState.durationUs" @click="hasLoopRegion ? player.clearLoopRegion() : player.ensureLoopRegion()">{{ hasLoopRegion ? t('common.clear') : t('common.create') }}</button>
          </div>
        </div>
        <div class="control-box sliders-box">
          <label class="slider-row">
            <span class="slider-label">{{ t('dialogs.delayBetweenLoops') }}</span>
            <input v-model.number="delayBetweenLoops" type="range" min="0" max="8" step="0.5" class="slider" :style="delaySliderStyle" :aria-label="t('dialogs.delayBetweenLoops')" />
            <span class="slider-value">{{ delayBetweenLoops }}s</span>
          </label>
          <label class="slider-row">
            <span class="slider-label">{{ t('dialogs.restartLoopAfterErrors') }}</span>
            <input v-model.number="restartLoopAfterErrors" type="range" min="0" max="30" step="1" class="slider" :style="restartSliderStyle" :aria-label="t('dialogs.restartLoopAfterErrors')" />
            <span class="slider-value">{{ restartLabel }}</span>
          </label>
        </div>
        <div class="navigation-row">
          <div class="nav-group left">
            <button class="nav-btn" :aria-label="t('dialogs.loopStart') + ' −'" :title="t('dialogs.loopStart')" :disabled="!canShiftStartBackward" @click="shiftLoopStartBackward"><i class="fas fa-step-backward" aria-hidden="true" /></button>
            <span class="nav-label">{{ t('dialogs.loopStart') }}</span>
            <button class="nav-btn" :aria-label="t('dialogs.loopStart') + ' +'" :title="t('dialogs.loopStart')" :disabled="!canShiftStartForward" @click="shiftLoopStartForward"><i class="fas fa-step-forward" aria-hidden="true" /></button>
          </div>
          <div class="nav-group center">
            <button class="nav-btn" :aria-label="t('dialogs.entireLoop') + ' −'" :title="t('dialogs.entireLoop')" :disabled="!canShiftEntireBackward" @click="shiftEntireLoopBackward"><i class="fas fa-step-backward" aria-hidden="true" /></button>
            <span class="nav-label">{{ t('dialogs.entireLoop') }}</span>
            <button class="nav-btn" :aria-label="t('dialogs.entireLoop') + ' +'" :title="t('dialogs.entireLoop')" :disabled="!canShiftEntireForward" @click="shiftEntireLoopForward"><i class="fas fa-step-forward" aria-hidden="true" /></button>
          </div>
          <div class="nav-group right">
            <button class="nav-btn" :aria-label="t('dialogs.loopEnd') + ' −'" :title="t('dialogs.loopEnd')" :disabled="!canShiftEndBackward" @click="shiftLoopEndBackward"><i class="fas fa-step-backward" aria-hidden="true" /></button>
            <span class="nav-label">{{ t('dialogs.loopEnd') }}</span>
            <button class="nav-btn" :aria-label="t('dialogs.loopEnd') + ' +'" :title="t('dialogs.loopEnd')" :disabled="!canShiftEndForward" @click="shiftLoopEndForward"><i class="fas fa-step-forward" aria-hidden="true" /></button>
          </div>
        </div>
      </div>
    </div>
  </Teleport>
</template>

<style scoped>
.loop-control {
  --loop-card-w: min(392px, calc(100vw - 16px));
  position: absolute;
  z-index: 100;
  top: calc(100% + 6px);
  left: clamp(calc(var(--loop-card-w) / 2 + 8px), var(--loop-center), calc(100% - var(--loop-card-w) / 2 - 8px));
  transform: translateX(-50%);
  display: flex;
  flex-direction: column;
  width: var(--loop-card-w);
  padding: 0.45rem 0.65rem;
  border: 1px solid color-mix(in srgb, var(--color-accent-amber) 38%, transparent);
  border-radius: 8px;
  background: var(--color-bg-tooltip);
  -webkit-backdrop-filter: blur(8px);
  backdrop-filter: blur(8px);
  color: var(--color-text-primary);
  box-shadow: var(--shadow-lg);
  font-size: 0.78rem;
  pointer-events: auto;
}

.loop-control.is-expanded {
  --loop-card-w: min(416px, calc(100vw - 16px));
  padding: 0.55rem 0.75rem 0.6rem;
}

.loop-control-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.5rem;
  min-height: 24px;
}

.loop-control-summary {
  display: flex;
  align-items: center;
  gap: 0.32rem;
  min-width: 0;
  overflow: hidden;
  white-space: nowrap;
}

.loop-active-icon,
.loop-active-label,
.loop-range-value {
  color: var(--color-accent-amber);
}

.loop-active-label {
  font-weight: 600;
  overflow: hidden;
  text-overflow: ellipsis;
}

.loop-time-label {
  color: color-mix(in srgb, var(--color-accent-amber) 88%, transparent);
  font-size: 0.75rem;
}

.loop-control-actions {
  display: inline-flex;
  align-items: center;
  gap: 0.3rem;
  flex-shrink: 0;
}

.loop-header-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 0.32rem;
  height: 24px;
  border: 1px solid var(--color-border-default);
  border-radius: 5px;
  background: var(--color-btn-secondary-bg);
  color: var(--color-btn-secondary-text);
  font-size: 0.74rem;
  font-weight: 600;
  line-height: 1;
  cursor: pointer;
  white-space: nowrap;
  transition: background-color 0.15s ease, border-color 0.15s ease, color 0.15s ease;
}

.loop-header-btn:hover:not(:disabled) {
  background: var(--color-btn-secondary-hover);
  border-color: color-mix(in srgb, var(--color-accent-amber) 55%, transparent);
  color: var(--color-text-primary);
}

.loop-header-btn:focus-visible {
  outline: 2px solid var(--color-accent-amber);
  outline-offset: 2px;
}

.loop-header-btn:disabled {
  opacity: 0.4;
  cursor: not-allowed;
}

.loop-expand-btn {
  width: 24px;
  padding: 0;
}

.loop-clear-btn {
  padding: 0 0.5rem;
}

.loop-control-body {
  display: flex;
  flex-direction: column;
  gap: 0.5rem;
  margin-top: 0.5rem;
  padding-top: 0.5rem;
  border-top: 1px solid var(--color-border-subtle);
}

.quick-slider-row {
  display: grid;
  grid-template-columns: minmax(115px, 145px) minmax(96px, 1fr) minmax(48px, auto);
  align-items: center;
  gap: 0.55rem;
}

.quick-slider-label {
  color: var(--color-text-primary);
  font-size: 0.76rem;
  font-weight: 500;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.quick-slider {
  height: 16px;
}

.quick-slider::-webkit-slider-runnable-track {
  height: 5px;
  background: linear-gradient(
    to right,
    var(--color-accent-amber) 0%,
    var(--color-accent-amber) var(--slider-progress),
    var(--color-slider-empty) var(--slider-progress),
    var(--color-slider-empty) 100%
  );
}

.quick-slider::-webkit-slider-thumb {
  width: 14px;
  height: 14px;
  margin-top: -4.5px;
  border-width: 1.5px;
}

.quick-slider::-moz-range-track {
  height: 5px;
  background: linear-gradient(
    to right,
    var(--color-accent-amber) 0%,
    var(--color-accent-amber) var(--slider-progress),
    var(--color-slider-empty) var(--slider-progress),
    var(--color-slider-empty) 100%
  );
}

.quick-slider::-moz-range-thumb {
  width: 12px;
  height: 12px;
  border-width: 1.5px;
}

.quick-slider-value {
  color: var(--color-accent-amber);
  font-size: 0.76rem;
  font-weight: 700;
  text-align: right;
  white-space: nowrap;
}

.loop-control-hint {
  margin: 0.15rem 0 0;
  color: var(--color-text-secondary);
  font-size: 0.72rem;
  line-height: 1.35;
  white-space: normal;
}

.hint-handles {
  display: inline-block;
  margin: 0 0.1rem;
  padding: 0 0.25rem;
  border-radius: 3px;
  background: color-mix(in srgb, var(--color-accent-amber) 16%, transparent);
  color: var(--color-accent-amber);
  font-size: 0.68rem;
  font-weight: 700;
  letter-spacing: 0.02em;
}
.loop-overlay {
  position: fixed;
  inset: 0;
  z-index: 100;
  pointer-events: none;
}

.loop-bar {
  position: fixed;
  bottom: 0;
  left: 0;
  right: 0;
  display: flex;
  flex-direction: column;
  gap: 0.75rem;
  padding: 1rem 1.5rem max(1.25rem, env(safe-area-inset-bottom));
  pointer-events: none;
  align-items: center;
}

.control-box, .nav-group {
  pointer-events: auto;
}

.control-box {
  padding: 0.75rem 1rem;
  border-radius: 6px;
  background: var(--color-bg-tooltip);
  border: 1px solid var(--color-border-default);
  box-shadow: var(--shadow-md);
}

.clear-box {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 1rem;
  max-width: 100%;
}

.instruction-text {
  margin: 0;
  color: var(--color-text-primary);
  font-size: 0.9rem;
  font-weight: 600;
  line-height: 1.3;
  white-space: normal;
}

.loop-action {
  padding: 0.4rem 0.9rem;
  border: 1px solid var(--color-border-strong);
  border-radius: 4px;
  background: var(--color-btn-secondary-bg);
  color: var(--color-btn-secondary-text);
  font-size: 0.85rem;
  font-weight: 500;
  cursor: pointer;
  transition: all 0.2s ease;
  white-space: nowrap;
  box-shadow: var(--shadow-sm);
}

.loop-action:hover {
  background: var(--color-btn-secondary-hover);
  border-color: var(--color-border-strong);
}

.sliders-box {
  flex-direction: column;
  align-items: stretch;
  gap: 0.75rem;
  width: min(720px, calc(100vw - 3rem));
  min-width: 0;
}

.slider-row {
  display: grid;
  grid-template-columns: 210px minmax(280px, 1fr) 78px;
  align-items: center;
  gap: 0.9rem;
}

.slider-label {
  color: #e3e4e8;
  font-size: 0.85rem;
  font-weight: 500;
  white-space: nowrap;
  min-width: 0;
}

.slider {
  width: 100%;
  min-width: 0;
  height: 20px;
  border-radius: 999px;
  border: 0;
  background: transparent;
  outline: none;
  box-shadow: none;
  -webkit-appearance: none;
  appearance: none;
  cursor: pointer;
}

.slider::-webkit-slider-runnable-track {
  height: 8px;
  border-radius: 999px;
  background: linear-gradient(
    to right,
    rgba(122, 126, 134, 0.98) 0%,
    rgba(122, 126, 134, 0.98) var(--slider-progress),
    rgba(255, 255, 255, 0.96) var(--slider-progress),
    rgba(255, 255, 255, 0.96) 100%
  );
  box-shadow: none;
}

.slider::-webkit-slider-thumb {
  width: 22px;
  height: 22px;
  margin-top: -7px;
  border: 2px solid rgba(255, 255, 255, 0.96);
  border-radius: 50%;
  background: #ffffff;
  cursor: pointer;
  -webkit-appearance: none;
  appearance: none;
  box-shadow: 0 2px 8px rgba(0, 0, 0, 0.58);
}

.slider::-moz-range-track {
  height: 8px;
  border-radius: 999px;
  background: linear-gradient(
    to right,
    rgba(122, 126, 134, 0.98) 0%,
    rgba(122, 126, 134, 0.98) var(--slider-progress),
    rgba(255, 255, 255, 0.96) var(--slider-progress),
    rgba(255, 255, 255, 0.96) 100%
  );
  box-shadow: none;
}

.slider::-moz-range-thumb {
  width: 18px;
  height: 18px;
  border: 2px solid rgba(255, 255, 255, 0.96);
  border-radius: 50%;
  background: #ffffff;
  cursor: pointer;
  box-shadow: 0 2px 8px rgba(0, 0, 0, 0.58);
}

.slider-value {
  color: #ffffff;
  font-size: 0.85rem;
  font-weight: 600;
  min-width: 60px;
  text-align: right;
  text-shadow: 0 1px 2px rgba(0, 0, 0, 0.9);
}

.navigation-row {
  display: grid;
  grid-template-columns: 1fr auto 1fr;
  align-items: center;
  gap: 1rem;
  width: 100%;
}

.nav-group {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  padding: 0.6rem 0.75rem;
  border-radius: 6px;
  background: var(--color-bg-tooltip);
  border: 1px solid var(--color-border-default);
  box-shadow: var(--shadow-md);
}

.nav-group.left {
  justify-self: start;
}

.nav-group.center {
  justify-self: center;
}

.nav-group.right {
  justify-self: end;
}

.nav-btn {
  width: 32px;
  height: 32px;
  padding: 0;
  border: 1px solid var(--color-border-default);
  border-radius: 4px;
  background: var(--color-btn-secondary-bg);
  color: var(--color-btn-secondary-text);
  font-size: 0.9rem;
  display: flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  transition: all 0.2s ease;
  box-shadow: var(--shadow-sm);
}

.nav-btn:hover:not(:disabled) {
  background: var(--color-btn-secondary-hover);
  border-color: var(--color-border-strong);
}

.nav-btn:active:not(:disabled) {
  transform: scale(0.95);
}

.nav-btn:disabled {
  opacity: 0.4;
  cursor: not-allowed;
}

.nav-label {
  color: var(--color-text-primary);
  font-size: 0.85rem;
  font-weight: 500;
  padding: 0 0.5rem;
}

@media (max-width: 768px) {
  .loop-bar {
    padding: 0.75rem 1rem 1rem;
  }

  .navigation-row {
    grid-template-columns: 1fr auto 1fr;
    gap: 0.25rem;
  }

  .nav-group {
    min-width: 0;
    gap: 0.2rem;
    padding: 0.35rem 0.25rem;
    justify-content: center;
  }

  .slider-row {
    grid-template-columns: minmax(0, 1fr) minmax(0, 1.3fr) auto;
    gap: 0.35rem;
  }

  .sliders-box {
    min-width: 0;
    width: min(720px, calc(100vw - 2rem));
  }

  .slider-label {
    min-width: 0;
    white-space: normal;
    font-size: 0.8rem;
  }
}

.panel-actions {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  flex-wrap: wrap;
  gap: 0.5rem;
}

.snap-control {
  display: flex;
  align-items: center;
  gap: 0.35rem;
  color: var(--color-text-primary);
  font-size: 0.85rem;
  font-weight: 500;
  white-space: nowrap;
}

.snap-options {
  display: inline-flex;
  overflow: hidden;
  border: 1px solid var(--color-border-strong);
  border-radius: 4px;
}

.snap-options button {
  min-width: 44px;
  min-height: 32px;
  padding: 0.3rem 0.55rem;
  border: 0;
  background: var(--color-btn-secondary-bg);
  color: var(--color-btn-secondary-text);
  font: inherit;
  cursor: pointer;
  white-space: nowrap;
}

.snap-options button + button {
  border-inline-start: 1px solid var(--color-border-default);
}

.snap-options button[aria-pressed="true"] {
  background: var(--color-accent-amber);
  color: var(--color-text-inverse);
  font-weight: 600;
}

.snap-options button:focus-visible {
  position: relative;
  z-index: 1;
  outline: 2px solid currentColor;
  outline-offset: -3px;
}

.slider:focus-visible,
.loop-action:focus-visible {
  outline: 2px solid var(--color-accent-amber);
  outline-offset: 2px;
}

.loop-action:disabled {
  opacity: 0.4;
  cursor: not-allowed;
}

@media (any-pointer: coarse) {
  .snap-options button,
  .loop-action {
    min-height: 44px;
  }
}

@media (max-width: 640px) {
  .nav-label {
    display: none;
  }

  .clear-box {
    flex-direction: column;
    align-items: stretch;
    gap: 0.5rem;
  }

  .panel-actions {
    justify-content: space-between;
  }

  .snap-options button,
  .loop-action {
    min-height: 44px;
  }
}

</style>
