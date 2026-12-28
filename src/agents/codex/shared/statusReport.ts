import type { ReportPage } from '@core/agent/manifest'

const TITLE = /^\s*>_ Session status\b/
const KEY_HINT_THAT_NAMES_THE_PAGE_KEYS = /^\s*←\/?→/
const STARTS_A_FIELD = /^[ ›] \S/
const MORE_ROWS_BELOW = /\s+↓$/
const SAME_LABEL_AGAIN = ' (again)'
const LABEL_ENDS = /:(?:\s|$)/

// CODEX§21
export function codexStatusReportPage(lines: string[]): ReportPage | undefined {
  const drawn = lines.filter((line) => line.trim())
  if (!KEY_HINT_THAT_NAMES_THE_PAGE_KEYS.test(drawn.at(-1) ?? '')) return undefined
  const titleRow = drawn.findLastIndex((line) => TITLE.test(line))
  if (titleRow < 0) return undefined
  const firstFieldRow = titleRow + 2
  const rowsByField = new Map<string, string>()
  let field = ''
  const rows = drawn.slice(firstFieldRow, -1).map((row) => row.trimEnd())
  for (const drawnRow of rows) {
    const row = drawnRow.replace(MORE_ROWS_BELOW, '')
    if (STARTS_A_FIELD.test(row)) {
      field = row.slice(2).split(LABEL_ENDS)[0]
      while (rowsByField.has(field)) field += SAME_LABEL_AGAIN
      rowsByField.set(field, row)
    } else rowsByField.set(field, `${rowsByField.get(field) ?? ''}\n${row}`)
  }
  return {
    title: drawn[titleRow],
    rowsByField,
    cutOffByTheWindow: MORE_ROWS_BELOW.test(rows.at(-1) ?? '')
  }
}
