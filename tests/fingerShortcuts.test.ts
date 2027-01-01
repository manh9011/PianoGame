import assert from 'node:assert/strict'
import test from 'node:test'
import { DEFAULT_SHORTCUTS } from '../src/modules/settings/defaultShortcuts'
import {
  normalizeKeyboardShortcutCandidates,
  resolveShortcutAction,
} from '../src/modules/settings/shortcutMatcher'

function makeEvent(
  key: string,
  code = '',
  mods: { ctrlKey?: boolean; altKey?: boolean; shiftKey?: boolean; metaKey?: boolean } = {},
) {
  return {
    key,
    code,
    ctrlKey: Boolean(mods.ctrlKey),
    altKey: Boolean(mods.altKey),
    shiftKey: Boolean(mods.shiftKey),
    metaKey: Boolean(mods.metaKey),
  }
}

function buildPlayHandlers(): Record<string, true> {
  return {
    pauseResume: true,
    toggleFingerHintEditingMode: true,
    menuBack: true,
    jumpToBeginningSong: true,
    jumpToBookmark1: true,
    jumpToBookmark2: true,
    jumpToBookmark3: true,
    jumpToBookmark4: true,
    jumpToBookmark5: true,
    jumpToBookmark6: true,
    jumpToBookmark7: true,
    jumpToBookmark8: true,
    jumpToBookmark9: true,
    toggleLeftFinger1: true,
    toggleLeftFinger2: true,
    toggleLeftFinger3: true,
    toggleLeftFinger4: true,
    toggleLeftFinger5: true,
    toggleRightFinger1: true,
    toggleRightFinger2: true,
    toggleRightFinger3: true,
    toggleRightFinger4: true,
    toggleRightFinger5: true,
    removeFingerHint: true,
    walkLoopForward: true,
    walkLoopBackward: true,
    extendLoopEndForward: true,
    previousBookmark: true,
    nextBookmark: true,
  }
}

test('normalizeKeyboardShortcutCandidates handles digits, shifted symbols, Backquote, and Comma/Period', () => {
  assert.deepEqual(normalizeKeyboardShortcutCandidates(makeEvent('1', 'Digit1')), ['1'])
  assert.deepEqual(normalizeKeyboardShortcutCandidates(makeEvent('5', 'Numpad5')), ['5'])
  assert.deepEqual(normalizeKeyboardShortcutCandidates(makeEvent('`', 'Backquote')), ['`'])
  assert.deepEqual(normalizeKeyboardShortcutCandidates(makeEvent('Dead', 'Backquote')), ['Dead', '`'])

  assert.deepEqual(normalizeKeyboardShortcutCandidates(makeEvent('!', 'Digit1', { shiftKey: true })), ['Shift+!', '!'])
  assert.deepEqual(normalizeKeyboardShortcutCandidates(makeEvent('@', 'Digit2', { shiftKey: true })), ['Shift+@', '@'])
  assert.deepEqual(normalizeKeyboardShortcutCandidates(makeEvent('#', 'Digit3', { shiftKey: true })), ['Shift+#', '#'])
  assert.deepEqual(normalizeKeyboardShortcutCandidates(makeEvent('$', 'Digit4', { shiftKey: true })), ['Shift+$', '$'])
  assert.deepEqual(normalizeKeyboardShortcutCandidates(makeEvent('%', 'Digit5', { shiftKey: true })), ['Shift+%', '%'])
  // Non-US keyboard layout Shift+Digit2 producing '"' still carries '@' fallback
  assert.deepEqual(normalizeKeyboardShortcutCandidates(makeEvent('"', 'Digit2', { shiftKey: true })), ['Shift+"', '"', '@'])

  assert.deepEqual(normalizeKeyboardShortcutCandidates(makeEvent(',', 'Comma')), ['Comma', ','])
  assert.deepEqual(normalizeKeyboardShortcutCandidates(makeEvent('.', 'Period', { ctrlKey: true })), ['Ctrl+Period', 'Ctrl+.'])
  assert.deepEqual(normalizeKeyboardShortcutCandidates(makeEvent('>', 'Period', { shiftKey: true })), ['Shift+>', '>'])
  assert.deepEqual(normalizeKeyboardShortcutCandidates(makeEvent('<', 'Comma', { shiftKey: true })), ['Shift+<', '<'])
  assert.deepEqual(normalizeKeyboardShortcutCandidates(makeEvent('Shift', 'ShiftLeft', { shiftKey: true })), [])
})

