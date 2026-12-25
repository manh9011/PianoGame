<script setup lang="ts">
import { useI18n } from 'vue-i18n'
import { useSettingsStore } from '../../stores/settingsStore'
import BaseToggle from '../ui/BaseToggle.vue'
import BaseSlider from '../ui/BaseSlider.vue'
import BaseSelect from '../ui/BaseSelect.vue'
import BaseButton from '../ui/BaseButton.vue'
import type {
  Hand3dFingerRing,
  Hand3dQuality,
  Hand3dSkinTone,
  Hand3dVisibleHands,
  Hand3dWristAccessory,
} from '../../types/settings'

defineProps<{
  compact?: boolean
}>()

const { t } = useI18n()
const settings = useSettingsStore()

const skinTones: Array<{ value: Hand3dSkinTone; swatch: string; labelKey: string }> = [
  { value: 'fair', swatch: '#f4d3bc', labelKey: 'hand3d.skinFair' },
  { value: 'natural', swatch: '#e8b896', labelKey: 'hand3d.skinNatural' },
  { value: 'warm', swatch: '#d39a73', labelKey: 'hand3d.skinWarm' },
  { value: 'deep', swatch: '#986546', labelKey: 'hand3d.skinDeep' },
]

const visibleHandOptions: Array<{ value: Hand3dVisibleHands; labelKey: string }> = [
  { value: 'auto', labelKey: 'hand3d.visibleAuto' },
  { value: 'both', labelKey: 'hand3d.visibleBoth' },
  { value: 'left', labelKey: 'hand3d.visibleLeft' },
  { value: 'right', labelKey: 'hand3d.visibleRight' },
]

const wristAccessories: Array<{ value: Hand3dWristAccessory; labelKey: string }> = [
  { value: 'none', labelKey: 'hand3d.accNone' },
  { value: 'watch', labelKey: 'hand3d.accWatch' },
  { value: 'bracelet', labelKey: 'hand3d.accBracelet' },
  { value: 'beads', labelKey: 'hand3d.accBeads' },
]

const fingerRings: Array<{ value: Hand3dFingerRing; labelKey: string }> = [
  { value: 'none', labelKey: 'hand3d.ringNone' },
  { value: 'gold', labelKey: 'hand3d.ringGold' },
  { value: 'gem', labelKey: 'hand3d.ringGem' },
  { value: 'dual', labelKey: 'hand3d.ringDual' },
]

const qualityOptions: Array<{ value: Hand3dQuality; labelKey: string }> = [
  { value: 'balanced', labelKey: 'hand3d.qualityBalanced' },
  { value: 'high', labelKey: 'hand3d.qualityHigh' },
]
</script>

