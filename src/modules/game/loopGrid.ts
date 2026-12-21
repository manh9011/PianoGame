export interface LoopRange {
  startUs: number
  endUs: number
}

export function buildLoopGrid(measures: number[], beats: number[], durationUs: number, byBeat = false): number[] {
  if (!Number.isFinite(durationUs) || durationUs <= 0) return []
  const source = byBeat && beats.length ? beats : measures
  return [...new Set([0, ...source.filter(time => Number.isFinite(time) && time > 0 && time < durationUs), durationUs])]
    .sort((a, b) => a - b)
}

export function nearestLoopGridIndex(grid: number[], timeUs: number): number {
  if (!grid.length) return -1
  let low = 0
  let high = grid.length - 1
  while (low < high) {
    const middle = Math.floor((low + high) / 2)
    if (grid[middle] < timeUs) low = middle + 1
    else high = middle
  }
  return low > 0 && timeUs - grid[low - 1] <= grid[low] - timeUs ? low - 1 : low
}

export function createLoopRange(grid: number[], startUs: number, endUs: number): LoopRange | null {
  if (grid.length < 2) return null
  const firstIndex = nearestLoopGridIndex(grid, startUs)
  const secondIndex = nearestLoopGridIndex(grid, endUs)
  const startIndex = Math.min(firstIndex, secondIndex)
  const endIndex = Math.max(firstIndex, secondIndex)
  const boundedStart = Math.max(0, Math.min(grid.length - 2, startIndex))
  return {
    startUs: grid[boundedStart],
    endUs: grid[Math.max(boundedStart + 1, Math.min(grid.length - 1, endIndex))],
  }
}

export function moveLoopRange(grid: number[], startUs: number, endUs: number, deltaUs: number): LoopRange | null {
  if (grid.length < 2) return null
  const range = createLoopRange(grid, startUs, endUs)!
  const startIndex = nearestLoopGridIndex(grid, range.startUs)
  const endIndex = nearestLoopGridIndex(grid, range.endUs)
  const intervalCount = endIndex - startIndex
  const targetIndex = nearestLoopGridIndex(grid, range.startUs + deltaUs)
  const nextStartIndex = Math.max(0, Math.min(grid.length - 1 - intervalCount, targetIndex))
  return { startUs: grid[nextStartIndex], endUs: grid[nextStartIndex + intervalCount] }
}

export function resizeLoopRange(grid: number[], startUs: number, endUs: number, edge: 'start' | 'end', timeUs: number): LoopRange | null {
  if (grid.length < 2) return null
  const fixedUs = edge === 'start' ? endUs : startUs
  const index = nearestLoopGridIndex(grid, timeUs)
  if (edge === 'start') {
    let lastStartIndex = -1
    for (let i = 0; i < grid.length; i++) if (grid[i] < fixedUs) lastStartIndex = i
    if (lastStartIndex < 0) return null
    return { startUs: grid[Math.max(0, Math.min(lastStartIndex, index))], endUs: fixedUs }
  }
  let firstEndIndex = grid.length
  for (let i = 0; i < grid.length; i++) if (grid[i] > fixedUs) { firstEndIndex = i; break }
  if (firstEndIndex >= grid.length) return null
  return { startUs: fixedUs, endUs: grid[Math.max(firstEndIndex, Math.min(grid.length - 1, index))] }
}
