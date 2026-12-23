import test from 'node:test'
import assert from 'node:assert/strict'
import {
  formatMusicXmlPitchLabel,
  isEffectiveFingerHintMode,
  rewriteMusicXmlWithNoteLabels,
} from '../src/modules/sheet/sheetNoteLabels'

test('formatMusicXmlPitchLabel formats english, solfege, scale-number, and custom note names accurately', () => {
  assert.equal(formatMusicXmlPitchLabel('G', -1, 4, 'english'), 'G♭')
  assert.equal(formatMusicXmlPitchLabel('A', -1, 4, 'solfege'), 'La♭')
  assert.equal(formatMusicXmlPitchLabel('D', -1, 5, 'scale-number'), '2♭')
  assert.equal(formatMusicXmlPitchLabel('F', 1, 4, 'english'), 'F♯')
  assert.equal(formatMusicXmlPitchLabel('E', -2, 4, 'english'), 'E𝄫')
  assert.equal(formatMusicXmlPitchLabel('F', 2, 4, 'english'), 'F𝄪')

  const korean7 = { customNamesEnabled: true, customNamesText: '도,레,미,파,솔,라,시' }
  assert.equal(formatMusicXmlPitchLabel('F', 0, 4, 'auto', korean7), '파')
  assert.equal(formatMusicXmlPitchLabel('G', -1, 4, 'auto', korean7), '솔♭')
  assert.equal(formatMusicXmlPitchLabel('A', -1, 4, 'auto', korean7), '라♭')
  assert.equal(formatMusicXmlPitchLabel('B', -1, 4, 'auto', korean7), '시♭')
  assert.equal(formatMusicXmlPitchLabel('D', -1, 5, 'auto', korean7), '레♭')

  const custom12 = { customNamesEnabled: true, customNamesText: 'N0,N1,N2,N3,N4,N5,N6,N7,N8,N9,N10,N11' }
  assert.equal(formatMusicXmlPitchLabel('G', -1, 4, 'auto', custom12), 'N6')
})

test('rewriteMusicXmlWithNoteLabels handles grand-staff placement, ties, rests, and chord deduplication', () => {
  const xml = `
    <score-partwise>
      <part id="P1">
        <measure number="1">
          <attributes><staves>2</staves></attributes>
          <note><rest/><duration>1</duration><staff>1</staff></note>
          <note><pitch><step>C</step><octave>5</octave></pitch><tie type="stop"/><staff>1</staff></note>
          <note><pitch><step>C</step><octave>4</octave></pitch><staff>1</staff></note>
          <note><chord/><pitch><step>E</step><octave>4</octave></pitch><staff>1</staff></note>
          <note><chord/><pitch><step>G</step><octave>4</octave></pitch><staff>1</staff></note>
          <note><chord/><pitch><step>C</step><octave>5</octave></pitch><staff>1</staff></note>
          <note><chord/><pitch><step>D</step><octave>5</octave></pitch><staff>1</staff></note>
          <note><pitch><step>B</step><alter>-1</alter><octave>2</octave></pitch><staff>2</staff></note>
        </measure>
      </part>
    </score-partwise>
  `

  const out = rewriteMusicXmlWithNoteLabels(xml, 'english')
  // Rest and tie-stop untouched
  assert.match(out, /<note><rest\/><duration>1<\/duration><staff>1<\/staff><\/note>/)
  assert.match(out, /<note><pitch><step>C<\/step><octave>5<\/octave><\/pitch><tie type="stop"\/><staff>1<\/staff><\/note>/)

  // Treble chord: ordered descending (D5, C5, G4, E4, C4), capped at 3 distinct labels above
  assert.match(out, /<step>D<\/step><octave>5<\/octave><\/pitch><staff>1<\/staff><notations><technical><fingering placement="above">D<\/fingering><\/technical><\/notations>/)
  assert.match(out, /<step>C<\/step><octave>5<\/octave><\/pitch><staff>1<\/staff><notations><technical><fingering placement="above">C<\/fingering><\/technical><\/notations>/)
  assert.match(out, /<step>G<\/step><octave>4<\/octave><\/pitch><staff>1<\/staff><notations><technical><fingering placement="above">G<\/fingering><\/technical><\/notations>/)
  // Duplicate C4 and 4th distinct E4 skipped
  assert.doesNotMatch(out, /<step>E<\/step><octave>4<\/octave><\/pitch><staff>1<\/staff><notations>/)
  assert.doesNotMatch(out, /<step>C<\/step><octave>4<\/octave><\/pitch><staff>1<\/staff><notations>/)

  // Bass staff placed below with flat glyph
  assert.match(out, /<step>B<\/step><alter>-1<\/alter><octave>2<\/octave><\/pitch><staff>2<\/staff><notations><technical><fingering placement="below">B♭<\/fingering><\/technical><\/notations>/)
})

