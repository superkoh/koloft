export const isVersionWord = (word: string): boolean => /^\d+(\.\d+)*$/.test(word)

export function withoutBrandOrVersion(id: string, brand: string): string {
  const kept = id
    .split('-')
    .filter((word, i) => !isVersionWord(word) && !(i === 0 && word === brand))
  return kept.length ? kept.join('-') : id
}
