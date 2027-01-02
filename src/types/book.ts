import type { HandSelection } from '../modules/game/playSession'

export type BookDifficulty = 'easy' | 'medium' | 'hard'
export type BookStudyMode = BookDifficulty | 'free'
export type BookLessonType = 'theory' | 'exercise' | 'duet' | 'piece' | 'scale'
export type BookLessonStatus = 'locked' | 'unlocked' | 'passed'
export type BookHandScores = Record<HandSelection, number>

export type BookTheoryBlock =
  | { kind: 'heading'; text: string; level?: 2 | 3 }
  | { kind: 'paragraph'; text: string }
  | { kind: 'callout'; tone?: 'info' | 'tip' | 'note'; title?: string; text: string }
  | { kind: 'timeline'; items: Array<{ era: string; title: string; description: string }> }
  | { kind: 'list'; ordered?: boolean; items: string[] }
  | {
      kind: 'diagram'
      diagramId:
        | 'treble-keyboard'
        | 'bass-keyboard'
        | 'rhythm-values'
        | 'rhythm-patterns'
        | 'rests-values'
        | 'accidentals'
        | 'dynamics-scale'
        | 'posture-tips'
      caption?: string
      rows?: Array<{ name: string; desc: string; beats?: string }>
      meters?: string[]
    }
  | {
      kind: 'figures'
      columns?: 2 | 3
      items: Array<{
        imagePath: string
        alt: string
        caption?: string
      }>
    }

export interface BookLessonTrackRole {
  partIndex: number
  role: 'right' | 'left' | 'background'
  label?: string
}

export interface BookLesson {
  id: string
  chapterId: string
  order: number
  pageRef?: string
  title: string
  subtitle?: string
  type: BookLessonType
  summary?: string
  theoryBlocks?: BookTheoryBlock[]
  musicXmlPath?: string
  playbackMusicXmlPath?: string
  alternateHandsOnRepeat?: boolean
  defaultHand?: 'right' | 'left' | 'both'
  allowedHands?: Array<'right' | 'left' | 'both'>
  targetTempoBpm?: number
  passScore?: number
  trackRoles?: BookLessonTrackRole[]
  practiceTips?: string[]
  scoreText?: Record<string, string>
}

export interface BookChapter {
  id: string
  order: number
  title: string
  subtitle?: string
  lessonIds: string[]
}

export interface BookManifest {
  id: string
  title: string
  subtitle?: string
  author: string
  year?: string
  description: string
  language?: string
  defaultPassScore: number
  chapters: BookChapter[]
  lessons: BookLesson[]
}

export interface BookCatalogEntry {
  id: string
  title: string
  subtitle?: string
  author: string
  year?: string
  description: string
  levelLabel: string
  coverPath: string
}

export interface BookLessonTranslation {
  title?: string
  subtitle?: string
  summary?: string
  theoryBlocks?: BookTheoryBlock[]
  practiceTips?: string[]
}

export interface BookChapterTranslation {
  title?: string
  subtitle?: string
}

export interface BookLocaleBundle {
  locale: string
  book: {
    title?: string
    subtitle?: string
    author?: string
    levelLabel?: string
    description?: string
  }
  chapters: Record<string, BookChapterTranslation>
  lessons: Record<string, BookLessonTranslation>
  scoreText?: Record<string, string>
}

export interface BookLessonProgressEntry {
  bestScore: number
  bestByHand?: BookHandScores
  soloHand?: 'left' | 'right'
  passed: boolean
  attempts: number
  lastScore?: number
  lastPlayedAt?: number
  passedAt?: number
}

export interface BookDifficultyProgress {
  lessons: Record<string, BookLessonProgressEntry>
  lastLessonId?: string
  updatedAt: number
}

export interface BookProgressState {
  activeMode: BookStudyMode
  byDifficulty: Record<BookDifficulty, BookDifficultyProgress>
  updatedAt: number
}

export interface EvaluatedBookLessonStatus {
  status: BookLessonStatus
  bestScore: number
  bestByHand?: BookHandScores
  attempts: number
  passScore: number
}
