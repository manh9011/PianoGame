import type { ScoreLibraryItem } from '../../types/scoreLibrary'

const SAVED_SCORES_STORAGE_KEY = 'pianogame:saved-scores'

export function scoreUniqueKey(userId: string, scoreId: string): string {
  return `${userId}:${scoreId}`
}

export function loadSavedScores(): ScoreLibraryItem[] {
  try {
    if (typeof localStorage === 'undefined') return []
    const raw = localStorage.getItem(SAVED_SCORES_STORAGE_KEY)
    if (!raw) return []
    const parsed = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    return parsed.filter(
      (item): item is ScoreLibraryItem =>
        Boolean(item && typeof item === 'object' && typeof item.user_id === 'string' && typeof item.score_id === 'string'),
    )
  } catch {
    return []
  }
}

export function persistSavedScores(scores: ScoreLibraryItem[]): void {
  try {
    if (typeof localStorage === 'undefined') return
    localStorage.setItem(SAVED_SCORES_STORAGE_KEY, JSON.stringify(scores))
  } catch {
    // Ignore quota or storage restriction errors
  }
}

export function isScoreSaved(scores: ScoreLibraryItem[], userId: string, scoreId: string): boolean {
  const targetKey = scoreUniqueKey(userId, scoreId)
  return scores.some(item => scoreUniqueKey(item.user_id, item.score_id) === targetKey)
}

export function saveScoreItem(score: ScoreLibraryItem): ScoreLibraryItem[] {
  const existing = loadSavedScores()
  const key = scoreUniqueKey(score.user_id, score.score_id)
  const next = [score, ...existing.filter(item => scoreUniqueKey(item.user_id, item.score_id) !== key)]
  persistSavedScores(next)
  return next
}

export function removeSavedScore(userId: string, scoreId: string): ScoreLibraryItem[] {
  const existing = loadSavedScores()
  const key = scoreUniqueKey(userId, scoreId)
  const next = existing.filter(item => scoreUniqueKey(item.user_id, item.score_id) !== key)
  persistSavedScores(next)
  return next
}
