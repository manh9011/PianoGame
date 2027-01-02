<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useI18n } from 'vue-i18n'
import { useBookStore, type BookScoreCelebration } from '../stores/bookStore'
import { useProfileStore } from '../stores/profileStore'
import { useToastStore } from '../stores/toastStore'
import {
  computeDifficultySummary,
  evaluateLessonStatuses,
  findAdjacentLessonIds,
  getOrderedLessons,
} from '../modules/books/bookProgress'
import type { BookHandScores, BookLesson, BookStudyMode } from '../types/book'
import type { HandSelection, PlayMode } from '../modules/game/playSession'
import BaseButton from '../components/ui/BaseButton.vue'
import BookTocSidebar from '../components/books/BookTocSidebar.vue'
import BookLessonContent from '../components/books/BookLessonContent.vue'
import AchievementCelebration from '../components/player/AchievementCelebration.vue'

const route = useRoute()
const router = useRouter()
const { t, locale } = useI18n()
const bookStore = useBookStore()
const profiles = useProfileStore()
const toast = useToastStore()

const loading = ref(false)
const loadError = ref<string | null>(null)
const launching = ref(false)
const mobileTocOpen = ref(false)
const scoreCelebration = ref<BookScoreCelebration | null>(null)
const animatedScore = ref<{ bestScore: number; bestByHand: BookHandScores; highlightedHands: HandSelection[] } | null>(null)
let scoreFrameId: number | null = null

const bookId = computed(() => String(route.params.bookId || 'methode-rose'))
const routeLessonId = computed(() => (route.params.lessonId ? String(route.params.lessonId) : null))
const manifest = computed(() => bookStore.localizedManifestFor(bookId.value, locale.value))
const progress = computed(() => profiles.bookProgressFor(bookId.value))
const studyMode = computed<BookStudyMode>(() => progress.value.activeMode)

const studyModes: BookStudyMode[] = ['easy', 'medium', 'hard', 'free']

const sortedChapters = computed(() =>
  manifest.value ? [...manifest.value.chapters].sort((a, b) => a.order - b.order) : [],
)

const lessonsById = computed<Record<string, BookLesson>>(() => {
  const map: Record<string, BookLesson> = {}
  for (const lesson of manifest.value?.lessons ?? []) map[lesson.id] = lesson
  return map
})

const orderedLessons = computed(() => (manifest.value ? getOrderedLessons(manifest.value) : []))

const statuses = computed(() =>
  manifest.value ? evaluateLessonStatuses(manifest.value, progress.value, studyMode.value) : {},
)

const currentDifficultySummary = computed(() => {
  if (!manifest.value || studyMode.value === 'free') return null
  return computeDifficultySummary(manifest.value, progress.value, studyMode.value)
})

const activeLessonId = computed<string | null>(() => {
  if (!manifest.value || !orderedLessons.value.length) return null
  const requested = routeLessonId.value
  if (requested && lessonsById.value[requested]) {
    if (studyMode.value === 'free' || statuses.value[requested]?.status !== 'locked') {
      return requested
    }
  }
  if (studyMode.value !== 'free' && currentDifficultySummary.value?.nextLessonId) {
    return currentDifficultySummary.value.nextLessonId
  }
  return orderedLessons.value[0].id
})

const activeLesson = computed(() => (activeLessonId.value ? lessonsById.value[activeLessonId.value] ?? null : null))

const activeChapterTitle = computed(() => {
  if (!activeLesson.value || !manifest.value) return ''
  return manifest.value.chapters.find(ch => ch.id === activeLesson.value!.chapterId)?.title ?? ''
})

const adjacent = computed(() =>
  manifest.value && activeLessonId.value
    ? findAdjacentLessonIds(manifest.value, activeLessonId.value)
    : { prevLessonId: null, nextLessonId: null },
)

const nextLessonUnlocked = computed(() => {
  if (!adjacent.value.nextLessonId) return false
  if (studyMode.value === 'free') return true
  return statuses.value[adjacent.value.nextLessonId]?.status !== 'locked'
})

function stopScoreCelebration() {
  if (scoreFrameId !== null) {
    cancelAnimationFrame(scoreFrameId)
    scoreFrameId = null
  }
  scoreCelebration.value = null
  animatedScore.value = null
}

