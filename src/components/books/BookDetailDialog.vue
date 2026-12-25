<script setup lang="ts">
import { computed } from 'vue'
import { resolveBookAssetUrl } from '../../modules/books/bookLoader'
import { useI18n } from 'vue-i18n'
import BaseDialog from '../ui/BaseDialog.vue'
import BaseButton from '../ui/BaseButton.vue'
import { BOOK_DIFFICULTIES, computeDifficultySummary } from '../../modules/books/bookProgress'
import type { BookCatalogEntry, BookManifest, BookProgressState } from '../../types/book'

const props = defineProps<{
  show: boolean
  book: BookCatalogEntry | null
  manifest: BookManifest | null
  progress: BookProgressState | null
  hasProgress: boolean
}>()

const emit = defineEmits<{
  close: []
  openBook: [book: BookCatalogEntry]
  openFree: [book: BookCatalogEntry]
}>()

const { t } = useI18n()

const summaries = computed(() => {
  const { manifest, progress } = props
  if (!manifest || !progress) return []
  return BOOK_DIFFICULTIES.map(diff => ({ diff, ...computeDifficultySummary(manifest, progress, diff) }))
})
</script>

<template>
  <BaseDialog
    :show="show"
    :title="book?.title ?? ''"
    width="820px"
    @close="emit('close')"
  >
    <div v-if="book" class="bd-body">
      <div class="bd-left">
        <img
          :src="resolveBookAssetUrl(book.id, book.coverPath)"
          :alt="book.title"
          class="bd-cover"
        />
      </div>

      <div class="bd-right">
        <p v-if="book.subtitle" class="bd-subtitle">{{ book.subtitle }}</p>
        <p class="bd-desc">{{ book.description }}</p>

        <div class="bd-meta">
          <div class="bd-meta-row">
            <span class="bd-meta-label">{{ t('books.metaAuthor') }}</span>
            <span class="bd-meta-value">
              {{ book.author }}
              <template v-if="book.year"> ({{ book.year }})</template>
            </span>
          </div>
          <div class="bd-meta-row">
            <span class="bd-meta-label">{{ t('books.metaLevel') }}</span>
            <span class="bd-meta-value">{{ book.levelLabel }}</span>
          </div>
          <div v-if="manifest" class="bd-meta-row">
            <span class="bd-meta-label">{{ t('books.metaChapters') }}</span>
            <span class="bd-meta-value">{{ t('books.chapterCount', { count: manifest.chapters.length }) }}</span>
          </div>
          <div v-if="manifest" class="bd-meta-row">
            <span class="bd-meta-label">{{ t('books.metaLessons') }}</span>
            <span class="bd-meta-value">{{ t('books.lessonCount', { count: manifest.lessons.length }) }}</span>
          </div>
        </div>

        <div v-if="manifest" class="bd-progress-box">
          <h4 class="bd-progress-title">{{ t('books.progressTitle') }}</h4>
          <div
            v-for="{ diff, passedCount, totalCount, percent } in summaries"
            :key="diff"
            class="bd-progress-row"
          >
            <div class="bd-progress-top">
              <span class="bd-diff-name">{{ t(`books.modes.${diff}`) }}</span>
              <span class="bd-diff-stat">
                {{ passedCount }}/{{ totalCount }}
                ({{ percent }}%)
              </span>
            </div>
            <div class="bd-bar-track">
              <div
                class="bd-bar-fill"
                :class="`fill-${diff}`"
                :style="{ width: `${percent}%` }"
              />
            </div>
          </div>
        </div>
      </div>
    </div>

    <template v-if="book" #footer>
      <div class="bd-footer">
        <BaseButton variant="secondary" @click="emit('openFree', book)">
          <i class="fa-solid fa-book-open-reader" aria-hidden="true" />
          <span>{{ t('books.openFreeMode') }}</span>
        </BaseButton>
        <BaseButton variant="primary" @click="emit('openBook', book)">
          <i class="fa-solid fa-book-open" aria-hidden="true" />
          <span>{{ hasProgress ? t('books.continueBook') : t('books.openBook') }}</span>
        </BaseButton>
      </div>
    </template>
  </BaseDialog>
</template>

<style scoped>
.bd-body {
  display: flex;
  gap: 22px;
  padding: 4px 2px;
}

.bd-left {
  flex: 0 0 240px;
  display: flex;
  align-items: flex-start;
  justify-content: center;
}

.bd-cover {
  width: 100%;
  aspect-ratio: 3 / 4;
  object-fit: cover;
  border-radius: 10px;
  box-shadow: var(--shadow-md);
}

.bd-right {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 14px;
}

.bd-subtitle {
  margin: 0;
  font-size: 1rem;
  font-weight: 600;
  color: var(--color-text-secondary);
}

.bd-desc {
  margin: 0;
  font-size: 0.92rem;
  line-height: 1.55;
  color: var(--color-text-primary);
}

.bd-meta {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 12px 14px;
  border-radius: 10px;
  background: var(--color-bg-subtle);
  border: 1px solid var(--color-border-subtle);
}

.bd-meta-row {
  display: flex;
  justify-content: space-between;
  align-items: baseline;
  gap: 12px;
  font-size: 0.85rem;
}

.bd-meta-label {
  color: var(--color-text-muted);
  font-weight: 500;
  flex-shrink: 0;
}

.bd-meta-value {
  color: var(--color-text-primary);
  font-weight: 600;
  text-align: end;
}

.bd-progress-box {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 12px 14px;
  border-radius: 10px;
  background: var(--color-bg-subtle);
  border: 1px solid var(--color-border-subtle);
}

.bd-progress-title {
  margin: 0;
  font-size: 0.85rem;
  font-weight: 700;
  color: var(--color-text-primary);
}

.bd-progress-row {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.bd-progress-top {
  display: flex;
  justify-content: space-between;
  font-size: 0.82rem;
}

.bd-diff-name {
  font-weight: 600;
  color: var(--color-text-primary);
}

.bd-diff-stat {
  color: var(--color-text-secondary);
  font-variant-numeric: tabular-nums;
}

.bd-bar-track {
  height: 6px;
  border-radius: 999px;
  background: var(--color-bg-tertiary);
  overflow: hidden;
}

.bd-bar-fill {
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

.bd-footer {
  width: 100%;
  display: flex;
  justify-content: flex-end;
  gap: 10px;
  flex-wrap: wrap;
}

.bd-footer :deep(button) {
  display: inline-flex;
  align-items: center;
  gap: 8px;
}

@media (max-width: 680px) {
  .bd-body {
    flex-direction: column;
    align-items: center;
  }

  .bd-left {
    flex: 0 0 auto;
    width: min(210px, 65vw);
  }

  .bd-right {
    width: 100%;
  }
}
</style>