test('rewriteMusicXmlWithNoteLabels handles multi-part scores with Part 1 above and Part 2 below', () => {
  const xml = `
    <score-partwise>
      <part id="P1"><measure number="1"><note><pitch><step>F</step><octave>4</octave></pitch></note></measure></part>
      <part id="P2"><measure number="1"><note><pitch><step>G</step><alter>-1</alter><octave>3</octave></pitch></note></measure></part>
    </score-partwise>
  `
  const out = rewriteMusicXmlWithNoteLabels(xml, 'solfege')
  assert.match(out, /<fingering placement="above">Fa<\/fingering>/)
  assert.match(out, /<fingering placement="below">Sol♭<\/fingering>/)
})

test('rewriteMusicXmlWithNoteLabels replaces old fingerings, preserves notations/technical, keeps lyric order, and escapes XML', () => {
  const xml = `
    <score-partwise>
      <part id="P1">
        <measure number="1">
          <note>
            <pitch><step>C</step><octave>4</octave></pitch>
            <notations><slur type="start"/><technical><up-bow/><fingering placement="above">3</fingering></technical></notations>
          </note>
          <note>
            <pitch><step>D</step><octave>4</octave></pitch>
            <lyric number="1"><text>la</text></lyric>
          </note>
        </measure>
      </part>
    </score-partwise>
  `
  const custom = { customNamesEnabled: true, customNamesText: 'A&B,<D>,E,F,G,A,B' }
  const out = rewriteMusicXmlWithNoteLabels(xml, 'auto', custom)
  assert.doesNotMatch(out, />3<\/fingering>/)
  assert.match(out, /<slur type="start"\/>/)
  assert.match(out, /<up-bow\/>/)
  assert.match(out, /<fingering placement="above">A&amp;B<\/fingering>/)
  // <notations> injected before <lyric>
  assert.match(out, /<notations><technical><fingering placement="above">&lt;D&gt;<\/fingering><\/technical><\/notations><lyric number="1">/)
})

test('rewriteMusicXmlWithNoteLabels supports finger-hint mode with session notes, visibleFingers filter, and preserves existing XML fingerings', () => {
  const xml = `
    <score-partwise>
      <part id="P1">
        <measure number="1">
          <attributes><divisions>2</divisions><staves>2</staves></attributes>
          <direction><sound tempo="120"/></direction>
          <note><rest/><duration>2</duration><staff>1</staff></note>
          <note><pitch><step>C</step><octave>5</octave></pitch><duration>2</duration><staff>1</staff></note>
          <note><chord/><pitch><step>E</step><octave>4</octave></pitch><duration>2</duration><staff>1</staff></note>
          <note><chord/><pitch><step>G</step><octave>4</octave></pitch><duration>2</duration><staff>1</staff></note>
          <note><chord/><pitch><step>B</step><octave>4</octave></pitch><duration>2</duration><staff>1</staff></note>
          <backup><duration>4</duration></backup>
          <note><pitch><step>C</step><octave>3</octave></pitch><duration>2</duration><staff>2</staff></note>
          <note><pitch><step>C</step><octave>3</octave></pitch><duration>2</duration><tie type="stop"/><staff>2</staff></note>
        </measure>
      </part>
    </score-partwise>
  `

  // When no assigned fingers exist, keep original XML intact
  const xmlWithOrig = xml.replace('<staff>1</staff>', '<staff>1</staff><notations><technical><fingering placement="above">4</fingering></technical></notations>')
  assert.equal(rewriteMusicXmlWithNoteLabels(xmlWithOrig, 'finger-hint', { sessionNotes: [] }), xmlWithOrig)

  // Beat 2 at 120 BPM = 500_000 us
  const out = rewriteMusicXmlWithNoteLabels(xml, 'finger-hint', {
    sessionNotes: [
      { start: 500_000, noteId: 72, hand: 'right', finger: 5 }, // C5
      { start: 500_000, noteId: 71, hand: 'right', finger: 4 }, // B4
      { start: 500_000, noteId: 67, hand: 'right', finger: 2 }, // G4
      { start: 500_000, noteId: 64, hand: 'right', finger: 1 }, // E4
      { start: 0, noteId: 48, hand: 'left', finger: 5 }, // C3
    ],
  })

  // All 4 right-hand fingers injected above (not capped at 3)
  assert.match(out, /<step>C<\/step><octave>5<\/octave><\/pitch><duration>2<\/duration><staff>1<\/staff><notations><technical><fingering placement="above">5<\/fingering>/)
  assert.match(out, /<step>B<\/step><octave>4<\/octave><\/pitch><duration>2<\/duration><staff>1<\/staff><notations><technical><fingering placement="above">4<\/fingering>/)
  assert.match(out, /<step>G<\/step><octave>4<\/octave><\/pitch><duration>2<\/duration><staff>1<\/staff><notations><technical><fingering placement="above">2<\/fingering>/)
  assert.match(out, /<step>E<\/step><octave>4<\/octave><\/pitch><duration>2<\/duration><staff>1<\/staff><notations><technical><fingering placement="above">1<\/fingering>/)
  // Left-hand note injected below; tie-stop skipped
  assert.match(out, /<step>C<\/step><octave>3<\/octave><\/pitch><duration>2<\/duration><staff>2<\/staff><notations><technical><fingering placement="below">5<\/fingering>/)
  assert.match(out, /<tie type="stop"\/><staff>2<\/staff><\/note>/)

  // visibleFingers filter excludes unlisted fingers
  const filtered = rewriteMusicXmlWithNoteLabels(xml, 'finger-hint', {
    sessionNotes: [
      { start: 500_000, noteId: 72, hand: 'right', finger: 5 },
      { start: 500_000, noteId: 64, hand: 'right', finger: 1 },
    ],
    visibleFingers: [1],
  })
  assert.match(filtered, /<fingering placement="above">1<\/fingering>/)
  assert.doesNotMatch(filtered, /<fingering placement="above">5<\/fingering>/)
})

