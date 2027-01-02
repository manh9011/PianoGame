<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import type { BookHandScores, BookLesson, BookStudyMode, EvaluatedBookLessonStatus } from '../../types/book'
import { allowedLessonHands } from '../../modules/books/bookProgress'
import type { HandSelection, PlayMode } from '../../modules/game/playSession'
import type { BookAttemptResult } from '../../stores/bookStore'
import BaseButton from '../ui/BaseButton.vue'
import BookTheoryRenderer from './BookTheoryRenderer.vue'
import BookScorePreview from './BookScorePreview.vue'

const props = defineProps<{
  bookId: string
  lesson: BookLesson
  chapterTitle: string
  studyMode: BookStudyMode
  lessonStatus: EvaluatedBookLessonStatus
  attemptResult: BookAttemptResult | null
  animatedScore?: {
    bestScore: number
    bestByHand: BookHandScores
    highlightedHands: HandSelection[]
  } | null
  prevLessonId: string | null
  nextLessonId: string | null
  nextLessonUnlocked: boolean
  launching: boolean
}>()

const emit = defineEmits<{
  startPractice: [payload: { handSelection: HandSelection; listenOnly: boolean; freePlayMode?: PlayMode }]
  completeTheory: []
  navigateLesson: [lessonId: string]
  dismissResult: []
}>()

const { t, n } = useI18n()

const selectedHand = ref<HandSelection>(props.lesson.defaultHand ?? 'right')
const freePlayMode = ref<PlayMode>('practice')

watch(
  () => [props.lesson.id, props.studyMode, props.attemptResult] as const,
  ([lessonId, mode, attempt], previous) => {
    if (attempt?.lessonId === lessonId && attempt.studyMode === mode && allowedLessonHands(props.lesson).includes(attempt.handSelection)) selectedHand.value = attempt.handSelection
    else if (previous?.[0] !== lessonId || !allowedLessonHands(props.lesson).includes(selectedHand.value)) selectedHand.value = props.lesson.defaultHand ?? allowedLessonHands(props.lesson)[0] ?? 'right'
  },
  { immediate: true },
)

function averageScore(value: number): string {
  return n(value, { minimumFractionDigits: 2, maximumFractionDigits: 2 })
}

const displayedBestScore = computed(() => props.animatedScore?.bestScore ?? props.lessonStatus.bestScore)

function displayedHandScore(hand: HandSelection): number {
  return props.animatedScore?.bestByHand[hand] ?? props.lessonStatus.bestByHand?.[hand] ?? 0
}

function isHandScoreAnimating(hand: HandSelection): boolean {
  return Boolean(props.animatedScore?.highlightedHands.includes(hand))
}

const allowedHands = computed<HandSelection[]>(() =>
  allowedLessonHands(props.lesson),
)
const scoreHands = computed(() => (['left', 'right', 'both'] as HandSelection[]).filter(hand => allowedHands.value.includes(hand)))

const isPlayable = computed(() => Boolean(props.lesson.musicXmlPath))
const isPureTheory = computed(() => props.lesson.type === 'theory' && !isPlayable.value)
const showResultForLesson = computed(
  () =>
    props.attemptResult &&
    props.attemptResult.bookId === props.bookId &&
    props.attemptResult.lessonId === props.lesson.id &&
    props.attemptResult.studyMode === props.studyMode &&
    props.studyMode !== 'free',
)

function lessonTypeLabel(type: BookLesson['type']): string {
  return t(`books.lessonTypes.${type}`)
}

function handLabel(hand: HandSelection): string {
  return t(`books.hands.${hand}`)
}

function playModeLabel(mode: PlayMode): string {
  return t(`books.playModes.${mode}`)
}

function startListen() {
  emit('startPractice', { handSelection: 'both', listenOnly: true })
}

function startPractice() {
  emit('startPractice', {
    handSelection: selectedHand.value,
    listenOnly: false,
    freePlayMode: props.studyMode === 'free' ? freePlayMode.value : undefined,
  })
}

function goNext() {
  if (props.nextLessonId && props.nextLessonUnlocked) {
    emit('navigateLesson', props.nextLessonId)
  }
}

function goPrev() {
  if (props.prevLessonId) {
    emit('navigateLesson', props.prevLessonId)
  }
}
</script>

