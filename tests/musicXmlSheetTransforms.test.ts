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