<template>
  <div class="hand3d-panel" :class="{ compact }">
    <div class="hand3d-row">
      <div class="hand3d-label-col">
        <span class="hand3d-label">{{ t('hand3d.enable') }}</span>
        <span v-if="!compact" class="hand3d-desc">{{ t('hand3d.enableDescription') }}</span>
      </div>
      <BaseToggle
        :model-value="settings.show3dHands"
        @update:model-value="settings.setShow3dHands($event)"
      />
    </div>

    <div class="hand3d-group" :class="{ muted: !settings.show3dHands }">
      <div class="hand3d-row hand3d-row--stack">
        <div class="hand3d-row-top">
          <span class="hand3d-label">{{ t('hand3d.opacity') }}</span>
          <span class="hand3d-val">{{ Math.round(settings.hand3dOpacity * 100) }}%</span>
        </div>
        <BaseSlider
          class="compact"
          :min="15"
          :max="100"
          :step="5"
          :model-value="Math.round(settings.hand3dOpacity * 100)"
          @update:model-value="settings.setHand3dOpacity($event / 100)"
        />
      </div>

      <div class="hand3d-row">
        <span class="hand3d-label">{{ t('hand3d.visibleHands') }}</span>
        <BaseSelect
          class="hand3d-select"
          :model-value="settings.hand3dVisibleHands"
          @update:model-value="settings.setHand3dVisibleHands($event as Hand3dVisibleHands)"
        >
          <option v-for="opt in visibleHandOptions" :key="opt.value" :value="opt.value">
            {{ t(opt.labelKey) }}
          </option>
        </BaseSelect>
      </div>

      <div class="hand3d-row hand3d-row--stack">
        <span class="hand3d-label">{{ t('hand3d.skinTone') }}</span>
        <div class="skin-swatches">
          <button
            v-for="tone in skinTones"
            :key="tone.value"
            type="button"
            class="skin-swatch-btn"
            :class="{ active: settings.hand3dSkinTone === tone.value }"
            @click="settings.setHand3dSkinTone(tone.value)"
          >
            <span class="skin-dot" :style="{ backgroundColor: tone.swatch }" />
            <span>{{ t(tone.labelKey) }}</span>
          </button>
        </div>
      </div>

      <div class="hand3d-row">
        <span class="hand3d-label">{{ t('hand3d.wristAccessory') }}</span>
        <BaseSelect
          class="hand3d-select"
          :model-value="settings.hand3dWristAccessory"
          @update:model-value="settings.setHand3dWristAccessory($event as Hand3dWristAccessory)"
        >
          <option v-for="opt in wristAccessories" :key="opt.value" :value="opt.value">
            {{ t(opt.labelKey) }}
          </option>
        </BaseSelect>
      </div>

      <div class="hand3d-row">
        <span class="hand3d-label">{{ t('hand3d.fingerRing') }}</span>
        <BaseSelect
          class="hand3d-select"
          :model-value="settings.hand3dFingerRing"
          @update:model-value="settings.setHand3dFingerRing($event as Hand3dFingerRing)"
        >
          <option v-for="opt in fingerRings" :key="opt.value" :value="opt.value">
            {{ t(opt.labelKey) }}
          </option>
        </BaseSelect>
      </div>

      <div class="hand3d-row hand3d-row--stack">
        <div class="hand3d-row-top">
          <span class="hand3d-label">{{ t('hand3d.cameraAngle') }}</span>
          <span class="hand3d-val">{{ settings.hand3dCameraTilt }}°</span>
        </div>
        <BaseSlider
          class="compact"
          :min="0"
          :max="30"
          :step="1"
          :model-value="settings.hand3dCameraTilt"
          @update:model-value="settings.setHand3dCameraTilt($event)"
        />
      </div>

      <div class="hand3d-row hand3d-row--stack">
        <div class="hand3d-row-top">
          <span class="hand3d-label">{{ t('hand3d.wristAreaHeight') }}</span>
          <span class="hand3d-val">{{ settings.hand3dApronScale }}%</span>
        </div>
        <BaseSlider
          class="compact"
          :min="0"
          :max="120"
          :step="5"
          :model-value="settings.hand3dApronScale"
          @update:model-value="settings.setHand3dApronScale($event)"
        />
      </div>

      <div class="hand3d-row hand3d-row--stack">
        <div class="hand3d-row-top">
          <span class="hand3d-label">{{ t('hand3d.handScale') }}</span>
          <span class="hand3d-val">{{ settings.hand3dScale.toFixed(2) }}×</span>
        </div>
        <BaseSlider
          class="compact"
          :min="78"
          :max="122"
          :step="2"
          :model-value="Math.round(settings.hand3dScale * 100)"
          @update:model-value="settings.setHand3dScale($event / 100)"
        />
      </div>

      <div class="hand3d-row hand3d-row--stack">
        <div class="hand3d-row-top">
          <span class="hand3d-label">{{ t('hand3d.restCurl') }}</span>
          <span class="hand3d-val">{{ Math.round(settings.hand3dRestCurl * 100) }}%</span>
        </div>
        <BaseSlider
          class="compact"
          :min="0"
          :max="100"
          :step="5"
          :model-value="Math.round(settings.hand3dRestCurl * 100)"
          @update:model-value="settings.setHand3dRestCurl($event / 100)"
        />
      </div>

      <div class="hand3d-row hand3d-row--stack">
        <div class="hand3d-row-top">
          <span class="hand3d-label">{{ t('hand3d.strikeForce') }}</span>
          <span class="hand3d-val">{{ Math.round(settings.hand3dDynamics * 100) }}%</span>
        </div>
        <BaseSlider
          class="compact"
          :min="55"
          :max="150"
          :step="5"
          :model-value="Math.round(settings.hand3dDynamics * 100)"
          @update:model-value="settings.setHand3dDynamics($event / 100)"
        />
      </div>

      <div class="hand3d-row">
        <div class="hand3d-label-col">
          <span class="hand3d-label">{{ t('hand3d.quality') }}</span>
          <span v-if="!compact" class="hand3d-desc">{{ t('hand3d.qualityDescription') }}</span>
        </div>
        <BaseSelect
          class="hand3d-select"
          :model-value="settings.hand3dQuality"
          @update:model-value="settings.setHand3dQuality($event as Hand3dQuality)"
        >
          <option v-for="opt in qualityOptions" :key="opt.value" :value="opt.value">
            {{ t(opt.labelKey) }}
          </option>
        </BaseSelect>
      </div>

      <div class="hand3d-footer">
        <BaseButton variant="secondary" size="sm" @click="settings.resetHand3dSettings()">
          {{ t('hand3d.resetDefaults') }}
        </BaseButton>
      </div>
    </div>
  </div>
