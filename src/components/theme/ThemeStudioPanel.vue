<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useThemeStore } from '../../stores/themeStore'
import { useSettingsStore } from '../../stores/settingsStore'
import { useToastStore } from '../../stores/toastStore'
import { useConfirmDialog } from '../../composables/useConfirmDialog'
import { cloneThemeMod } from '../../modules/theme/builtinThemes'
import {
  CSS_MOD_SNIPPETS,
  CSS_VARIABLE_PRESETS,
  FALLING_NOTE_STYLES,
  SHEET_THEME_PRESETS,
  SURFACE_PATTERN_KINDS,
  type AmbientParticleKind,
  type FallingNoteStyleKind,
  type PianoGameThemeMod,
  type SheetThemeMode,
  type SurfacePatternKind,
  type ThemeWallpaperConfig,
  type WallpaperFit,
  type WallpaperSourceKind,
} from '../../modules/theme/themeTypes'
import { detectWallpaperMediaType, extractYouTubeVideoId } from '../../modules/theme/themeEngine'
import { getCachedThemeImage, resolveBuiltinAssetUrl, unsubscribeThemeImage } from '../../modules/theme/themeImageCache'
import BaseButton from '../ui/BaseButton.vue'
import BaseInput from '../ui/BaseInput.vue'
import BaseSelect from '../ui/BaseSelect.vue'
import BaseSlider from '../ui/BaseSlider.vue'
import BaseToggle from '../ui/BaseToggle.vue'

const props = defineProps<{
  songId?: string | null
  compact?: boolean
}>()

const { t } = useI18n()
const themeStore = useThemeStore()
const settings = useSettingsStore()
const toast = useToastStore()
const { confirm } = useConfirmDialog()

type StudioTab = 'presets' | 'wallpaper' | 'notes' | 'keyboard' | 'sheet' | 'css'
const activeTab = ref<StudioTab>('presets')
const currentSongAssignment = computed(() => themeStore.getSongAssignment(props.songId))
const scope = ref<'global' | 'song'>(
  props.songId && currentSongAssignment.value && currentSongAssignment.value.useSongTheme !== false
    ? 'song'
    : 'global',
)
const embedImageOnExport = ref(true)
const showPasteBox = ref(false)
const pasteText = ref('')
const importInputRef = ref<HTMLInputElement | null>(null)
const wallpaperInputRef = ref<HTMLInputElement | null>(null)
const coverInputRef = ref<HTMLInputElement | null>(null)
const noteOverlayInputRef = ref<HTMLInputElement | null>(null)
const kbOverlayInputRef = ref<HTMLInputElement | null>(null)

const thumbTick = ref(0)
const subscribedKeys = new Set<string>()
function onThumbReady() {
  thumbTick.value += 1
}

let saveTimer: number | null = null

const isSongScope = computed(() => Boolean(props.songId) && scope.value === 'song')

watch(
  () => [props.songId, currentSongAssignment.value?.useSongTheme, Boolean(currentSongAssignment.value)] as const,
  ([songId, useSongTheme, hasAssignment]) => {
    scope.value = songId && hasAssignment && useSongTheme !== false ? 'song' : 'global'
  },
  { immediate: true },
)

const activeTheme = computed<PianoGameThemeMod>(() => {
  if (isSongScope.value && props.songId) {
    return themeStore.effectiveTheme
  }
  return themeStore.draftOverride ?? themeStore.globalTheme
})

const isActiveThemeCustomMod = computed(
  () => !activeTheme.value.builtin && !activeTheme.value.id.startsWith('builtin:'),
)

const activeWallpaper = computed<ThemeWallpaperConfig>(() => {
  if (isSongScope.value && currentSongAssignment.value?.wallpaperOverride) {
    return currentSongAssignment.value.wallpaperOverride
  }
  return activeTheme.value.wallpaper
})

const parsedYoutubeId = computed(() => {
  if (activeWallpaper.value.kind !== 'youtube') return null
  return extractYouTubeVideoId(activeWallpaper.value.url ?? '')
})

const ambientOptions: Array<{ value: AmbientParticleKind; labelKey: string }> = [
  { value: 'none', labelKey: 'themeStudio.ambientNone' },
  { value: 'snow', labelKey: 'themeStudio.ambientSnow' },
  { value: 'petals', labelKey: 'themeStudio.ambientPetals' },
  { value: 'fireflies', labelKey: 'themeStudio.ambientFireflies' },
  { value: 'leaves', labelKey: 'themeStudio.ambientLeaves' },
  { value: 'stars', labelKey: 'themeStudio.ambientStars' },
]

function resolveThumbnailUrl(theme: PianoGameThemeMod): string {
  void thumbTick.value
  const th = theme.thumbnail
  if (!th || th.kind === 'none') return ''
  if (th.kind === 'builtin') return resolveBuiltinAssetUrl(th.builtinPath)
  if (th.kind === 'url') return th.url ?? ''
  if (th.kind === 'asset' && th.assetId) {
    const res = getCachedThemeImage(th, onThumbReady)
    if (res.key) subscribedKeys.add(res.key)
    return res.url
  }
  return ''
}

function isColorHex(value: string | undefined): boolean {
  return typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value.trim())
}

function colorPickerValue(value: string | undefined, fallback = '#303030'): string {
  return isColorHex(value) ? value!.trim() : fallback
}

function getCssVarValue(key: string, defaultDark: string, defaultLight: string): string {
  const custom = activeTheme.value.cssVariables[key]
  if (custom) return custom
  return activeTheme.value.baseMode === 'light' ? defaultLight : defaultDark
}

function schedulePersist(mod: PianoGameThemeMod, selectGlobal = !isSongScope.value) {
  if (saveTimer !== null) window.clearTimeout(saveTimer)
  saveTimer = window.setTimeout(() => {
    saveTimer = null
    void themeStore.saveCustomTheme(mod, selectGlobal)
  }, 220)
}

function flushPendingDraft() {
  if (saveTimer !== null) {
    window.clearTimeout(saveTimer)
    saveTimer = null
  }
  if (themeStore.draftOverride && !themeStore.draftOverride.builtin && !themeStore.draftOverride.id.startsWith('builtin:')) {
    void themeStore.saveCustomTheme(themeStore.draftOverride, !isSongScope.value)
    themeStore.setDraftOverride(null)
  }
}

function switchScope(nextScope: 'global' | 'song') {
  if (scope.value === nextScope) return
  flushPendingDraft()
  scope.value = nextScope
  if (props.songId) {
    themeStore.setSongScope(props.songId, nextScope)
  }
}

async function ensureEditableMod(): Promise<PianoGameThemeMod> {
  const current = activeTheme.value
  if (!current.builtin && !current.id.startsWith('builtin:')) {
    return cloneThemeMod(current)
  }
  const cloned = await themeStore.duplicateTheme(current.id, `${current.name} (Mod)`, !isSongScope.value)
  toast.showSuccess(t('themeStudio.clonedForEditing', { name: cloned.name }))
  if (isSongScope.value && props.songId) {
    themeStore.setSongTheme(props.songId, {
      useSongTheme: true,
      themeId: cloned.id,
      wallpaperOverride: currentSongAssignment.value?.wallpaperOverride ?? null,
      updatedAt: Date.now(),
    })
  }
  return cloneThemeMod(cloned)
}

async function applyDraftChange(mutator: (draft: PianoGameThemeMod) => void) {
  const selectGlobal = !isSongScope.value
  const draft = await ensureEditableMod()
  mutator(draft)
  if (isSongScope.value && props.songId && currentSongAssignment.value?.themeId !== draft.id) {
    themeStore.setSongTheme(props.songId, {
      useSongTheme: true,
      themeId: draft.id,
      wallpaperOverride: currentSongAssignment.value?.wallpaperOverride ?? null,
      updatedAt: Date.now(),
    })
  }
  themeStore.setDraftOverride(draft)
  schedulePersist(draft, selectGlobal)
}

