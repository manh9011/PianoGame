import type { BookCatalogEntry, BookLesson, BookLocaleBundle, BookManifest } from '../../types/book'
import { resolveBookAssetUrl } from './bookLoader'

interface ZipIndexEntry {
  name: string
  method: number
  compSize: number
  uncompSize: number
  localHeaderOffset: number
}

const zipBufferCache = new Map<string, ArrayBuffer>()
const pendingZipFetch = new Map<string, Promise<ArrayBuffer | null>>()

const TEXT_DECODER = new TextDecoder('utf-8')

function parseZipIndex(buffer: ArrayBuffer): Map<string, ZipIndexEntry> {
  const arr = new Uint8Array(buffer)
  const view = new DataView(buffer)
  const index = new Map<string, ZipIndexEntry>()

  let eocd = -1
  for (let i = arr.length - 22; i >= 0 && i > arr.length - 65536; i--) {
    if (arr[i] === 0x50 && arr[i + 1] === 0x4b && arr[i + 2] === 0x05 && arr[i + 3] === 0x06) {
      eocd = i
      break
    }
  }
  if (eocd < 0) return index

  const cdOffset = view.getUint32(eocd + 16, true)
  const cdCount = view.getUint16(eocd + 10, true)

  let cursor = cdOffset
  for (let i = 0; i < cdCount; i++) {
    if (cursor + 46 > arr.length) break
    if (view.getUint32(cursor, true) !== 0x02014b50) break
    const method = view.getUint16(cursor + 10, true)
    const compSize = view.getUint32(cursor + 20, true)
    const uncompSize = view.getUint32(cursor + 24, true)
    const nameLen = view.getUint16(cursor + 28, true)
    const extraLen = view.getUint16(cursor + 30, true)
    const commentLen = view.getUint16(cursor + 32, true)
    const localHeaderOffset = view.getUint32(cursor + 42, true)
    const name = TEXT_DECODER.decode(arr.subarray(cursor + 46, cursor + 46 + nameLen))
    index.set(name, { name, method, compSize, uncompSize, localHeaderOffset })
    cursor += 46 + nameLen + extraLen + commentLen
  }

  return index
}

async function readZipEntryText(buffer: ArrayBuffer, entry: ZipIndexEntry): Promise<string> {
  const arr = new Uint8Array(buffer)
  const view = new DataView(buffer)
  const offset = entry.localHeaderOffset
  if (offset + 30 > arr.length || view.getUint32(offset, true) !== 0x04034b50) {
    throw new Error(`Invalid ZIP local header for entry: ${entry.name}`)
  }
  const lfNameLen = view.getUint16(offset + 26, true)
  const lfExtraLen = view.getUint16(offset + 28, true)
  const dataStart = offset + 30 + lfNameLen + lfExtraLen
  if (dataStart + entry.compSize > arr.length) throw new Error('Truncated ZIP entry')
  const compData = arr.subarray(dataStart, dataStart + entry.compSize)

  if (entry.method === 0) {
    return TEXT_DECODER.decode(compData)
  }
  if (entry.method === 8) {
    const decompressed = new Response(
      new Blob([compData]).stream().pipeThrough(new DecompressionStream('deflate-raw')),
    )
    const inflated = await decompressed.arrayBuffer()
    if (inflated.byteLength !== entry.uncompSize) throw new Error('Incorrect ZIP entry length')
    return TEXT_DECODER.decode(inflated)
  }
  throw new Error(`Unsupported ZIP compression method ${entry.method} for entry: ${entry.name}`)
}

export async function extractLocaleFromBookI18nZip(
  buffer: ArrayBuffer,
  locale: string,
  fallbackLocales: string[] = ['en', 'vi'],
): Promise<BookLocaleBundle | null> {
  const index = parseZipIndex(buffer)
  if (!index.size) return null

  const shortLocale = locale.split(/[-_]/)[0].toLowerCase()
  const candidates = [
    `${locale}.json`,
    `${shortLocale}.json`,
    ...fallbackLocales.map(l => `${l}.json`),
  ]

  let chosen: ZipIndexEntry | undefined
  for (const name of candidates) {
    const found = index.get(name)
    if (found) {
      chosen = found
      break
    }
  }
  if (!chosen) {
    const first = index.values().next().value
    chosen = first
  }
  if (!chosen) return null

  const text = await readZipEntryText(buffer, chosen)
  const parsed = JSON.parse(text) as BookLocaleBundle
  if (!parsed?.book || `${parsed.locale}.json` !== chosen.name) throw new Error('Invalid book locale')
  return parsed
}

