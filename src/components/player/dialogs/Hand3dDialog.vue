<script setup lang="ts">
import BasePopover from '../../ui/BasePopover.vue'
import Hand3dSettingsPanel from '../Hand3dSettingsPanel.vue'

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
    width="340px"
    @close="emit('close')"
  >
    <Hand3dSettingsPanel :compact="true" />
  </BasePopover>
</template>