function selectPreset(themeId: string) {
  if (isSongScope.value && props.songId) {
    themeStore.setSongTheme(props.songId, {
      useSongTheme: true,
      themeId,
      wallpaperOverride: currentSongAssignment.value?.wallpaperOverride ?? null,
      updatedAt: Date.now(),
    })
    return
  }
  themeStore.selectGlobalTheme(themeId)
}

function resetSongToGlobal() {
  if (!props.songId) return
  flushPendingDraft()
  scope.value = 'global'
  themeStore.setSongTheme(props.songId, null)
  toast.showSuccess(t('themeStudio.songThemeReset'))
}

async function handleCreateBlank() {
  const mod = await themeStore.createBlankMod(t('themeStudio.newModDefaultName'), activeTheme.value.baseMode)
  toast.showSuccess(t('themeStudio.createdMod', { name: mod.name }))
  activeTab.value = 'css'
}

async function handleDuplicate(themeId: string) {
  const mod = await themeStore.duplicateTheme(themeId)
  toast.showSuccess(t('themeStudio.clonedForEditing', { name: mod.name }))
}

async function handleDelete(theme: PianoGameThemeMod) {
  if (theme.builtin || theme.id.startsWith('builtin:')) return
  const ok = await confirm({
    message: t('themeStudio.deleteConfirm', { name: theme.name }),
    confirmLabel: t('common.delete'),
    cancelLabel: t('common.cancel'),
    tone: 'danger',
  })
  if (!ok) return
  await themeStore.deleteCustomTheme(theme.id)
  toast.showSuccess(t('themeStudio.deletedMod', { name: theme.name }))
}

async function updateWallpaper(patch: Partial<ThemeWallpaperConfig>) {
  const next: ThemeWallpaperConfig = {
    ...activeWallpaper.value,
    ...patch,
  }
  if (isSongScope.value && props.songId) {
    themeStore.setSongWallpaperOverride(props.songId, next)
    return
  }
  await applyDraftChange(draft => {
    draft.wallpaper = next
  })
}

async function setWallpaperKind(kind: WallpaperSourceKind) {
  if (kind === 'none') {
    await updateWallpaper({ kind: 'none', assetId: '', url: '' })
    return
  }
  if (kind === 'youtube') {
    await updateWallpaper({ kind: 'youtube', mediaType: 'youtube' })
    return
  }
  if (kind === 'url') {
    const mediaType = detectWallpaperMediaType(activeWallpaper.value.url ?? '')
    await updateWallpaper({ kind: 'url', mediaType })
    return
  }
  await updateWallpaper({ kind: 'asset' })
}

async function onWallpaperUrlInput(raw: string) {
  const kind = activeWallpaper.value.kind
  if (kind === 'youtube') {
    await updateWallpaper({ kind: 'youtube', mediaType: 'youtube', url: raw })
    return
  }
  const mediaType = detectWallpaperMediaType(raw)
  await updateWallpaper({ kind: 'url', mediaType, url: raw })
}

async function onWallpaperFileChange(event: Event) {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  input.value = ''
  if (!file) return
  try {
    const { assetId, mediaType } = await themeStore.uploadWallpaperAsset(file)
    await updateWallpaper({ kind: 'asset', assetId, mediaType, url: '' })
    toast.showSuccess(t('themeStudio.wallpaperUploaded', { name: file.name }))
  } catch {
    toast.showError(t('themeStudio.wallpaperUploadFailed'))
  }
}

async function onCoverFileChange(event: Event) {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  input.value = ''
  if (!file || !isActiveThemeCustomMod.value) return
  try {
    const { assetId } = await themeStore.uploadImageAsset(file)
    await applyDraftChange(d => {
      d.thumbnail = { kind: 'asset', assetId, builtinPath: '', url: '' }
    })
    toast.showSuccess(t('themeStudio.imageUploaded', { name: file.name }))
  } catch {
    toast.showError(t('themeStudio.imageUploadFailed'))
  }
}

async function clearCustomCover() {
  if (!isActiveThemeCustomMod.value) return
  await applyDraftChange(d => {
    d.thumbnail = { kind: 'none', builtinPath: '', assetId: '', url: '' }
  })
}

async function updateCustomCoverUrl(raw: string) {
  if (!isActiveThemeCustomMod.value) return
  const u = raw.trim()
  await applyDraftChange(d => {
    d.thumbnail = u
      ? { kind: 'url', url: u, assetId: '', builtinPath: '' }
      : { kind: 'none', url: '', assetId: '', builtinPath: '' }
  })
}

async function onOverlayFileChange(target: 'notes' | 'keyboard', event: Event) {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  input.value = ''
  if (!file) return
  try {
    const { assetId } = await themeStore.uploadImageAsset(file)
    await applyDraftChange(d => {
      const slot = target === 'notes' ? d.notes.overlayImage : d.keyboard.overlayImage
      slot.kind = 'asset'
      slot.assetId = assetId
      slot.url = ''
    })
    toast.showSuccess(t('themeStudio.imageUploaded', { name: file.name }))
  } catch {
    toast.showError(t('themeStudio.imageUploadFailed'))
  }
}

function setSheetMode(mode: SheetThemeMode) {
  void applyDraftChange(d => {
    d.sheet.mode = mode
    if (mode === 'light') {
      Object.assign(d.sheet, SHEET_THEME_PRESETS.light)
    } else if (mode === 'dark') {
      Object.assign(d.sheet, SHEET_THEME_PRESETS.dark)
    }
  })
}

function setCssVariable(key: string, value: string) {
  void applyDraftChange(draft => {
    draft.cssVariables[key] = value
  })
}

function onCustomCssInput(event: Event) {
  const value = (event.target as HTMLTextAreaElement).value
  void applyDraftChange(draft => {
    draft.customCss = value
  })
}

function appendSnippet(css: string) {
  void applyDraftChange(draft => {
    draft.customCss = draft.customCss.trim()
      ? `${draft.customCss}\n\n${css}`
      : css
  })
}

function handleCssKeyDown(event: KeyboardEvent) {
  if (event.key !== 'Tab') return
  event.preventDefault()
  const el = event.target as HTMLTextAreaElement
  const start = el.selectionStart
  const end = el.selectionEnd
  const next = `${el.value.slice(0, start)}  ${el.value.slice(end)}`
  el.value = next
  el.selectionStart = el.selectionEnd = start + 2
  onCustomCssInput(event)
}

function triggerImportFile() {
  importInputRef.value?.click()
}

async function onImportFileChange(event: Event) {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  input.value = ''
  if (!file) return
  try {
    const text = await file.text()
    const imported = await themeStore.importThemeFromText(text, file.name)
    toast.showSuccess(t('themeStudio.importSuccess', { name: imported.name }))
  } catch {
    toast.showError(t('themeStudio.importFailed'))
  }
}