test('resolveShortcutAction keeps bookmarks active by default when finger editing is closed', () => {
  const handlers = buildPlayHandlers()
  const opts = {
    categoryPriority: [] as const,
    isCategoryActive: (cat: string) => cat !== 'fingerHints',
  }

  assert.equal(resolveShortcutAction(DEFAULT_SHORTCUTS, ['1'], handlers, opts)?.actionName, 'jumpToBeginningSong')
  assert.equal(resolveShortcutAction(DEFAULT_SHORTCUTS, ['2'], handlers, opts)?.actionName, 'jumpToBookmark1')
  assert.equal(resolveShortcutAction(DEFAULT_SHORTCUTS, ['0'], handlers, opts)?.actionName, 'jumpToBookmark9')
  assert.equal(resolveShortcutAction(DEFAULT_SHORTCUTS, ['Shift+!', '!'], handlers, opts), null)
  assert.equal(resolveShortcutAction(DEFAULT_SHORTCUTS, ['`'], handlers, opts), null)
})

test('resolveShortcutAction prioritizes fingerHints over bookmarks when finger editing is active', () => {
  const handlers = buildPlayHandlers()
  const opts = {
    categoryPriority: ['fingerHints'] as const,
    isCategoryActive: () => true,
  }

  // Left hand 1-5
  for (let f = 1; f <= 5; f += 1) {
    const match = resolveShortcutAction(DEFAULT_SHORTCUTS, normalizeKeyboardShortcutCandidates(makeEvent(String(f), `Digit${f}`)), handlers, opts)
    assert.equal(match?.category, 'fingerHints')
    assert.equal(match?.actionName, `toggleLeftFinger${f}`)
  }

  // Right hand 6-0
  const rightDigits = ['6', '7', '8', '9', '0']
  rightDigits.forEach((digit, idx) => {
    const match = resolveShortcutAction(DEFAULT_SHORTCUTS, normalizeKeyboardShortcutCandidates(makeEvent(digit, `Digit${digit}`)), handlers, opts)
    assert.equal(match?.category, 'fingerHints')
    assert.equal(match?.actionName, `toggleRightFinger${idx + 1}`)
  })

  // Right hand Shift+1..5 (!..%)
  const shifted = ['!', '@', '#', '$', '%']
  shifted.forEach((sym, idx) => {
    const match = resolveShortcutAction(DEFAULT_SHORTCUTS, normalizeKeyboardShortcutCandidates(makeEvent(sym, `Digit${idx + 1}`, { shiftKey: true })), handlers, opts)
    assert.equal(match?.category, 'fingerHints')
    assert.equal(match?.actionName, `toggleRightFinger${idx + 1}`)
  })

  // Remove finger hint (`)
  const removeMatch = resolveShortcutAction(DEFAULT_SHORTCUTS, normalizeKeyboardShortcutCandidates(makeEvent('`', 'Backquote')), handlers, opts)
  assert.equal(removeMatch?.category, 'fingerHints')
  assert.equal(removeMatch?.actionName, 'removeFingerHint')

  // Other global/play controls still work while finger editing is active
  assert.equal(resolveShortcutAction(DEFAULT_SHORTCUTS, ['Space'], handlers, opts)?.actionName, 'pauseResume')
  assert.equal(resolveShortcutAction(DEFAULT_SHORTCUTS, ['N'], handlers, opts)?.actionName, 'toggleFingerHintEditingMode')
  assert.equal(resolveShortcutAction(DEFAULT_SHORTCUTS, ['Escape'], handlers, opts)?.actionName, 'menuBack')

  // Shifted loop symbols & Comma/Period bookmarks match defaults
  assert.equal(resolveShortcutAction(DEFAULT_SHORTCUTS, normalizeKeyboardShortcutCandidates(makeEvent('>', 'Period', { shiftKey: true })), handlers, opts)?.actionName, 'walkLoopForward')
  assert.equal(resolveShortcutAction(DEFAULT_SHORTCUTS, normalizeKeyboardShortcutCandidates(makeEvent('<', 'Comma', { shiftKey: true })), handlers, opts)?.actionName, 'walkLoopBackward')
  assert.equal(resolveShortcutAction(DEFAULT_SHORTCUTS, normalizeKeyboardShortcutCandidates(makeEvent('.', 'Period', { ctrlKey: true })), handlers, opts)?.actionName, 'extendLoopEndForward')
  assert.equal(resolveShortcutAction(DEFAULT_SHORTCUTS, normalizeKeyboardShortcutCandidates(makeEvent(',', 'Comma')), handlers, opts)?.actionName, 'previousBookmark')
  assert.equal(resolveShortcutAction(DEFAULT_SHORTCUTS, normalizeKeyboardShortcutCandidates(makeEvent('.', 'Period')), handlers, opts)?.actionName, 'nextBookmark')
})
