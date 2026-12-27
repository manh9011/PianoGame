<script setup lang="ts">
import { ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { DEFAULT_BOOK_PASS_SCORE } from '../../modules/books/bookProgress'
import type { BookChapter, BookLesson, BookStudyMode, EvaluatedBookLessonStatus } from '../../types/book'

const props = defineProps<{
  chapters: BookChapter[]
  lessonsById: Record<string, BookLesson>
  statuses: Record<string, EvaluatedBookLessonStatus>
  activeLessonId: string | null
  studyMode: BookStudyMode
}>()

const emit = defineEmits<{
  selectLesson: [lessonId: string]
}>()

const { t, n } = useI18n()
const collapsedChapters = ref<Record<string, boolean>>({})

function toggleChapter(chapterId: string) {
  collapsedChapters.value[chapterId] = !collapsedChapters.value[chapterId]
}

function lessonTypeIcon(type: BookLesson['type']): string {
  switch (type) {
    case 'theory': return 'fa-book-open'
    case 'exercise': return 'fa-dumbbell'
    case 'duet': return 'fa-people-group'
    case 'scale': return 'fa-stairs'
    default: return 'fa-music'
  }
}

function chapterProgress(chapter: BookChapter) {
  let passed = 0
  for (const id of chapter.lessonIds) {
    if (props.statuses[id]?.status === 'passed') passed += 1
  }
  return { passed, total: chapter.lessonIds.length }
}

function isLocked(lessonId: string): boolean {
  return props.studyMode !== 'free' && props.statuses[lessonId]?.status === 'locked'
}

function onSelect(lessonId: string) {
  if (isLocked(lessonId)) return
  emit('selectLesson', lessonId)
}
</script>

<template>
  <nav class="toc-sidebar" :aria-label="t('books.tocTitle')">
    <div class="toc-header">
      <i class="fa-solid fa-list-ul" aria-hidden="true" />
      <span>{{ t('books.tocTitle') }}</span>
    </div>

    <div class="toc-chapters">
      <section v-for="chapter in chapters" :key="chapter.id" class="toc-chapter">
        <button
          type="button"
          class="chapter-toggle"
          @click="toggleChapter(chapter.id)"
        >
          <i
            class="fa-solid chapter-chevron"
            :class="collapsedChapters[chapter.id] ? 'fa-chevron-right' : 'fa-chevron-down'"
            aria-hidden="true"
          />
          <span class="chapter-title">{{ chapter.title }}</span>
          <span v-if="studyMode !== 'free'" class="chapter-count">
            {{ chapterProgress(chapter).passed }}/{{ chapterProgress(chapter).total }}
          </span>
        </button>

        <ul v-show="!collapsedChapters[chapter.id]" class="lesson-list">
          <li v-for="lessonId in chapter.lessonIds" :key="lessonId">
            <button
              v-if="lessonsById[lessonId]"
              type="button"
              class="lesson-item"
              :class="{
                active: activeLessonId === lessonId,
                locked: isLocked(lessonId),
                passed: studyMode !== 'free' && statuses[lessonId]?.status === 'passed',
              }"
              :disabled="isLocked(lessonId)"
              :title="isLocked(lessonId) ? t('books.lockedTooltip', { score: statuses[lessonId]?.passScore ?? DEFAULT_BOOK_PASS_SCORE }) : lessonsById[lessonId].title"
              @click="onSelect(lessonId)"
            >
              <span class="lesson-type-icon" aria-hidden="true">
                <i class="fa-solid" :class="lessonTypeIcon(lessonsById[lessonId].type)" />
              </span>
              <span class="lesson-meta">
                <span class="lesson-title">{{ lessonsById[lessonId].title }}</span>
                <span v-if="lessonsById[lessonId].pageRef" class="lesson-page">{{ lessonsById[lessonId].pageRef }}</span>
              </span>
              <span v-if="studyMode !== 'free'" class="lesson-status">
                <span v-if="statuses[lessonId]?.status === 'passed'" class="score-pill passed-pill">
                  <i class="fa-solid fa-circle-check" aria-hidden="true" />
                  <template v-if="lessonsById[lessonId].type !== 'theory'">
                    {{ n(statuses[lessonId].bestScore, { minimumFractionDigits: 2, maximumFractionDigits: 2 }) }}
                  </template>
                </span>
                <i
                  v-else-if="statuses[lessonId]?.status === 'locked'"
                  class="fa-solid fa-lock lock-icon"
                  aria-hidden="true"
                />
                <span
                  v-else-if="statuses[lessonId]?.attempts > 0"
                  class="score-pill retry-pill"
                >
                  {{ n(statuses[lessonId].bestScore, { minimumFractionDigits: 2, maximumFractionDigits: 2 }) }}
                </span>
                <i
                  v-else
                  class="fa-regular fa-circle open-icon"
                  aria-hidden="true"
                />
              </span>
            </button>
          </li>
        </ul>
      </section>
    </div>
  </nav>
