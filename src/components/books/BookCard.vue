<script setup lang="ts">
import { resolveBookAssetUrl } from '../../modules/books/bookLoader'
import { useI18n } from 'vue-i18n'
import type { BookCatalogEntry } from '../../types/book'

defineProps<{
  book: BookCatalogEntry
  lessonCount: number
  bestPassedCount: number
}>()

const { t } = useI18n()

</script>

<template>
  <button type="button" class="bc-card">
    <div class="bc-card-img-wrap">
      <img
        :src="resolveBookAssetUrl(book.id, book.coverPath)"
        alt=""
        class="bc-card-img"
        loading="lazy"
      />
    </div>
    <div class="bc-card-body">
      <h3 class="bc-card-title">{{ book.title }}</h3>
      <p class="bc-card-meta">{{ book.author }}</p>
      <p class="bc-card-meta bc-card-level">{{ book.levelLabel }}</p>
      <div class="bc-card-stats">
        <span v-if="lessonCount > 0" class="bc-stat">
          {{ t('books.lessonCount', { count: lessonCount }) }}
        </span>
        <span v-if="lessonCount > 0 && bestPassedCount > 0" class="bc-stat bc-stat-progress">
          <i class="fa-solid fa-circle-check" aria-hidden="true" />
          {{ bestPassedCount }}/{{ lessonCount }}
        </span>
      </div>
    </div>
  </button>
</template>

<style scoped>
.bc-card {
  display: flex;
  flex-direction: column;
  border: 1px solid var(--color-border-default);
  border-radius: 10px;
  background: var(--color-bg-card);
  overflow: hidden;
  cursor: pointer;
  transition: transform 0.15s ease, box-shadow 0.15s ease, border-color 0.15s ease, background 0.15s ease;
  text-align: start;
  min-width: 0;
  padding: 0;
}

.bc-card:hover {
  transform: translateY(-2px);
  box-shadow: var(--shadow-md);
  border-color: var(--color-border-strong);
  background: var(--color-bg-card-hover);
}

.bc-card-img-wrap {
  width: 100%;
  aspect-ratio: 3 / 4;
  overflow: hidden;
  background: var(--color-bg-secondary);
}

.bc-card-img {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
}

.bc-card-body {
  width: 100%;
  box-sizing: border-box;
  padding: 10px 12px 12px;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.bc-card-title {
  margin: 0;
  font-size: 0.94rem;
  font-weight: 600;
  color: var(--color-text-primary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.bc-card-meta {
  margin: 0;
  font-size: 0.8rem;
  color: var(--color-text-secondary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.bc-card-level {
  color: var(--color-text-muted);
}

.bc-card-stats {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-top: 6px;
}

.bc-stat {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-size: 0.78rem;
  font-weight: 500;
  color: var(--color-text-secondary);
  font-variant-numeric: tabular-nums;
}

.bc-stat-progress {
  color: var(--color-accent-green);
  font-weight: 600;
}
</style>
