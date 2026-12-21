import test from 'node:test'
import assert from 'node:assert/strict'
import { getKeyboardLabel, getNoteLabel, parseCustomNoteNames } from '../src/modules/render/pianoLabels.ts'

test('parseCustomNoteNames expands seven names in white-key pitch-class order', () => {
  assert.deepEqual(parseCustomNoteNames(' C, D, E, F, G, A, B '), ['C', 'C♯', 'D', 'D♯', 'E', 'F', 'F♯', 'G', 'G♯', 'A', 'A♯', 'B'])
})

test('parseCustomNoteNames preserves twelve Unicode tokens after trimming', () => {
  assert.deepEqual(parseCustomNoteNames('До, Ré, Mi, Fa, Sol, La, Si, C♯, Ré♯, Mi♭, F♯, G♭'), ['До', 'Ré', 'Mi', 'Fa', 'Sol', 'La', 'Si', 'C♯', 'Ré♯', 'Mi♭', 'F♯', 'G♭'])
})

test('parseCustomNoteNames rejects empty tokens and wrong token counts', () => {
  assert.equal(parseCustomNoteNames('C,D,E,F,G,A'), null)
  assert.equal(parseCustomNoteNames('C,D,E,F,G,A,B,H'), null)
  assert.equal(parseCustomNoteNames('C,D,,F,G,A,B'), null)
  assert.equal(parseCustomNoteNames('C,D,E,F,G,A,'), null)
})

test('custom names affect simple modes only and simple mode stays white-key-only', () => {
  const names = parseCustomNoteNames('Do,Re,Mi,Fa,Sol,La,Ti')
  assert.equal(getKeyboardLabel('simple', 60, 0, names), 'Do')
  assert.equal(getKeyboardLabel('simple', 61, 0, names), null)
  assert.equal(getKeyboardLabel('simple-all', 61, 0, names), 'Do♯')
  assert.deepEqual(parseCustomNoteNames('Đô,Rê,Mi,Pha,Sol,La,Si')?.slice(0, 6), ['Đô', 'Đô♯', 'Rê', 'Rê♯', 'Mi', 'Pha'])
  assert.equal(parseCustomNoteNames('도,레,미,파,솔,라,시')?.[1], '도♯')
  assert.equal(parseCustomNoteNames('ド,レ,ミ,ファ,ソ,ラ,シ')?.[6], 'ファ♯')
  assert.equal(getKeyboardLabel('simple-all', 60, 0, names), 'Do')
  assert.equal(getKeyboardLabel('english', 60, 0, names), 'C')
  assert.equal(getNoteLabel('finger-hint', 60, 0, 3, undefined, names), '3')
  assert.equal(getKeyboardLabel('simple', 60), 'C')
  assert.equal(getKeyboardLabel('simple-all', 61), 'C♯')
})