<template>
  <article class="lesson-content">
    <!-- Attempt result banner after returning from PlayView -->
    <div
      v-if="showResultForLesson && attemptResult"
      class="result-banner"
      :class="attemptResult.passed ? 'result-pass' : 'result-retry'"
    >
      <div class="result-icon" aria-hidden="true">
        <i
          class="fa-solid"
          :class="attemptResult.passed ? 'fa-trophy' : 'fa-rotate-right'"
        />
      </div>
      <div class="result-body">
        <h3 class="result-title">
          <template v-if="attemptResult.newlyPassed">
            {{ t('books.resultNewlyPassed') }}
          </template>
          <template v-else-if="attemptResult.passed">
            {{ t('books.resultPassed') }}
          </template>
          <template v-else-if="attemptResult.handSelection !== 'both'">
            {{ t('books.passRequirement', { score: lessonStatus.passScore }) }}
          </template>
          <template v-else>
            {{ t('books.resultRetry') }}
          </template>
        </h3>
        <p class="result-detail">
          {{ t('books.resultSummary', {
            score: n(attemptResult.score10, { minimumFractionDigits: 1, maximumFractionDigits: 1 }),
            hand: handLabel(attemptResult.handSelection),
            average: averageScore(lessonStatus.bestScore),
            accuracy: Math.round(attemptResult.accuracy),
          }) }}
        </p>
      </div>
      <div class="result-actions">
        <BaseButton
          v-if="attemptResult.passed && attemptResult.unlockedNextLessonId"
          variant="primary"
          @click="emit('navigateLesson', attemptResult.unlockedNextLessonId)"
        >
          {{ t('books.nextLesson') }}
          <i class="fa-solid fa-arrow-right" aria-hidden="true" />
        </BaseButton>
        <button
          type="button"
          class="dismiss-btn"
          :aria-label="t('common.close')"
          @click="emit('dismissResult')"
        >
          <i class="fa-solid fa-xmark" aria-hidden="true" />
        </button>
      </div>
    </div>

    <!-- Header -->
    <header class="lesson-header">
      <div class="lesson-breadcrumb">
        <span>{{ chapterTitle }}</span>
        <span v-if="lesson.pageRef" class="page-chip">{{ lesson.pageRef }}</span>
      </div>
      <div class="lesson-title-row">
        <h1 class="lesson-title">{{ lesson.title }}</h1>
        <span class="type-badge" :class="`type-${lesson.type}`">
          {{ lessonTypeLabel(lesson.type) }}
        </span>
      </div>
      <p v-if="lesson.subtitle" class="lesson-subtitle">{{ lesson.subtitle }}</p>
      <p v-if="lesson.summary" class="lesson-summary">{{ lesson.summary }}</p>

      <div class="lesson-badges">
        <span v-if="lesson.targetTempoBpm" class="meta-pill">
          <i class="fa-solid fa-gauge-high" aria-hidden="true" />
          {{ lesson.targetTempoBpm }} BPM
        </span>
        <span v-if="studyMode !== 'free' && isPlayable" class="meta-pill">
          <i class="fa-solid fa-flag-checkered" aria-hidden="true" />
          {{ t('books.passRequirement', { score: lessonStatus.passScore }) }}
        </span>
        <span v-if="studyMode !== 'free' && isPlayable" class="meta-pill best-pill" :class="{ 'score-animating': Boolean(animatedScore) }">
          <i class="fa-solid fa-star" aria-hidden="true" />
          {{ t('books.bestScore', { score: averageScore(displayedBestScore) }) }}
        </span>
        <template v-if="studyMode !== 'free' && isPlayable">
          <span
            v-for="hand in scoreHands"
            :key="hand"
            class="meta-pill"
            :class="{ 'score-animating': isHandScoreAnimating(hand) }"
          >
            {{ handLabel(hand) }}: {{ n(displayedHandScore(hand), { minimumFractionDigits: 1, maximumFractionDigits: 1 }) }}
          </span>
        </template>
        <span v-if="studyMode === 'free'" class="meta-pill free-pill">
          <i class="fa-solid fa-infinity" aria-hidden="true" />
          {{ t('books.freeModeNote') }}
        </span>
      </div>
    </header>

    <!-- Theory blocks (HTML/SVG) -->
    <section v-if="lesson.theoryBlocks?.length" class="lesson-section">
      <BookTheoryRenderer :book-id="bookId" :blocks="lesson.theoryBlocks" />
    </section>

    <!-- Duet info note -->
    <div v-if="lesson.type === 'duet'" class="duet-note">
      <i class="fa-solid fa-people-group" aria-hidden="true" />
      <span>{{ t('books.duetAutoAccompaniment') }}</span>
    </div>

    <!-- Practice tips -->
    <section v-if="lesson.practiceTips?.length" class="tips-box">
      <h3 class="tips-title">
        <i class="fa-solid fa-lightbulb" aria-hidden="true" />
        {{ t('books.practiceTips') }}
      </h3>
      <ul class="tips-list">
        <li v-for="(tip, idx) in lesson.practiceTips" :key="idx">{{ tip }}</li>
      </ul>
    </section>

    <!-- Verovio Sheet Music Preview -->
    <section v-if="lesson.musicXmlPath" class="lesson-section">
      <BookScorePreview
        :book-id="bookId"
        :music-xml-path="lesson.musicXmlPath"
        :lesson="lesson"
      />
    </section>

    <!-- Practice Launcher Bar -->
    <section v-if="isPlayable" class="practice-bar">
      <div class="practice-options">
        <div v-if="allowedHands.length > 1" class="option-group">
          <span class="option-label">{{ t('books.handLabel') }}</span>
          <div class="pill-group">
            <button
              v-for="hand in allowedHands"
              :key="hand"
              type="button"
              class="pill-btn"
              :class="{ active: selectedHand === hand }"
              @click="selectedHand = hand"
            >
              {{ handLabel(hand) }}
            </button>
          </div>
        </div>

        <div v-if="studyMode === 'free'" class="option-group">
          <span class="option-label">{{ t('books.modeLabel') }}</span>
          <div class="pill-group">
            <button
              v-for="pm in (['noteMemory', 'practice', 'performance'] as PlayMode[])"
              :key="pm"
              type="button"
              class="pill-btn"
              :class="{ active: freePlayMode === pm }"
              @click="freePlayMode = pm"
            >
              {{ playModeLabel(pm) }}
            </button>
          </div>
        </div>
      </div>

      <div class="practice-buttons">
        <BaseButton variant="secondary" :disabled="launching" @click="startListen">
          <i class="fa-solid fa-headphones" aria-hidden="true" />
          <span>{{ t('books.listenSample') }}</span>
        </BaseButton>
        <BaseButton variant="primary" :disabled="launching" @click="startPractice">
          <i class="fa-solid fa-play" aria-hidden="true" />
          <span>{{ studyMode === 'free' ? t('books.playFree') : t('books.startPractice') }}</span>
        </BaseButton>
      </div>
    </section>

    <!-- Theory completion button -->
    <section v-if="isPureTheory && studyMode !== 'free'" class="theory-action-bar">
      <div v-if="lessonStatus.status === 'passed'" class="theory-done-badge">
        <i class="fa-solid fa-circle-check" aria-hidden="true" />
        <span>{{ t('books.theoryCompleted') }}</span>
      </div>
      <BaseButton
        v-else
        variant="primary"
        @click="emit('completeTheory')"
      >
        <i class="fa-solid fa-check" aria-hidden="true" />
        <span>{{ t('books.markTheoryComplete') }}</span>
      </BaseButton>
    </section>

    <!-- Prev / Next footer -->
    <footer class="lesson-nav-footer">
      <BaseButton
        variant="secondary"
        :disabled="!prevLessonId"
        @click="goPrev"
      >
        <i class="fa-solid fa-arrow-left" aria-hidden="true" />
        <span>{{ t('books.prevLesson') }}</span>
      </BaseButton>
      <BaseButton
        variant="secondary"
        :disabled="!nextLessonId || !nextLessonUnlocked"
        @click="goNext"
      >
        <span>{{ t('books.nextLesson') }}</span>
        <i class="fa-solid fa-arrow-right" aria-hidden="true" />
      </BaseButton>
    </footer>
  </article>