async function fetchBookI18nZip(bookId: string): Promise<ArrayBuffer | null> {
  const cached = zipBufferCache.get(bookId)
  if (cached) return cached

  const inflight = pendingZipFetch.get(bookId)
  if (inflight) return inflight

  const task = (async () => {
    try {
      const url = resolveBookAssetUrl(bookId, 'i18n.zip')
      const response = await fetch(url)
      if (!response.ok) return null
      const buffer = await response.arrayBuffer()
      zipBufferCache.set(bookId, buffer)
      return buffer
    } catch {
      return null
    } finally {
      pendingZipFetch.delete(bookId)
    }
  })()

  pendingZipFetch.set(bookId, task)
  return task
}

export async function loadBookLocaleBundle(
  bookId: string,
  locale: string,
): Promise<BookLocaleBundle | null> {
  const buffer = await fetchBookI18nZip(bookId)
  if (!buffer) return null
  try {
    return await extractLocaleFromBookI18nZip(buffer, locale)
  } catch (error) {
    zipBufferCache.delete(bookId)
    console.warn('[books] Invalid translation archive', bookId, error)
    return null
  }
}

export function applyCatalogLocalization(
  entry: BookCatalogEntry,
  bundle: BookLocaleBundle | null | undefined,
): BookCatalogEntry {
  if (!bundle?.book) return entry
  return {
    ...entry,
    title: bundle.book.title || entry.title,
    subtitle: bundle.book.subtitle ?? entry.subtitle,
    author: bundle.book.author || entry.author,
    levelLabel: bundle.book.levelLabel || entry.levelLabel,
    description: bundle.book.description || entry.description,
  }
}

export function applyBookLocalization(
  manifest: BookManifest,
  bundle: BookLocaleBundle | null | undefined,
): BookManifest {
  if (!bundle) return manifest
  return {
    ...manifest,
    language: bundle.locale,
    title: bundle.book?.title || manifest.title,
    subtitle: bundle.book?.subtitle ?? manifest.subtitle,
    author: bundle.book?.author || manifest.author,
    description: bundle.book?.description || manifest.description,
    chapters: manifest.chapters.map(ch => {
      const tr = bundle.chapters?.[ch.id]
      if (!tr) return ch
      return {
        ...ch,
        title: tr.title || ch.title,
        subtitle: tr.subtitle ?? ch.subtitle,
      }
    }),
    lessons: manifest.lessons.map(lesson => {
      const tr = bundle.lessons?.[lesson.id]
      if (!tr) return lesson
      return {
        ...lesson,
        scoreText: bundle.scoreText,
        title: tr.title || lesson.title,
        subtitle: tr.subtitle ?? lesson.subtitle,
        summary: tr.summary ?? lesson.summary,
        theoryBlocks: tr.theoryBlocks ?? lesson.theoryBlocks,
        practiceTips: tr.practiceTips ?? lesson.practiceTips,
      }
    }),
  }
}


export function localizeBookScore(xml: string, lesson: Pick<BookLesson, 'title' | 'scoreText'>): string {
  if (!lesson.scoreText) return xml
  return xml.replace(/(<(words|part-name|work-title)\b[^>]*>)([^<]*)(<\/\2>)/g, (whole, open: string, tag: string, text: string, close: string) => {
    const original = text.trim().replace(/&gt;/g, '>').replace(/&lt;/g, '<').replace(/&amp;/g, '&')
    const translated = tag === 'work-title' ? lesson.title : lesson.scoreText?.[original]
    if (typeof translated !== 'string') return whole
    const escaped = translated.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    return `${open}${escaped}${close}`
  })
}
