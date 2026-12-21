<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { usePlayerStore } from '../../stores/playerStore'

interface Props {
  center: number
  rangeLabel: string
  timeLabel?: string
}

const props = defineProps<Props>()
const positionStyle = computed(() => ({ '--loop-center': `${props.center}%` }))

const { t } = useI18n()
const player = usePlayerStore()
const session = computed(() => player.session)
const loopState = computed(() => session.value?.loopState)
const durationUs = computed(() => player.clock?.seekableDurationUs ?? 0)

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
  <div v-if="rangeLabel" class="loop-control" :style="positionStyle" aria-live="polite">
    <i class="fas fa-repeat" aria-hidden="true" />
    <span>{{ t('dialogs.loopActive') }}</span>
    <strong dir="ltr">{{ rangeLabel }}</strong>
    <span v-if="timeLabel" dir="ltr">[{{ timeLabel }}]</span>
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
.loop-control { position: absolute; z-index: 100; top: 100%; left: clamp(150px, var(--loop-center), calc(100% - 150px)); transform: translateX(-50%); display: flex; align-items: center; justify-content: center; gap: .4rem; width: min(300px, calc(100vw - 16px)); min-height: 30px; padding: .3rem .55rem; border: 1px solid var(--color-border-default); border-radius: 0 0 8px 8px; background: var(--color-bg-tooltip); color: #fff; box-shadow: var(--shadow-md); font-size: .78rem; white-space: nowrap; pointer-events: none; }
.loop-control i, .loop-control strong { color: #fbbf24; }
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
  color: #ffffff;
  font-size: 0.9rem;
  font-weight: 600;
  line-height: 1.3;
  white-space: normal;
  text-shadow: 0 1px 2px rgba(0, 0, 0, 0.9);
}

.loop-action {
  padding: 0.4rem 0.9rem;
  border: 1px solid rgba(255, 255, 255, 0.25);
  border-radius: 4px;
  background: var(--color-bg-elevated);
  color: #ffffff;
  font-size: 0.85rem;
  font-weight: 500;
  cursor: pointer;
  transition: all 0.2s ease;
  white-space: nowrap;
  text-shadow: 0 1px 2px rgba(0, 0, 0, 0.9);
  box-shadow:
    inset 0 1px 0 rgba(255, 255, 255, 0.18),
    0 3px 8px rgba(0, 0, 0, 0.42);
}

.loop-action:hover {
  background: rgba(128, 132, 140, 0.96);
  border-color: rgba(255, 255, 255, 0.45);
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
  border: 1px solid rgba(255, 255, 255, 0.2);
  border-radius: 4px;
  background: var(--color-bg-elevated);
  color: #ffffff;
  font-size: 0.9rem;
  display: flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  transition: all 0.2s ease;
  text-shadow: 0 1px 2px rgba(0, 0, 0, 0.9);
  box-shadow:
    inset 0 1px 0 rgba(255, 255, 255, 0.18),
    0 3px 8px rgba(0, 0, 0, 0.42);
}

.nav-btn:hover:not(:disabled) {
  background: rgba(128, 132, 140, 0.96);
  border-color: rgba(255, 255, 255, 0.45);
}

.nav-btn:active:not(:disabled) {
  transform: scale(0.95);
}

.nav-btn:disabled {
  opacity: 0.4;
  cursor: not-allowed;
}

.nav-label {
  color: #e3e4e8;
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
  color: #ffffff;
  font-size: 0.85rem;
  font-weight: 500;
  white-space: nowrap;
}

.snap-options {
  display: inline-flex;
  overflow: hidden;
  border: 1px solid rgba(255, 255, 255, 0.25);
  border-radius: 4px;
}

.snap-options button {
  min-width: 44px;
  min-height: 32px;
  padding: 0.3rem 0.55rem;
  border: 0;
  background: var(--color-bg-elevated);
  color: #ffffff;
  font: inherit;
  cursor: pointer;
  white-space: nowrap;
}

.snap-options button + button {
  border-inline-start: 1px solid rgba(255, 255, 255, 0.25);
}

.snap-options button[aria-pressed="true"] {
  background: #fbbf24;
  color: #171717;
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
  outline: 2px solid #fbbf24;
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
