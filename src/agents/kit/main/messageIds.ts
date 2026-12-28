// ADR-0028
const KOLOFTS_OWN = 'koloft-'
const PASSED_ON = 'passed-on-'

// ADR-0028
export const messageIdPrefix = (koloftWroteTheOpening: boolean): string =>
  koloftWroteTheOpening ? KOLOFTS_OWN : PASSED_ON

// ADR-0028
export const isKoloftsOwnId = (id: string): boolean => id.startsWith(KOLOFTS_OWN)

export const wentThroughKoloft = (id: string): boolean =>
  isKoloftsOwnId(id) || id.startsWith(PASSED_ON)
