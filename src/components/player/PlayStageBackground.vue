<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { loadRenderAssetBlob } from '../../modules/storage/renderAssetStore'
import { buildYouTubeEmbedUrl, extractYouTubeVideoId } from '../../modules/theme/themeEngine'
import type { ThemeWallpaperConfig } from '../../modules/theme/themeTypes'

const props = defineProps<{
  wallpaper: ThemeWallpaperConfig
  rollBackground: string
  reduceMotion?: boolean
}>()

const videoRef = ref<HTMLVideoElement | null>(null)
const assetObjectUrl = ref<string>('')
const mediaError = ref(false)
let loadSeq = 0

const youtubeVideoId = computed(() => {
  if (props.wallpaper.kind !== 'youtube') return null
  return extractYouTubeVideoId(props.wallpaper.url ?? '')
})

const youtubeEmbedUrl = computed(() => {
  if (!youtubeVideoId.value || props.reduceMotion) return ''
  return buildYouTubeEmbedUrl(youtubeVideoId.value)
})

const resolvedMediaSrc = computed(() => {
  if (props.wallpaper.kind === 'asset') return assetObjectUrl.value
  if (props.wallpaper.kind === 'url') return props.wallpaper.url ?? ''
  return ''
})

const isVideo = computed(() => props.wallpaper.mediaType === 'video')

const mediaStyle = computed(() => ({
  opacity: props.wallpaper.opacity,
  filter: `blur(${props.wallpaper.blurPx}px) brightness(${props.wallpaper.brightness})`,
  objectFit: props.wallpaper.fit,
}))

async function syncAssetUrl() {
  const seq = ++loadSeq
  mediaError.value = false
  if (assetObjectUrl.value) {
    URL.revokeObjectURL(assetObjectUrl.value)
    assetObjectUrl.value = ''
  }
  if (props.wallpaper.kind !== 'asset' || !props.wallpaper.assetId) return
  try {
    const blob = await loadRenderAssetBlob(props.wallpaper.assetId)
    if (seq !== loadSeq || !blob) return
    assetObjectUrl.value = URL.createObjectURL(blob)
  } catch {
    if (seq === loadSeq) mediaError.value = true
  }
}

function handleVisibilityChange() {
  const video = videoRef.value
  if (!video) return
  if (document.hidden || props.reduceMotion) {
    video.pause()
  } else {
    void video.play().catch(() => {})
  }
}

watch(
  () => [props.wallpaper.kind, props.wallpaper.assetId, props.wallpaper.url, props.wallpaper.mediaType],
  () => {
    void syncAssetUrl()
  },
  { immediate: true },
)

watch(
  () => props.reduceMotion,
  (reduced) => {
    const video = videoRef.value
    if (!video) return
    if (reduced) video.pause()
    else if (!document.hidden) void video.play().catch(() => {})
  },
)

onMounted(() => {
  document.addEventListener('visibilitychange', handleVisibilityChange)
})

onBeforeUnmount(() => {
  loadSeq += 1
  document.removeEventListener('visibilitychange', handleVisibilityChange)
  if (assetObjectUrl.value) {
    URL.revokeObjectURL(assetObjectUrl.value)
    assetObjectUrl.value = ''
  }
})
</script>

<template>
  <div class="play-stage-bg" :style="{ background: rollBackground }" aria-hidden="true">
    <template v-if="!mediaError && wallpaper.kind !== 'none'">
      <div v-if="wallpaper.kind === 'youtube' && youtubeEmbedUrl" class="bg-youtube-wrap" :style="{ opacity: wallpaper.opacity, filter: `blur(${wallpaper.blurPx}px) brightness(${wallpaper.brightness})` }">
        <iframe
          :src="youtubeEmbedUrl"
          class="bg-youtube-frame"
          title="Background Video"
          allow="autoplay; encrypted-media"
          referrerpolicy="strict-origin-when-cross-origin"
          tabindex="-1"
        />
      </div>
      <video
        v-else-if="isVideo && resolvedMediaSrc"
        ref="videoRef"
        :src="resolvedMediaSrc"
        class="bg-media"
        :style="mediaStyle"
        :autoplay="!reduceMotion"
        loop
        muted
        playsinline
        @error="mediaError = true"
      />
      <img
        v-else-if="!isVideo && resolvedMediaSrc"
        :src="resolvedMediaSrc"
        class="bg-media"
        :style="mediaStyle"
        alt=""
        @error="mediaError = true"
      />
    </template>
    <div
      v-if="wallpaper.kind !== 'none' && wallpaper.dimOverlay"
      class="bg-dim-overlay"
      :style="{ background: wallpaper.dimOverlay }"
    />
  </div>
</template>

<style scoped>
.play-stage-bg {
  position: absolute;
  inset: 0;
  z-index: 0;
  overflow: hidden;
  pointer-events: none;
}

.bg-media {
  position: absolute;
  inset: -12px;
  width: calc(100% + 24px);
  height: calc(100% + 24px);
  pointer-events: none;
}

.bg-youtube-wrap {
  position: absolute;
  inset: 0;
  overflow: hidden;
  pointer-events: none;
}

.bg-youtube-frame {
  position: absolute;
  top: 50%;
  left: 50%;
  width: max(100%, 177.78vh);
  height: max(100%, 56.25vw);
  transform: translate(-50%, -50%) scale(1.06);
  border: 0;
  pointer-events: none;
}

.bg-dim-overlay {
  position: absolute;
  inset: 0;
  pointer-events: none;
}
</style>
