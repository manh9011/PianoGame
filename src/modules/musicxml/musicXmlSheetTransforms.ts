import { SheetMusicError } from '../sheet/sheetTypes'

export interface MusicXmlTrackSlotInfo {
  trackId: number
  noteCount: number
}

export interface MusicXmlPedalOverrideEvent {
  timeUs: number
  value: number
}

interface TopLevelElement {
  tag: string
  raw: string
  start: number
  end: number
}

interface PartMatch {
  id: string
  openTag: string
  body: string
  closeTag: string
  start: number
  end: number
  staffCount: number
}

interface TimedElement {
  tag: string
  raw: string
  startCursor: number
  duration: number
  isChord: boolean
  isGrace: boolean
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function extractTagNumber(xml: string, tag: string): number | null {
  const m = xml.match(new RegExp(`<${tag}\\b[^>]*>\\s*([+-]?\\d+(?:\\.\\d+)?)\\s*<\\/${tag}>`, 'i'))
  if (!m) return null
  const num = Number(m[1])
  return Number.isFinite(num) ? Math.round(num) : null
}

function extractAttrNumber(openTag: string, attr: string): number | null {
  const m = openTag.match(new RegExp(`\\b${attr}\\s*=\\s*['"](\\d+)['"]`, 'i'))
  if (!m) return null
  const num = Number(m[1])
  return Number.isFinite(num) ? num : null
}

function scanTopLevelElements(xmlBody: string): TopLevelElement[] {
  const out: TopLevelElement[] = []
  let i = 0
  const len = xmlBody.length

  while (i < len) {
    const lt = xmlBody.indexOf('<', i)
    if (lt === -1) break

    // Comments
    if (xmlBody.startsWith('<!--', lt)) {
      const endComment = xmlBody.indexOf('-->', lt + 4)
      i = endComment === -1 ? len : endComment + 3
      continue
    }
    // CDATA
    if (xmlBody.startsWith('<![CDATA[', lt)) {
      const endCdata = xmlBody.indexOf(']]>', lt + 9)
      i = endCdata === -1 ? len : endCdata + 3
      continue
    }
    // Processing instructions / declarations
    if (xmlBody[lt + 1] === '?' || xmlBody[lt + 1] === '!') {
      const gt = xmlBody.indexOf('>', lt + 2)
      i = gt === -1 ? len : gt + 1
      continue
    }
    // Stray closing tag
    if (xmlBody[lt + 1] === '/') {
      const gt = xmlBody.indexOf('>', lt + 2)
      i = gt === -1 ? len : gt + 1
      continue
    }

    // Opening tag name
    const nameMatch = xmlBody.slice(lt + 1).match(/^([A-Za-z_][\w:.-]*)/)
    if (!nameMatch) {
      i = lt + 1
      continue
    }
    const tag = nameMatch[1].toLowerCase()
    const gt = xmlBody.indexOf('>', lt + 1 + tag.length)
    if (gt === -1) break

    const openTagEnd = gt + 1
    const isSelfClosing = xmlBody[gt - 1] === '/'
    if (isSelfClosing) {
      out.push({ tag, raw: xmlBody.slice(lt, openTagEnd), start: lt, end: openTagEnd })
      i = openTagEnd
      continue
    }

    // Track nesting depth for matching closing tag
    let depth = 1
    let pos = openTagEnd
    let closeEnd = len
    const tagRe = new RegExp(`<(/?)(${escapeRegExp(tag)})(?=[\\s/>])[^>]*>`, 'gi')
    tagRe.lastIndex = pos
    while (depth > 0) {
      const m = tagRe.exec(xmlBody)
      if (!m) break
      const isClose = m[1] === '/'
      const isSelf = !isClose && m[0].endsWith('/>')
      if (isClose) depth -= 1
      else if (!isSelf) depth += 1
      if (depth === 0) {
        closeEnd = m.index + m[0].length
        break
      }
    }

    out.push({ tag, raw: xmlBody.slice(lt, closeEnd), start: lt, end: closeEnd })
    i = closeEnd
  }

  return out
}

function detectPartStaffCount(partBody: string): number {
  let maxStaff = 1
  for (const m of partBody.matchAll(/<staves>\s*(\d+)\s*<\/staves>/gi)) {
    const n = Number(m[1])
    if (Number.isFinite(n) && n > maxStaff) maxStaff = n
  }
  for (const m of partBody.matchAll(/<staff>\s*(\d+)\s*<\/staff>/gi)) {
    const n = Number(m[1])
    if (Number.isFinite(n) && n > maxStaff) maxStaff = n
  }
  return maxStaff
}

function extractParts(musicXml: string): { partListEnd: number; parts: PartMatch[] } {
  const partListClose = musicXml.match(/<\/part-list\s*>/i)
  const searchFrom = partListClose ? (partListClose.index ?? 0) + partListClose[0].length : 0
  const slice = musicXml.slice(searchFrom)
  const parts: PartMatch[] = []

  const partRe = /(<part\b[^>]*\bid=(['"])([^'"]+)\2[^>]*>)([\s\S]*?)(<\/part\s*>)/gi
  for (const m of slice.matchAll(partRe)) {
    const start = searchFrom + (m.index ?? 0)
    const openTag = m[1]
    const id = m[3]
    const body = m[4]
    const closeTag = m[5]
    parts.push({
      id,
      openTag,
      body,
      closeTag,
      start,
      end: start + m[0].length,
      staffCount: detectPartStaffCount(body),
    })
  }

  return { partListEnd: searchFrom, parts }
}

const NAVIGATION_WORDS_RE = /(?:^|[\s,(])(d\.?\s*c\.?|d\.?\s*s\.?|da\s+capo|dal\s+segno|al\s+fine|al\s+coda|to\s+coda|fine|coda|segno)(?=$|[\s.,)!;:])/i
const END_OF_MEASURE_NAV_WORDS_RE = /(?:^|[\s,(])(d\.?\s*c\.?|d\.?\s*s\.?|da\s+capo|dal\s+segno|al\s+fine|al\s+coda|to\s+coda|fine)(?=$|[\s.,)!;:])/i
const NAVIGATION_SOUND_ATTRS = ['dacapo', 'dalsegno', 'segno', 'coda', 'tocoda', 'fine', 'forward-repeat'] as const
const BARLINE_CHILD_ORDER = ['bar-style', 'segno', 'coda', 'fermata', 'ending', 'repeat'] as const

interface RescuedMeasureMarkings {
  headDirections: string[]
  tailDirections: string[]
  leftBarlines: string[]
  rightBarlines: string[]
  headSounds: string[]
  tailSounds: string[]
}

function hasTempoDirection(directionXml: string): boolean {
  return /<sound\b[^>]*\btempo\s*=/i.test(directionXml) || /<metronome\b/i.test(directionXml)
}

function isNavigationSound(xml: string): boolean {
  return /<sound\b[^>]*\b(dacapo|dalsegno|segno|coda|tocoda|fine|forward-repeat)\s*=/i.test(xml)
}

function isNavigationDirection(directionXml: string): boolean {
  if (/<(segno|coda|rehearsal)\b/i.test(directionXml)) return true
  if (isNavigationSound(directionXml)) return true
  for (const m of directionXml.matchAll(/<words\b[^>]*>([\s\S]*?)<\/words\s*>/gi)) {
    const text = m[1].replace(/<[^>]+>/g, '').trim()
    if (NAVIGATION_WORDS_RE.test(text)) return true
  }
  return false
}

function isEndOfMeasureNavigationDirection(dirXml: string): boolean {
  if (/<(segno|coda)\b/i.test(dirXml)) return false
  if (/<sound\b[^>]*\b(dacapo|dalsegno|tocoda|fine)\s*=/i.test(dirXml)) return true
  for (const m of dirXml.matchAll(/<words\b[^>]*>([\s\S]*?)<\/words\s*>/gi)) {
    const text = m[1].replace(/<[^>]+>/g, '').trim()
    if (END_OF_MEASURE_NAV_WORDS_RE.test(text)) return true
  }
  return false
}

function isStructuralBarline(barlineXml: string): boolean {
  return /<(repeat|ending|segno|coda)\b/i.test(barlineXml)
}

function isLeftBarline(barlineXml: string): boolean {
  const openTag = barlineXml.match(/^<barline\b[^>]*>/i)?.[0] ?? ''
  return /\blocation\s*=\s*['"]left['"]/i.test(openTag)
}

function normalizeWordsText(text: string): string {
  return text.replace(/<[^>]+>/g, '').trim().toLowerCase().replace(/\s+/g, ' ')
}

function extractMatchingNavigationWords(xml: string): string[] {
  const out: string[] = []
  for (const m of xml.matchAll(/<words\b[^>]*>([\s\S]*?)<\/words\s*>/gi)) {
    const norm = normalizeWordsText(m[1])
    if (norm && NAVIGATION_WORDS_RE.test(norm)) out.push(norm)
  }
  return out
}

function extractSoundAttrs(xml: string): string[] {
  const attrs: string[] = []
  for (const sm of xml.matchAll(/<sound\b([^>]*)\/?>/gi)) {
    const body = sm[1]
    for (const key of NAVIGATION_SOUND_ATTRS) {
      if (new RegExp(`\\b${key}\\s*=`, 'i').test(body)) attrs.push(key)
    }
    if (/\btempo\s*=/i.test(body)) attrs.push('tempo')
  }
  return attrs
}

function shouldInjectRescuedDirection(existingMeasureXml: string, dirXml: string): boolean {
  const hasSegno = /<segno\b/i.test(dirXml)
  const hasCoda = /<coda\b/i.test(dirXml)
  const soundAttrs = extractSoundAttrs(dirXml).filter(a => a !== 'tempo')
  const navWords = extractMatchingNavigationWords(dirXml)
  const isNav = hasSegno || hasCoda || soundAttrs.length > 0 || navWords.length > 0 || /<rehearsal\b/i.test(dirXml)

  if (hasSegno && /<segno\b/i.test(existingMeasureXml)) return false
  if (hasCoda && /<coda\b/i.test(existingMeasureXml)) return false
  for (const attr of soundAttrs) {
    if (new RegExp(`<sound\\b[^>]*\\b${attr}\\s*=`, 'i').test(existingMeasureXml)) return false
  }
  if (navWords.length > 0) {
    const existingWords = new Set(extractMatchingNavigationWords(existingMeasureXml))
    if (navWords.every(w => existingWords.has(w))) return false
  }
  if (hasTempoDirection(dirXml) && !isNav) {
    if (/<metronome\b/i.test(existingMeasureXml) || /<sound\b[^>]*\btempo\s*=/i.test(existingMeasureXml)) {
      return false
    }
  }
  return true
}

function shouldInjectRescuedSound(existingMeasureXml: string, soundXml: string): boolean {
  const attrs = extractSoundAttrs(soundXml)
  if (!attrs.length) return true
  for (const attr of attrs) {
    if (new RegExp(`<sound\\b[^>]*\\b${attr}\\s*=`, 'i').test(existingMeasureXml)) return false
  }
  return true
}

function insertBarlineChild(barlineXml: string, childTag: string, childXml: string): string {
  const targetIdx = BARLINE_CHILD_ORDER.indexOf(childTag as (typeof BARLINE_CHILD_ORDER)[number])
  const closeIdx = barlineXml.lastIndexOf('</barline')
  if (closeIdx === -1) return barlineXml

  if (targetIdx !== -1) {
    for (let i = targetIdx + 1; i < BARLINE_CHILD_ORDER.length; i += 1) {
      const laterTag = BARLINE_CHILD_ORDER[i]
      const laterMatch = barlineXml.match(new RegExp(`<${laterTag}\\b`, 'i'))
      if (laterMatch && laterMatch.index != null && laterMatch.index < closeIdx) {
        return barlineXml.slice(0, laterMatch.index) + childXml + barlineXml.slice(laterMatch.index)
      }
    }
  }
  return barlineXml.slice(0, closeIdx) + childXml + barlineXml.slice(closeIdx)
}

function mergeStructuralBarlines(
  existingBarlines: string[],
  rescuedBarlines: readonly string[],
  _side: 'left' | 'right',
): string[] {
  if (!rescuedBarlines.length) return existingBarlines
  const result = [...existingBarlines]

  for (const rescued of rescuedBarlines) {
    if (!result.length) {
      result.push(rescued)
      continue
    }

    let target = result[0]
    const barStyleMatch = rescued.match(/<bar-style\b[^>]*>([\s\S]*?)<\/bar-style\s*>/i)
    if (barStyleMatch) {
      const rescuedStyle = barStyleMatch[1].trim().toLowerCase()
      const existingStyleMatch = target.match(/<bar-style\b[^>]*>([\s\S]*?)<\/bar-style\s*>/i)
      if (!existingStyleMatch) {
        target = insertBarlineChild(target, 'bar-style', barStyleMatch[0])
      } else {
        const existingStyle = existingStyleMatch[1].trim().toLowerCase()
        const isStrongRescued = rescuedStyle === 'light-heavy' || rescuedStyle === 'heavy-light'
        const isStrongExisting = existingStyle === 'light-heavy' || existingStyle === 'heavy-light'
        if (isStrongRescued && !isStrongExisting) {
          target = target.replace(existingStyleMatch[0], barStyleMatch[0])
        }
      }
    }

    for (const tag of ['segno', 'coda', 'ending', 'repeat'] as const) {
      const re = new RegExp(`<${tag}\\b[^>]*?(?:\\/>|>[\\s\\S]*?<\\/${tag}\\s*>)`, 'gi')
      const matches = rescued.match(re) ?? []
      if (!matches.length) continue
      if (new RegExp(`<${tag}\\b`, 'i').test(target)) continue
      for (const frag of matches) {
        target = insertBarlineChild(target, tag, frag)
      }
    }

    result[0] = target
  }

  return result
}

function normalizeRescuedDirection(directionXml: string, targetStaffCount: number): string {
  let out: string
  if (targetStaffCount <= 1) {
    out = directionXml.replace(/<staff>\s*\d+\s*<\/staff>/gi, '')
  } else if (/<staff>\s*\d+\s*<\/staff>/i.test(directionXml)) {
    out = directionXml.replace(/<staff>\s*\d+\s*<\/staff>/gi, '<staff>1</staff>')
  } else {
    // Insert <staff>1</staff> in MusicXML 4.0 DTD order:
    // direction-type+ -> offset? -> footnote? -> level? -> voice? -> staff? -> sound?
    const soundMatch = directionXml.match(/<sound\b/i)
    if (soundMatch && soundMatch.index != null) {
      out = directionXml.slice(0, soundMatch.index) + '<staff>1</staff>' + directionXml.slice(soundMatch.index)
    } else {
      const closeIdx = directionXml.lastIndexOf('</direction')
      out = closeIdx !== -1
        ? directionXml.slice(0, closeIdx) + '<staff>1</staff>' + directionXml.slice(closeIdx)
        : directionXml
    }
  }

  if (isNavigationDirection(out)) {
    out = out.replace(/^<direction(\b[^>]*)>/i, (full, attrs: string) => {
      if (/\bplacement\s*=/i.test(attrs)) return full
      return `<direction${attrs} placement="above">`
    })
  }
  return out
}

function getOrCreateRescuedBucket(map: Map<number, RescuedMeasureMarkings>, idx: number): RescuedMeasureMarkings {
  let bucket = map.get(idx)
  if (!bucket) {
    bucket = {
      headDirections: [],
      tailDirections: [],
      leftBarlines: [],
      rightBarlines: [],
      headSounds: [],
      tailSounds: [],
    }
    map.set(idx, bucket)
  }
  return bucket
}

function remapStaffTag(xml: string, newStaffCount: number, staffMap: ReadonlyMap<number, number>): string {
  if (newStaffCount === 1) {
    return xml.replace(/<staff>\s*\d+\s*<\/staff>/gi, '')
  }
  return xml.replace(/<staff>\s*(\d+)\s*<\/staff>/gi, (_m, nRaw: string) => {
    const mapped = staffMap.get(Number(nRaw)) ?? 1
    return `<staff>${mapped}</staff>`
  })
}

function rewriteAttributesForStaves(
  attrXml: string,
  newStaffCount: number,
  staffMap: ReadonlyMap<number, number>,
): string {
  let out = attrXml
  if (newStaffCount === 1) {
    out = out.replace(/<staves>\s*\d+\s*<\/staves>/gi, '')
  } else {
    out = out.replace(/<staves>\s*\d+\s*<\/staves>/gi, `<staves>${newStaffCount}</staves>`)
  }

  for (const tag of ['clef', 'key', 'time', 'staff-details']) {
    const re = new RegExp(`<(${tag})(\\b[^>]*)>([\\s\\S]*?)<\\/${tag}>`, 'gi')
    out = out.replace(re, (full, name: string, attrs: string, inner: string) => {
      const num = extractAttrNumber(`<${name}${attrs}>`, 'number')
      if (num == null) return full
      const mapped = staffMap.get(num)
      if (mapped == null) return ''
      if (newStaffCount === 1) {
        const cleanAttrs = attrs.replace(/\s+number\s*=\s*['"]\d+['"]/i, '')
        return `<${name}${cleanAttrs}>${inner}</${name}>`
      }
      const nextAttrs = attrs.replace(/\bnumber\s*=\s*['"]\d+['"]/i, `number="${mapped}"`)
      return `<${name}${nextAttrs}>${inner}</${name}>`
    })
  }
  return out
}

function filterPartStaves(
  partBody: string,
  keptStaves: readonly number[],
  rescuedByMeasure?: ReadonlyMap<number, RescuedMeasureMarkings>,
): string {
  const newStaffCount = keptStaves.length
  const staffMap = new Map<number, number>()
  keptStaves.forEach((oldStaff, idx) => staffMap.set(oldStaff, idx + 1))

  let currentDivisions = 1
  let currentBeats = 4
  let currentBeatType = 4
  let measureIdx = 0

  return partBody.replace(/(<measure\b[^>]*>)([\s\S]*?)(<\/measure\s*>)/gi, (_full, openTag: string, body: string, closeTag: string) => {
    const idx = measureIdx++
    const topElements = scanTopLevelElements(body)

    let cursor = 0
    let lastNonChordStart = 0
    const timed: TimedElement[] = []

    for (const el of topElements) {
      if (el.tag === 'attributes') {
        const div = extractTagNumber(el.raw, 'divisions')
        if (div != null && div > 0) currentDivisions = div
        const beats = extractTagNumber(el.raw, 'beats')
        if (beats != null && beats > 0) currentBeats = beats
        const beatType = extractTagNumber(el.raw, 'beat-type')
        if (beatType != null && beatType > 0) currentBeatType = beatType
      }

      if (el.tag === 'note') {
        const isChord = /<chord\b/i.test(el.raw)
        const isGrace = /<grace\b/i.test(el.raw)
        const duration = isGrace ? 0 : (extractTagNumber(el.raw, 'duration') ?? 0)
        const startCursor = isChord ? lastNonChordStart : cursor
        timed.push({ tag: el.tag, raw: el.raw, startCursor, duration, isChord, isGrace })
        if (!isChord && !isGrace) {
          lastNonChordStart = cursor
          cursor += duration
        }
      } else if (el.tag === 'backup') {
        const duration = extractTagNumber(el.raw, 'duration') ?? 0
        cursor = Math.max(0, cursor - duration)
      } else if (el.tag === 'forward') {
        const duration = extractTagNumber(el.raw, 'duration') ?? 0
        cursor += duration
      } else {
        timed.push({ tag: el.tag, raw: el.raw, startCursor: cursor, duration: 0, isChord: false, isGrace: false })
      }
    }

    const headItems: string[] = []
    let leftBarlines: string[] = []
    let tailBarlines: string[] = []
    const bodyEvents: TimedElement[] = []
    const droppedStaffHeadDirs: string[] = []
    const droppedStaffTailDirs: string[] = []

    // Track chord primary keep/drop state so surviving chord notes promote cleanly
    let primaryWasDropped = false
    let promotedCurrentChord = false

    for (const el of timed) {
      if (el.tag === 'attributes') {
        headItems.push(rewriteAttributesForStaves(el.raw, newStaffCount, staffMap))
        continue
      }
      if (el.tag === 'print') {
        headItems.push(el.raw)
        continue
      }
      if (el.tag === 'barline') {
        if (isLeftBarline(el.raw)) leftBarlines.push(el.raw)
        else tailBarlines.push(el.raw)
        continue
      }
      if (el.tag === 'note') {
        const staff = extractTagNumber(el.raw, 'staff') ?? 1
        const keep = staffMap.has(staff)
        if (!el.isChord) {
          primaryWasDropped = !keep
          promotedCurrentChord = false
          if (!keep) continue
          bodyEvents.push({ ...el, raw: remapStaffTag(el.raw, newStaffCount, staffMap) })
        } else {
          if (!keep) continue
          let raw = remapStaffTag(el.raw, newStaffCount, staffMap)
          let isChord = true
          if (primaryWasDropped && !promotedCurrentChord) {
            raw = raw.replace(/<chord\b[^>]*\/?>/i, '')
            isChord = false
            promotedCurrentChord = true
          }
          bodyEvents.push({ ...el, raw, isChord })
        }
        continue
      }
      if (el.tag === 'direction') {
        const staff = extractTagNumber(el.raw, 'staff')
        const mustRescue = hasTempoDirection(el.raw) || isNavigationDirection(el.raw)
        if (staff != null && !staffMap.has(staff)) {
          if (!mustRescue) continue
          if (el.startCursor === 0 && !isEndOfMeasureNavigationDirection(el.raw)) {
            droppedStaffHeadDirs.push(el.raw)
          } else {
            droppedStaffTailDirs.push(el.raw)
          }
          continue
        }
        const raw = staff != null ? remapStaffTag(el.raw, newStaffCount, staffMap) : el.raw
        bodyEvents.push({ ...el, raw })
        continue
      }
      if (el.tag === 'harmony') {
        const staff = extractTagNumber(el.raw, 'staff')
        const raw = staff != null ? remapStaffTag(el.raw, newStaffCount, staffMap) : el.raw
        bodyEvents.push({ ...el, raw })
        continue
      }
      bodyEvents.push(el)
    }

    const rescued = rescuedByMeasure?.get(idx)
    const rescuedHead: string[] = []
    const rescuedTail: string[] = []
    const existingSnapshot = [...headItems, ...bodyEvents.map(el => el.raw)].join('')
    for (const dir of droppedStaffHeadDirs) {
      if (shouldInjectRescuedDirection(existingSnapshot + rescuedHead.join(''), dir)) {
        rescuedHead.push(normalizeRescuedDirection(dir, newStaffCount))
      }
    }
    for (const dir of droppedStaffTailDirs) {
      if (shouldInjectRescuedDirection(existingSnapshot + rescuedHead.join('') + rescuedTail.join(''), dir)) {
        rescuedTail.push(normalizeRescuedDirection(dir, newStaffCount))
      }
    }
    if (rescued) {
      leftBarlines = mergeStructuralBarlines(leftBarlines, rescued.leftBarlines, 'left')
      tailBarlines = mergeStructuralBarlines(tailBarlines, rescued.rightBarlines, 'right')
      for (const dir of rescued.headDirections) {
        if (shouldInjectRescuedDirection(existingSnapshot + rescuedHead.join(''), dir)) {
          rescuedHead.push(normalizeRescuedDirection(dir, newStaffCount))
        }
      }
      for (const snd of rescued.headSounds) {
        if (shouldInjectRescuedSound(existingSnapshot + rescuedHead.join(''), snd)) {
          rescuedHead.push(snd)
        }
      }
      for (const dir of rescued.tailDirections) {
        if (shouldInjectRescuedDirection(existingSnapshot + rescuedHead.join('') + rescuedTail.join(''), dir)) {
          rescuedTail.push(normalizeRescuedDirection(dir, newStaffCount))
        }
      }
      for (const snd of rescued.tailSounds) {
        if (shouldInjectRescuedSound(existingSnapshot + rescuedHead.join('') + rescuedTail.join(''), snd)) {
          rescuedTail.push(snd)
        }
      }
    }

    const hasKeptNote = bodyEvents.some(el => el.tag === 'note')
    const out: string[] = [...headItems, ...leftBarlines, ...rescuedHead]

    if (!hasKeptNote) {
      for (const el of bodyEvents) {
        if (el.tag === 'direction' || el.tag === 'harmony' || el.tag === 'sound') {
          out.push(el.raw)
        }
      }
      const measureDivisions = Math.max(1, Math.round(currentDivisions * currentBeats * (4 / Math.max(1, currentBeatType))))
      out.push(`<note><rest measure="yes"/><duration>${measureDivisions}</duration><voice>1</voice></note>`)
    } else {
      let outCursor = 0
      for (const el of bodyEvents) {
        if (!el.isChord && el.startCursor !== outCursor) {
          if (el.startCursor < outCursor) {
            out.push(`<backup><duration>${outCursor - el.startCursor}</duration></backup>`)
          } else {
            out.push(`<forward><duration>${el.startCursor - outCursor}</duration></forward>`)
          }
          outCursor = el.startCursor
        }
        out.push(el.raw)
        if (el.tag === 'note' && !el.isChord && !el.isGrace) {
          outCursor += el.duration
        }
      }
    }

    out.push(...rescuedTail, ...tailBarlines)
    return `${openTag}${out.join('')}${closeTag}`
  })
}

function injectRescuedMarkings(
  partBody: string,
  targetStaffCount: number,
  rescuedByMeasure: ReadonlyMap<number, RescuedMeasureMarkings>,
): string {
  if (!rescuedByMeasure.size) return partBody
  let measureIdx = 0
  return partBody.replace(/(<measure\b[^>]*>)([\s\S]*?)(<\/measure\s*>)/gi, (_full, openTag: string, body: string, closeTag: string) => {
    const idx = measureIdx++
    const rescued = rescuedByMeasure.get(idx)
    if (!rescued) return `${openTag}${body}${closeTag}`

    const topElements = scanTopLevelElements(body)
    const leadingHead: string[] = []
    let leftBarlines: string[] = []
    const middle: string[] = []
    let rightBarlines: string[] = []
    let seenBody = false

    for (const el of topElements) {
      if (el.tag === 'attributes' || el.tag === 'print') {
        if (!seenBody) leadingHead.push(el.raw)
        else middle.push(el.raw)
      } else if (el.tag === 'barline') {
        if (isLeftBarline(el.raw)) leftBarlines.push(el.raw)
        else rightBarlines.push(el.raw)
      } else {
        seenBody = true
        middle.push(el.raw)
      }
    }

    leftBarlines = mergeStructuralBarlines(leftBarlines, rescued.leftBarlines, 'left')
    rightBarlines = mergeStructuralBarlines(rightBarlines, rescued.rightBarlines, 'right')

    const existingSnapshot = body
    const rescuedHead: string[] = []
    for (const dir of rescued.headDirections) {
      if (shouldInjectRescuedDirection(existingSnapshot + rescuedHead.join(''), dir)) {
        rescuedHead.push(normalizeRescuedDirection(dir, targetStaffCount))
      }
    }
    for (const snd of rescued.headSounds) {
      if (shouldInjectRescuedSound(existingSnapshot + rescuedHead.join(''), snd)) {
        rescuedHead.push(snd)
      }
    }

    const rescuedTail: string[] = []
    for (const dir of rescued.tailDirections) {
      if (shouldInjectRescuedDirection(existingSnapshot + rescuedHead.join('') + rescuedTail.join(''), dir)) {
        rescuedTail.push(normalizeRescuedDirection(dir, targetStaffCount))
      }
    }
    for (const snd of rescued.tailSounds) {
      if (shouldInjectRescuedSound(existingSnapshot + rescuedHead.join('') + rescuedTail.join(''), snd)) {
        rescuedTail.push(snd)
      }
    }

    return `${openTag}${leadingHead.join('')}${leftBarlines.join('')}${rescuedHead.join('')}${middle.join('')}${rescuedTail.join('')}${rightBarlines.join('')}${closeTag}`
  })
}

function collectRescuedMarkingsByMeasure(
  partBody: string,
  target: Map<number, RescuedMeasureMarkings>,
): void {
  let measureIdx = 0
  for (const m of partBody.matchAll(/<measure\b[^>]*>([\s\S]*?)<\/measure\s*>/gi)) {
    const idx = measureIdx++
    let sawNote = false
    for (const el of scanTopLevelElements(m[1])) {
      if (el.tag === 'note') {
        sawNote = true
      } else if (el.tag === 'direction' && (hasTempoDirection(el.raw) || isNavigationDirection(el.raw))) {
        const bucket = getOrCreateRescuedBucket(target, idx)
        if (sawNote) bucket.tailDirections.push(el.raw)
        else bucket.headDirections.push(el.raw)
      } else if (el.tag === 'sound' && (/\btempo\s*=/i.test(el.raw) || isNavigationSound(el.raw))) {
        const bucket = getOrCreateRescuedBucket(target, idx)
        if (sawNote) bucket.tailSounds.push(el.raw)
        else bucket.headSounds.push(el.raw)
      } else if (el.tag === 'barline' && isStructuralBarline(el.raw)) {
        const bucket = getOrCreateRescuedBucket(target, idx)
        if (isLeftBarline(el.raw)) bucket.leftBarlines.push(el.raw)
        else bucket.rightBarlines.push(el.raw)
      }
    }
  }
}

export function filterMusicXmlByIncludedTracks(
  musicXml: string,
  allTracks: readonly MusicXmlTrackSlotInfo[],
  includedTrackIds: readonly number[],
): string {
  const { parts } = extractParts(musicXml)
  if (!parts.length || !allTracks.length) return musicXml

  const slots: Array<{ partIndex: number; partId: string; staff: number; staffCount: number }> = []
  parts.forEach((part, partIndex) => {
    for (let staff = 1; staff <= part.staffCount; staff += 1) {
      slots.push({ partIndex, partId: part.id, staff, staffCount: part.staffCount })
    }
  })

  const sortedTracks = [...allTracks].sort((a, b) => a.trackId - b.trackId)
  const noteTracks = sortedTracks.filter(t => t.noteCount > 0)

  const slotTrackIds: Array<number | null> = slots.map((slot, slotIdx) => {
    if (sortedTracks.length === slots.length) return sortedTracks[slotIdx].trackId
    if (noteTracks.length === slots.length) return noteTracks[slotIdx].trackId
    if (noteTracks.length === parts.length) return noteTracks[slot.partIndex].trackId
    if (sortedTracks.length === parts.length) return sortedTracks[slot.partIndex].trackId
    return sortedTracks[slotIdx]?.trackId ?? null
  })

  const includedSet = new Set(includedTrackIds)
  const keptSlots = slots.filter((_, idx) => {
    const tid = slotTrackIds[idx]
    return tid === null || includedSet.has(tid)
  })

  if (keptSlots.length === slots.length) return musicXml
  if (keptSlots.length === 0) {
    throw new SheetMusicError('sheetMusic.errors.noVoices', 'noVoices')
  }

  const keptStavesByPart = new Map<number, number[]>()
  for (const slot of keptSlots) {
    const list = keptStavesByPart.get(slot.partIndex)
    if (list) list.push(slot.staff)
    else keptStavesByPart.set(slot.partIndex, [slot.staff])
  }

  // Rescue tempo, repeat, volta, and navigation directions from ALL dropped parts
  const rescuedMarkings = new Map<number, RescuedMeasureMarkings>()
  for (let pIdx = 0; pIdx < parts.length; pIdx += 1) {
    if (!keptStavesByPart.has(pIdx)) {
      collectRescuedMarkingsByMeasure(parts[pIdx].body, rescuedMarkings)
    }
  }
  const removedPartIds = parts.filter((_, idx) => !keptStavesByPart.has(idx)).map(p => p.id)

  // Rebuild parts section from end to start so indices remain valid
  let nextXml = musicXml
  const firstKeptPartIdx = Math.min(...keptStavesByPart.keys())

  for (let pIdx = parts.length - 1; pIdx >= 0; pIdx -= 1) {
    const part = parts[pIdx]
    const keptStaves = keptStavesByPart.get(pIdx)
    if (!keptStaves) {
      nextXml = nextXml.slice(0, part.start) + nextXml.slice(part.end)
      continue
    }

    let nextBody = part.body
    const isFirstKeptWithRescued = pIdx === firstKeptPartIdx && rescuedMarkings.size > 0
    if (keptStaves.length < part.staffCount) {
      nextBody = filterPartStaves(nextBody, keptStaves, isFirstKeptWithRescued ? rescuedMarkings : undefined)
    } else if (isFirstKeptWithRescued) {
      nextBody = injectRescuedMarkings(nextBody, part.staffCount, rescuedMarkings)
    }

    nextXml = nextXml.slice(0, part.start) + part.openTag + nextBody + part.closeTag + nextXml.slice(part.end)
  }

  // Update <part-list>: drop removed <score-part> entries and orphan <part-group> braces
  if (removedPartIds.length > 0) {
    nextXml = nextXml.replace(/<part-list\b[^>]*>([\s\S]*?)<\/part-list\s*>/i, (full, inner: string) => {
      let updated = inner
      for (const removedId of removedPartIds) {
        const spRe = new RegExp(`<score-part\\b[^>]*\\bid=(['"])${escapeRegExp(removedId)}\\1[^>]*>[\\s\\S]*?<\\/score-part\\s*>`, 'gi')
        updated = updated.replace(spRe, '')
      }
      const remainingCount = (updated.match(/<score-part\b/gi) || []).length
      if (remainingCount <= 1) {
        updated = updated
          .replace(/<part-group\b[^>]*\/>/gi, '')
          .replace(/<part-group\b[^>]*>[\s\S]*?<\/part-group\s*>/gi, '')
      }
      return full.replace(inner, updated)
    })
  }

  return nextXml
}

function stripExistingPedalDirections(musicXml: string): string {
  return musicXml.replace(/<direction\b([^>]*)>([\s\S]*?)<\/direction\s*>/gi, (full, attrs: string, body: string) => {
    if (!/<pedal\b/i.test(body)) return full
    const withoutPedalTypes = body
      .replace(/<direction-type\b[^>]*>[\s\S]*?<pedal\b[\s\S]*?<\/direction-type\s*>/gi, '')
      .replace(/<sound\b[^>]*\bdamper-pedal\s*=[^>]*\/>/gi, '')
    if (!/<direction-type\b/i.test(withoutPedalTypes) && !/<sound\b/i.test(withoutPedalTypes)) {
      return ''
    }
    return `<direction${attrs}>${withoutPedalTypes}</direction>`
  })
}

interface MeasureTiming {
  index: number
  divisions: number
  durationDivisions: number
  startUs: number
  endUs: number
  segments: Array<{ startDiv: number; endDiv: number; startUs: number; endUs: number; bpm: number }>
}

function buildMeasureTimingsFromFirstPart(firstPartBody: string, fallbackBpm: number): MeasureTiming[] {
  const safeFallback = Number.isFinite(fallbackBpm) && fallbackBpm > 0 ? fallbackBpm : 120
  let divisions = 1
  let beats = 4
  let beatType = 4
  let bpm = safeFallback
  let curUs = 0
  const timings: MeasureTiming[] = []

  let measureIdx = 0
  for (const m of firstPartBody.matchAll(/<measure\b[^>]*>([\s\S]*?)<\/measure\s*>/gi)) {
    const idx = measureIdx++
    const elements = scanTopLevelElements(m[1])
    let cursor = 0
    let lastNonChordStart = 0
    let firstPassEnded = false
    let maxCursor = 0
    const tempoPoints: Array<{ div: number; bpm: number }> = [{ div: 0, bpm }]

    for (const el of elements) {
      if (el.tag === 'attributes') {
        const div = extractTagNumber(el.raw, 'divisions')
        if (div != null && div > 0) divisions = div
        const b = extractTagNumber(el.raw, 'beats')
        if (b != null && b > 0) beats = b
        const bt = extractTagNumber(el.raw, 'beat-type')
        if (bt != null && bt > 0) beatType = bt
      }

      if (el.tag === 'backup') {
        firstPassEnded = true
        const d = extractTagNumber(el.raw, 'duration') ?? 0
        cursor = Math.max(0, cursor - d)
        continue
      }
      if (el.tag === 'forward') {
        const d = extractTagNumber(el.raw, 'duration') ?? 0
        cursor += d
        if (!firstPassEnded && cursor > maxCursor) maxCursor = cursor
        continue
      }
      if (el.tag === 'note') {
        const isChord = /<chord\b/i.test(el.raw)
        const isGrace = /<grace\b/i.test(el.raw)
        const d = isGrace ? 0 : (extractTagNumber(el.raw, 'duration') ?? 0)
        if (!isChord && !isGrace) {
          lastNonChordStart = cursor
          cursor += d
          if (!firstPassEnded && cursor > maxCursor) maxCursor = cursor
        }
        continue
      }
      if (el.tag === 'direction' || el.tag === 'sound') {
        const soundMatch = el.raw.match(/<sound\b[^>]*\btempo\s*=\s*['"]([+-]?\d+(?:\.\d+)?)['"]/i)
        if (soundMatch) {
          const nextBpm = Number(soundMatch[1])
          if (Number.isFinite(nextBpm) && nextBpm > 0) {
            const divPos = firstPassEnded ? cursor : lastNonChordStart === cursor ? cursor : cursor
            const prev = tempoPoints[tempoPoints.length - 1]
            if (prev && prev.div === divPos) prev.bpm = nextBpm
            else if (divPos > (prev?.div ?? -1)) tempoPoints.push({ div: divPos, bpm: nextBpm })
            bpm = nextBpm
          }
        }
      }
    }

    const nominal = Math.max(1, Math.round(divisions * beats * (4 / Math.max(1, beatType))))
    const durationDivisions = maxCursor > 0 ? maxCursor : nominal

    const segments: MeasureTiming['segments'] = []
    let segUs = curUs
    for (let s = 0; s < tempoPoints.length; s += 1) {
      const startDiv = Math.min(durationDivisions, tempoPoints[s].div)
      const endDiv = s + 1 < tempoPoints.length ? Math.min(durationDivisions, tempoPoints[s + 1].div) : durationDivisions
      if (endDiv < startDiv) continue
      const segBpm = tempoPoints[s].bpm
      const segDurUs = ((endDiv - startDiv) / divisions) * (60_000_000 / segBpm)
      segments.push({ startDiv, endDiv, startUs: segUs, endUs: segUs + segDurUs, bpm: segBpm })
      segUs += segDurUs
    }
    if (!segments.length) {
      const segDurUs = (durationDivisions / divisions) * (60_000_000 / bpm)
      segments.push({ startDiv: 0, endDiv: durationDivisions, startUs: curUs, endUs: curUs + segDurUs, bpm })
      segUs = curUs + segDurUs
    }

    timings.push({
      index: idx,
      divisions,
      durationDivisions,
      startUs: curUs,
      endUs: segUs,
      segments,
    })
    curUs = segUs
  }

  return timings
}

function mapTimeUsToMeasureOffset(
  timings: readonly MeasureTiming[],
  timeUs: number,
): { measureIdx: number; offsetDiv: number } {
  if (!timings.length) return { measureIdx: 0, offsetDiv: 0 }
  const clampedUs = Math.max(0, timeUs)
  const last = timings[timings.length - 1]
  if (clampedUs >= last.endUs) {
    return { measureIdx: last.index, offsetDiv: last.durationDivisions }
  }

  let lo = 0
  let hi = timings.length - 1
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1
    if (timings[mid].startUs <= clampedUs) lo = mid
    else hi = mid - 1
  }
  const mw = timings[lo]
  for (const seg of mw.segments) {
    if (clampedUs <= seg.endUs) {
      const segSpan = Math.max(1, seg.endUs - seg.startUs)
      const frac = Math.max(0, Math.min(1, (clampedUs - seg.startUs) / segSpan))
      return { measureIdx: mw.index, offsetDiv: seg.startDiv + frac * (seg.endDiv - seg.startDiv) }
    }
  }
  return { measureIdx: mw.index, offsetDiv: mw.durationDivisions }
}

interface MeasurePedalEvent {
  measureIdx: number
  offsetDiv: number
  type: 'start' | 'change' | 'stop'
}

export function applyPedalOverrideToMusicXml(
  musicXml: string,
  pedalOverride: readonly MusicXmlPedalOverrideEvent[],
  fallbackBpm = 120,
): string {
  const stripped = stripExistingPedalDirections(musicXml)
  if (!pedalOverride.length) return stripped

  const { parts } = extractParts(stripped)
  if (!parts.length) return stripped

  const timings = buildMeasureTimingsFromFirstPart(parts[0].body, fallbackBpm)
  if (!timings.length) return stripped

  const sorted = [...pedalOverride]
    .filter(ev => Number.isFinite(ev.timeUs))
    .sort((a, b) => a.timeUs - b.timeUs || a.value - b.value)

  // Raw state transitions before quantization
  const rawTransitions: Array<{ timeUs: number; pressed: boolean }> = []
  let isDown = false
  for (const ev of sorted) {
    const pressed = ev.value >= 64
    if (pressed === isDown) continue
    isDown = pressed
    rawTransitions.push({ timeUs: ev.timeUs, pressed })
  }
  if (!rawTransitions.length) return stripped

  const quantizePos = (timeUs: number): { measureIdx: number; offsetDiv: number; grid: number } => {
    const pos = mapTimeUsToMeasureOffset(timings, timeUs)
    const mw = timings[pos.measureIdx]
    const grid = Math.max(1, Math.round(mw.divisions / 4))
    let qOff = Math.round(pos.offsetDiv / grid) * grid
    let mIdx = pos.measureIdx
    if (qOff >= mw.durationDivisions && mIdx < timings.length - 1) {
      mIdx += 1
      qOff = 0
    } else if (qOff > mw.durationDivisions) {
      qOff = mw.durationDivisions
    }
    return { measureIdx: mIdx, offsetDiv: Math.max(0, qOff), grid }
  }

  const totalDeltaDiv = (a: { measureIdx: number; offsetDiv: number }, b: { measureIdx: number; offsetDiv: number }): number => {
    if (a.measureIdx === b.measureIdx) return b.offsetDiv - a.offsetDiv
    let sum = timings[a.measureIdx].durationDivisions - a.offsetDiv
    for (let m = a.measureIdx + 1; m < b.measureIdx; m += 1) sum += timings[m].durationDivisions
    return sum + b.offsetDiv
  }

  // Merge quick release+repress (<= 16th grid) into 'change', drop tiny blips (< grid)
  const events: MeasurePedalEvent[] = []
  let pedalActive = false
  for (let i = 0; i < rawTransitions.length; i += 1) {
    const cur = rawTransitions[i]
    const next = rawTransitions[i + 1]
    const curPos = quantizePos(cur.timeUs)

    if (!pedalActive && cur.pressed) {
      if (next && !next.pressed) {
        const nextPos = mapTimeUsToMeasureOffset(timings, next.timeUs)
        if (totalDeltaDiv(mapTimeUsToMeasureOffset(timings, cur.timeUs), nextPos) < curPos.grid) {
          i += 1
          continue
        }
      }
      const prev = events[events.length - 1]
      if (prev && prev.measureIdx === curPos.measureIdx && prev.offsetDiv === curPos.offsetDiv && prev.type === 'stop') {
        prev.type = 'change'
      } else {
        events.push({ measureIdx: curPos.measureIdx, offsetDiv: curPos.offsetDiv, type: 'start' })
      }
      pedalActive = true
    } else if (pedalActive && !cur.pressed) {
      if (next && next.pressed) {
        const nextRaw = mapTimeUsToMeasureOffset(timings, next.timeUs)
        if (totalDeltaDiv(mapTimeUsToMeasureOffset(timings, cur.timeUs), nextRaw) <= curPos.grid) {
          const nextPos = quantizePos(next.timeUs)
          events.push({ measureIdx: nextPos.measureIdx, offsetDiv: nextPos.offsetDiv, type: 'change' })
          i += 1
          continue
        }
      }
      events.push({ measureIdx: curPos.measureIdx, offsetDiv: curPos.offsetDiv, type: 'stop' })
      pedalActive = false
    }
  }

  if (pedalActive) {
    const last = timings[timings.length - 1]
    events.push({ measureIdx: last.index, offsetDiv: last.durationDivisions, type: 'stop' })
  }

  if (!events.length) return stripped

  const eventsByMeasure = new Map<number, MeasurePedalEvent[]>()
  for (const ev of events) {
    const list = eventsByMeasure.get(ev.measureIdx)
    if (list) list.push(ev)
    else eventsByMeasure.set(ev.measureIdx, [ev])
  }

  const lastPart = parts[parts.length - 1]
  const staffTag = lastPart.staffCount > 1 ? `<staff>${lastPart.staffCount}</staff>` : ''
  const makePedalXml = (type: 'start' | 'change' | 'stop', offsetDiv = 0): string => {
    const offsetTag = offsetDiv > 0 ? `<offset>${Math.round(offsetDiv)}</offset>` : ''
    return `<direction placement="below"><direction-type><pedal type="${type}" line="yes" sign="no"/></direction-type>${offsetTag}${staffTag}</direction>`
  }

  let measureIdx = 0
  const nextLastPartBody = lastPart.body.replace(/(<measure\b[^>]*>)([\s\S]*?)(<\/measure\s*>)/gi, (_full, openTag: string, body: string, closeTag: string) => {
    const idx = measureIdx++
    const list = eventsByMeasure.get(idx)
    if (!list?.length) return `${openTag}${body}${closeTag}`

    list.sort((a, b) => a.offsetDiv - b.offsetDiv)
    const elements = scanTopLevelElements(body)
    let evCursor = 0
    let timelineCursor = 0
    let inFirstPass = true
    const out: string[] = []

    const flushPendingBefore = (nextDur: number) => {
      while (evCursor < list.length && list[evCursor].offsetDiv < timelineCursor + nextDur) {
        const ev = list[evCursor++]
        const relOffset = Math.max(0, ev.offsetDiv - timelineCursor)
        out.push(makePedalXml(ev.type, relOffset))
      }
    }

    const flushRemaining = () => {
      while (evCursor < list.length) {
        const ev = list[evCursor++]
        out.push(makePedalXml(ev.type, 0))
      }
    }

    for (const el of elements) {
      if (inFirstPass && (el.tag === 'backup' || el.tag === 'barline')) {
        flushRemaining()
        inFirstPass = false
        out.push(el.raw)
        continue
      }
      if (inFirstPass && el.tag === 'note') {
        const isChord = /<chord\b/i.test(el.raw)
        const isGrace = /<grace\b/i.test(el.raw)
        if (!isChord && !isGrace) {
          const dur = extractTagNumber(el.raw, 'duration') ?? 0
          flushPendingBefore(Math.max(1, dur))
          timelineCursor += dur
        }
        out.push(el.raw)
        continue
      }
      if (inFirstPass && el.tag === 'forward') {
        const dur = extractTagNumber(el.raw, 'duration') ?? 0
        flushPendingBefore(Math.max(1, dur))
        timelineCursor += dur
        out.push(el.raw)
        continue
      }
      out.push(el.raw)
    }

    if (inFirstPass) {
      flushRemaining()
    }

    return `${openTag}${out.join('')}${closeTag}`
  })

  return stripped.slice(0, lastPart.start) + lastPart.openTag + nextLastPartBody + lastPart.closeTag + stripped.slice(lastPart.end)
}

const TEMPO_WORD_RESET_RE = /\b(rit\.?|rall\.?|accel\.?|a\s+tempo)\b/i

function parseMetronomeSignature(directionXml: string): { beatKey: string; bpm: number | null } {
  const beatUnit = directionXml.match(/<beat-unit\b[^>]*>\s*([^<]+?)\s*<\/beat-unit\s*>/i)?.[1]?.toLowerCase() ?? 'quarter'
  const dotCount = (directionXml.match(/<beat-unit-dot\b/gi) || []).length
  const perMinuteRaw = directionXml.match(/<per-minute\b[^>]*>\s*([+-]?\d+(?:\.\d+)?)\s*<\/per-minute\s*>/i)?.[1]
  const bpm = perMinuteRaw != null && Number.isFinite(Number(perMinuteRaw)) ? Number(perMinuteRaw) : null
  return { beatKey: `${beatUnit}:${dotCount}`, bpm }
}

function stripMetronomeFromDirection(directionXml: string): string {
  return directionXml.replace(/<direction\b([^>]*)>([\s\S]*?)<\/direction\s*>/i, (_full, attrs: string, body: string) => {
    const remaining = body.replace(/<direction-type\b[^>]*>[\s\S]*?<metronome\b[\s\S]*?<\/direction-type\s*>/gi, '')
    if (!/<direction-type\b/i.test(remaining) && !/<sound\b/i.test(remaining)) {
      return ''
    }
    return `<direction${attrs}>${remaining}</direction>`
  })
}

export function dedupeMusicXmlMetronomeDirections(musicXml: string): string {
  if (!/<metronome\b/i.test(musicXml)) return musicXml
  const { parts } = extractParts(musicXml)
  if (!parts.length) return musicXml

  const seenPositions = new Set<string>()
  let lastVisual: { beatKey: string; bpm: number } | null = null
  const updatedParts: Array<{ start: number; end: number; content: string }> = []

  for (let pIdx = 0; pIdx < parts.length; pIdx += 1) {
    const part = parts[pIdx]
    let measureIdx = 0

    const nextBody = part.body.replace(/(<measure\b[^>]*>)([\s\S]*?)(<\/measure\s*>)/gi, (_full, openTag: string, body: string, closeTag: string) => {
      const mIdx = measureIdx++
      const elements = scanTopLevelElements(body)
      let cursor = 0
      let changed = false
      const replacements: Array<{ start: number; end: number; text: string }> = []

      for (const el of elements) {
        if (el.tag === 'note') {
          const isChord = /<chord\b/i.test(el.raw)
          const isGrace = /<grace\b/i.test(el.raw)
          if (!isChord && !isGrace) {
            cursor += extractTagNumber(el.raw, 'duration') ?? 0
          }
          continue
        }
        if (el.tag === 'forward') {
          cursor += extractTagNumber(el.raw, 'duration') ?? 0
          continue
        }
        if (el.tag === 'backup') {
          cursor = Math.max(0, cursor - (extractTagNumber(el.raw, 'duration') ?? 0))
          continue
        }
        if (el.tag !== 'direction') continue

        if (/<metronome\b/i.test(el.raw)) {
          const posKey = `${mIdx}:${cursor}`
          const { beatKey, bpm } = parseMetronomeSignature(el.raw)
          const isSamePositionDuplicate = seenPositions.has(posKey)
          const isConsecutiveJitter =
            pIdx === 0 &&
            lastVisual != null &&
            bpm != null &&
            lastVisual.beatKey === beatKey &&
            Math.abs(bpm - lastVisual.bpm) <= 1

          if (isSamePositionDuplicate || isConsecutiveJitter) {
            replacements.push({ start: el.start, end: el.end, text: stripMetronomeFromDirection(el.raw) })
            changed = true
          } else {
            seenPositions.add(posKey)
            if (pIdx === 0 && bpm != null) {
              lastVisual = { beatKey, bpm }
            }
          }
        } else if (pIdx === 0 && TEMPO_WORD_RESET_RE.test(el.raw)) {
          lastVisual = null
        }
      }

      if (!changed) return `${openTag}${body}${closeTag}`
      let rebuilt = body
      for (let r = replacements.length - 1; r >= 0; r -= 1) {
        const rep = replacements[r]
        rebuilt = rebuilt.slice(0, rep.start) + rep.text + rebuilt.slice(rep.end)
      }
      return `${openTag}${rebuilt}${closeTag}`
    })

    updatedParts.push({ start: part.start, end: part.end, content: part.openTag + nextBody + part.closeTag })
  }

  let out = musicXml
  for (let i = updatedParts.length - 1; i >= 0; i -= 1) {
    const up = updatedParts[i]
    out = out.slice(0, up.start) + up.content + out.slice(up.end)
  }
  return out
}
