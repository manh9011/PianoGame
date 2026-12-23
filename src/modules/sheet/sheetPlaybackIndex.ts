export interface VerovioTimemapEntry {
  tstamp: number
  on?: string[]
  off?: string[]
}

export interface ActiveTimemapNote {
  id: string
  baseId: string
  onset: number
}

export function stripRepeatSuffix(id: string): string {
  return id.replace(/-rend\d+$/, '')
}

function toStringArray(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined
  const out: string[] = []
  for (const item of value) {
    if (typeof item === 'string' && item.length > 0) out.push(item)
  }
  return out.length > 0 ? out : undefined
}

export function normalizeVerovioTimemap(raw: unknown): VerovioTimemapEntry[] {
  let parsed: unknown = raw
  if (typeof raw === 'string') {
    try {
      parsed = JSON.parse(raw)
    } catch {
      return []
    }
  }
  if (!Array.isArray(parsed)) return []

  const indexed: Array<{ entry: VerovioTimemapEntry; order: number }> = []
  for (let i = 0; i < parsed.length; i += 1) {
    const item = parsed[i] as Record<string, unknown> | null | undefined
    if (!item || typeof item !== 'object') continue
    const tstamp = Number(item.tstamp)
    if (!Number.isFinite(tstamp)) continue
    const on = toStringArray(item.on)
    const off = toStringArray(item.off)
    if (!on && !off) continue
    const entry: VerovioTimemapEntry = { tstamp }
    if (on) entry.on = on
    if (off) entry.off = off
    indexed.push({ entry, order: i })
  }

  indexed.sort((a, b) => (a.entry.tstamp - b.entry.tstamp) || (a.order - b.order))
  return indexed.map(item => item.entry)
}

export class SheetTimemapCursor {
  private readonly entries: VerovioTimemapEntry[]
  private cursor = 0
  private lastMs = Number.NEGATIVE_INFINITY
  private readonly active = new Map<string, ActiveTimemapNote>()

  constructor(entries: VerovioTimemapEntry[]) {
    this.entries = entries
  }

  get size(): number {
    return this.entries.length
  }

  reset(): void {
    this.cursor = 0
    this.lastMs = Number.NEGATIVE_INFINITY
    this.active.clear()
  }

  advanceTo(
    currentMs: number,
    toleranceMs = 3,
  ): { changed: boolean; active: ReadonlyMap<string, ActiveTimemapNote> } {
    let changed = false
    if (currentMs < this.lastMs) {
      if (this.cursor > 0 || this.active.size > 0) changed = true
      this.cursor = 0
      this.active.clear()
    }

    while (
      this.cursor < this.entries.length &&
      this.entries[this.cursor].tstamp <= currentMs + toleranceMs
    ) {
      const entry = this.entries[this.cursor++]
      if (entry.off) {
        for (const id of entry.off) {
          if (this.active.delete(id)) changed = true
        }
      }
      if (entry.on) {
        for (const id of entry.on) {
          this.active.set(id, { id, baseId: stripRepeatSuffix(id), onset: entry.tstamp })
          changed = true
        }
      }
    }

    this.lastMs = currentMs
    return { changed, active: this.active }
  }
}
