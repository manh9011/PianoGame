import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const source = readFileSync('src/components/player/SheetMusicPanel.vue', 'utf8')

test('sheet music zoom can reset accessibly and pinch in both panel modes', () => {
  assert.match(source, /class="sheet-zoom-value"[^>]*:title="t\('sheetMusic\.resetZoom'\)"[^>]*:aria-label="t\('sheetMusic\.resetZoom'\)"[^>]*@click="settings\.setSheetMusicZoomPercent\(100\)"/)
  assert.match(source, /sheetTouchPoints\.size === 2/)
  assert.match(source, /settings\.setSheetMusicZoomPercent\(pinchStartZoom \+ steps \* 10\)/)
  assert.match(source, /@pointercancel="endSheetDrag"/)
  assert.match(source, /@media \(pointer: coarse\)[\s\S]*?width: 44px;[\s\S]*?height: 44px;/)
})
