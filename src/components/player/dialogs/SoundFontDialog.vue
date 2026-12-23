<script setup lang="ts">
import BasePopover from '../../ui/BasePopover.vue'
import SoundFontPanel from '../../audio/SoundFontPanel.vue'

interface Props {
  show: boolean
  popupStyle?: { top: string; left: string }
  arrowStyle?: { top: string; left?: string; right?: string }
  arrowPlacement?: 'left' | 'right'
}

defineProps<Props>()
const emit = defineEmits<{
  close: []
}>()
</script>

<template>
  <BasePopover
    :show="show"
    :popup-style="popupStyle"
    :arrow-style="arrowStyle"
    :arrow-placement="arrowPlacement"
    width="360px"
    @close="emit('close')"
  >
    <SoundFontPanel :compact="true" />
  </BasePopover>
</template>
