import fs from 'node:fs'
import path from 'node:path'
import zlib from 'node:zlib'
import { fileURLToPath } from 'node:url'

const ZIP_DATE = (1 << 5) | 1
const ZIP_TIME = 0
const ZIP_UTF8_FLAG = 0x0800
const ZIP_DEFLATE_METHOD = 8
const ZIP_STORE_METHOD = 0

/**
 * Create a deterministic standard ZIP archive buffer from `{ name, data }` entries
 * using raw DEFLATE (method 8) when smaller, or STORE (method 0) otherwise.
 */
export function buildZipBuffer(files) {
  const localChunks = []
  const centralChunks = []
  let offset = 0

  for (const file of files) {
    const nameBytes = Buffer.from(file.name, 'utf8')
    const rawData = Buffer.isBuffer(file.data) ? file.data : Buffer.from(file.data)
    const deflated = zlib.deflateRawSync(rawData, { level: 9 })
    const useDeflate = deflated.length < rawData.length
    const compData = useDeflate ? deflated : rawData
    const method = useDeflate ? ZIP_DEFLATE_METHOD : ZIP_STORE_METHOD
    const crc = zlib.crc32(rawData)

    const localHeader = Buffer.alloc(30 + nameBytes.length)
    localHeader.writeUInt32LE(0x04034b50, 0)
    localHeader.writeUInt16LE(useDeflate ? 20 : 10, 4)
    localHeader.writeUInt16LE(ZIP_UTF8_FLAG, 6)
    localHeader.writeUInt16LE(method, 8)
    localHeader.writeUInt16LE(ZIP_TIME, 10)
    localHeader.writeUInt16LE(ZIP_DATE, 12)
    localHeader.writeUInt32LE(crc, 14)
    localHeader.writeUInt32LE(compData.length, 18)
    localHeader.writeUInt32LE(rawData.length, 22)
    localHeader.writeUInt16LE(nameBytes.length, 26)
    localHeader.writeUInt16LE(0, 28)
    nameBytes.copy(localHeader, 30)

    localChunks.push(localHeader, compData)

    const centralHeader = Buffer.alloc(46 + nameBytes.length)
    centralHeader.writeUInt32LE(0x02014b50, 0)
    centralHeader.writeUInt16LE(20, 4)
    centralHeader.writeUInt16LE(useDeflate ? 20 : 10, 6)
    centralHeader.writeUInt16LE(ZIP_UTF8_FLAG, 8)
    centralHeader.writeUInt16LE(method, 10)
    centralHeader.writeUInt16LE(ZIP_TIME, 12)
    centralHeader.writeUInt16LE(ZIP_DATE, 14)
    centralHeader.writeUInt32LE(crc, 16)
    centralHeader.writeUInt32LE(compData.length, 20)
    centralHeader.writeUInt32LE(rawData.length, 24)
    centralHeader.writeUInt16LE(nameBytes.length, 28)
    centralHeader.writeUInt16LE(0, 30)
    centralHeader.writeUInt16LE(0, 32)
    centralHeader.writeUInt16LE(0, 34)
    centralHeader.writeUInt16LE(0, 36)
    centralHeader.writeUInt32LE(0, 38)
    centralHeader.writeUInt32LE(offset, 42)
    nameBytes.copy(centralHeader, 46)

    centralChunks.push(centralHeader)
    offset += localHeader.length + compData.length
  }

  const centralDir = Buffer.concat(centralChunks)
  const eocd = Buffer.alloc(22)
  eocd.writeUInt32LE(0x06054b50, 0)
  eocd.writeUInt16LE(0, 4)
  eocd.writeUInt16LE(0, 6)
  eocd.writeUInt16LE(files.length, 8)
  eocd.writeUInt16LE(files.length, 10)
  eocd.writeUInt32LE(centralDir.length, 12)
  eocd.writeUInt32LE(offset, 16)
  eocd.writeUInt16LE(0, 20)

  return Buffer.concat([...localChunks, centralDir, eocd])
}

/**
 * Pack every `<rootDir>/books-i18n/<bookId>/*.json` into
 * `<rootDir>/public/books/<bookId>/i18n.zip` (writing only when changed).
 */
export function packAllBookI18n(rootDir = process.cwd(), { quiet = false } = {}) {
  const srcRoot = path.join(rootDir, 'books-i18n')
  if (!fs.existsSync(srcRoot)) return []

  const results = []
  const bookDirs = fs
    .readdirSync(srcRoot, { withFileTypes: true })
    .filter(d => d.isDirectory())
    .map(d => d.name)
    .sort()

  for (const bookId of bookDirs) {
    const bookSrcDir = path.join(srcRoot, bookId)
    const jsonFiles = fs
      .readdirSync(bookSrcDir)
      .filter(f => f.endsWith('.json'))
      .sort()

    if (!jsonFiles.length) continue

    const entries = []
    for (const fileName of jsonFiles) {
      const fullPath = path.join(bookSrcDir, fileName)
      const rawText = fs.readFileSync(fullPath, 'utf8')
      const parsed = JSON.parse(rawText) // strict validation
      const minified = Buffer.from(JSON.stringify(parsed), 'utf8')
      entries.push({ name: fileName, data: minified })
    }

    const zipBuffer = buildZipBuffer(entries)
    const outDir = path.join(rootDir, 'public', 'books', bookId)
    fs.mkdirSync(outDir, { recursive: true })
    const outPath = path.join(outDir, 'i18n.zip')

    let changed = true
    if (fs.existsSync(outPath)) {
      const existing = fs.readFileSync(outPath)
      if (existing.equals(zipBuffer)) changed = false
    }

    if (changed) {
      fs.writeFileSync(outPath, zipBuffer)
    }

    const kb = (zipBuffer.length / 1024).toFixed(1)
    if (!quiet) {
      console.log(`[books-i18n] ${changed ? 'packed' : 'unchanged'} ${bookId}: ${entries.length} locales -> public/books/${bookId}/i18n.zip (${kb} KB)`)
    }
    results.push({ bookId, locales: entries.length, outPath, bytes: zipBuffer.length, changed })
  }

  return results
}

// Run directly via CLI (`node scripts/packBookI18n.mjs`)
const isCli = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
if (isCli) {
  packAllBookI18n(process.cwd())
}
