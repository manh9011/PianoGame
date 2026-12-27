import type { BookCatalogEntry } from '../../types/book'

export const BOOK_CATALOG: BookCatalogEntry[] = [
  {
    id: 'methode-rose',
    title: 'Méthode Rose',
    subtitle: 'Piano vỡ lòng cho người mới bắt đầu',
    author: 'Ernest Van de Velde',
    year: '1862–1951',
    description:
      'Giáo trình piano cổ điển kinh điển dẫn dắt từng bước từ tư thế ngồi đàn, khóa Sol, bài tập 5 ngón tay, nhịp phách đến song tấu 4 tay và các tác phẩm kinh điển.',
    levelLabel: 'Cơ bản → Sơ cấp',
    coverPath: 'cover.jpg',
  },
  {
    id: 'methode-rose-essor',
    title: 'ESSOR — Từ cổ điển đến hiện đại',
    subtitle: 'Tiếp nối Méthode Rose',
    author: 'Ernest Van de Velde',
    year: '1960',
    description: 'Tiếp nối Méthode Rose — 1960, Éditions Van de Velde',
    levelLabel: 'Sơ cấp',
    coverPath: 'cover.jpg',
  },
  {
    id: 'methode-rose-deliateur',
    title: 'Le Déliateur',
    subtitle: 'Giáo trình kỹ thuật piano theo trình độ',
    author: 'Ernest Van de Velde',
    year: '1963',
    description: 'Le Déliateur — Giáo trình piano kỹ thuật, ấn bản được Pierre Maillard-Verger hiệu đính và phát triển, 1963.',
    levelLabel: 'Kỹ thuật piano',
    coverPath: 'cover.jpg',
  },
]
