<script setup lang="ts">
import { useI18n } from 'vue-i18n'
import { useThemeStore } from '../../stores/themeStore'
import SettingsSection from '../../components/settings/ui/SettingsSection.vue'
import ThemeLivePreviewCanvas from '../../components/theme/ThemeLivePreviewCanvas.vue'
import ThemeStudioPanel from '../../components/theme/ThemeStudioPanel.vue'

const { t } = useI18n()
const themeStore = useThemeStore()
</script>

<template>
  <div class="settings-page">
    <header class="settings-page-title">
      <div>
        <h2>{{ t('settings.colorTheme') }}</h2>
        <p>{{ t('themeStudio.settingsSubtitle') }}</p>
      </div>
    </header>

    <div class="theme-studio-layout">
      <SettingsSection :title="t('themeStudio.studioTitle')" class="studio-main">
        <div class="studio-inner">
          <ThemeStudioPanel />
        </div>
      </SettingsSection>

      <SettingsSection :title="t('settings.themePreview')" class="studio-preview">
        <div class="preview-inner">
          <ThemeLivePreviewCanvas :theme="themeStore.effectiveTheme" />
          <p class="preview-note">{{ t('themeStudio.livePreviewHint') }}</p>
        </div>
      </SettingsSection>
    </div>
  </div>
</template>

<style scoped>
.theme-studio-layout {
  display: grid;
  grid-template-columns: minmax(0, 1.35fr) minmax(280px, 0.95fr);
  gap: 16px;
  align-items: start;
}

.studio-preview {
  position: sticky;
  top: 12px;
}

.studio-inner,
.preview-inner {
  padding: 12px;
}

.preview-note {
  margin: 10px 0 0;
  font-size: 12px;
  color: var(--color-text-secondary);
  line-height: 1.45;
}

@media (max-width: 980px) {
  .theme-studio-layout {
    grid-template-columns: 1fr;
  }

  .studio-preview {
    position: static;
    order: -1;
  }
}
</style>
