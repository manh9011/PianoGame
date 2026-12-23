export const BUILTIN_SOUNDFONT_ID = 'builtin:ms-basic'
export const BUILTIN_SOUNDFONT_NAME = 'MS Basic (GM)'
export const BUILTIN_SOUNDFONT_FILE = 'MS_Basic.sf3'

export function getBuiltInSoundFontUrl(): string {
  const rawBase = (import.meta as { env?: { BASE_URL?: string } }).env?.BASE_URL ?? '/'
  const baseUrl = rawBase.endsWith('/') ? rawBase : `${rawBase}/`
  return `${baseUrl}soundfonts/${BUILTIN_SOUNDFONT_FILE}`
}
