<script setup lang="ts">
import { useI18n } from 'vue-i18n'
import SettingsSection from '../../components/settings/ui/SettingsSection.vue'
import SoundFontPanel from '../../components/audio/SoundFontPanel.vue'
import { useSoundfontStore } from '../../stores/soundfontStore'

const { t } = useI18n()
const soundfont = useSoundfontStore()
</script>

<template>
  <div class="settings-page">
    <header class="settings-page-title">
      <div>
        <h2>{{ t('settings.soundFont') }}</h2>
        <p>{{ t('settings.soundFontDescription') }}</p>
      </div>
      <span class="settings-pill">{{ soundfont.activeFont?.name }}</span>
    </header>

    <SettingsSection :title="t('settings.soundFont')" :description="t('settings.soundFontDescription')">
      <SoundFontPanel />
    </SettingsSection>
  </div>
</template>
