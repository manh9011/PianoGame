import test from 'node:test'
import assert from 'node:assert/strict'
import { createPinia, setActivePinia } from 'pinia'
import { defaultSettings, normalizeSettings } from '../src/modules/settings/userSettings.ts'
import { useToastStore } from '../src/stores/toastStore.ts'

function delay(ms: number) {
  return new Promise(resolve => setTimeout(resolve, ms))
}

test('normalizeSettings defaults midiPianoConflictNoticeEnabled to true and preserves explicit values', () => {
  assert.equal(defaultSettings.midiPianoConflictNoticeEnabled, true)
  assert.equal(normalizeSettings(undefined).midiPianoConflictNoticeEnabled, true)
  assert.equal(normalizeSettings({}).midiPianoConflictNoticeEnabled, true)
  assert.equal(normalizeSettings({ midiPianoConflictNoticeEnabled: true }).midiPianoConflictNoticeEnabled, true)
  assert.equal(normalizeSettings({ midiPianoConflictNoticeEnabled: false }).midiPianoConflictNoticeEnabled, false)
})

test('toastStore showInfo auto-dismisses after the requested duration', async () => {
  setActivePinia(createPinia())
  const toast = useToastStore()

  toast.showInfo('Shortcut conflict notice', true, 25)
  assert.equal(toast.visible, true)
  assert.equal(toast.type, 'info')
  assert.equal(toast.message, 'Shortcut conflict notice')

  await delay(50)
  assert.equal(toast.visible, false)
})

test('toastStore clears pending auto-dismiss timer when a newer toast is shown', async () => {
  setActivePinia(createPinia())
  const toast = useToastStore()

  toast.showInfo('Old info notice', true, 25)
  toast.showLoading('Still loading')
  assert.equal(toast.visible, true)
  assert.equal(toast.type, 'loading')

  await delay(50)
  assert.equal(toast.visible, true)
  assert.equal(toast.type, 'loading')
  assert.equal(toast.message, 'Still loading')
  toast.hide()
})

test('toastStore show with autoDismiss=false stays visible', async () => {
  setActivePinia(createPinia())
  const toast = useToastStore()

  toast.show('Persistent info', 'info', false, 20)
  assert.equal(toast.visible, true)

  await delay(45)
  assert.equal(toast.visible, true)
  toast.hide()
})
