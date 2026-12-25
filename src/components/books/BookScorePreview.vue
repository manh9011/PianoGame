<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useThemeStore } from '../../stores/themeStore'
import { resolveSheetColors } from '../../modules/theme/themeEngine'
import { loadBookLessonMusicXml } from '../../modules/books/bookLoader'
import { localizeBookScore } from '../../modules/books/bookI18n'
import type { BookLesson } from '../../types/book'
import { loadVerovio } from '../../modules/sheet/verovioLoader'
import BaseButton from '../ui/BaseButton.vue'

const props = defineProps<{
  bookId: string
  musicXmlPath: string
  lesson: BookLesson
}>()

const { t } = useI18n()
const themeStore = useThemeStore()

const containerRef = ref<HTMLElement | null>(null)
const loading = ref(false)
const error = ref<string | null>(null)
const pages = ref<string[]>([])
const zoomScale = ref(42)

let renderToken = 0
let resizeObserver: ResizeObserver | null = null

const sheetColors = computed(() => resolveSheetColors(themeStore.effectiveTheme.sheet))

async function renderScore() {
  const token = ++renderToken
  loading.value = true
  error.value = null

  try {
    const xml = localizeBookScore(await loadBookLessonMusicXml(props.bookId, props.musicXmlPath), props.lesson)
    if (token !== renderToken) return

    const verovio = await loadVerovio()
    if (token !== renderToken) return

    const toolkit = new verovio.toolkit()
    const measuredWidth = containerRef.value?.clientWidth || 820
    const innerWidth = Math.max(420, measuredWidth - 36)
    const scale = zoomScale.value
    const pageWidth = Math.round((innerWidth / scale) * 100)

    toolkit.setOptions({
      scale,
      pageWidth,
      pageHeight: 2200,
      adjustPageHeight: true,
      breaks: 'auto',
      footer: 'none',
      header: 'none',
      spacingSystem: 10,
      spacingStaff: 8,
      svgViewBox: true,
      pageMarginTop: 30,
      pageMarginBottom: 30,
      pageMarginLeft: 30,
      pageMarginRight: 30,
    })

    toolkit.loadData(xml)
    const pageCount = typeof toolkit.getPageCount === 'function' ? Math.max(1, toolkit.getPageCount()) : 1
    const rendered: string[] = []
    for (let p = 1; p <= pageCount; p += 1) {
      rendered.push(toolkit.renderToSVG(p, {}))
    }
    if (token !== renderToken) return
    pages.value = rendered
  } catch (err) {
    if (token !== renderToken) return
    error.value = err instanceof Error ? err.message : String(err)
    pages.value = []
  } finally {
    if (token === renderToken) loading.value = false
  }
}

function zoomIn() {
  zoomScale.value = Math.min(64, zoomScale.value + 6)
}

function zoomOut() {
  zoomScale.value = Math.max(28, zoomScale.value - 6)
}

watch(
  () => [props.bookId, props.musicXmlPath, props.lesson],
  () => {
    void renderScore()
  },
)

watch(zoomScale, () => {
  void renderScore()
})

let lastWidth = 0
onMounted(() => {
  void renderScore()
  if (containerRef.value && typeof ResizeObserver !== 'undefined') {
    lastWidth = containerRef.value.clientWidth
    resizeObserver = new ResizeObserver(() => {
      const nextWidth = containerRef.value?.clientWidth ?? 0
      if (Math.abs(nextWidth - lastWidth) > 48) {
        lastWidth = nextWidth
        void renderScore()
      }
    })
    resizeObserver.observe(containerRef.value)
  }
})

onBeforeUnmount(() => {
  renderToken += 1
  resizeObserver?.disconnect()
  resizeObserver = null
})
</script>

