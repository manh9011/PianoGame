const ILLEGAL_XML_CHARS_RE = /[\x00-\x08\x0B\x0C\x0E-\x1F\uFFFE\uFFFF]/g

export function stripIllegalXmlChars(text: string): string {
  return text.replace(ILLEGAL_XML_CHARS_RE, '')
}
