import test from 'node:test'
import assert from 'node:assert/strict'
import {
  applyPedalOverrideToMusicXml,
  dedupeMusicXmlMetronomeDirections,
  filterMusicXmlByIncludedTracks,
} from '../src/modules/musicxml/musicXmlSheetTransforms'
import { SheetMusicError } from '../src/modules/sheet/sheetTypes'

const GRAND_STAFF_XML = `<?xml version="1.0" encoding="UTF-8"?>
<score-partwise version="4.0">
  <part-list><score-part id="P1"><part-name>Piano</part-name></score-part></part-list>
  <part id="P1">
    <measure number="1">
      <attributes>
        <divisions>24</divisions>
        <key><fifths>1</fifths></key>
        <time><beats>4</beats><beat-type>4</beat-type></time>
        <staves>2</staves>
        <clef number="1"><sign>G</sign><line>2</line></clef>
        <clef number="2"><sign>F</sign><line>4</line></clef>
      </attributes>
      <direction placement="above"><direction-type><metronome><beat-unit>quarter</beat-unit><per-minute>120</per-minute></metronome></direction-type><sound tempo="120"/><staff>1</staff></direction>
      <direction placement="below"><direction-type><pedal type="start" line="yes"/></direction-type><staff>2</staff></direction>
      <note><pitch><step>C</step><octave>5</octave></pitch><duration>48</duration><voice>1</voice><type>half</type><staff>1</staff></note>
      <note><pitch><step>E</step><octave>5</octave></pitch><duration>48</duration><voice>1</voice><type>half</type><staff>1</staff></note>
      <backup><duration>96</duration></backup>
      <note><pitch><step>C</step><octave>3</octave></pitch><duration>96</duration><voice>5</voice><type>whole</type><staff>2</staff></note>
      <note><chord/><pitch><step>G</step><octave>3</octave></pitch><duration>96</duration><voice>5</voice><type>whole</type><staff>2</staff></note>
    </measure>
    <measure number="2">
      <note><pitch><step>D</step><octave>5</octave></pitch><duration>96</duration><voice>1</voice><type>whole</type><staff>1</staff></note>
      <backup><duration>96</duration></backup>
      <note><rest measure="yes"/><duration>96</duration><voice>5</voice><staff>2</staff></note>
    </measure>
  </part>
</score-partwise>`

const TWO_PART_XML = `<?xml version="1.0" encoding="UTF-8"?>
<score-partwise version="4.0">
  <part-list>
    <part-group type="start" number="1"><group-symbol>brace</group-symbol></part-group>
    <score-part id="P1"><part-name>RH</part-name></score-part>
    <score-part id="P2"><part-name>LH</part-name></score-part>
    <part-group type="stop" number="1"/>
  </part-list>
  <part id="P1">
    <measure number="1">
      <attributes><divisions>24</divisions><key><fifths>0</fifths></key><time><beats>4</beats><beat-type>4</beat-type></time><clef><sign>G</sign><line>2</line></clef></attributes>
      <direction placement="above"><direction-type><metronome><beat-unit>quarter</beat-unit><per-minute>100</per-minute></metronome></direction-type><sound tempo="100"/></direction>
      <note><pitch><step>C</step><octave>5</octave></pitch><duration>96</duration><voice>1</voice><type>whole</type></note>
    </measure>
  </part>
  <part id="P2">
    <measure number="1">
      <attributes><divisions>24</divisions><key><fifths>0</fifths></key><time><beats>4</beats><beat-type>4</beat-type></time><clef><sign>F</sign><line>4</line></clef></attributes>
      <note><pitch><step>C</step><octave>3</octave></pitch><duration>96</duration><voice>1</voice><type>whole</type></note>
    </measure>
  </part>
</score-partwise>`

test('filterMusicXmlByIncludedTracks hides LH staff in single grand-staff part', () => {
  const tracks = [
    { trackId: 0, noteCount: 3 },
    { trackId: 1, noteCount: 2 },
  ]
  const out = filterMusicXmlByIncludedTracks(GRAND_STAFF_XML, tracks, [0])
  assert.doesNotMatch(out, /<staves>/i)
  assert.match(out, /<clef><sign>G<\/sign><line>2<\/line><\/clef>/)
  assert.doesNotMatch(out, /<sign>F<\/sign>/)
  assert.doesNotMatch(out, /<backup>/i)
  assert.doesNotMatch(out, /<step>C<\/step><octave>3<\/octave>/)
  assert.match(out, /<step>C<\/step><octave>5<\/octave>/)
  assert.match(out, /<step>E<\/step><octave>5<\/octave>/)
  assert.match(out, /<step>D<\/step><octave>5<\/octave>/)
})

