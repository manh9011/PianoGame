<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import { useI18n } from 'vue-i18n'
import { useBookStore } from '../stores/bookStore'
import { useProfileStore } from '../stores/profileStore'
import { BOOK_DIFFICULTIES } from '../modules/books/bookProgress'
import BaseButton from '../components/ui/BaseButton.vue'
import BookCard from '../components/books/BookCard.vue'
import BookDetailDialog from '../components/books/BookDetailDialog.vue'
import BookLibraryHelp from '../components/books/BookLibraryHelp.vue'
import type { BookCatalogEntry } from '../types/book'

const router = useRouter()
const { t, locale } = useI18n()
const bookStore = useBookStore()
const profiles = useProfileStore()

const searchQuery = ref('')
const helpOpen = ref(false)
const selectedBookId = ref<string | null>(null)

const localizedBooks = computed(() => bookStore.catalog.map(entry =>
  bookStore.localizedCatalogEntryFor(entry, locale.value),
))

function searchText(text: string) {
  return text.toLocaleLowerCase(locale.value).normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/đ/g, 'd')
}

const filteredBooks = computed(() => {
  const q = searchText(searchQuery.value.trim())
  if (!q) return localizedBooks.value
  return localizedBooks.value.filter(book =>
    [book.title, book.subtitle, book.author, book.levelLabel, book.description]
      .some(field => field && searchText(field).includes(q)),
  )
})

const selectedBook = computed(() =>
  selectedBookId.value
    ? localizedBooks.value.find(b => b.id === selectedBookId.value) ?? null
    : null,
)

const selectedManifest = computed(() =>
  selectedBookId.value ? bookStore.localizedManifestFor(selectedBookId.value, locale.value) ?? null : null,
)

const selectedProgress = computed(() =>
  selectedBookId.value ? profiles.bookProgressFor(selectedBookId.value) : null,
)

const bookStats = computed(() => Object.fromEntries(bookStore.catalog.map(({ id }) => {
  const manifest = bookStore.manifestFor(id)
  const progress = profiles.bookProgressFor(id)
  const bestPassed = Math.max(...BOOK_DIFFICULTIES.map(diff =>
    Object.values(progress.byDifficulty[diff].lessons).filter(lesson => lesson.passed).length,
  ))
  return [id, { lessonCount: manifest?.lessons.length ?? 0, bestPassed }]
})))

function openBook(book: BookCatalogEntry, free = false) {
  const progress = profiles.bookProgressFor(book.id)
  if (free) profiles.setBookActiveMode(book.id, 'free')
  else if (progress.activeMode === 'free') {
    const latest = BOOK_DIFFICULTIES.reduce((a, b) =>
      progress.byDifficulty[b].updatedAt > progress.byDifficulty[a].updatedAt ? b : a,
    )
    profiles.setBookActiveMode(book.id, latest)
  }
  router.push(`/books/${book.id}`)
}

watch(locale, lang => {
  for (const book of bookStore.catalog) {
    void bookStore.ensureBookLocale(book.id, lang)
    if (!bookStore.manifestFor(book.id)) void bookStore.ensureManifest(book.id).catch(error => console.warn('[books]', error))
  }
}, { immediate: true })
</script>

<template>
  <div class="bl-root">
    <header class="bl-topbar">
      <div class="bl-top-left">
        <BaseButton variant="secondary" size="md" :aria-label="t('common.back')" @click="router.push('/')">
          <i class="fa-solid fa-arrow-left" aria-hidden="true" />
          <span class="bl-action-text">{{ t('common.back') }}</span>
        </BaseButton>
      </div>
      <div class="bl-top-center">
        <h1 class="bl-title">{{ t('books.title') }}</h1>
      </div>
      <div class="bl-top-right">
        <BaseButton variant="secondary" size="md" :aria-label="t('books.help')" @click="helpOpen = true">
          <i class="fa-solid fa-circle-question bl-help-icon" aria-hidden="true" />
          <span class="bl-action-text">{{ t('books.help') }}</span>
        </BaseButton>
      </div>
    </header>

    <div class="bl-toolbar-wrap">
      <div class="bl-search-row">
        <div class="bl-search-input-wrap">
          <i class="fa-solid fa-magnifying-glass bl-search-icon" aria-hidden="true" />
          <input
            v-model="searchQuery"
            type="search"
            class="bl-search-input"
            :aria-label="t('books.searchPlaceholder')"
            :placeholder="t('books.searchPlaceholder')"
          />
          <button
            v-if="searchQuery"
            type="button"
            class="bl-clear-btn"
            :aria-label="t('books.clearSearch')"
            @click="searchQuery = ''"
          >
            <i class="fa-solid fa-xmark" aria-hidden="true" />
          </button>
        </div>
        <span class="bl-count">
          {{ t('books.bookCount', { count: filteredBooks.length }) }}
        </span>
      </div>
    </div>

    <main class="bl-content">
      <div v-if="filteredBooks.length === 0" class="bl-empty">
        <p>{{ t('books.noBooksFound') }}</p>
        <p class="bl-empty-hint">{{ t('books.noBooksHint') }}</p>
        <BaseButton v-if="searchQuery" variant="secondary" size="sm" @click="searchQuery = ''">
          {{ t('books.clearSearch') }}
        </BaseButton>
      </div>

      <div v-else class="bl-grid">
        <BookCard
          v-for="book in filteredBooks"
          :key="book.id"
          :book="book"
          :lesson-count="bookStats[book.id].lessonCount"
          :best-passed-count="bookStats[book.id].bestPassed"
          @click="selectedBookId = book.id"
        />
      </div>
    </main>

    <BookDetailDialog
      :show="!!selectedBook"
      :book="selectedBook"
      :manifest="selectedManifest"
      :progress="selectedProgress"
      :has-progress="!!selectedBook && bookStats[selectedBook.id].bestPassed > 0"
      @close="selectedBookId = null"
      @open-book="openBook"
      @open-free="openBook($event, true)"
    />

    <BookLibraryHelp :show="helpOpen" @close="helpOpen = false" />
  </div>