function animateBookScore(celebration: BookScoreCelebration) {
  if (scoreFrameId !== null) cancelAnimationFrame(scoreFrameId)
  const highlightedHands = (['left', 'right', 'both'] as HandSelection[])
    .filter(hand => celebration.nextByHand[hand] > celebration.previousByHand[hand])
  const startedAt = performance.now()
  const durationMs = 1400
  const round1 = (value: number) => Math.round(value * 10) / 10
  const step = (now: number) => {
    const progress = Math.min(1, (now - startedAt) / durationMs)
    const eased = 1 - Math.pow(1 - progress, 3)
    if (progress >= 1) {
      animatedScore.value = null
      scoreFrameId = null
      return
    }
    animatedScore.value = {
      bestScore: celebration.previousBestScore + (celebration.nextBestScore - celebration.previousBestScore) * eased,
      bestByHand: {
        left: round1(celebration.previousByHand.left + (celebration.nextByHand.left - celebration.previousByHand.left) * eased),
        right: round1(celebration.previousByHand.right + (celebration.nextByHand.right - celebration.previousByHand.right) * eased),
        both: round1(celebration.previousByHand.both + (celebration.nextByHand.both - celebration.previousByHand.both) * eased),
      },
      highlightedHands,
    }
    scoreFrameId = requestAnimationFrame(step)
  }
  scoreFrameId = requestAnimationFrame(step)
}

function tryConsumeCelebration() {
  if (!activeLessonId.value) return
  const celebration = bookStore.consumeScoreCelebration(bookId.value, studyMode.value, activeLessonId.value)
  if (!celebration) return
  scoreCelebration.value = celebration
  animateBookScore(celebration)
}

async function loadBook() {
  loading.value = true
  loadError.value = null
  try {
    await Promise.all([
      bookStore.ensureManifest(bookId.value),
      bookStore.ensureBookLocale(bookId.value, locale.value),
    ])
    ensureValidRouteLesson()
  } catch (error) {
    loadError.value = error instanceof Error ? error.message : String(error)
  } finally {
    loading.value = false
  }
  if (!loadError.value) {
    tryConsumeCelebration()
  }
}

function ensureValidRouteLesson() {
  if (!activeLessonId.value) return
  if (routeLessonId.value !== activeLessonId.value) {
    router.replace(`/books/${bookId.value}/${activeLessonId.value}`)
  }
}

function selectStudyMode(mode: BookStudyMode) {
  stopScoreCelebration()
  profiles.setBookActiveMode(bookId.value, mode)
  bookStore.clearLastAttemptResult()
  if (manifest.value) {
    const nextStatuses = evaluateLessonStatuses(manifest.value, profiles.bookProgressFor(bookId.value), mode)
    if (activeLessonId.value && mode !== 'free' && nextStatuses[activeLessonId.value]?.status === 'locked') {
      const summary = computeDifficultySummary(manifest.value, profiles.bookProgressFor(bookId.value), mode)
      if (summary.nextLessonId) {
        router.replace(`/books/${bookId.value}/${summary.nextLessonId}`)
      }
    }
  }
}

function selectLesson(lessonId: string) {
  mobileTocOpen.value = false
  stopScoreCelebration()
  bookStore.clearLastAttemptResult()
  if (studyMode.value !== 'free') {
    profiles.setBookLastLesson(bookId.value, studyMode.value, lessonId)
  }
  router.push(`/books/${bookId.value}/${lessonId}`)
}

function handleCompleteTheory() {
  if (!activeLesson.value || studyMode.value === 'free') return
  const res = profiles.markBookTheoryCompleted(bookId.value, studyMode.value, activeLesson.value.id)
  if (res.newlyPassed) {
    toast.showSuccess(t('books.theoryUnlockedNext'))
  }
}

async function handleStartPractice(payload: {
  handSelection: HandSelection
  listenOnly: boolean
  freePlayMode?: PlayMode
}) {
  if (!activeLesson.value || launching.value) return
  launching.value = true
  try {
    const { hash, modeId } = await bookStore.prepareLessonPlayback({
      bookId: bookId.value,
      lesson: activeLesson.value,
      studyMode: studyMode.value,
      handSelection: payload.handSelection,
      listenOnly: payload.listenOnly,
      freePlayMode: payload.freePlayMode,
    })
    router.push({ path: `/play/${hash}/${modeId}`, query: { from: 'book' } })
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    toast.showError(t('books.launchFailed', { message }))
  } finally {
    launching.value = false
  }
}

