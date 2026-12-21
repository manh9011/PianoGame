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
const isOpen = ref(false)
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

function clearLoop() {
  player.clearLoopRegion()
}
</script>

<template>
  <Transition name="loop-fade">
    <section class="loop-control" :style="positionStyle" @click.stop>
      <button class="loop-pill" :aria-expanded="isOpen" @click="isOpen = !isOpen">
        <span v-if="hasLoopRegion">{{ t('dialogs.loopActive') }}</span>
        <span v-else>{{ t('dialogs.loopEmptyInstruction') }}</span>
        <template v-if="hasLoopRegion">
          <strong>{{ rangeLabel }}</strong>
          <span v-if="timeLabel">{{ timeLabel }}</span>
        </template>
        <i class="fas" :class="isOpen ? 'fa-chevron-up' : 'fa-chevron-down'" aria-hidden="true"></i>
      </button>
      <div v-if="isOpen" class="loop-panel">
        <p class="instruction-text">{{ hasLoopRegion ? t('dialogs.loopDragHint') : t('dialogs.loopEmptyInstruction') }}</p>
        <div class="panel-actions">
          <label class="snap-control">
            <span>{{ t('dialogs.loopSnap') }}</span>
            <select v-model="player.loopSnapByBeat" :aria-label="t('dialogs.loopSnap')">
              <option :value="false">{{ t('progress.measure') }}</option>
              <option :value="true">{{ t('dialogs.loopBeat') }}</option>
            </select>
          </label>
          <button class="clear-button" :disabled="!hasLoopRegion" @click="clearLoop">{{ t('common.clear') }}</button>
        </div>
        <div class="navigation-row" :class="{ 'navigation-row--disabled': !hasLoopRegion }">
          <div class="nav-group">
            <button class="nav-btn" :aria-label="t('dialogs.loopStart') + ' −'" :title="t('dialogs.loopStart')" :disabled="!canShiftStartBackward" @click="shiftLoopStartBackward"><i class="fas fa-step-backward" aria-hidden="true"></i></button>
            <span class="nav-label">{{ t('dialogs.loopStart') }}</span>
            <button class="nav-btn" :aria-label="t('dialogs.loopStart') + ' +'" :title="t('dialogs.loopStart')" :disabled="!canShiftStartForward" @click="shiftLoopStartForward"><i class="fas fa-step-forward" aria-hidden="true"></i></button>
          </div>
          <div class="nav-group">
            <button class="nav-btn" :aria-label="t('dialogs.entireLoop') + ' −'" :title="t('dialogs.entireLoop')" :disabled="!canShiftEntireBackward" @click="shiftEntireLoopBackward"><i class="fas fa-step-backward" aria-hidden="true"></i></button>
            <span class="nav-label">{{ t('dialogs.entireLoop') }}</span>
            <button class="nav-btn" :aria-label="t('dialogs.entireLoop') + ' +'" :title="t('dialogs.entireLoop')" :disabled="!canShiftEntireForward" @click="shiftEntireLoopForward"><i class="fas fa-step-forward" aria-hidden="true"></i></button>
          </div>
          <div class="nav-group">
            <button class="nav-btn" :aria-label="t('dialogs.loopEnd') + ' −'" :title="t('dialogs.loopEnd')" :disabled="!canShiftEndBackward" @click="shiftLoopEndBackward"><i class="fas fa-step-backward" aria-hidden="true"></i></button>
            <span class="nav-label">{{ t('dialogs.loopEnd') }}</span>
            <button class="nav-btn" :aria-label="t('dialogs.loopEnd') + ' +'" :title="t('dialogs.loopEnd')" :disabled="!canShiftEndForward" @click="shiftLoopEndForward"><i class="fas fa-step-forward" aria-hidden="true"></i></button>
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
      </div>
    </section>
  </Transition>
</template>

<style scoped>
.loop-control { position: absolute; z-index: 100; top: 100%; left: clamp(calc(min(420px, calc(100vw - 16px), 100%) / 2), var(--loop-center), calc(100% - min(420px, calc(100vw - 16px), 100%) / 2)); transform: translateX(-50%); width: min(420px, calc(100vw - 16px), 100%); color: #fff; }
.loop-pill, .loop-panel { background: var(--color-bg-tooltip); border: 1px solid var(--color-border-default); box-shadow: var(--shadow-md); }
.loop-pill { width: 100%; min-height: 38px; display: flex; align-items: center; justify-content: center; gap: .6rem; padding: .4rem .8rem; border-radius: 0 0 8px 8px; color: inherit; cursor: pointer; }
.loop-pill strong { color: #fff; }
.loop-panel { display: grid; gap: .65rem; padding: .75rem; border-radius: 0 0 8px 8px; }
.instruction-text { margin: 0; color: #e3e4e8; font-size: .8rem; text-align: center; }
.panel-actions { display: flex; align-items: center; justify-content: space-between; gap: .5rem; }
.snap-control { display: flex; align-items: center; gap: .4rem; font-size: .8rem; }
.snap-control select { max-width: 130px; }
.clear-button, .nav-btn { border: 1px solid var(--color-border-default); border-radius: 4px; background: var(--color-bg-elevated); color: inherit; cursor: pointer; }
.clear-button { padding: .35rem .65rem; }
.clear-button:disabled, .nav-btn:disabled { opacity: .4; cursor: not-allowed; }
.navigation-row { display: flex; justify-content: space-between; gap: .25rem; }
.nav-group { display: flex; align-items: center; gap: .25rem; min-width: 0; }
.nav-btn { width: 28px; height: 28px; flex: 0 0 28px; }
.nav-label { font-size: .72rem; white-space: nowrap; }
.sliders-box { display: grid; gap: .4rem; }
.slider-row { display: grid; grid-template-columns: minmax(100px, 1fr) minmax(70px, 1.4fr) auto; align-items: center; gap: .5rem; }
.slider-label, .slider-value { font-size: .75rem; }
.slider-value { min-width: 42px; text-align: right; }
.slider { width: 100%; }
.loop-fade-enter-active, .loop-fade-leave-active { transition: opacity .15s ease; }
.loop-fade-enter-from, .loop-fade-leave-to { opacity: 0; }
</style>