</template>

<style scoped>
.toc-sidebar {
  display: flex;
  flex-direction: column;
  height: 100%;
  background: var(--color-bg-secondary);
  border-right: 1px solid var(--color-border-subtle);
  overflow: hidden;
}

.toc-header {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 14px 16px;
  font-size: 0.9rem;
  font-weight: 700;
  color: var(--color-text-primary);
  border-bottom: 1px solid var(--color-border-subtle);
}

.toc-chapters {
  flex: 1;
  overflow-y: auto;
  padding: 8px;
}

.toc-chapter + .toc-chapter {
  margin-top: 8px;
}

.chapter-toggle {
  width: 100%;
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 9px 10px;
  background: var(--color-bg-subtle);
  border: 1px solid var(--color-border-subtle);
  border-radius: 10px;
  color: var(--color-text-primary);
  font-size: 0.85rem;
  font-weight: 700;
  cursor: pointer;
  text-align: left;
  transition: background 0.15s ease;
}

.chapter-toggle:hover {
  background: var(--color-row-hover);
}

.chapter-chevron {
  font-size: 0.72rem;
  color: var(--color-text-secondary);
  width: 12px;
  flex-shrink: 0;
}

.chapter-title {
  flex: 1;
  min-width: 0;
  line-height: 1.3;
}

.chapter-count {
  font-size: 0.75rem;
  color: var(--color-text-secondary);
  font-variant-numeric: tabular-nums;
  flex-shrink: 0;
}

.lesson-list {
  list-style: none;
  margin: 4px 0 0;
  padding: 0 0 0 6px;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.lesson-item {
  width: 100%;
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 9px 10px;
  border: 1px solid transparent;
  border-radius: 8px;
  background: transparent;
  color: var(--color-text-primary);
  text-align: left;
  cursor: pointer;
  transition: background 0.14s ease, border-color 0.14s ease, opacity 0.14s ease;
}

.lesson-item:hover:not(:disabled) {
  background: var(--color-row-hover);
}

.lesson-item.active {
  background: var(--color-row-selected);
  color: var(--color-row-selected-text);
  border-color: var(--color-border-strong);
}

.lesson-item.active .lesson-page,
.lesson-item.active .lesson-type-icon {
  color: var(--color-row-selected-text);
  opacity: 0.9;
}

.lesson-item.locked {
  opacity: 0.48;
  cursor: not-allowed;
}

.lesson-type-icon {
  width: 18px;
  text-align: center;
  font-size: 0.85rem;
  color: var(--color-text-secondary);
  flex-shrink: 0;
}

.lesson-meta {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 1px;
}

.lesson-title {
  font-size: 0.85rem;
  font-weight: 500;
  line-height: 1.3;
  overflow: hidden;
  text-overflow: ellipsis;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
}

.lesson-page {
  font-size: 0.72rem;
  color: var(--color-text-secondary);
}

.lesson-status {
  flex-shrink: 0;
  display: flex;
  align-items: center;
}

.score-pill {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 2px 7px;
  border-radius: 999px;
  font-size: 0.72rem;
  font-weight: 700;
  font-variant-numeric: tabular-nums;
}

.passed-pill {
  background: color-mix(in srgb, var(--color-accent-green) 22%, transparent);
  color: var(--color-accent-green);
}

.retry-pill {
  background: color-mix(in srgb, var(--color-accent-amber) 22%, transparent);
  color: var(--color-accent-amber);
}

.lock-icon {
  font-size: 0.78rem;
  color: var(--color-text-muted);
}

.open-icon {
  font-size: 0.78rem;
  color: var(--color-text-secondary);
}
</style>
