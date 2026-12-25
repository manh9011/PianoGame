<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import uPlot from 'uplot'
import 'uplot/dist/uPlot.min.css'
import { useThemeStore } from '../../stores/themeStore'
import { HAND_SELECTION_COLORS } from '../../modules/game/handAssignment'
import type { HandSelection } from '../../modules/game/playSession'
import type { ModeScoreEntry } from '../../types/profile'

const props = defineProps<{
  entries: ModeScoreEntry[]
  handSelection: HandSelection
  emptyLabel: string
  locale: string
}>()

const themeStore = useThemeStore()
const chartRef = ref<HTMLDivElement | null>(null)
let chart: uPlot | null = null
let resizeObserver: ResizeObserver | null = null
let width = 640
let height = 260

const hasData = computed(() => props.entries.length > 0)
const lineColor = computed(() => HAND_SELECTION_COLORS[props.handSelection])

function chartWidth() {
  return Math.max(240, Math.round(chartRef.value?.clientWidth || width))
}

function chartHeight() {
  return Math.max(160, Math.round(chartRef.value?.clientHeight || height))
}

function pointValue(entry: ModeScoreEntry) {
  return entry.gameplayPoints ?? entry.score
}

function chartData(): uPlot.AlignedData {
  return [
    props.entries.map(entry => Math.round(entry.playedAt / 1000)),
    props.entries.map(pointValue),
  ] as uPlot.AlignedData
}

function valueRange(_u: uPlot, _min: number, max: number): [number, number] {
  const safeMax = Number.isFinite(max) && max > 0 ? max : 1
  return [0, Math.ceil(safeMax * 1.12)]
}

function makeDateFormatter() {
  return new Intl.DateTimeFormat(props.locale, {
    day: '2-digit',
    month: '2-digit',
  })
}

function readThemeColors() {
  const styles = typeof document !== 'undefined' ? getComputedStyle(document.documentElement) : null
  return {
    axis: styles?.getPropertyValue('--color-text-secondary').trim() || '#6b7280',
    grid: styles?.getPropertyValue('--color-border-subtle').trim() || 'rgba(128,128,128,0.16)',
    ticks: styles?.getPropertyValue('--color-border-default').trim() || 'rgba(128,128,128,0.28)',
    pointFill: styles?.getPropertyValue('--color-bg-elevated').trim() || '#ffffff',
  }
}

function makeOptions(): uPlot.Options {
  const dateFormatter = makeDateFormatter()
  const colors = readThemeColors()
  return {
    width: chartWidth(),
    height: chartHeight(),
    padding: [6, 8, 4, 8],
    cursor: { drag: { x: false, y: false } },
    legend: { show: false },
    scales: {
      x: { time: true },
      y: { range: valueRange },
    },
    axes: [
      {
        stroke: colors.axis,
        grid: { stroke: colors.grid, width: 1 },
        ticks: { stroke: colors.ticks, width: 1 },
        size: 24,
        values: (_u, vals) => vals.map(value => dateFormatter.format(value * 1000)),
      },
      {
        stroke: colors.axis,
        grid: { stroke: colors.grid, width: 1 },
        ticks: { stroke: colors.ticks, width: 1 },
        size: 54,
        values: (_u, vals) => vals.map(value => `${Math.round(value)}`),
      },
    ],
    series: [
      {},
      {
        stroke: lineColor.value,
        width: 2,
        points: {
          show: true,
          size: 7,
          width: 2,
          stroke: lineColor.value,
          fill: colors.pointFill,
        },
      },
    ],
  }
}

function destroyChart() {
  chart?.destroy()
  chart = null
}

function createChart() {
  if (!chartRef.value || !hasData.value) return
  width = chartWidth()
  height = chartHeight()
  chart = new uPlot(makeOptions(), chartData(), chartRef.value)
}

function updateChart() {
  if (!hasData.value) {
    destroyChart()
    return
  }
  if (!chart) {
    createChart()
    return
  }
  chart.setData(chartData())
}

async function recreateChart() {
  destroyChart()
  await nextTick()
  createChart()
}

function resizeChart() {
  if (!chart) return
  const nextWidth = chartWidth()
  const nextHeight = chartHeight()
  if (nextWidth === width && nextHeight === height) return
  width = nextWidth
  height = nextHeight
  chart.setSize({ width, height })
}

watch(() => props.entries, updateChart, { deep: false })
watch(() => [props.handSelection, props.locale], recreateChart)
watch(
  () => [themeStore.effectiveTheme.id, themeStore.effectiveTheme.baseMode, themeStore.effectiveTheme.updatedAt],
  recreateChart,
)

onMounted(() => {
  createChart()
  if (chartRef.value) {
    resizeObserver = new ResizeObserver(resizeChart)
    resizeObserver.observe(chartRef.value)
  }
})

onBeforeUnmount(() => {
  resizeObserver?.disconnect()
  destroyChart()
})
</script>

<template>
  <div class="mode-score-timeline" :style="{ '--hand-color': lineColor }">
    <div ref="chartRef" class="timeline-chart" :class="{ empty: !hasData }"></div>
    <div v-if="!hasData" class="timeline-empty">
      {{ emptyLabel }}
    </div>
  </div>
</template>

<style scoped>
.mode-score-timeline {
  position: relative;
  width: 100%;
  height: 100%;
  min-width: 0;
  min-height: 0;
  overflow: hidden;
  background: var(--color-bg-elevated);
  padding: 0.5rem;
  box-sizing: border-box;
}

.timeline-chart {
  width: 100%;
  height: 100%;
  min-width: 0;
  min-height: 0;
  overflow: hidden;
}

.timeline-chart.empty {
  border: 1px dashed color-mix(in srgb, var(--hand-color) 46%, var(--color-border-strong));
  border-radius: 8px;
  background:
    linear-gradient(var(--color-border-subtle) 1px, transparent 1px),
    linear-gradient(90deg, var(--color-border-subtle) 1px, transparent 1px);
  background-size: 48px 48px;
}

.timeline-empty {
  position: absolute;
  inset: 0;
  display: grid;
  place-items: center;
  padding: 1rem;
  color: var(--color-text-secondary);
  font-size: clamp(1rem, 1.45vw, 1.3rem);
  text-align: center;
  pointer-events: none;
}

:deep(.uplot) {
  background: transparent;
  color: var(--color-text-primary);
  font-family: inherit;
}

:deep(.u-over),
:deep(.u-under) {
  overflow: hidden;
}

:deep(.u-axis),
:deep(.u-label),
:deep(.u-value) {
  color: var(--color-text-secondary);
}
</style>
