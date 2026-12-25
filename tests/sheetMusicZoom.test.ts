import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const source = readFileSync('src/components/player/SheetMusicPanel.vue', 'utf8')

test('sheet music zoom can reset accessibly and pinch in both panel modes', () => {
  assert.match(source, /class="sheet-zoom-value"[^>]*:title="t\('sheetMusic\.resetZoom'\)"[^>]*:aria-label="t\('sheetMusic\.resetZoom'\)"[^>]*@click="resetPanelSize"/)
  assert.match(source, /sheetTouchPoints\.size === 2/)
  assert.match(source, /settings\.setSheetMusicZoomPercent\(pinchStartZoom \+ steps \* 10\)/)
  assert.match(source, /@pointercancel="endSheetDrag"/)
  assert.match(source, /@media \(pointer: coarse\)[\s\S]*?width: 44px;[\s\S]*?height: 44px;/)
})

test('sheet resize handle is keyboard accessible and separate from sheet gestures', () => {
  const marker = 'class="sheet-resize-handle"'
  const start = source.indexOf(marker)
  assert.notEqual(start, -1)
  const end = source.indexOf('/>', start)
  const handle = source.slice(start, end)
  assert.match(handle, /role="separator"/)
  assert.match(handle, /aria-orientation="horizontal"/)
  assert.match(handle, /@pointerdown\.stop="startPanelResize"/)
  assert.match(handle, /@pointermove\.stop="resizeMove"/)
  assert.match(handle, /@pointercancel\.stop="resizeEnd"/)
  assert.match(handle, /@keydown\.down\.stop\.prevent="adjustPanelHeight\(10\)"/)
  assert.match(handle, /@keydown\.up\.stop\.prevent="adjustPanelHeight\(-10\)"/)
  assert.match(source, /const sheetZoom = computed\(\(\) => previewZoom\.value \?\? settings\.sheetMusicZoomPercent\)/)
  assert.match(source, /setResizePreview\(resizeStartHeight \+ event\.clientY - resizePointerStartY\)/)
  assert.match(source, /settings\.setSheetMusicZoomPercent\(zoom\)/)
  assert.ok(source.includes('class="sheet-score"'))
  assert.match(handle, /@dblclick\.stop="resetPanelSize"/)
  assert.doesNotMatch(handle, /@wheel|handleSheetPointer/)
  assert.match(source, /if \(event\.pointerId !== resizePointerId\) return/)
  assert.match(handle, /@keydown\.enter\.stop\.prevent="resetPanelSize"/)
  assert.match(source, /v-if="!props\.expanded && !loading && !errorMessage && scoreContentHeight > 0"\s+class="sheet-resize-handle"/)
  assert.ok(start > source.indexOf('class="sheet-viewport"'))
})

test('sheet resize derives zoom directly from scoreContentHeight without stale manual height', () => {
  assert.doesNotMatch(source, /manualPanelHeight/)
  assert.match(source, /\(\(height - 4\) \/ scoreContentHeight\.value\) \* 100/)
  assert.match(source, /if \(scoreContentHeight\.value <= 0\) return/)
})

test('sheet zoom reuses the rendered SVG and its original geometry', () => {
  assert.doesNotMatch(source, /rerenderZoom|zoomRerenderTimer|renderedZoom/)
  assert.equal(source.split('toolkit.renderToSVG(').length, 2)
  assert.equal(source.split('toolkit.renderToMIDI(').length, 2)
  assert.ok(source.includes('scale($' + '{sheetScale})'))
  assert.ok(source.includes('scoreContentWidth * sheetScale'))
  const observer = source.slice(source.indexOf('new ResizeObserver'), source.indexOf('resizeObserver.observe('))
  assert.doesNotMatch(observer, /indexStaffHeaders|renderToSVG/)
})

test('sheet resize handle is subtle on mouse devices and always visible on touch-primary devices', () => {
  assert.doesNotMatch(source, /any-pointer:\s*coarse/)
  const touchIdx = source.indexOf('@media (pointer: coarse), (hover: none)')
  const mouseIdx = source.indexOf('@media (hover: hover) and (pointer: fine)')
  assert.notEqual(touchIdx, -1, 'expected touch-primary media query for resize handle')
  assert.notEqual(mouseIdx, -1, 'expected mouse media query for resize handle')
  assert.ok(mouseIdx > touchIdx, 'mouse media query must follow touch media query so hybrid PCs get mouse UX')

  const touchBlock = source.slice(touchIdx, mouseIdx)
  assert.match(touchBlock, /opacity:\s*1;/)

  const mouseBlock = source.slice(mouseIdx, source.indexOf('.sheet-panel.expanded', mouseIdx))
  assert.match(mouseBlock, /opacity:\s*0\.28;/)
  assert.match(mouseBlock, /\.sheet-resize-handle:hover[\s\S]*?opacity:\s*1;/)
})