test('auto sheet label mode mirrors noteLabelMode including octaves, virtual-piano, solfege, scale-number, simple, simple-all, and finger-hint', () => {
  assert.equal(isEffectiveFingerHintMode('auto', 'finger-hint'), true)
  assert.equal(isEffectiveFingerHintMode('auto', 'english'), false)
  assert.equal(isEffectiveFingerHintMode('finger-hint', 'english'), true)

  assert.equal(formatMusicXmlPitchLabel('C', 0, 4, 'auto', { noteLabelMode: 'octaves' }), 'C4')
  assert.equal(formatMusicXmlPitchLabel('D', 0, 4, 'auto', { noteLabelMode: 'octaves' }), '')

  assert.equal(formatMusicXmlPitchLabel('C', 0, 4, 'auto', { noteLabelMode: 'virtual-piano' }), 'a')
  assert.equal(formatMusicXmlPitchLabel('C', 1, 4, 'auto', { noteLabelMode: 'virtual-piano' }), 'w')
  assert.equal(formatMusicXmlPitchLabel('C', 0, 2, 'auto', { noteLabelMode: 'virtual-piano' }), '')

  assert.equal(formatMusicXmlPitchLabel('G', -1, 4, 'auto', { noteLabelMode: 'fixed-do' }), 'Sol♭')
  assert.equal(formatMusicXmlPitchLabel('G', 0, 4, 'auto', { noteLabelMode: 'movable-do' }), 'So')
  assert.equal(formatMusicXmlPitchLabel('G', 1, 4, 'auto', { noteLabelMode: 'movable-do' }), '')
  assert.equal(formatMusicXmlPitchLabel('B', 0, 4, 'auto', { noteLabelMode: 'scale-number' }), '7')
  assert.equal(formatMusicXmlPitchLabel('B', -1, 4, 'auto', { noteLabelMode: 'scale-number' }), '')

  const custom7 = { noteLabelMode: 'simple' as const, customNamesEnabled: true, customNamesText: '도,레,미,파,솔,라,시' }
  assert.equal(formatMusicXmlPitchLabel('F', 0, 4, 'auto', custom7), '파')
  assert.equal(formatMusicXmlPitchLabel('F', 1, 4, 'auto', custom7), '')

  const custom7All = { noteLabelMode: 'simple-all' as const, customNamesEnabled: true, customNamesText: '도,레,미,파,솔,라,시' }
  assert.equal(formatMusicXmlPitchLabel('F', 1, 4, 'auto', custom7All), '파♯')

  const custom12Simple = { noteLabelMode: 'simple' as const, customNamesEnabled: true, customNamesText: 'N0,N1,N2,N3,N4,N5,N6,N7,N8,N9,N10,N11' }
  assert.equal(formatMusicXmlPitchLabel('C', 0, 4, 'auto', custom12Simple), 'N0')
  assert.equal(formatMusicXmlPitchLabel('C', 1, 4, 'auto', custom12Simple), '')

  const xml = `
    <score-partwise>
      <part id="P1">
        <measure number="1">
          <attributes><divisions>1</divisions></attributes>
          <note><pitch><step>C</step><octave>4</octave></pitch><duration>1</duration></note>
        </measure>
      </part>
    </score-partwise>
  `
  const autoFingerOut = rewriteMusicXmlWithNoteLabels(xml, 'auto', {
    noteLabelMode: 'finger-hint',
    sessionNotes: [{ start: 0, noteId: 60, hand: 'right', finger: 2 }],
  })
  assert.match(autoFingerOut, /<fingering placement="above">2<\/fingering>/)
})
