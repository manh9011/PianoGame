import { loadRenderAssetBlob } from '../storage/renderAssetStore'
import type { ThemeImageOverlayConfig, ThemeThumbnailConfig } from './themeTypes'

export interface ThemeImageSourceKey {
  kind: 'none' | 'builtin' | 'asset' | 'url'
  builtinPath?: string
  assetId?: string
  url?: string
}

interface CacheEntry {
  url: string
  isObjectUrl: boolean
  img: HTMLImageElement | null
  loaded: boolean
  failed: boolean
  promise: Promise<void> | null
}

const entries = new Map<string, CacheEntry>()
const listeners = new Map<string, Set<() => void>>()

export function resolveBuiltinAssetUrl(relativePath?: string): string {
  const clean = (relativePath ?? '').trim().replace(/^\/+/, '')
  if (!clean) return ''
  const base = (typeof import.meta !== 'undefined' && import.meta.env?.BASE_URL) || '/'
  return `${base.endsWith('/') ? base : `${base}/`}${clean}`
}

export function getThemeImageKey(source?: ThemeImageOverlayConfig | ThemeThumbnailConfig | ThemeImageSourceKey | null): string {
  if (!source || source.kind === 'none') return ''
  if (source.kind === 'builtin') {
    const p = 'builtinPath' in source ? (source.builtinPath ?? '') : ''
    return p ? `builtin:${p}` : ''
  }
  if (source.kind === 'asset') {
    return source.assetId ? `asset:${source.assetId}` : ''
  }
  if (source.kind === 'url') {
    return source.url ? `url:${source.url.trim()}` : ''
  }
  return ''
}

function notify(key: string) {
  const set = listeners.get(key)
  if (!set) return
  for (const fn of [...set]) fn()
}

function startLoad(key: string, source: ThemeImageSourceKey): CacheEntry {
  const entry: CacheEntry = {
    url: '',
    isObjectUrl: false,
    img: null,
    loaded: false,
    failed: false,
    promise: null,
  }
  entries.set(key, entry)

  const finishUrl = (url: string, isObjectUrl: boolean) => {
    if (!url) {
      entry.failed = true
      notify(key)
      return
    }
    entry.url = url
    entry.isObjectUrl = isObjectUrl
    if (typeof Image === 'undefined') {
      entry.loaded = true
      notify(key)
      return
    }
    const img = new Image()
    if (!isObjectUrl && /^https?:\/\//i.test(url)) {
      img.crossOrigin = 'anonymous'
    }
    img.onload = () => {
      entry.img = img
      entry.loaded = true
      notify(key)
    }
    img.onerror = () => {
      entry.failed = true
      notify(key)
    }
    img.src = url
  }

  entry.promise = (async () => {
    if (source.kind === 'builtin') {
      finishUrl(resolveBuiltinAssetUrl(source.builtinPath), false)
      return
    }
    if (source.kind === 'url') {
      finishUrl((source.url ?? '').trim(), false)
      return
    }
    if (source.kind === 'asset' && source.assetId) {
      try {
        const blob = await loadRenderAssetBlob(source.assetId)
        if (!blob) {
          entry.failed = true
          notify(key)
          return
        }
        const objUrl = URL.createObjectURL(blob)
        finishUrl(objUrl, true)
      } catch {
        entry.failed = true
        notify(key)
      }
      return
    }
    entry.failed = true
    notify(key)
  })()

  return entry
}

export function getCachedThemeImage(
  source?: ThemeImageOverlayConfig | ThemeThumbnailConfig | ThemeImageSourceKey | null,
  onReady?: () => void,
): { url: string; img: HTMLImageElement | null; key: string; ready: boolean } {
  const key = getThemeImageKey(source)
  if (!key || !source || source.kind === 'none') {
    return { url: '', img: null, key: '', ready: false }
  }

  if (onReady) {
    let set = listeners.get(key)
    if (!set) {
      set = new Set()
      listeners.set(key, set)
    }
    set.add(onReady)
  }

  let entry = entries.get(key)
  if (!entry) {
    entry = startLoad(key, {
      kind: source.kind,
      builtinPath: 'builtinPath' in source ? source.builtinPath : undefined,
      assetId: source.assetId,
      url: source.url,
    })
  }
  return {
    url: entry.url,
    img: entry.loaded && !entry.failed && entry.img && entry.img.naturalWidth > 0 ? entry.img : null,
    key,
    ready: entry.loaded && !entry.failed,
  }
}

export function unsubscribeThemeImage(key: string, onReady: () => void): void {
  const set = listeners.get(key)
  if (!set) return
  set.delete(onReady)
  if (set.size === 0) listeners.delete(key)
}
