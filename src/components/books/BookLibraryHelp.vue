<script setup lang="ts">
import { useI18n } from 'vue-i18n'
import { DEFAULT_BOOK_PASS_SCORE } from '../../modules/books/bookProgress'
import BaseDialog from '../ui/BaseDialog.vue'

defineProps<{
  show: boolean
}>()

const emit = defineEmits<{
  close: []
}>()

const { t } = useI18n()
</script>

<template>
  <BaseDialog
    :show="show"
    :title="t('books.helpTitle')"
    width="560px"
    @close="emit('close')"
  >
    <div class="bh-body">
      <section>
        <h4>{{ t('books.helpBrowsing') }}</h4>
        <p>{{ t('books.helpBrowsingText') }}</p>
      </section>
      <section>
        <h4>{{ t('books.helpModes') }}</h4>
        <p>{{ t('books.helpModesText') }}</p>
      </section>
      <section>
        <h4>{{ t('books.helpUnlock') }}</h4>
        <p>{{ t('books.helpUnlockText', { score: DEFAULT_BOOK_PASS_SCORE }) }}</p>
      </section>
      <section>
        <h4>{{ t('books.helpFreeMode') }}</h4>
        <p>{{ t('books.helpFreeModeText') }}</p>
      </section>
      <section>
        <h4>{{ t('books.helpPractice') }}</h4>
        <p>{{ t('books.helpPracticeText') }}</p>
      </section>
    </div>
  </BaseDialog>
</template>

<style scoped>
.bh-body {
  padding: 16px;
  display: flex;
  flex-direction: column;
  gap: 12px;
  font-size: 0.88rem;
  color: var(--color-text-primary);
  line-height: 1.5;
}

.bh-body section h4 {
  margin: 0 0 4px 0;
  font-size: 0.92rem;
  font-weight: 600;
  color: var(--color-text-primary);
}

.bh-body section p {
  margin: 0;
  color: var(--color-text-secondary);
}
</style>