</template>

<style scoped>
.hand3d-panel {
  display: flex;
  flex-direction: column;
  gap: 0.65rem;
}

.hand3d-group {
  display: flex;
  flex-direction: column;
  gap: 0.55rem;
  transition: opacity 0.16s ease;
}

.hand3d-group.muted {
  opacity: 0.58;
}

.hand3d-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.75rem;
  padding: 0.55rem 0.7rem;
  border-radius: 8px;
  background: var(--color-bg-subtle);
  border: 1px solid var(--color-border-default);
}

.hand3d-row--stack {
  flex-direction: column;
  align-items: stretch;
  gap: 0.4rem;
}

.hand3d-row-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.5rem;
}

.hand3d-label-col {
  display: flex;
  flex-direction: column;
  gap: 0.15rem;
}

.hand3d-label {
  color: var(--color-text-primary);
  font-size: 0.88rem;
  font-weight: 500;
}

.hand3d-desc {
  color: var(--color-text-secondary);
  font-size: 0.76rem;
}

.hand3d-val {
  color: var(--color-text-secondary);
  font-size: 0.82rem;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
}

.hand3d-select {
  min-width: 146px;
}

.skin-swatches {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 0.4rem;
}

.skin-swatch-btn {
  display: inline-flex;
  align-items: center;
  gap: 0.45rem;
  padding: 0.4rem 0.55rem;
  border-radius: 7px;
  border: 1px solid var(--color-border-default);
  background: var(--color-bg-elevated);
  color: var(--color-text-primary);
  font-size: 0.8rem;
  font-weight: 500;
  cursor: pointer;
  transition: border-color 0.15s ease, background-color 0.15s ease;
}

.skin-swatch-btn:hover {
  border-color: var(--color-border-strong);
}

.skin-swatch-btn.active {
  border-color: #38bdf8;
  background: rgba(56, 189, 248, 0.14);
}

.skin-dot {
  width: 14px;
  height: 14px;
  border-radius: 50%;
  border: 1px solid rgba(0, 0, 0, 0.25);
  flex-shrink: 0;
}

.hand3d-footer {
  display: flex;
  justify-content: flex-end;
  padding-top: 0.15rem;
}
</style>
