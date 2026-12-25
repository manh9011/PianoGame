export declare function packAllBookI18n(
  rootDir?: string,
  options?: { quiet?: boolean },
): Array<{
  bookId: string
  locales: number
  outPath: string
  bytes: number
  changed: boolean
}>