async function handleExport() {
  try {
    const json = await themeStore.exportThemeToJson(activeTheme.value.id, embedImageOnExport.value)
    const slug = activeTheme.value.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'theme'
    const blob = new Blob([json], { type: 'application/json;charset=utf-8' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = `${slug}.pgtheme.json`
    a.click()
    window.setTimeout(() => URL.revokeObjectURL(url), 1000)
    toast.showSuccess(t('themeStudio.exportSuccess'))
  } catch {
    toast.showError(t('themeStudio.exportFailed'))
  }
}

async function handleCopyJson() {
  try {
    const json = await themeStore.exportThemeToJson(activeTheme.value.id, embedImageOnExport.value)
    await navigator.clipboard.writeText(json)
    toast.showSuccess(t('themeStudio.copySuccess'))
  } catch {
    toast.showError(t('themeStudio.copyFailed'))
  }
}

async function handleApplyPastedJson() {
  if (!pasteText.value.trim()) return
  try {
    const imported = await themeStore.importThemeFromText(pasteText.value, 'pasted.pgtheme.json')
    pasteText.value = ''
    showPasteBox.value = false
    toast.showSuccess(t('themeStudio.importSuccess', { name: imported.name }))
  } catch {
    toast.showError(t('themeStudio.importFailed'))
  }
}

onBeforeUnmount(() => {
  for (const key of subscribedKeys) {
    unsubscribeThemeImage(key, onThumbReady)
  }
  subscribedKeys.clear()
  flushPendingDraft()
})
</script>

<template>
  <div class="theme-studio" :class="{ compact }">
    <div v-if="songId" class="scope-bar">
      <div class="scope-pills">
        <button
          type="button"
          class="scope-pill"
          :class="{ active: scope === 'global' }"
          @click="switchScope('global')"
        >
          <i class="fa-solid fa-globe" aria-hidden="true" />
          <span>{{ t('themeStudio.scopeGlobal') }}</span>
        </button>
        <button
          type="button"
          class="scope-pill"
          :class="{ active: scope === 'song' }"
          @click="switchScope('song')"
        >
          <i class="fa-solid fa-music" aria-hidden="true" />
          <span>{{ t('themeStudio.scopeSong') }}</span>
        </button>
      </div>
      <button
        v-if="scope === 'song' && currentSongAssignment"
        type="button"
        class="scope-reset-btn"
        @click="resetSongToGlobal"
      >
        {{ t('themeStudio.resetToGlobal') }}
      </button>
    </div>

    <div class="studio-tabs" role="tablist">
      <button
        v-for="tab in (['presets', 'wallpaper', 'notes', 'keyboard', 'sheet', 'css'] as StudioTab[])"
        :key="tab"
        type="button"
        role="tab"
        :aria-selected="activeTab === tab"
        class="studio-tab"
        :class="{ active: activeTab === tab }"
        @click="activeTab = tab"
      >
        <i
          :class="{
            'fa-solid fa-swatchbook': tab === 'presets',
            'fa-solid fa-image': tab === 'wallpaper',
            'fa-solid fa-wand-magic-sparkles': tab === 'notes',
            'fa-solid fa-keyboard': tab === 'keyboard',
            'fa-solid fa-file-audio': tab === 'sheet',
            'fa-solid fa-code': tab === 'css',
          }"
          aria-hidden="true"
        />
        <span>{{ t(`themeStudio.tab_${tab}`) }}</span>
      </button>
    </div>

    <!-- PRESETS TAB -->
    <div v-show="activeTab === 'presets'" class="studio-pane">
      <div class="preset-grid">
        <div
          v-for="theme in themeStore.allThemes"
          :key="theme.id"
          class="preset-card"
          :class="{ active: (isSongScope ? (currentSongAssignment?.themeId ?? themeStore.globalTheme.id) : themeStore.globalTheme.id) === theme.id }"
          @click="selectPreset(theme.id)"
        >
          <div class="preset-swatch" :style="{ background: theme.stage.rollBackground }">
            <img
              v-if="resolveThumbnailUrl(theme)"
              :src="resolveThumbnailUrl(theme)"
              :alt="theme.name"
              class="preset-cover-img"
              loading="lazy"
            />
            <div class="preset-scrim" />
            <span class="swatch-accent" :style="{ background: theme.previewAccent }" />
            <span v-if="theme.stage.ambientParticles !== 'none'" class="swatch-badge">
              {{ t(`themeStudio.ambient_${theme.stage.ambientParticles}`) }}
            </span>
          </div>
          <div class="preset-meta">
            <strong class="preset-name">{{ theme.name }}</strong>
            <span class="preset-sub">{{ theme.builtin ? t('themeStudio.builtinLabel') : (theme.author || t('themeStudio.customModLabel')) }}</span>
          </div>
          <div class="preset-actions" @click.stop>
            <button type="button" class="mini-icon-btn" :title="t('themeStudio.duplicate')" @click="handleDuplicate(theme.id)">
              <i class="fa-solid fa-copy" aria-hidden="true" />
            </button>
            <button v-if="!theme.builtin" type="button" class="mini-icon-btn danger" :title="t('common.delete')" @click="handleDelete(theme)">
              <i class="fa-solid fa-trash" aria-hidden="true" />
            </button>
          </div>
        </div>
      </div>

      <div v-if="isActiveThemeCustomMod" class="section-box">
        <span class="field-label">{{ t('themeStudio.coverImage') }}</span>
        <div class="action-row">
          <BaseButton variant="secondary" size="sm" @click="coverInputRef?.click()">
            <i class="fa-solid fa-upload" /> {{ t('themeStudio.chooseCoverImage') }}
          </BaseButton>
          <BaseButton
            v-if="activeTheme.thumbnail.kind !== 'none'"
            variant="secondary"
            size="sm"
            @click="clearCustomCover"
          >
            {{ t('themeStudio.clearImage') }}
          </BaseButton>
        </div>
        <BaseInput
          :model-value="activeTheme.thumbnail.kind === 'url' ? (activeTheme.thumbnail.url ?? '') : ''"
          :placeholder="t('themeStudio.coverUrlPlaceholder')"
          @update:model-value="updateCustomCoverUrl(String($event))"
        />
      </div>

      <div class="action-row">
        <BaseButton variant="secondary" size="sm" @click="handleCreateBlank">
          <i class="fa-solid fa-plus" /> {{ t('themeStudio.newMod') }}
        </BaseButton>
        <BaseButton variant="secondary" size="sm" @click="triggerImportFile">
          <i class="fa-solid fa-file-import" /> {{ t('themeStudio.importFile') }}
        </BaseButton>
        <BaseButton variant="secondary" size="sm" @click="handleExport">
          <i class="fa-solid fa-file-export" /> {{ t('themeStudio.exportFile') }}
        </BaseButton>
      </div>
    </div>

    <!-- WALLPAPER TAB -->
    <div v-show="activeTab === 'wallpaper'" class="studio-pane">
      <div class="field-group">
        <span class="field-label">{{ t('themeStudio.wallpaperSource') }}</span>
        <div class="pill-row">
          <button
            v-for="kind in (['none', 'asset', 'url', 'youtube'] as WallpaperSourceKind[])"
            :key="kind"
            type="button"
            class="source-pill"
            :class="{ active: activeWallpaper.kind === kind }"
            @click="setWallpaperKind(kind)"
          >
            {{ t(`themeStudio.source_${kind}`) }}
          </button>
        </div>
      </div>

      <div v-if="activeWallpaper.kind === 'asset'" class="field-group">
        <BaseButton variant="secondary" size="sm" @click="wallpaperInputRef?.click()">
          <i class="fa-solid fa-upload" /> {{ t('themeStudio.chooseWallpaperFile') }}
        </BaseButton>
        <span class="field-hint">{{ t('themeStudio.wallpaperFileHint') }}</span>
      </div>

      <div v-if="activeWallpaper.kind === 'url' || activeWallpaper.kind === 'youtube'" class="field-group">
        <span class="field-label">{{ activeWallpaper.kind === 'youtube' ? t('themeStudio.youtubeUrlLabel') : t('themeStudio.directUrlLabel') }}</span>
        <BaseInput
          :model-value="activeWallpaper.url ?? ''"
          :placeholder="activeWallpaper.kind === 'youtube' ? 'https://www.youtube.com/watch?v=...' : 'https://.../wallpaper.mp4'"
          @update:model-value="onWallpaperUrlInput(String($event))"
        />
        <span v-if="activeWallpaper.kind === 'youtube'" class="field-hint" :class="{ ok: parsedYoutubeId }">
          {{ parsedYoutubeId ? t('themeStudio.youtubeReady', { id: parsedYoutubeId }) : t('themeStudio.youtubeInvalid') }}
        </span>
      </div>

      <template v-if="activeWallpaper.kind !== 'none'">
        <div class="slider-row">
          <div class="slider-top">
            <span>{{ t('themeStudio.opacity') }}</span>
            <span>{{ Math.round(activeWallpaper.opacity * 100) }}%</span>
          </div>
          <BaseSlider class="compact" :min="0" :max="100" :step="5" :model-value="Math.round(activeWallpaper.opacity * 100)" @update:model-value="updateWallpaper({ opacity: $event / 100 })" />
        </div>

        <div class="slider-row">
          <div class="slider-top">
            <span>{{ t('themeStudio.blur') }}</span>
            <span>{{ activeWallpaper.blurPx }}px</span>
          </div>
          <BaseSlider class="compact" :min="0" :max="24" :step="1" :model-value="activeWallpaper.blurPx" @update:model-value="updateWallpaper({ blurPx: $event })" />
        </div>

        <div class="slider-row">
          <div class="slider-top">
            <span>{{ t('themeStudio.brightness') }}</span>
            <span>{{ Math.round(activeWallpaper.brightness * 100) }}%</span>
          </div>
          <BaseSlider class="compact" :min="20" :max="150" :step="5" :model-value="Math.round(activeWallpaper.brightness * 100)" @update:model-value="updateWallpaper({ brightness: $event / 100 })" />
        </div>

        <div class="field-row">
          <span class="field-label">{{ t('themeStudio.fitMode') }}</span>
          <BaseSelect :model-value="activeWallpaper.fit" @update:model-value="updateWallpaper({ fit: $event as WallpaperFit })">
            <option value="cover">{{ t('themeStudio.fitCover') }}</option>
            <option value="contain">{{ t('themeStudio.fitContain') }}</option>
          </BaseSelect>
        </div>

        <div class="field-row">
          <span class="field-label">{{ t('themeStudio.dimOverlay') }}</span>
          <BaseInput :model-value="activeWallpaper.dimOverlay" placeholder="rgba(10, 14, 24, 0.35)" @update:model-value="updateWallpaper({ dimOverlay: String($event) })" />
        </div>
      </template>
    </div>

    <!-- FALLING NOTES & STAGE TAB -->
    <div v-show="activeTab === 'notes'" class="studio-pane">
      <div v-if="activeTheme.builtin" class="builtin-banner">
        <span>{{ t('themeStudio.editingBuiltinHint') }}</span>
      </div>

      <div class="field-group">
        <span class="field-label">{{ t('themeStudio.noteStyle') }}</span>
        <div class="style-chip-grid">
          <button
            v-for="st in FALLING_NOTE_STYLES"
            :key="st"
            type="button"
            class="source-pill"
            :class="{ active: activeTheme.notes.style === st }"
            @click="applyDraftChange(d => { d.notes.style = st as FallingNoteStyleKind })"
          >
            {{ t(`themeStudio.noteStyle_${st}`) }}
          </button>
        </div>
      </div>

      <div class="slider-row">
        <div class="slider-top">
          <span>{{ t('themeStudio.cornerRadius') }}</span>
          <span>{{ activeTheme.notes.cornerRadius }}px</span>
        </div>
        <BaseSlider class="compact" :min="0" :max="12" :step="1" :model-value="activeTheme.notes.cornerRadius" @update:model-value="applyDraftChange(d => { d.notes.cornerRadius = $event; d.stage.noteCornerRadius = $event })" />
      </div>

      <div class="slider-row">
        <div class="slider-top">
          <span>{{ t('themeStudio.opacity') }}</span>
          <span>{{ Math.round(activeTheme.notes.opacity * 100) }}%</span>
        </div>
        <BaseSlider class="compact" :min="25" :max="100" :step="5" :model-value="Math.round(activeTheme.notes.opacity * 100)" @update:model-value="applyDraftChange(d => { d.notes.opacity = $event / 100 })" />
      </div>

      <div class="slider-row">
        <div class="slider-top">
          <span>{{ t('themeStudio.glowIntensity') }}</span>
          <span>{{ Math.round(activeTheme.notes.glowIntensity * 100) }}%</span>
        </div>
        <BaseSlider class="compact" :min="0" :max="150" :step="5" :model-value="Math.round(activeTheme.notes.glowIntensity * 100)" @update:model-value="applyDraftChange(d => { d.notes.glowIntensity = $event / 100 })" />
      </div>

      <div class="color-grid">
        <label class="color-item">
          <span>{{ t('themeStudio.noteTintColor') }}</span>
          <input type="color" :value="colorPickerValue(activeTheme.notes.colorTint, '#ffffff')" @input="applyDraftChange(d => { d.notes.colorTint = ($event.target as HTMLInputElement).value })" />
        </label>
        <label class="color-item">
          <span>{{ t('themeStudio.borderColor') }}</span>
          <input type="color" :value="colorPickerValue(activeTheme.notes.borderColor, '#ffffff')" @input="applyDraftChange(d => { d.notes.borderColor = ($event.target as HTMLInputElement).value })" />
        </label>
      </div>

      <div class="slider-row">
        <div class="slider-top">
          <span>{{ t('themeStudio.tintStrength') }}</span>
          <span>{{ Math.round(activeTheme.notes.tintStrength * 100) }}%</span>
        </div>
        <BaseSlider class="compact" :min="0" :max="100" :step="5" :model-value="Math.round(activeTheme.notes.tintStrength * 100)" @update:model-value="applyDraftChange(d => { d.notes.tintStrength = $event / 100 })" />
      </div>

      <div class="slider-row">
        <div class="slider-top">
          <span>{{ t('themeStudio.borderWidth') }}</span>
          <span>{{ activeTheme.notes.borderWidth }}px</span>
        </div>
        <BaseSlider class="compact" :min="0" :max="3" :step="0.5" :model-value="activeTheme.notes.borderWidth" @update:model-value="applyDraftChange(d => { d.notes.borderWidth = $event })" />
      </div>

      <div class="section-box">
        <div class="field-row">
          <span class="field-label">{{ t('themeStudio.surfacePattern') }}</span>
          <BaseSelect
            :model-value="activeTheme.notes.pattern"
            @update:model-value="applyDraftChange(d => { d.notes.pattern = $event as SurfacePatternKind })"
          >
            <option v-for="p in SURFACE_PATTERN_KINDS" :key="p" :value="p">
              {{ t(`themeStudio.pattern_${p}`) }}
            </option>
          </BaseSelect>
        </div>
        <template v-if="activeTheme.notes.pattern !== 'none'">
          <div class="color-grid">
            <label class="color-item">
              <span>{{ t('themeStudio.patternColor') }}</span>
              <input type="color" :value="colorPickerValue(activeTheme.notes.patternColor, '#ffffff')" @input="applyDraftChange(d => { d.notes.patternColor = ($event.target as HTMLInputElement).value })" />
            </label>
          </div>
          <div class="slider-row">
            <div class="slider-top">
              <span>{{ t('themeStudio.patternOpacity') }}</span>
              <span>{{ Math.round(activeTheme.notes.patternOpacity * 100) }}%</span>
            </div>
            <BaseSlider class="compact" :min="0" :max="100" :step="5" :model-value="Math.round(activeTheme.notes.patternOpacity * 100)" @update:model-value="applyDraftChange(d => { d.notes.patternOpacity = $event / 100 })" />
          </div>
        </template>
      </div>

      <div class="section-box">
        <span class="field-label">{{ t('themeStudio.imageOverlay') }}</span>
        <div class="action-row">
          <BaseButton variant="secondary" size="sm" @click="noteOverlayInputRef?.click()">
            <i class="fa-solid fa-upload" /> {{ t('themeStudio.chooseOverlayImage') }}
          </BaseButton>
          <BaseButton
            v-if="activeTheme.notes.overlayImage.kind !== 'none'"
            variant="secondary"
            size="sm"
            @click="applyDraftChange(d => { d.notes.overlayImage.kind = 'none'; d.notes.overlayImage.assetId = ''; d.notes.overlayImage.url = '' })"
          >
            {{ t('themeStudio.clearImage') }}
          </BaseButton>
        </div>
        <BaseInput
          :model-value="activeTheme.notes.overlayImage.kind === 'url' ? (activeTheme.notes.overlayImage.url ?? '') : ''"
          :placeholder="t('themeStudio.overlayUrlPlaceholder')"
          @update:model-value="applyDraftChange(d => { const u = String($event).trim(); d.notes.overlayImage.kind = u ? 'url' : 'none'; d.notes.overlayImage.url = u; d.notes.overlayImage.assetId = '' })"
        />
        <div v-if="activeTheme.notes.overlayImage.kind !== 'none'" class="slider-row">
          <div class="slider-top">
            <span>{{ t('themeStudio.opacity') }}</span>
            <span>{{ Math.round(activeTheme.notes.overlayImage.opacity * 100) }}%</span>
          </div>
          <BaseSlider class="compact" :min="0" :max="100" :step="5" :model-value="Math.round(activeTheme.notes.overlayImage.opacity * 100)" @update:model-value="applyDraftChange(d => { d.notes.overlayImage.opacity = $event / 100 })" />
        </div>
      </div>

      <div class="section-box">
        <div class="field-group">
          <span class="field-label">{{ t('themeStudio.rollBackground') }}</span>
          <BaseInput
            :model-value="activeTheme.stage.rollBackground"
            placeholder="#303030 or linear-gradient(...)"
            @update:model-value="applyDraftChange(d => { d.stage.rollBackground = String($event) })"
          />
        </div>

        <div class="field-row">
          <span class="field-label">{{ t('themeStudio.ambientParticles') }}</span>
          <BaseSelect
            :model-value="activeTheme.stage.ambientParticles"
            @update:model-value="applyDraftChange(d => { d.stage.ambientParticles = $event as AmbientParticleKind })"
          >
            <option v-for="opt in ambientOptions" :key="opt.value" :value="opt.value">
              {{ t(opt.labelKey) }}
            </option>
          </BaseSelect>
        </div>

        <div class="color-grid">
          <label class="color-item">
            <span>{{ t('themeStudio.hitLineActive') }}</span>
            <input type="color" :value="colorPickerValue(activeTheme.stage.hitLineActiveColor, '#707070')" @input="applyDraftChange(d => { d.stage.hitLineActiveColor = ($event.target as HTMLInputElement).value })" />
          </label>
          <label class="color-item">
            <span>{{ t('themeStudio.hitLineStopped') }}</span>
            <input type="color" :value="colorPickerValue(activeTheme.stage.hitLineStoppedColor, '#8b2020')" @input="applyDraftChange(d => { d.stage.hitLineStoppedColor = ($event.target as HTMLInputElement).value })" />
          </label>
          <label class="color-item">
            <span>{{ t('themeStudio.sparkCore') }}</span>
            <input type="color" :value="colorPickerValue(activeTheme.stage.impactColors[0], '#fff4bf')" @input="applyDraftChange(d => { d.stage.impactColors[0] = ($event.target as HTMLInputElement).value })" />
          </label>
          <label class="color-item">
            <span>{{ t('themeStudio.sparkMid') }}</span>
            <input type="color" :value="colorPickerValue(activeTheme.stage.impactColors[1], '#ffd166')" @input="applyDraftChange(d => { d.stage.impactColors[1] = ($event.target as HTMLInputElement).value })" />
          </label>
          <label class="color-item">
            <span>{{ t('themeStudio.sparkEdge') }}</span>
            <input type="color" :value="colorPickerValue(activeTheme.stage.impactColors[2], '#ffb703')" @input="applyDraftChange(d => { d.stage.impactColors[2] = ($event.target as HTMLInputElement).value })" />
          </label>
          <label class="color-item">
            <span>{{ t('themeStudio.noteLabelColor') }}</span>
            <input type="color" :value="colorPickerValue(activeTheme.stage.noteLabelColor, '#ffffff')" @input="applyDraftChange(d => { d.stage.noteLabelColor = ($event.target as HTMLInputElement).value })" />
          </label>
        </div>

        <div class="field-row">
          <span class="field-label">{{ t('themeStudio.noteLabelFont') }}</span>
          <BaseInput
            :model-value="activeTheme.stage.noteLabelFontFamily"
            placeholder="sans-serif"
            @update:model-value="applyDraftChange(d => { d.stage.noteLabelFontFamily = String($event) })"
          />
        </div>
        <div class="field-row">
          <span class="field-label">{{ t('themeStudio.noteLabelEffect') }}</span>
          <BaseSelect
            :aria-label="t('themeStudio.noteLabelEffect')"
            :model-value="activeTheme.stage.noteLabelEffect"
            @update:model-value="applyDraftChange(d => { d.stage.noteLabelEffect = $event as 'none' | 'shadow' | 'glow' })"
          >
            <option value="none">{{ t('dialogs.off') }}</option>
            <option value="shadow">{{ t('themeStudio.effect_shadow') }}</option>
            <option value="glow">{{ t('themeStudio.effect_glow') }}</option>
          </BaseSelect>
        </div>
        <template v-if="activeTheme.stage.noteLabelEffect !== 'none'">
          <label class="color-item">
            <span>{{ t('themeStudio.noteLabelEffectColor') }}</span>
            <input type="color" :value="colorPickerValue(activeTheme.stage.noteLabelEffectColor, '#000000')" @input="applyDraftChange(d => { d.stage.noteLabelEffectColor = ($event.target as HTMLInputElement).value })" />
          </label>
          <label class="slider-row">
            <div class="slider-top">
              <span>{{ t(activeTheme.stage.noteLabelEffect === 'shadow' ? 'themeStudio.noteLabelShadowDepth' : 'themeStudio.glowIntensity') }}</span>
              <span>{{ Math.round(activeTheme.stage.noteLabelEffectStrength * 100) }}%</span>
            </div>
            <BaseSlider
              class="compact"
              :min="0" :max="100" :step="5"
              :model-value="Math.round(activeTheme.stage.noteLabelEffectStrength * 100)"
              @update:model-value="applyDraftChange(d => { d.stage.noteLabelEffectStrength = $event / 100 })"
            />
          </label>
        </template>

        <div class="field-row">
          <span class="field-label">{{ t('themeStudio.gridMeasureColor') }}</span>
          <BaseInput
            :model-value="activeTheme.stage.gridMeasureColor"
            placeholder="rgba(255,255,255,0.12)"
            @update:model-value="applyDraftChange(d => { d.stage.gridMeasureColor = String($event) })"
          />
        </div>
      </div>
    </div>

    <!-- KEYBOARD TAB -->
    <div v-show="activeTab === 'keyboard'" class="studio-pane">
      <div v-if="activeTheme.builtin" class="builtin-banner">
        <span>{{ t('themeStudio.editingBuiltinHint') }}</span>
      </div>

      <label class="slider-row">
        <div class="slider-top"><span>{{ t('themeStudio.tab_keyboard') }} / {{ t('themeStudio.opacity') }}</span><span>{{ Math.round(activeTheme.keyboard.opacity * 100) }}%</span></div>
        <BaseSlider class="compact" :min="0" :max="100" :step="5" :model-value="Math.round(activeTheme.keyboard.opacity * 100)" @update:model-value="applyDraftChange(d => { d.keyboard.opacity = $event / 100 })" />
      </label>
      <div class="color-grid">
        <label class="color-item">
          <span>{{ t('themeStudio.whiteKeyTop') }}</span>
          <input type="color" :value="colorPickerValue(activeTheme.keyboard.whiteKeyTopColor, '#f7f7f3')" @input="applyDraftChange(d => { d.keyboard.whiteKeyTopColor = ($event.target as HTMLInputElement).value })" />
        </label>
        <label class="color-item">
          <span>{{ t('themeStudio.whiteKeyBottom') }}</span>
          <input type="color" :value="colorPickerValue(activeTheme.keyboard.whiteKeyBottomColor, '#d7d8d2')" @input="applyDraftChange(d => { d.keyboard.whiteKeyBottomColor = ($event.target as HTMLInputElement).value })" />
        </label>
        <label class="color-item">
          <span>{{ t('themeStudio.whiteKeyBorder') }}</span>
          <input type="color" :value="colorPickerValue(activeTheme.keyboard.whiteKeyBorderColor, '#000000')" @input="applyDraftChange(d => { d.keyboard.whiteKeyBorderColor = ($event.target as HTMLInputElement).value })" />
        </label>
        <label class="color-item">
          <span>{{ t('themeStudio.whiteLabelColor') }}</span>
          <input type="color" :value="colorPickerValue(activeTheme.keyboard.whiteLabelColor, '#111111')" @input="applyDraftChange(d => { d.keyboard.whiteLabelColor = ($event.target as HTMLInputElement).value })" />
        </label>
      </div>

      <div class="toggle-row">
        <div class="toggle-copy">
          <strong>{{ t('themeStudio.customBlackKeys') }}</strong>
          <span>{{ t('themeStudio.customBlackKeysDesc') }}</span>
        </div>
        <BaseToggle
          :model-value="activeTheme.keyboard.useCustomBlackKeyColors"
          @update:model-value="applyDraftChange(d => { d.keyboard.useCustomBlackKeyColors = $event })"
        />
      </div>

      <div class="color-grid">
        <label v-if="activeTheme.keyboard.useCustomBlackKeyColors" class="color-item">
          <span>{{ t('themeStudio.blackKeyTop') }}</span>
          <input type="color" :value="colorPickerValue(activeTheme.keyboard.blackKeyTopColor, '#303030')" @input="applyDraftChange(d => { d.keyboard.blackKeyTopColor = ($event.target as HTMLInputElement).value })" />
        </label>
        <label v-if="activeTheme.keyboard.useCustomBlackKeyColors" class="color-item">
          <span>{{ t('themeStudio.blackKeyBottom') }}</span>
          <input type="color" :value="colorPickerValue(activeTheme.keyboard.blackKeyBottomColor, '#050505')" @input="applyDraftChange(d => { d.keyboard.blackKeyBottomColor = ($event.target as HTMLInputElement).value })" />
        </label>
        <label class="color-item">
          <span>{{ t('themeStudio.blackLabelColor') }}</span>
          <input type="color" :value="colorPickerValue(activeTheme.keyboard.blackLabelColor, '#f5f5f5')" @input="applyDraftChange(d => { d.keyboard.blackLabelColor = ($event.target as HTMLInputElement).value })" />
        </label>
      </div>

      <div class="toggle-row">
        <div class="toggle-copy">
          <strong>{{ t('themeStudio.activeKeyGlow') }}</strong>
        </div>
        <BaseToggle
          :model-value="activeTheme.keyboard.activeKeyGlow"
          @update:model-value="applyDraftChange(d => { d.keyboard.activeKeyGlow = $event })"
        />
      </div>

      <div class="section-box">
        <div class="field-row">
          <span class="field-label">{{ t('themeStudio.surfacePattern') }}</span>
          <BaseSelect
            :model-value="activeTheme.keyboard.pattern"
            @update:model-value="applyDraftChange(d => { d.keyboard.pattern = $event as SurfacePatternKind })"
          >
            <option v-for="p in SURFACE_PATTERN_KINDS" :key="p" :value="p">
              {{ t(`themeStudio.pattern_${p}`) }}
            </option>
          </BaseSelect>
        </div>
        <template v-if="activeTheme.keyboard.pattern !== 'none'">
          <div class="color-grid">
            <label class="color-item">
              <span>{{ t('themeStudio.patternColor') }}</span>
              <input type="color" :value="colorPickerValue(activeTheme.keyboard.patternColor, '#64748b')" @input="applyDraftChange(d => { d.keyboard.patternColor = ($event.target as HTMLInputElement).value })" />
            </label>
          </div>
          <div class="slider-row">
            <div class="slider-top">
              <span>{{ t('themeStudio.patternOpacity') }}</span>
              <span>{{ Math.round(activeTheme.keyboard.patternOpacity * 100) }}%</span>
            </div>
            <BaseSlider class="compact" :min="0" :max="100" :step="5" :model-value="Math.round(activeTheme.keyboard.patternOpacity * 100)" @update:model-value="applyDraftChange(d => { d.keyboard.patternOpacity = $event / 100 })" />
          </div>
        </template>
      </div>

      <div class="section-box">
        <span class="field-label">{{ t('themeStudio.imageOverlay') }}</span>
        <div class="action-row">
          <BaseButton variant="secondary" size="sm" @click="kbOverlayInputRef?.click()">
            <i class="fa-solid fa-upload" /> {{ t('themeStudio.chooseOverlayImage') }}
          </BaseButton>
          <BaseButton
            v-if="activeTheme.keyboard.overlayImage.kind !== 'none'"
            variant="secondary"
            size="sm"
            @click="applyDraftChange(d => { d.keyboard.overlayImage.kind = 'none'; d.keyboard.overlayImage.assetId = ''; d.keyboard.overlayImage.url = '' })"
          >
            {{ t('themeStudio.clearImage') }}
          </BaseButton>
        </div>
        <BaseInput
          :model-value="activeTheme.keyboard.overlayImage.kind === 'url' ? (activeTheme.keyboard.overlayImage.url ?? '') : ''"
          :placeholder="t('themeStudio.overlayUrlPlaceholder')"
          @update:model-value="applyDraftChange(d => { const u = String($event).trim(); d.keyboard.overlayImage.kind = u ? 'url' : 'none'; d.keyboard.overlayImage.url = u; d.keyboard.overlayImage.assetId = '' })"
        />
        <div v-if="activeTheme.keyboard.overlayImage.kind !== 'none'" class="slider-row">
          <div class="slider-top">
            <span>{{ t('themeStudio.opacity') }}</span>
            <span>{{ Math.round(activeTheme.keyboard.overlayImage.opacity * 100) }}%</span>
          </div>
          <BaseSlider class="compact" :min="0" :max="100" :step="5" :model-value="Math.round(activeTheme.keyboard.overlayImage.opacity * 100)" @update:model-value="applyDraftChange(d => { d.keyboard.overlayImage.opacity = $event / 100 })" />
        </div>
      </div>
    </div>

    <!-- SHEET MUSIC TAB -->
    <div v-show="activeTab === 'sheet'" class="studio-pane">
      <div v-if="activeTheme.builtin" class="builtin-banner">
        <span>{{ t('themeStudio.editingBuiltinHint') }}</span>
      </div>

      <div class="field-group">
        <span class="field-label">{{ t('themeStudio.sheetMode') }}</span>
        <div class="pill-row">
          <button
            v-for="mode in (['light', 'dark', 'custom'] as SheetThemeMode[])"
            :key="mode"
            type="button"
            class="source-pill"
            :class="{ active: activeTheme.sheet.mode === mode }"
            @click="setSheetMode(mode)"
          >
            {{ t(`themeStudio.sheetMode_${mode}`) }}
          </button>
        </div>
      </div>

      <label class="slider-row">
        <div class="slider-top"><span>{{ t('themeStudio.sheetBackground') }} / {{ t('themeStudio.opacity') }}</span><span>{{ Math.round(activeTheme.sheet.backgroundOpacity * 100) }}%</span></div>
        <BaseSlider class="compact" :min="0" :max="100" :step="5" :model-value="Math.round(activeTheme.sheet.backgroundOpacity * 100)" @update:model-value="applyDraftChange(d => { d.sheet.backgroundOpacity = $event / 100 })" />
      </label>
      <div
        class="sheet-mini-card"
        :style="{
          background: activeTheme.sheet.mode === 'dark' ? SHEET_THEME_PRESETS.dark.backgroundColor : activeTheme.sheet.mode === 'light' ? SHEET_THEME_PRESETS.light.backgroundColor : activeTheme.sheet.backgroundColor,
          color: activeTheme.sheet.mode === 'dark' ? SHEET_THEME_PRESETS.dark.inkColor : activeTheme.sheet.mode === 'light' ? SHEET_THEME_PRESETS.light.inkColor : activeTheme.sheet.inkColor,
        }"
      >
        <span class="sheet-clef">𝄞</span>
        <span class="sheet-sample-note" :style="{ color: activeTheme.sheet.mode === 'dark' ? SHEET_THEME_PRESETS.dark.activeNoteColor : activeTheme.sheet.mode === 'light' ? SHEET_THEME_PRESETS.light.activeNoteColor : activeTheme.sheet.activeNoteColor }">♪ ♫</span>
        <span class="sheet-sample-text">{{ t('themeStudio.sheetSampleText') }}</span>
      </div>

      <template v-if="activeTheme.sheet.mode === 'custom'">
        <div class="color-grid">
          <label class="color-item">
            <span>{{ t('themeStudio.sheetBackground') }}</span>
            <input type="color" :value="colorPickerValue(activeTheme.sheet.backgroundColor, '#f8fafc')" @input="applyDraftChange(d => { d.sheet.backgroundColor = ($event.target as HTMLInputElement).value })" />
          </label>
          <label class="color-item">
            <span>{{ t('themeStudio.sheetInk') }}</span>
            <input type="color" :value="colorPickerValue(activeTheme.sheet.inkColor, '#111827')" @input="applyDraftChange(d => { d.sheet.inkColor = ($event.target as HTMLInputElement).value })" />
          </label>
          <label class="color-item">
            <span>{{ t('themeStudio.sheetActiveNote') }}</span>
            <input type="color" :value="colorPickerValue(activeTheme.sheet.activeNoteColor, '#0b84d8')" @input="applyDraftChange(d => { d.sheet.activeNoteColor = ($event.target as HTMLInputElement).value })" />
          </label>
        </div>

        <div class="field-group">
          <span class="field-label">{{ t('themeStudio.sheetMeasureHighlight') }}</span>
          <BaseInput
            :model-value="activeTheme.sheet.measureHighlightColor"
            placeholder="rgba(78, 183, 235, 0.22)"
            @update:model-value="applyDraftChange(d => { d.sheet.measureHighlightColor = String($event) })"
          />
        </div>
      </template>
    </div>

    <!-- CSS MOD TAB -->
    <div v-show="activeTab === 'css'" class="studio-pane">
      <div class="toggle-row">
        <div class="toggle-copy">
          <strong>{{ t('themeStudio.enableCustomCss') }}</strong>
          <span>{{ t('themeStudio.enableCustomCssDesc') }}</span>
        </div>
        <BaseToggle
          :model-value="settings.themeCustomCssEnabled"
          @update:model-value="themeStore.setCustomCssEnabled($event)"
        />
      </div>

      <div class="meta-grid">
        <div class="field-group">
          <span class="field-label">{{ t('themeStudio.modName') }}</span>
          <BaseInput
            :model-value="activeTheme.name"
            @update:model-value="applyDraftChange(d => { d.name = String($event) })"
          />
        </div>
        <div class="field-group">
          <span class="field-label">{{ t('themeStudio.modAuthor') }}</span>
          <BaseInput
            :model-value="activeTheme.author"
            placeholder="Your name"
            @update:model-value="applyDraftChange(d => { d.author = String($event) })"
          />
        </div>
      </div>

      <div class="field-group">
        <span class="field-label">{{ t('themeStudio.cssVariables') }}</span>
        <div class="color-grid">
          <label v-for="preset in CSS_VARIABLE_PRESETS.slice(0, 8)" :key="preset.key" class="color-item">
            <span class="var-label" :title="preset.key">{{ preset.label }}</span>
            <input
              type="color"
              :value="colorPickerValue(getCssVarValue(preset.key, preset.defaultDark, preset.defaultLight), preset.defaultDark)"
              @input="setCssVariable(preset.key, ($event.target as HTMLInputElement).value)"
            />
          </label>
        </div>
      </div>

      <div class="field-group">
        <span class="field-label">{{ t('themeStudio.snippets') }}</span>
        <div class="snippet-row">
          <button
            v-for="snip in CSS_MOD_SNIPPETS"
            :key="snip.id"
            type="button"
            class="snippet-chip"
            @click="appendSnippet(snip.css)"
          >
            + {{ snip.label }}
          </button>
        </div>
      </div>

      <div class="field-group">
        <span class="field-label">{{ t('themeStudio.customCssEditor') }}</span>
        <textarea
          class="css-editor"
          :aria-label="t('themeStudio.customCssEditor')"
          spellcheck="false"
          :value="activeTheme.customCss"
          :placeholder="t('themeStudio.customCssPlaceholder')"
          @input="onCustomCssInput"
          @keydown="handleCssKeyDown"
        />
      </div>

      <label class="embed-check">
        <input v-model="embedImageOnExport" type="checkbox" />
        <span>{{ t('themeStudio.embedImageOnExport') }}</span>
      </label>

      <div class="action-row">
        <BaseButton variant="secondary" size="sm" @click="triggerImportFile">
          <i class="fa-solid fa-file-import" /> {{ t('themeStudio.importFile') }}
        </BaseButton>
        <BaseButton variant="secondary" size="sm" @click="handleExport">
          <i class="fa-solid fa-file-export" /> {{ t('themeStudio.exportFile') }}
        </BaseButton>
        <BaseButton variant="secondary" size="sm" @click="handleCopyJson">
          <i class="fa-solid fa-copy" /> {{ t('themeStudio.copyJson') }}
        </BaseButton>
        <BaseButton variant="secondary" size="sm" @click="showPasteBox = !showPasteBox">
          <i class="fa-solid fa-paste" /> {{ t('themeStudio.pasteJson') }}
        </BaseButton>
      </div>

      <div v-if="showPasteBox" class="paste-box">
        <textarea
          v-model="pasteText"
          class="css-editor paste-area"
          spellcheck="false"
          :placeholder="t('themeStudio.pasteJsonPlaceholder')"
        />
        <div class="action-row">
          <BaseButton variant="primary" size="sm" @click="handleApplyPastedJson">
            {{ t('themeStudio.applyImport') }}
          </BaseButton>
          <BaseButton variant="secondary" size="sm" @click="showPasteBox = false">
            {{ t('common.cancel') }}
          </BaseButton>
        </div>
      </div>
    </div>

    <input
      ref="importInputRef"
      type="file"
      accept=".json,.pgtheme.json,.css,application/json,text/css"
      hidden
      @change="onImportFileChange"
    />
    <input
      ref="wallpaperInputRef"
      type="file"
      accept="image/*,video/mp4,video/webm,video/ogg"
      hidden
      @change="onWallpaperFileChange"
    />
    <input
      ref="coverInputRef"
      type="file"
      accept="image/*"
      hidden
      @change="onCoverFileChange"
    />
    <input
      ref="noteOverlayInputRef"
      type="file"
      accept="image/*"
      hidden
      @change="onOverlayFileChange('notes', $event)"
    />
    <input
      ref="kbOverlayInputRef"
      type="file"
      accept="image/*"
      hidden
      @change="onOverlayFileChange('keyboard', $event)"
    />
  </div>