<template>
  <div ref="containerRef" class="score-preview-shell">
    <div class="score-preview-toolbar">
      <span class="toolbar-label">
        <i class="fa-solid fa-file-lines" aria-hidden="true" />
        {{ t('books.sheetPreview') }}
      </span>
      <div class="zoom-controls">
        <button type="button" class="zoom-btn" :aria-label="t('books.zoomOut')" @click="zoomOut">
          <i class="fa-solid fa-minus" aria-hidden="true" />
        </button>
        <span class="zoom-value">{{ zoomScale }}%</span>
        <button type="button" class="zoom-btn" :aria-label="t('books.zoomIn')" @click="zoomIn">
          <i class="fa-solid fa-plus" aria-hidden="true" />
        </button>
      </div>
    </div>

    <div
      class="score-surface"
      :style="{
        '--preview-sheet-bg': sheetColors.backgroundColor,
        '--preview-sheet-ink': sheetColors.inkColor,
      }"
    >
      <div v-if="loading" class="score-state">
        <i class="fa-solid fa-spinner fa-spin" aria-hidden="true" />
        <span>{{ t('books.loadingScore') }}</span>
      </div>

      <div v-else-if="error" class="score-state score-error">
        <i class="fa-solid fa-triangle-exclamation" aria-hidden="true" />
        <span>{{ t('books.scoreError') }}</span>
        <BaseButton variant="secondary" @click="renderScore">
          {{ t('books.retry') }}
        </BaseButton>
      </div>

      <div v-else class="score-pages">
        <div
          v-for="(svg, idx) in pages"
          :key="idx"
          class="score-page"
          v-html="svg"
        />
      </div>
    </div>
  </div>
</template>

<style scoped>
.score-preview-shell {
  display: flex;
  flex-direction: column;
  border-radius: 14px;
  border: 1px solid var(--color-border-default);
  background: var(--color-bg-card);
  overflow: hidden;
  box-shadow: var(--shadow-sm);
}

.score-preview-toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 10px 14px;
  background: var(--color-bg-subtle);
  border-bottom: 1px solid var(--color-border-subtle);
}

.toolbar-label {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  font-size: 0.85rem;
  font-weight: 600;
  color: var(--color-text-secondary);
}

.zoom-controls {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}

.zoom-btn {
  width: 28px;
  height: 28px;
  border-radius: 6px;
  border: 1px solid var(--color-border-default);
  background: var(--color-bg-elevated);
  color: var(--color-text-primary);
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  justify-content: center;
}

.zoom-btn:hover {
  background: var(--color-row-hover);
}

.zoom-value {
  min-width: 38px;
  text-align: center;
  font-size: 0.8rem;
  color: var(--color-text-secondary);
  font-variant-numeric: tabular-nums;
}

.score-surface {
  padding: 16px;
  background: var(--preview-sheet-bg, #ffffff);
  color: var(--preview-sheet-ink, #111111);
  overflow-x: auto;
}

.score-state {
  min-height: 160px;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 10px;
  color: var(--color-text-secondary);
  font-size: 0.92rem;
}

.score-error {
  color: var(--color-error);
}

.score-pages {
  display: flex;
  flex-direction: column;
  gap: 14px;
}

.score-page :deep(svg) {
  display: block;
  width: 100%;
  height: auto;
  color: var(--preview-sheet-ink, #111111);
  fill: var(--preview-sheet-ink, #111111);
}

.score-page :deep(svg path),
.score-page :deep(svg line),
.score-page :deep(svg rect),
.score-page :deep(svg polyline),
.score-page :deep(svg polygon) {
  stroke: currentColor;
}

.score-page :deep(svg .notehead),
.score-page :deep(svg .clef),
.score-page :deep(svg .accid),
.score-page :deep(svg .flag),
.score-page :deep(svg .rest),
.score-page :deep(svg text),
.score-page :deep(svg .fingering) {
  fill: var(--preview-sheet-ink, #111111);
  stroke: none;
}

.score-page :deep(svg g.page-margin > path),
.score-page :deep(svg rect.page-bg) {
  fill: transparent;
  stroke: none;
}
</style>