</template>

<style scoped>
.bl-root {
  display: flex;
  flex-direction: column;
  height: var(--app-viewport-height, 100dvh);
  background: var(--color-bg-primary);
  color: var(--color-text-primary);
}

.bl-topbar {
  display: grid;
  grid-template-columns: 1fr minmax(0, auto) 1fr;
  align-items: center;
  justify-content: space-between;
  padding: 6px 16px;
  background: var(--color-bg-header);
  border-bottom: 1px solid var(--color-border-default);
  gap: 12px;
  flex-shrink: 0;
  min-height: 44px;
}

.bl-top-left,
.bl-top-right {
  flex: 0 0 auto;
  display: flex;
  align-items: center;
  gap: 8px;
}

.bl-top-right { justify-content: flex-end; }
.bl-help-icon { display: none; }

.bl-top-center {
  flex: 1;
  display: flex;
  justify-content: center;
  align-items: center;
  min-width: 0;
}

.bl-title {
  margin: 0;
  font-size: 1.08rem;
  font-weight: 700;
  color: var(--color-text-primary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.bl-toolbar-wrap {
  flex-shrink: 0;
  position: sticky;
  top: 0;
  z-index: 10;
  background: var(--color-bg-primary);
  border-bottom: 1px solid var(--color-border-default);
  padding: 8px 16px;
}

.bl-search-row {
  display: flex;
  align-items: center;
  gap: 12px;
}

.bl-search-input-wrap {
  position: relative;
  flex: 1;
  max-width: 480px;
  display: flex;
  align-items: center;
}

.bl-search-icon {
  position: absolute;
  inset-inline-start: 11px;
  font-size: 0.85rem;
  color: var(--color-text-muted);
  pointer-events: none;
}

.bl-search-input {
  width: 100%;
  height: 36px;
  padding: 0 34px;
  border-radius: 8px;
  border: 1px solid var(--color-input-border);
  background: var(--color-input-bg);
  color: var(--color-text-primary);
  font-size: 0.88rem;
  outline: none;
  box-sizing: border-box;
}

.bl-search-input:focus {
  border-color: var(--color-input-focus-border);
  background: var(--color-input-focus-bg);
}

.bl-clear-btn {
  position: absolute;
  inset-inline-end: 8px;
  border: none;
  background: transparent;
  color: var(--color-text-muted);
  cursor: pointer;
  padding: 4px;
}

.bl-clear-btn:hover {
  color: var(--color-text-primary);
}

.bl-count {
  font-size: 0.82rem;
  color: var(--color-text-secondary);
  white-space: nowrap;
}

.bl-content {
  flex: 1;
  overflow-y: auto;
  padding: 0 16px 24px;
}

.bl-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(200px, 1fr));
  gap: 12px;
  padding: 12px 0;
}

.bl-empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 8px;
  padding: 48px 20px;
  text-align: center;
  color: var(--color-text-secondary);
}

.bl-empty-hint {
  margin: 0 0 6px;
  font-size: 0.85rem;
  color: var(--color-text-muted);
}

[dir='rtl'] .bl-topbar .fa-arrow-left {
  transform: scaleX(-1);
}

.bl-search-input::-webkit-search-cancel-button { display: none; }

@media (max-width: 600px) {
  .bl-action-text { display: none; }
  .bl-help-icon { display: inline-block; }

  .bl-grid {
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 8px;
  }

  .bl-topbar {
    padding: 6px 10px;
  }

  .bl-toolbar-wrap {
    padding: 6px 10px;
  }

  .bl-content {
    padding: 0 10px 20px;
  }
}
</style>