test('filterMusicXmlByIncludedTracks hides RH staff in single grand-staff part and rescues tempo', () => {
  const tracks = [
    { trackId: 0, noteCount: 3 },
    { trackId: 1, noteCount: 2 },
  ]
  const out = filterMusicXmlByIncludedTracks(GRAND_STAFF_XML, tracks, [1])
  assert.doesNotMatch(out, /<staves>/i)
  assert.match(out, /<clef><sign>F<\/sign><line>4<\/line><\/clef>/)
  assert.doesNotMatch(out, /<sign>G<\/sign>/)
  assert.match(out, /<sound tempo="120"\/>/)
  assert.doesNotMatch(out, /<step>C<\/step><octave>5<\/octave>/)
  assert.match(out, /<step>C<\/step><octave>3<\/octave>/)
  assert.match(out, /<chord\/><pitch><step>G<\/step><octave>3<\/octave><\/pitch>/)
})

test('filterMusicXmlByIncludedTracks hides Part 0 in two-part score, strips orphan part-group, and rescues tempo', () => {
  const tracks = [
    { trackId: 0, noteCount: 1 },
    { trackId: 1, noteCount: 1 },
  ]
  const out = filterMusicXmlByIncludedTracks(TWO_PART_XML, tracks, [1])
  assert.doesNotMatch(out, /id="P1"/)
  assert.doesNotMatch(out, /<part-group/i)
  assert.match(out, /<score-part id="P2">/)
  assert.match(out, /<part id="P2">/)
  assert.match(out, /<sound tempo="100"\/>/)
})

test('filterMusicXmlByIncludedTracks throws noVoices when all tracks are hidden', () => {
  const tracks = [
    { trackId: 0, noteCount: 1 },
    { trackId: 1, noteCount: 1 },
  ]
  assert.throws(
    () => filterMusicXmlByIncludedTracks(TWO_PART_XML, tracks, []),
    (err: unknown) => err instanceof SheetMusicError && err.code === 'noVoices',
  )
})

test('applyPedalOverrideToMusicXml strips old pedals and injects start/change/stop with mid-note offset', () => {
  // At 120 BPM, 1 beat = 500_000 us, 1 measure (4/4) = 2_000_000 us
  const out = applyPedalOverrideToMusicXml(GRAND_STAFF_XML, [
    { timeUs: 0, value: 127 },
    { timeUs: 1_000_000, value: 0 },     // mid-note inside beat 1..2? wait: staff 1 has two half notes (0..1M, 1M..2M)
    { timeUs: 1_000_000, value: 127 },   // legato change right at beat 3
    { timeUs: 2_500_000, value: 0 },     // mid-measure 2 (inside whole note 2M..4M -> offset = 24 divisions!)
  ])

  const pedals = [...out.matchAll(/<direction-type><pedal type="(\w+)" line="yes" sign="no"\/><\/direction-type>(?:<offset>(\d+)<\/offset>)?(<staff>\d+<\/staff>)?/g)]
  assert.equal(pedals.length, 3, `Expected 3 pedal tags, got ${out}`)
  assert.equal(pedals[0][1], 'start')
  assert.equal(pedals[0][3], '<staff>2</staff>')
  assert.equal(pedals[1][1], 'change')
  assert.equal(pedals[2][1], 'stop')
  assert.equal(pedals[2][2], '24')
  assert.equal(pedals[2][3], '<staff>2</staff>')
})

test('combined: hiding LH then applying auto-pedal injects pedal on remaining single staff without <staff>2</staff>', () => {
  const tracks = [
    { trackId: 0, noteCount: 3 },
    { trackId: 1, noteCount: 2 },
  ]
  const filtered = filterMusicXmlByIncludedTracks(GRAND_STAFF_XML, tracks, [0])
  const pedaled = applyPedalOverrideToMusicXml(filtered, [
    { timeUs: 0, value: 127 },
    { timeUs: 2_000_000, value: 0 },
  ])
  assert.match(pedaled, /<pedal type="start" line="yes" sign="no"\/>/)
  assert.match(pedaled, /<pedal type="stop" line="yes" sign="no"\/>/)
  assert.doesNotMatch(pedaled, /<staff>2<\/staff>/)
})

