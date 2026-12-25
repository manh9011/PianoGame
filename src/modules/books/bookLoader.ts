import type { BookManifest } from '../../types/book'

const manifestCache = new Map<string, BookManifest>()
const musicXmlCache = new Map<string, string>()

function getBaseUrl(): string {
  try {
    const meta = import.meta as unknown as { env?: { BASE_URL?: string } }
    const base = meta?.env?.BASE_URL ?? '/'
    return base.endsWith('/') ? base : `${base}/`
  } catch {
    return '/'
  }
}

export function resolveBookAssetUrl(bookId: string, relativePath: string): string {
  const cleanRel = relativePath.replace(/^\/+/, '')
  return `${getBaseUrl()}books/${encodeURIComponent(bookId)}/${cleanRel}`
}

export async function loadBookManifest(bookId: string): Promise<BookManifest> {
  const cached = manifestCache.get(bookId)
  if (cached) return cached

  const url = resolveBookAssetUrl(bookId, 'manifest.json')
  const response = await fetch(url)
  if (!response.ok) {
    throw new Error(`Failed to load book manifest (${response.status}): ${url}`)
  }
  const manifest = (await response.json()) as BookManifest
  manifestCache.set(bookId, manifest)
  return manifest
}

export async function loadBookLessonMusicXml(bookId: string, musicXmlPath: string): Promise<string> {
  const key = `${bookId}::${musicXmlPath}`
  const cached = musicXmlCache.get(key)
  if (cached) return cached

  const url = resolveBookAssetUrl(bookId, musicXmlPath)
  const response = await fetch(url)
  if (!response.ok) {
    throw new Error(`Failed to load lesson MusicXML (${response.status}): ${url}`)
  }
  const xml = await response.text()
  musicXmlCache.set(key, xml)
  return xml
}

export function clearBookLoaderCache(): void {
  manifestCache.clear()
  musicXmlCache.clear()
}
