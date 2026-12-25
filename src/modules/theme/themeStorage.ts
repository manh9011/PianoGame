import { get, put } from '../storage/indexedDb'
import { normalizeThemeMod } from './themeEngine'
import type { PianoGameThemeMod } from './themeTypes'

const THEME_STORAGE_KEY = 'custom-theme-mods'
const LS_FALLBACK_KEY = 'piano-game:custom-theme-mods'

export async function loadCustomThemeMods(): Promise<PianoGameThemeMod[]> {
  try {
    const record = await get<{ key: string; value: unknown }>('app-state', THEME_STORAGE_KEY)
    const list = Array.isArray(record?.value) ? record.value : []
    return list.map(item => normalizeThemeMod(item)).filter(t => !t.id.startsWith('builtin:'))
  } catch (error) {
    console.warn('[Theme Storage] Fallback to localStorage:', error)
    try {
      const raw = typeof localStorage !== 'undefined' ? localStorage.getItem(LS_FALLBACK_KEY) : null
      const list = raw ? JSON.parse(raw) : []
      return Array.isArray(list) ? list.map(item => normalizeThemeMod(item)).filter(t => !t.id.startsWith('builtin:')) : []
    } catch {
      return []
    }
  }
}

export async function saveCustomThemeMods(mods: readonly PianoGameThemeMod[]): Promise<void> {
  const plain = JSON.parse(JSON.stringify(mods.filter(m => !m.id.startsWith('builtin:'))))
  try {
    await put('app-state', { key: THEME_STORAGE_KEY, value: plain })
  } catch (error) {
    console.error('[Theme Storage] Failed to persist to IndexedDB:', error)
    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.setItem(LS_FALLBACK_KEY, JSON.stringify(plain))
      }
    } catch {
      // ignore quota errors
    }
  }
}