test('dedupeMusicXmlMetronomeDirections collapses duplicate Staff 1 + Staff 2 metronomes while preserving sound tempo', () => {
  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<score-partwise version="4.0">
  <part-list><score-part id="P1"><part-name>Piano</part-name></score-part></part-list>
  <part id="P1">
    <measure number="1">
      <attributes><divisions>24</divisions><key><fifths>0</fifths></key><time><beats>4</beats><beat-type>4</beat-type></time><staves>2</staves></attributes>
      <direction><direction-type><metronome parentheses="no"><beat-unit>quarter</beat-unit><per-minute>119</per-minute></metronome></direction-type><staff>1</staff><sound tempo="119"/></direction>
      <direction><direction-type><metronome parentheses="no"><beat-unit>quarter</beat-unit><per-minute>119</per-minute></metronome></direction-type><staff>2</staff><sound tempo="119"/></direction>
      <note><pitch><step>C</step><octave>5</octave></pitch><duration>96</duration><voice>1</voice><type>whole</type><staff>1</staff></note>
    </measure>
  </part>
</score-partwise>`
  const out = dedupeMusicXmlMetronomeDirections(xml)
  assert.equal((out.match(/<metronome\b/g) || []).length, 1)
  assert.equal((out.match(/<sound tempo="119"\/>/g) || []).length, 2)
})

test('dedupeMusicXmlMetronomeDirections collapses consecutive ±1 BPM jitter while keeping real changes and post-rit return', () => {
  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<score-partwise version="4.0">
  <part-list><score-part id="P1"><part-name>Piano</part-name></score-part></part-list>
  <part id="P1">
    <measure number="1"><attributes><divisions>24</divisions></attributes><direction><direction-type><metronome><beat-unit>quarter</beat-unit><per-minute>80</per-minute></metronome></direction-type><sound tempo="80"/></direction><note><pitch><step>C</step><octave>4</octave></pitch><duration>96</duration><voice>1</voice><type>whole</type></note></measure>
    <measure number="2"><direction><direction-type><metronome><beat-unit>quarter</beat-unit><per-minute>80</per-minute></metronome></direction-type><sound tempo="80"/></direction><note><pitch><step>D</step><octave>4</octave></pitch><duration>96</duration><voice>1</voice><type>whole</type></note></measure>
    <measure number="3"><direction><direction-type><metronome><beat-unit>quarter</beat-unit><per-minute>81</per-minute></metronome></direction-type><sound tempo="81"/></direction><note><pitch><step>E</step><octave>4</octave></pitch><duration>96</duration><voice>1</voice><type>whole</type></note></measure>
    <measure number="4"><direction><direction-type><metronome><beat-unit>quarter</beat-unit><per-minute>131</per-minute></metronome></direction-type><sound tempo="131"/></direction><note><pitch><step>F</step><octave>4</octave></pitch><duration>96</duration><voice>1</voice><type>whole</type></note></measure>
    <measure number="5"><direction><direction-type><words font-style="italic">rit.</words></direction-type><sound tempo="110"/></direction><note><pitch><step>G</step><octave>4</octave></pitch><duration>96</duration><voice>1</voice><type>whole</type></note></measure>
    <measure number="6"><direction><direction-type><metronome><beat-unit>quarter</beat-unit><per-minute>131</per-minute></metronome></direction-type><sound tempo="131"/></direction><note><pitch><step>A</step><octave>4</octave></pitch><duration>96</duration><voice>1</voice><type>whole</type></note></measure>
  </part>
</score-partwise>`
  const out = dedupeMusicXmlMetronomeDirections(xml)
  const bpms = [...out.matchAll(/<per-minute>(\d+)<\/per-minute>/g)].map(m => m[1])
  assert.deepEqual(bpms, ['80', '131', '131'])
})