watch(bookId, () => {
  stopScoreCelebration()
  void loadBook()
})

watch(locale, nextLocale => {
  void bookStore.ensureBookLocale(bookId.value, nextLocale)
})

onMounted(() => {
  void loadBook()
})

onBeforeUnmount(() => {
  stopScoreCelebration()
})
</script>

<template>
  <div class="reader-page">
    <AchievementCelebration
      v-if="scoreCelebration"
      :celebration="scoreCelebration"
      @done="scoreCelebration = null"
    />
    <header class="reader-header">
      <div class="header-left">
        <BaseButton variant="secondary" class="header-back-btn" @click="router.push('/books')">
          <i class="fa-solid fa-arrow-left" aria-hidden="true" />
          <span class="back-text">{{ t('books.allBooks') }}</span>
        </BaseButton>
        <button
          type="button"
          class="toc-mobile-btn"
          :aria-label="t('books.tocTitle')"
          @click="mobileTocOpen = !mobileTocOpen"
        >
          <i class="fa-solid fa-bars" aria-hidden="true" />
        </button>
        <div class="book-heading">
          <h1 class="book-title">{{ manifest?.title ?? bookId }}</h1>
          <span v-if="manifest?.author" class="book-author">{{ manifest.author }}</span>
        </div>
      </div>

      <div class="header-right">
        <div class="mode-switcher" role="tablist" :aria-label="t('books.studyModeLabel')">
          <button
            v-for="mode in studyModes"
            :key="mode"
            type="button"
            role="tab"
            :aria-selected="studyMode === mode"
            class="mode-tab"
            :class="[`mode-${mode}`, { active: studyMode === mode }]"
            @click="selectStudyMode(mode)"
          >
            {{ t(`books.modes.${mode}`) }}
          </button>
        </div>

        <div v-if="currentDifficultySummary" class="progress-chip">
          <div class="progress-track">
            <div
              class="progress-fill"
              :class="`fill-${studyMode}`"
              :style="{ width: `${currentDifficultySummary.percent}%` }"
            />
          </div>
          <span class="progress-label">
            {{ currentDifficultySummary.passedCount }}/{{ currentDifficultySummary.totalCount }}
          </span>
        </div>
        <div v-else class="free-chip">
          <i class="fa-solid fa-book-open-reader" aria-hidden="true" />
          <span>{{ t('books.freeBadge') }}</span>
        </div>
      </div>
    </header>

    <div v-if="loading" class="reader-state">
      <i class="fa-solid fa-spinner fa-spin" aria-hidden="true" />
      <span>{{ t('common.loadingData') }}</span>
    </div>

    <div v-else-if="loadError" class="reader-state reader-error">
      <i class="fa-solid fa-triangle-exclamation" aria-hidden="true" />
      <span>{{ loadError }}</span>
      <BaseButton variant="secondary" @click="loadBook">{{ t('books.retry') }}</BaseButton>
    </div>

    <div v-else-if="manifest" class="reader-body">
      <div
        v-if="mobileTocOpen"
        class="toc-backdrop"
        @click="mobileTocOpen = false"
      />
      <aside class="reader-sidebar" :class="{ open: mobileTocOpen }">
        <BookTocSidebar
          :chapters="sortedChapters"
          :lessons-by-id="lessonsById"
          :statuses="statuses"
          :active-lesson-id="activeLessonId"
          :study-mode="studyMode"
          @select-lesson="selectLesson"
        />
      </aside>

      <main class="reader-main">
        <BookLessonContent
          v-if="activeLesson && statuses[activeLesson.id]"
          :book-id="bookId"
          :lesson="activeLesson"
          :chapter-title="activeChapterTitle"
          :study-mode="studyMode"
          :lesson-status="statuses[activeLesson.id]"
          :attempt-result="bookStore.lastAttemptResult"
          :animated-score="animatedScore"
          :prev-lesson-id="adjacent.prevLessonId"
          :next-lesson-id="adjacent.nextLessonId"
          :next-lesson-unlocked="nextLessonUnlocked"
          :launching="launching"
          @start-practice="handleStartPractice"
          @complete-theory="handleCompleteTheory"
          @navigate-lesson="selectLesson"
          @dismiss-result="bookStore.clearLastAttemptResult()"
        />
      </main>
    </div>
  </div>
