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
          <p class="instruction-text">{{ hasLoopRegion ? t('dialogs.loopDragHint') : t('dialogs.loopEmptyInstruction') }}</p>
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
        <div class="sliders-box">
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
.loop-overlay { position: fixed; z-index: 100; inset: 0; display: flex; align-items: flex-end; justify-content: center; padding: 0 8px max(8px, env(safe-area-inset-bottom)); pointer-events: none; }
.loop-bar { display: grid; justify-items: center; gap: .45rem; width: 100%; padding: 0 .5rem; color: #fff; pointer-events: none; }
.control-box, .sliders-box, .nav-group { padding: .4rem .65rem; border: 1px solid var(--color-border-default); border-radius: 6px; background: var(--color-bg-tooltip); box-shadow: var(--shadow-md); pointer-events: auto; }
.clear-box { display: flex; align-items: center; justify-content: space-between; gap: .8rem; max-width: 100%; }
.instruction-text { margin: 0; color: #e3e4e8; font-size: .78rem; line-height: 1.25; }
.panel-actions { display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: .5rem; }
.snap-control { display: flex; align-items: center; gap: .4rem; font-size: .8rem; white-space: nowrap; }
.snap-options { display: inline-flex; overflow: hidden; border: 1px solid var(--color-border-default); border-radius: 6px; }
.snap-options button { min-width: 44px; min-height: 34px; padding: .25rem .55rem; border: 0; background: var(--color-bg-elevated); color: inherit; cursor: pointer; }
.snap-options button + button { border-inline-start: 1px solid var(--color-border-default); }
.snap-options button[aria-pressed="true"] { background: #fbbf24; color: #171717; font-weight: 600; }
.snap-options button:focus-visible { position: relative; z-index: 1; outline: 2px solid currentColor; outline-offset: -3px; }
.loop-action:focus-visible { outline: 2px solid #fbbf24; outline-offset: 2px; }
.loop-action { min-width: 44px; min-height: 34px; padding: .25rem .65rem; border: 1px solid var(--color-border-default); border-radius: 6px; background: var(--color-bg-elevated); color: inherit; cursor: pointer; }
.loop-action:disabled { opacity: .45; cursor: not-allowed; }
.nav-btn { border: 1px solid var(--color-border-default); border-radius: 5px; background: var(--color-bg-elevated); color: inherit; cursor: pointer; }
.nav-btn:disabled { opacity: .4; cursor: not-allowed; }
.navigation-row { display: grid; grid-template-columns: minmax(0, 1fr) auto minmax(0, 1fr); align-items: center; gap: .55rem; width: 100%; }
.nav-group { display: flex; align-items: center; gap: .3rem; min-width: 0; }
.nav-group.left { justify-self: start; }
.nav-group.center { justify-self: center; }
.nav-group.right { justify-self: end; }
.nav-btn { display: grid; width: 38px; height: 36px; flex: 0 0 38px; place-items: center; }
.nav-label { padding: 0 .25rem; color: #e3e4e8; font-size: .78rem; white-space: nowrap; }
.nav-btn:not(:disabled):hover { background: var(--color-bg-elevated-hover, #5a606a); }
.sliders-box { display: grid; gap: .25rem; width: min(600px, 100%); }
.slider-row { display: grid; grid-template-columns: minmax(110px, 1fr) minmax(80px, 1.5fr) auto; align-items: center; gap: .6rem; min-height: 28px; }
.slider-label, .slider-value { font-size: .76rem; }
.slider-value { min-width: 42px; text-align: right; }
.slider { width: 100%; min-height: 28px; accent-color: #60a5fa; }
@media (any-pointer: coarse) {
  .snap-options button, .loop-action { min-height: 44px; }
}
@media (max-width: 640px) {
  .loop-bar { gap: .35rem; padding: .45rem .5rem; }
  .clear-box { align-items: stretch; flex-direction: column; gap: .35rem; }
  .panel-actions { justify-content: space-between; }
  .snap-options button, .loop-action { min-height: 44px; }
  .navigation-row { gap: .15rem; }
  .nav-group, .nav-group.left, .nav-group.center, .nav-group.right { justify-self: stretch; justify-content: center; padding: .2rem; gap: .15rem; }
  .nav-btn { width: 36px; height: 40px; flex-basis: 36px; }
  .nav-label { display: none; }
  .slider-row { grid-template-columns: minmax(100px, 1fr) minmax(50px, 1.3fr) auto; gap: .4rem; }
}
</style>
