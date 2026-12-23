import type { ReportPage } from '@core/agent/manifest'

const TITLE = /^\s*>_ Session status\b/
const KEY_HINT_THAT_NAMES_THE_PAGE_KEYS = /^\s*←\/?→/
const STARTS_A_FIELD = /^[ ›] \S/
const MORE_ROWS_BELOW = /\s+↓$/
const LABEL_ENDS = /:(?:\s|$)/

// CODEX§21
export function codexStatusReportPage(lines: string[]): ReportPage | undefined {
  const drawn = lines.filter((line) => line.trim())
  if (!KEY_HINT_THAT_NAMES_THE_PAGE_KEYS.test(drawn.at(-1) ?? '')) return undefined
  const titleRow = drawn.findLastIndex((line) => TITLE.test(line))
  if (titleRow < 0) return undefined
  const firstFieldRow = titleRow + 2
  const fields = new Map<string, string>()
  let label = ''
  const rows = drawn.slice(firstFieldRow, -1).map((row) => row.trimEnd())
  for (const row of rows.map((row) => row.replace(MORE_ROWS_BELOW, ''))) {
    if (STARTS_A_FIELD.test(row)) {
      label = row.slice(2).split(LABEL_ENDS)[0]
      fields.set(label, row)
    } else fields.set(label, `${fields.get(label) ?? ''}\n${row}`)
  }
  return {
    title: drawn[titleRow],
    fields,
    cutOffByTheWindow: MORE_ROWS_BELOW.test(rows.at(-1) ?? '')
  }
}