test('dedupeMusicXmlMetronomeDirections deduplicates matching metronomes across Part 1 and Part 2', () => {
  const out = dedupeMusicXmlMetronomeDirections(
    TWO_PART_XML.replace(
      '<note><pitch><step>C</step><octave>3</octave></pitch>',
      '<direction placement="above"><direction-type><metronome><beat-unit>quarter</beat-unit><per-minute>100</per-minute></metronome></direction-type><sound tempo="100"/></direction><note><pitch><step>C</step><octave>3</octave></pitch>',
    ),
  )
  assert.equal((out.match(/<metronome\b/g) || []).length, 1)
  assert.equal((out.match(/<sound tempo="100"\/>/g) || []).length, 2)
})

test('filterMusicXmlByIncludedTracks preserves left/right repeat barlines and relocates Staff 1 navigation marks when RH is hidden', () => {
  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<score-partwise version="4.0">
  <part-list><score-part id="P1"><part-name>Piano</part-name></score-part></part-list>
  <part id="P1">
    <measure number="1">
      <attributes>
        <divisions>24</divisions>
        <key><fifths>0</fifths></key>
        <time><beats>4</beats><beat-type>4</beat-type></time>
        <staves>2</staves>
        <clef number="1"><sign>G</sign><line>2</line></clef>
        <clef number="2"><sign>F</sign><line>4</line></clef>
      </attributes>
      <barline location="left"><bar-style>heavy-light</bar-style><repeat direction="forward"/></barline>
      <direction><direction-type><segno/></direction-type><sound segno="S1"/><staff>1</staff></direction>
      <note><pitch><step>C</step><octave>5</octave></pitch><duration>96</duration><voice>1</voice><type>whole</type><staff>1</staff></note>
      <backup><duration>96</duration></backup>
      <note><pitch><step>C</step><octave>3</octave></pitch><duration>96</duration><voice>5</voice><type>whole</type><staff>2</staff></note>
    </measure>
    <measure number="2">
      <barline location="left"><ending number="1" type="start"/></barline>
      <note><pitch><step>D</step><octave>5</octave></pitch><duration>96</duration><voice>1</voice><type>whole</type><staff>1</staff></note>
      <direction><direction-type><words>To Coda</words></direction-type><sound tocoda="C1"/><staff>1</staff></direction>
      <backup><duration>96</duration></backup>
      <note><pitch><step>D</step><octave>3</octave></pitch><duration>96</duration><voice>5</voice><type>whole</type><staff>2</staff></note>
      <barline location="right"><bar-style>light-heavy</bar-style><ending number="1" type="stop"/><repeat direction="backward"/></barline>
    </measure>
    <measure number="3">
      <direction><direction-type><coda/></direction-type><sound coda="C1"/><staff>1</staff></direction>
      <note><pitch><step>E</step><octave>5</octave></pitch><duration>96</duration><voice>1</voice><type>whole</type><staff>1</staff></note>
      <direction><direction-type><words>D.S. al Coda</words></direction-type><sound dalsegno="S1"/><staff>1</staff></direction>
      <direction><direction-type><words>Fine</words></direction-type><sound fine="yes"/><staff>1</staff></direction>
      <backup><duration>96</duration></backup>
      <note><pitch><step>E</step><octave>3</octave></pitch><duration>96</duration><voice>5</voice><type>whole</type><staff>2</staff></note>
    </measure>
  </part>
</score-partwise>`

  const out = filterMusicXmlByIncludedTracks(xml, [
    { trackId: 0, noteCount: 3 },
    { trackId: 1, noteCount: 3 },
  ], [1])

  const m1 = out.match(/<measure number="1">([\s\S]*?)<\/measure>/)![1]
  const m2 = out.match(/<measure number="2">([\s\S]*?)<\/measure>/)![1]
  const m3 = out.match(/<measure number="3">([\s\S]*?)<\/measure>/)![1]

  // Left barlines must appear BEFORE <note>
  assert.ok(m1.indexOf('<barline location="left">') < m1.indexOf('<note>'))
  assert.ok(m2.indexOf('<barline location="left">') < m2.indexOf('<note>'))
  assert.match(m1, /<repeat direction="forward"\/>/)
  assert.match(m1, /<segno\/>/)
  assert.match(m2, /<ending number="1" type="start"\/>/)
  assert.match(m2, /<ending number="1" type="stop"\/>/)
  assert.match(m2, /<repeat direction="backward"\/>/)
  assert.match(m2, /To Coda/)
  assert.match(m2, /<sound tocoda="C1"\/>/)
  assert.match(m3, /<coda\/>/)
  assert.match(m3, /D\.S\. al Coda/)
  assert.match(m3, /<sound dalsegno="S1"\/>/)
  assert.match(m3, /Fine/)
  assert.match(m3, /<sound fine="yes"\/>/)
  assert.doesNotMatch(out, /<staff>\d+<\/staff>/)
  assert.match(out, /placement="above"/)
})

test('filterMusicXmlByIncludedTracks rescues P1 repeat/volta/D.C. markings into P2 without duplicating existing repeat', () => {
  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<score-partwise version="4.0">
  <part-list>
    <part-group type="start" number="1"><group-symbol>brace</group-symbol></part-group>
    <score-part id="P1"><part-name>RH</part-name></score-part>
    <score-part id="P2"><part-name>LH</part-name></score-part>
    <part-group type="stop" number="1"/>
  </part-list>
  <part id="P1">
    <measure number="1">
      <attributes><divisions>24</divisions><key><fifths>0</fifths></key><time><beats>4</beats><beat-type>4</beat-type></time><clef><sign>G</sign><line>2</line></clef></attributes>
      <barline location="left"><bar-style>heavy-light</bar-style><repeat direction="forward"/></barline>
      <direction><direction-type><segno/></direction-type><sound segno="S1"/></direction>
      <note><pitch><step>C</step><octave>5</octave></pitch><duration>96</duration><voice>1</voice><type>whole</type></note>
    </measure>
    <measure number="2">
      <barline location="left"><ending number="1" type="start"/></barline>
      <note><pitch><step>D</step><octave>5</octave></pitch><duration>96</duration><voice>1</voice><type>whole</type></note>
      <barline location="right"><bar-style>light-heavy</bar-style><ending number="1" type="stop"/><repeat direction="backward"/></barline>
    </measure>
    <measure number="3">
      <barline location="left"><ending number="2" type="start"/></barline>
      <note><pitch><step>E</step><octave>5</octave></pitch><duration>96</duration><voice>1</voice><type>whole</type></note>
      <direction><direction-type><words>D.C. al Fine</words></direction-type><sound dacapo="yes"/></direction>
      <barline location="right"><bar-style>light-heavy</bar-style><ending number="2" type="discontinue"/></barline>
    </measure>
  </part>
  <part id="P2">
    <measure number="1">
      <attributes><divisions>24</divisions><key><fifths>0</fifths></key><time><beats>4</beats><beat-type>4</beat-type></time><clef><sign>F</sign><line>4</line></clef></attributes>
      <note><pitch><step>C</step><octave>3</octave></pitch><duration>96</duration><voice>1</voice><type>whole</type></note>
    </measure>
    <measure number="2">
      <note><pitch><step>D</step><octave>3</octave></pitch><duration>96</duration><voice>1</voice><type>whole</type></note>
      <barline location="right"><repeat direction="backward"/></barline>
    </measure>
    <measure number="3">
      <note><pitch><step>E</step><octave>3</octave></pitch><duration>96</duration><voice>1</voice><type>whole</type></note>
    </measure>
  </part>
</score-partwise>`

  const out = filterMusicXmlByIncludedTracks(xml, [
    { trackId: 0, noteCount: 3 },
    { trackId: 1, noteCount: 3 },
  ], [1])

  assert.doesNotMatch(out, /id="P1"/)
  const m1 = out.match(/<measure number="1">([\s\S]*?)<\/measure>/)![1]
  const m2 = out.match(/<measure number="2">([\s\S]*?)<\/measure>/)![1]
  const m3 = out.match(/<measure number="3">([\s\S]*?)<\/measure>/)![1]

  assert.match(m1, /<barline location="left"><bar-style>heavy-light<\/bar-style><repeat direction="forward"\/><\/barline>/)
  assert.match(m1, /<segno\/>/)
  assert.match(m2, /<ending number="1" type="start"\/>/)
  // Existing repeat in P2 m2 must NOT be duplicated, and <ending> must precede <repeat>
  assert.equal((m2.match(/<repeat\b/g) || []).length, 1)
  assert.ok(m2.indexOf('<ending number="1" type="stop"/>') < m2.indexOf('<repeat direction="backward"/>'))
  assert.match(m3, /<ending number="2" type="start"\/>/)
  assert.match(m3, /D\.C\. al Fine/)
  assert.ok(m3.indexOf('D.C. al Fine') < m3.indexOf('<barline location="right">'))
})