</template>

<style scoped>
.lesson-content {
  max-width: 960px;
  width: 100%;
  margin: 0 auto;
  display: flex;
  flex-direction: column;
  gap: 20px;
  padding-bottom: 36px;
}

.result-banner {
  display: flex;
  align-items: center;
  gap: 14px;
  padding: 14px 16px;
  border-radius: 14px;
  border: 1px solid var(--color-border-default);
  background: var(--color-bg-card);
  box-shadow: var(--shadow-sm);
}

.result-pass {
  border-color: var(--color-accent-green);
  background: color-mix(in srgb, var(--color-accent-green) 14%, var(--color-bg-card));
}

.result-retry {
  border-color: var(--color-accent-amber);
  background: color-mix(in srgb, var(--color-accent-amber) 14%, var(--color-bg-card));
}

.result-icon {
  font-size: 1.5rem;
  flex-shrink: 0;
}

.result-pass .result-icon {
  color: var(--color-accent-green);
}

.result-retry .result-icon {
  color: var(--color-accent-amber);
}

.result-body {
  flex: 1;
  min-width: 0;
}

.result-title {
  margin: 0;
  font-size: 1rem;
  font-weight: 700;
  color: var(--color-text-primary);
}

.result-detail {
  margin: 2px 0 0;
  font-size: 0.88rem;
  color: var(--color-text-secondary);
}

.result-actions {
  display: flex;
  align-items: center;
  gap: 8px;
}

.dismiss-btn {
  width: 30px;
  height: 30px;
  border-radius: 8px;
  border: 1px solid var(--color-border-subtle);
  background: transparent;
  color: var(--color-text-secondary);
  cursor: pointer;
}