</template>

<style scoped>
.theme-studio {
  display: flex;
  flex-direction: column;
  gap: 12px;
  color: var(--color-text-primary);
}

.scope-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 6px;
  border-radius: 10px;
  background: var(--color-bg-secondary);
  border: 1px solid var(--color-border-default);
}

.scope-pills {
  display: flex;
  gap: 6px;
}

.scope-pill {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 6px 10px;
  border-radius: 7px;
  border: 1px solid transparent;
  background: transparent;
  color: var(--color-text-primary);
  font-size: 0.78rem;
  font-weight: 600;
  cursor: pointer;
}

.scope-pill.active {
  background: var(--color-accent-blue);
  border-color: var(--color-accent-blue);
  color: var(--color-accent-blue-text, #ffffff);
}

.scope-reset-btn {
  border: none;
  background: transparent;
  color: var(--color-accent-amber);
  font-size: 0.74rem;
  font-weight: 600;
  cursor: pointer;
  text-decoration: underline;
}

.studio-tabs {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 6px;
}

.theme-studio:not(.compact) .studio-tabs {
  grid-template-columns: repeat(6, minmax(0, 1fr));
}

.studio-tab {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  padding: 8px 6px;
  border-radius: 8px;
  border: 1px solid var(--color-border-default);
  background: var(--color-bg-secondary);
  color: var(--color-text-primary);
  font-size: 0.75rem;
  font-weight: 600;
  cursor: pointer;
  transition: all 0.15s ease;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.studio-tab.active {
  background: var(--color-btn-primary-bg);
  border-color: transparent;
  color: var(--color-btn-primary-text, #ffffff);
}

.studio-pane {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.preset-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(156px, 1fr));
  gap: 10px;
}

.theme-studio.compact .preset-grid {
  grid-template-columns: repeat(2, minmax(0, 1fr));
}

.preset-card {
  position: relative;
  display: flex;
  flex-direction: column;
  border-radius: 10px;
  overflow: hidden;
  border: 2px solid var(--color-border-default);
  background: var(--color-bg-card);
  color: var(--color-text-primary);
  cursor: pointer;
  transition: border-color 0.15s ease, transform 0.12s ease;
}

.preset-card:hover {
  transform: translateY(-1px);
  border-color: var(--color-border-strong);
}

.preset-card.active {
  border-color: var(--color-accent-amber);
  box-shadow: 0 0 0 1px var(--color-accent-amber);
}

.preset-swatch {
  position: relative;
  height: 82px;
  overflow: hidden;
}

.preset-cover-img {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
}

.preset-scrim {
  position: absolute;
  inset: 0;
  background: linear-gradient(180deg, rgba(0, 0, 0, 0.04) 0%, rgba(0, 0, 0, 0.56) 100%);
  pointer-events: none;
}

.swatch-accent {
  position: absolute;
  left: 8px;
  bottom: 8px;
  width: 24px;
  height: 5px;
  border-radius: 999px;
  box-shadow: 0 1px 4px rgba(0, 0, 0, 0.55);
}

.swatch-badge {
  position: absolute;
  right: 6px;
  top: 6px;
  padding: 2px 6px;
  border-radius: 999px;
  font-size: 0.62rem;
  font-weight: 700;
  background: rgba(0, 0, 0, 0.6);
  color: #f8fafc;
  backdrop-filter: blur(4px);
}

.preset-meta {
  display: flex;
  flex-direction: column;
  padding: 7px 8px;
  gap: 2px;
}

.preset-name {
  font-size: 0.78rem;
  color: var(--color-text-primary);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.preset-sub {
  font-size: 0.68rem;
  color: var(--color-text-secondary);
}

.preset-actions {
  position: absolute;
  top: 5px;
  left: 5px;
  display: flex;
  gap: 4px;
  opacity: 0;
  transition: opacity 0.15s ease;
}

.preset-card:hover .preset-actions,
.preset-card.active .preset-actions {
  opacity: 1;
}

.mini-icon-btn {
  width: 22px;
  height: 22px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border-radius: 5px;
  border: none;
  background: rgba(0, 0, 0, 0.65);
  color: #f8fafc;
  font-size: 0.65rem;
  cursor: pointer;
}

.mini-icon-btn.danger:hover {
  background: #dc2626;
}

.section-box {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 10px;
  border-radius: 10px;
  border: 1px solid var(--color-border-default);
  background: var(--color-bg-secondary);
}

.field-group {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.field-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
}

.field-label {
  font-size: 0.78rem;
  font-weight: 600;
  color: var(--color-text-primary);
}

.field-hint {
  font-size: 0.72rem;
  color: var(--color-text-secondary);
}

.field-hint.ok {
  color: var(--color-success);
}

.pill-row {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.style-chip-grid {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 6px;
}

.source-pill {
  padding: 6px 8px;
  border-radius: 8px;
  border: 1px solid var(--color-border-default);
  background: var(--color-bg-secondary);
  color: var(--color-text-primary);
  font-size: 0.73rem;
  font-weight: 600;
  cursor: pointer;
  text-align: center;
}

.source-pill.active {
  background: var(--color-accent-blue);
  border-color: var(--color-accent-blue);
  color: var(--color-accent-blue-text, #ffffff);
}

.slider-row {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.slider-top {
  display: flex;
  justify-content: space-between;
  font-size: 0.76rem;
  color: var(--color-text-primary);
}

.builtin-banner {
  padding: 8px 10px;
  border-radius: 8px;
  font-size: 0.74rem;
  background: var(--color-bg-secondary);
  border: 1px solid var(--color-accent-amber);
  color: var(--color-accent-amber);
}

.color-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 8px;
}

.color-item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 6px 8px;
  border-radius: 8px;
  border: 1px solid var(--color-border-default);
  background: var(--color-bg-card);
  color: var(--color-text-primary);
  font-size: 0.74rem;
}

.color-item input[type='color'] {
  width: 28px;
  height: 22px;
  border: none;
  padding: 0;
  background: transparent;
  cursor: pointer;
}

.var-label {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.sheet-mini-card {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 12px 14px;
  border-radius: 10px;
  border: 1px solid rgba(0, 0, 0, 0.2);
  font-family: Georgia, serif;
}

.sheet-clef {
  font-size: 1.8rem;
  line-height: 1;
}

.sheet-sample-note {
  font-size: 1.25rem;
  font-weight: 700;
}

.sheet-sample-text {
  font-size: 0.78rem;
  opacity: 0.85;
}

.toggle-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 8px 10px;
  border-radius: 8px;
  border: 1px solid var(--color-border-default);
  background: var(--color-bg-secondary);
}

.toggle-copy {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.toggle-copy strong {
  font-size: 0.78rem;
  color: var(--color-text-primary);
}

.toggle-copy span {
  font-size: 0.7rem;
  color: var(--color-text-secondary);
}

.meta-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 8px;
}

.snippet-row {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.snippet-chip {
  padding: 4px 8px;
  border-radius: 999px;
  border: 1px solid var(--color-accent-blue);
  background: var(--color-bg-secondary);
  color: var(--color-accent-blue);
  font-size: 0.7rem;
  font-weight: 600;
  cursor: pointer;
}

.snippet-chip:hover {
  background: var(--color-accent-blue);
  color: var(--color-accent-blue-text, #ffffff);
}

.css-editor {
  width: 100%;
  min-height: 150px;
  padding: 10px;
  border-radius: 8px;
  border: 1px solid var(--color-border-default, rgba(255, 255, 255, 0.16));
  background: #0d1117;
  color: #e6edf3;
  font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
  font-size: 0.76rem;
  line-height: 1.5;
  resize: vertical;
}

.paste-area {
  min-height: 92px;
}

.paste-box {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.embed-check {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  font-size: 0.74rem;
  cursor: pointer;
}

.action-row {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}
</style>