test('filterMusicXmlByIncludedTracks rescues repeat and D.S. markings from a hidden middle part (P2) into P1 without duplicates', () => {
  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<score-partwise version="4.0">
  <part-list>
    <score-part id="P1"><part-name>Melody</part-name></score-part>
    <score-part id="P2"><part-name>Harmony</part-name></score-part>
    <score-part id="P3"><part-name>Bass</part-name></score-part>
  </part-list>
  <part id="P1">
    <measure number="1">
      <attributes><divisions>24</divisions><clef><sign>G</sign><line>2</line></clef></attributes>
      <direction><direction-type><segno/></direction-type><sound segno="S1"/></direction>
      <note><pitch><step>C</step><octave>5</octave></pitch><duration>96</duration><voice>1</voice><type>whole</type></note>
    </measure>
  </part>
  <part id="P2">
    <measure number="1">
      <attributes><divisions>24</divisions><clef><sign>G</sign><line>2</line></clef></attributes>
      <barline location="left"><ending number="1" type="start"/></barline>
      <direction><direction-type><segno/></direction-type><sound segno="S1"/></direction>
      <note><pitch><step>E</step><octave>4</octave></pitch><duration>96</duration><voice>1</voice><type>whole</type></note>
      <direction><direction-type><words>D.S. al Fine</words></direction-type><sound dalsegno="S1"/></direction>
    </measure>
  </part>
  <part id="P3">
    <measure number="1">
      <attributes><divisions>24</divisions><clef><sign>F</sign><line>4</line></clef></attributes>
      <note><pitch><step>C</step><octave>3</octave></pitch><duration>96</duration><voice>1</voice><type>whole</type></note>
    </measure>
  </part>
</score-partwise>`

  const out = filterMusicXmlByIncludedTracks(xml, [
    { trackId: 0, noteCount: 1 },
    { trackId: 1, noteCount: 1 },
    { trackId: 2, noteCount: 1 },
  ], [0, 2])

  const p1 = out.match(/<part id="P1">([\s\S]*?)<\/part>/)![1]
  assert.equal((p1.match(/<segno\/>/g) || []).length, 1)
  assert.match(p1, /<ending number="1" type="start"\/>/)
  assert.match(p1, /D\.S\. al Fine/)
  assert.match(p1, /<sound dalsegno="S1"\/>/)
})

test('filterMusicXmlByIncludedTracks rescues marks from 1-staff background part P1 into 2-staff Piano part P2 with staff=1 in DTD order', () => {
  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<score-partwise version="4.0">
  <part-list>
    <score-part id="P1"><part-name>Vocal</part-name></score-part>
    <score-part id="P2"><part-name>Piano</part-name></score-part>
  </part-list>
  <part id="P1">
    <measure number="1">
      <attributes><divisions>24</divisions><clef><sign>G</sign><line>2</line></clef></attributes>
      <barline location="left"><bar-style>heavy-light</bar-style><repeat direction="forward"/></barline>
      <direction><direction-type><segno/></direction-type><sound segno="S1"/></direction>
      <note><pitch><step>C</step><octave>5</octave></pitch><duration>96</duration><voice>1</voice><type>whole</type></note>
    </measure>
    <measure number="2">
      <barline location="left"><ending number="1" type="start"/></barline>
      <note><pitch><step>D</step><octave>5</octave></pitch><duration>96</duration><voice>1</voice><type>whole</type></note>
      <direction><direction-type><words>D.S. al Coda</words></direction-type><sound dalsegno="S1"/></direction>
      <direction><direction-type><words>Fine</words></direction-type><sound fine="yes"/></direction>
      <barline location="right"><bar-style>light-heavy</bar-style><ending number="1" type="stop"/><repeat direction="backward"/></barline>
    </measure>
  </part>
  <part id="P2">
    <measure number="1">
      <attributes>
        <divisions>24</divisions>
        <staves>2</staves>
        <clef number="1"><sign>G</sign><line>2</line></clef>
        <clef number="2"><sign>F</sign><line>4</line></clef>
      </attributes>
      <note><pitch><step>C</step><octave>5</octave></pitch><duration>96</duration><voice>1</voice><type>whole</type><staff>1</staff></note>
      <backup><duration>96</duration></backup>
      <note><pitch><step>C</step><octave>3</octave></pitch><duration>96</duration><voice>5</voice><type>whole</type><staff>2</staff></note>
    </measure>
    <measure number="2">
      <note><pitch><step>D</step><octave>5</octave></pitch><duration>96</duration><voice>1</voice><type>whole</type><staff>1</staff></note>
      <backup><duration>96</duration></backup>
      <note><pitch><step>D</step><octave>3</octave></pitch><duration>96</duration><voice>5</voice><type>whole</type><staff>2</staff></note>
    </measure>
  </part>
</score-partwise>`

  // Track 0 (P1 Vocal) is set to background -> excluded, P2 RH/LH kept
  const out = filterMusicXmlByIncludedTracks(xml, [
    { trackId: 0, noteCount: 2 },
    { trackId: 1, noteCount: 2 },
    { trackId: 2, noteCount: 2 },
  ], [1, 2])

  assert.doesNotMatch(out, /id="P1"/)
  const m1 = out.match(/<measure number="1">([\s\S]*?)<\/measure>/)![1]
  const m2 = out.match(/<measure number="2">([\s\S]*?)<\/measure>/)![1]

  assert.match(m1, /<barline location="left"><bar-style>heavy-light<\/bar-style><repeat direction="forward"\/><\/barline>/)
  assert.match(m1, /<direction placement="above"><direction-type><segno\/><\/direction-type><staff>1<\/staff><sound segno="S1"\/><\/direction>/)
  assert.match(m2, /<barline location="left"><ending number="1" type="start"\/><\/barline>/)
  assert.match(m2, /<direction placement="above"><direction-type><words>D\.S\. al Coda<\/words><\/direction-type><staff>1<\/staff><sound dalsegno="S1"\/><\/direction>/)
  assert.match(m2, /<direction placement="above"><direction-type><words>Fine<\/words><\/direction-type><staff>1<\/staff><sound fine="yes"\/><\/direction>/)
  assert.match(m2, /<ending number="1" type="stop"\/>/)
  assert.match(m2, /<repeat direction="backward"\/>/)
})