</template>

<style scoped>
.reader-page {
  height: var(--app-viewport-height, 100dvh);
  display: flex;
  flex-direction: column;
  background: var(--color-bg-page);
  color: var(--color-text-primary);
  overflow: hidden;
}

.reader-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  padding: 10px 18px;
  background: var(--color-bg-header);
  border-bottom: 1px solid var(--color-border-subtle);
  box-shadow: var(--shadow-sm);
  flex-shrink: 0;
  flex-wrap: wrap;
}

.header-left,
.header-right {
  display: flex;
  align-items: center;
  gap: 12px;
}

.header-back-btn {
  display: inline-flex;
  align-items: center;
  gap: 8px;
}

.toc-mobile-btn {
  display: none;
  width: 36px;
  height: 36px;
  border-radius: 8px;
  border: 1px solid var(--color-border-default);
  background: var(--color-bg-elevated);
  color: var(--color-text-primary);
  cursor: pointer;
}

.book-heading {
  display: flex;
  flex-direction: column;
  line-height: 1.2;
}

.book-title {
  margin: 0;
  font-size: 1.1rem;
  font-weight: 700;
  color: var(--color-text-primary);
}

.book-author {
  font-size: 0.78rem;
  color: var(--color-text-secondary);
}

.mode-switcher {
  display: inline-flex;
  padding: 3px;
  border-radius: 10px;
  background: var(--color-bg-subtle);
  border: 1px solid var(--color-border-default);
  gap: 2px;
}

.mode-tab {
  padding: 6px 12px;
  border-radius: 7px;
  border: none;
  background: transparent;
  color: var(--color-text-secondary);
  font-size: 0.82rem;
  font-weight: 600;
  cursor: pointer;
  transition: background 0.14s ease, color 0.14s ease;
}

.mode-tab:hover {
  color: var(--color-text-primary);
}

.mode-tab.active {
  background: var(--color-row-selected);
  color: var(--color-row-selected-text);
}

.progress-chip {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  padding: 6px 10px;
  border-radius: 999px;
  background: var(--color-bg-subtle);
  border: 1px solid var(--color-border-subtle);
}

.progress-track {
  width: 72px;
  height: 7px;
  border-radius: 999px;
  background: var(--color-bg-tertiary);
  overflow: hidden;
}

.progress-fill {
  height: 100%;
  border-radius: 999px;
  transition: width 0.25s ease;
}

.fill-easy {
  background: var(--color-accent-green);
}

.fill-medium {
  background: var(--color-accent-amber);
}

.fill-hard {
  background: var(--color-accent-red);
}

.progress-label {
  font-size: 0.78rem;
  font-weight: 700;
  color: var(--color-text-primary);
  font-variant-numeric: tabular-nums;
}

.free-chip {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 6px 12px;
  border-radius: 999px;
  background: color-mix(in srgb, var(--color-info) 16%, transparent);
  border: 1px solid color-mix(in srgb, var(--color-info) 40%, transparent);
  font-size: 0.78rem;
  font-weight: 600;
  color: var(--color-text-primary);
}

.reader-state {
  flex: 1;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 12px;
  color: var(--color-text-secondary);
}

.reader-error {
  color: var(--color-error);
}

.reader-body {
  flex: 1;
  display: grid;
  grid-template-columns: 300px 1fr;
  min-height: 0;
  position: relative;
}

.reader-sidebar {
  min-height: 0;
  overflow: hidden;
}

.reader-main {
  min-height: 0;
  overflow-y: auto;
  padding: 24px 28px;
}

.toc-backdrop {
  display: none;
}

@media (max-width: 900px) {
  .toc-mobile-btn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
  }

  .back-text {
    display: none;
  }

  .reader-body {
    grid-template-columns: 1fr;
  }

  .reader-sidebar {
    position: absolute;
    inset: 0 auto 0 0;
    width: min(300px, 85vw);
    z-index: 40;
    transform: translateX(-100%);
    transition: transform 0.2s ease;
    box-shadow: var(--shadow-xl);
  }

  .reader-sidebar.open {
    transform: translateX(0);
  }

  .toc-backdrop {
    display: block;
    position: absolute;
    inset: 0;
    background: var(--color-bg-overlay);
    z-index: 30;
  }

  .reader-main {
    padding: 18px 16px;
  }
}
</style>