.dismiss-btn:hover {
  background: var(--color-row-hover);
  color: var(--color-text-primary);
}

.lesson-header {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding-bottom: 14px;
  border-bottom: 1px solid var(--color-border-subtle);
}

.lesson-breadcrumb {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 0.84rem;
  color: var(--color-text-secondary);
  font-weight: 600;
}

.page-chip {
  padding: 2px 8px;
  border-radius: 999px;
  background: var(--color-bg-subtle);
  border: 1px solid var(--color-border-subtle);
  font-size: 0.75rem;
}

.lesson-title-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px;
}

.lesson-title {
  margin: 0;
  font-size: 1.65rem;
  font-weight: 700;
  color: var(--color-text-primary);
}

.type-badge {
  padding: 3px 10px;
  border-radius: 999px;
  font-size: 0.76rem;
  font-weight: 700;
  background: var(--color-bg-subtle);
  border: 1px solid var(--color-border-default);
  color: var(--color-text-primary);
}

.lesson-subtitle {
  margin: 0;
  font-size: 1rem;
  color: var(--color-text-secondary);
}

.lesson-summary {
  margin: 0;
  font-size: 0.95rem;
  line-height: 1.55;
  color: var(--color-text-primary);
}

.lesson-badges {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  margin-top: 4px;
}

.meta-pill {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 4px 10px;
  border-radius: 999px;
  font-size: 0.8rem;
  font-weight: 600;
  background: var(--color-bg-card);
  border: 1px solid var(--color-border-default);
  color: var(--color-text-primary);
}

.best-pill {
  border-color: var(--color-accent-green);
  color: var(--color-accent-green);
}

.meta-pill.score-animating {
  font-variant-numeric: tabular-nums;
  border-color: #eab308;
  color: var(--color-text-primary);
  background: color-mix(in srgb, #facc15 22%, var(--color-bg-card));
  box-shadow: 0 0 14px rgba(250, 204, 21, 0.45);
  transition: border-color 0.2s ease, box-shadow 0.2s ease, background 0.2s ease;
}

.free-pill {
  border-color: var(--color-info);
  color: var(--color-text-primary);
}

.lesson-section {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.duet-note {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 12px 14px;
  border-radius: 12px;
  background: color-mix(in srgb, var(--color-info) 12%, var(--color-bg-card));
  border: 1px solid color-mix(in srgb, var(--color-info) 35%, var(--color-border-default));
  font-size: 0.9rem;
  color: var(--color-text-primary);
}

.tips-box {
  padding: 14px 16px;
  border-radius: 12px;
  background: var(--color-bg-subtle);
  border: 1px solid var(--color-border-subtle);
}

.tips-title {
  margin: 0 0 8px;
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 0.92rem;
  font-weight: 700;
  color: var(--color-text-primary);
}

.tips-title i {
  color: var(--color-accent-amber);
}

.tips-list {
  margin: 0;
  padding-left: 20px;
  display: flex;
  flex-direction: column;
  gap: 4px;
  font-size: 0.9rem;
  color: var(--color-text-primary);
  line-height: 1.45;
}

.practice-bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  padding: 16px 18px;
  border-radius: 14px;
  background: var(--color-bg-card);
  border: 1px solid var(--color-border-default);
  box-shadow: var(--shadow-sm);
}

.practice-options {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 16px;
}

.option-group {
  display: flex;
  align-items: center;
  gap: 8px;
}

.option-label {
  font-size: 0.82rem;
  font-weight: 600;
  color: var(--color-text-secondary);
}

.pill-group {
  display: inline-flex;
  padding: 3px;
  border-radius: 10px;
  background: var(--color-bg-subtle);
  border: 1px solid var(--color-border-subtle);
  gap: 2px;
}

.pill-btn {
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

.pill-btn:hover {
  color: var(--color-text-primary);
}

.pill-btn.active {
  background: var(--color-row-selected);
  color: var(--color-row-selected-text);
}

.practice-buttons {
  display: flex;
  flex-wrap: wrap;
  gap: 10px;
}

.practice-buttons :deep(button) {
  display: inline-flex;
  align-items: center;
  gap: 8px;
}

.theory-action-bar {
  display: flex;
  align-items: center;
  padding: 14px 16px;
  border-radius: 12px;
  background: var(--color-bg-card);
  border: 1px solid var(--color-border-default);
}

.theory-done-badge {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  font-weight: 700;
  font-size: 0.92rem;
  color: var(--color-accent-green);
}

.lesson-nav-footer {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding-top: 14px;
  border-top: 1px solid var(--color-border-subtle);
}

.lesson-nav-footer :deep(button) {
  display: inline-flex;
  align-items: center;
  gap: 8px;
}
</style>