test('filterMusicXmlByIncludedTracks places end-of-measure D.C. al Fine from background Staff 1 after Staff 2 notes without bogus forward/backup', () => {
  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<score-partwise version="4.0">
  <part-list><score-part id="P1"><part-name>Piano</part-name></score-part></part-list>
  <part id="P1">
    <measure number="1">
      <attributes>
        <divisions>24</divisions>
        <staves>2</staves>
        <clef number="1"><sign>G</sign><line>2</line></clef>
        <clef number="2"><sign>F</sign><line>4</line></clef>
      </attributes>
      <note><pitch><step>C</step><octave>5</octave></pitch><duration>96</duration><voice>1</voice><type>whole</type><staff>1</staff></note>
      <direction><direction-type><words>D.C. al Fine</words></direction-type><staff>1</staff><sound dacapo="yes"/></direction>
      <backup><duration>96</duration></backup>
      <note><pitch><step>C</step><octave>3</octave></pitch><duration>96</duration><voice>5</voice><type>whole</type><staff>2</staff></note>
      <barline location="right"><bar-style>light-heavy</bar-style></barline>
    </measure>
  </part>
</score-partwise>`

  const out = filterMusicXmlByIncludedTracks(xml, [
    { trackId: 0, noteCount: 1 },
    { trackId: 1, noteCount: 1 },
  ], [1])

  assert.doesNotMatch(out, /<forward\b/i)
  assert.doesNotMatch(out, /<backup\b/i)
  const noteIdx = out.indexOf('<note>')
  const dcIdx = out.indexOf('D.C. al Fine')
  const barlineIdx = out.indexOf('<barline location="right">')
  assert.ok(noteIdx !== -1 && dcIdx > noteIdx && barlineIdx > dcIdx, `expected note < D.C. < right barline in: ${out}`)
})
