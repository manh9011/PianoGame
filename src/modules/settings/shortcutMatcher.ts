import type { ShortcutCategory, ShortcutsConfig } from './defaultShortcuts'

export type { ShortcutCategory }

export interface ShortcutMatchOptions {
  categoryPriority?: readonly ShortcutCategory[]
  isCategoryActive?: (category: ShortcutCategory) => boolean
}

export interface ShortcutMatchResult {
  category: ShortcutCategory
  actionName: string
  matchedKey: string
}

const US_SHIFTED_DIGIT_SYMBOLS: Readonly<Record<string, string>> = {
  Digit1: '!',
  Digit2: '@',
  Digit3: '#',
  Digit4: '$',
  Digit5: '%',
}

function pushUnique(list: string[], value: string): void {
  if (value && !list.includes(value)) {
    list.push(value)
  }
}

/**
 * Normalizes a DOM KeyboardEvent into ordered shortcut key candidates.
 *
 * The primary candidate matches the exact modifier+key format saved by
 * SettingsShortcutsView (e.g. `Shift+!`, `Ctrl+Period`, `N`). Fallback
 * candidates allow default bindings that store bare shifted symbols (`!`, `@`,
 * `#`, `$`, `%`, `<`, `>`), literal comma/period, or non-US layout Digit1..5 /
 * Backquote keys to match consistently.
 */
export function normalizeKeyboardShortcutCandidates(
  event: Pick<KeyboardEvent, 'key' | 'code' | 'ctrlKey' | 'altKey' | 'shiftKey' | 'metaKey'>,
): string[] {
  if (['Control', 'Shift', 'Alt', 'Meta'].includes(event.key)) {
    return []
  }

  const modifiers: string[] = []
  if (event.ctrlKey) modifiers.push('Ctrl')
  if (event.altKey) modifiers.push('Alt')
  if (event.shiftKey) modifiers.push('Shift')
  if (event.metaKey) modifiers.push('Meta')

  let keyName = event.key
  if (event.code === 'Space' || keyName === ' ') keyName = 'Space'
  else if (keyName === 'ArrowUp') keyName = 'Up'
  else if (keyName === 'ArrowDown') keyName = 'Down'
  else if (keyName === 'ArrowLeft') keyName = 'Left'
  else if (keyName === 'ArrowRight') keyName = 'Right'
  else if (keyName === 'PageUp') keyName = 'Page Up'
  else if (keyName === 'PageDown') keyName = 'Page Down'
  else if (keyName === 'Backspace') keyName = 'Backspace'
  else if (keyName === 'Enter') keyName = 'Enter'
  else if (keyName === 'Tab') keyName = 'Tab'
  else if (keyName === 'MediaPlayPause') keyName = 'Play/Pause'
  else if (keyName === 'MediaTrackPrevious') keyName = 'Previous Track'
  else if (keyName === 'MediaTrackNext') keyName = 'Next Track'
  else if (keyName === 'BrowserForward') keyName = 'Forward'
  else if (keyName === 'BrowserBack') keyName = 'Back'
  else if (keyName === ',') keyName = 'Comma'
  else if (keyName === '.') keyName = 'Period'
  else if (keyName.length === 1) {
    keyName = keyName.toUpperCase()
  }

  const primaryParts = modifiers.includes(keyName) ? [...modifiers] : [...modifiers, keyName]
  const candidates: string[] = [primaryParts.join('+')]

  if (keyName === 'Comma' || keyName === 'Period') {
    const rawParts = modifiers.includes(event.key) ? [...modifiers] : [...modifiers, event.key]
    pushUnique(candidates, rawParts.join('+'))
  }

  if (event.shiftKey && !event.ctrlKey && !event.altKey && !event.metaKey) {
    if (event.key.length === 1 && !/[A-Za-z0-9]/.test(event.key)) {
      pushUnique(candidates, event.key)
    }
    const shiftedDigit = US_SHIFTED_DIGIT_SYMBOLS[event.code]
    if (shiftedDigit) {
      pushUnique(candidates, shiftedDigit)
    }
  }

  if (!event.ctrlKey && !event.altKey && !event.metaKey && !event.shiftKey && event.code === 'Backquote') {
    pushUnique(candidates, '`')
  }

  return candidates
}

/**
 * Resolves the first matching active shortcut action across categories,
 * honoring optional category priority and active-category gating.
 */
export function resolveShortcutAction(
  config: ShortcutsConfig,
  keyCandidates: readonly string[],
  handlers: Record<string, unknown>,
  options?: ShortcutMatchOptions,
): ShortcutMatchResult | null {
  if (!keyCandidates.length) return null

  const orderedCategories: ShortcutCategory[] = []
  if (options?.categoryPriority) {
    for (const category of options.categoryPriority) {
      if (category in config && !orderedCategories.includes(category)) {
        orderedCategories.push(category)
      }
    }
  }
  for (const key of Object.keys(config)) {
    const category = key as ShortcutCategory
    if (!orderedCategories.includes(category)) {
      orderedCategories.push(category)
    }
  }

  for (const category of orderedCategories) {
    if (options?.isCategoryActive && !options.isCategoryActive(category)) {
      continue
    }
    const categoryActions = config[category]
    if (!categoryActions) continue
    for (const actionName of Object.keys(categoryActions)) {
      if (!handlers[actionName]) continue
      const boundKeys = categoryActions[actionName]
      if (!Array.isArray(boundKeys) || !boundKeys.length) continue
      for (const candidate of keyCandidates) {
        if (boundKeys.includes(candidate)) {
          return { category, actionName, matchedKey: candidate }
        }
      }
    }
  }

  return null
}
