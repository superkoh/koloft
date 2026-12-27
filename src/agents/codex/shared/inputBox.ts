const CODEX_COMPOSER_MARK = '›'
// CODEX§21
const WHAT_AN_EMPTY_COMPOSER_SHOWS = 'Ask Codex to do anything'

// CODEX§21
export function codexComposerDraft(lines: string[]): string | undefined {
  const draft = lines
    .findLast((line) => line.startsWith(CODEX_COMPOSER_MARK))
    ?.slice(CODEX_COMPOSER_MARK.length)
    .trim()
  return draft === WHAT_AN_EMPTY_COMPOSER_SHOWS ? '' : draft
}

// CODEX§21
export function codexRefusedTheCommandLeftInItsComposer(lines: string[], typed: string): boolean {
  const name = typed.trim().split(/\s+/)[0]
  const composerRow = lines.findLastIndex((line) => line.startsWith(CODEX_COMPOSER_MARK))
  const above = lines.slice(0, composerRow).filter((line) => line.trim())
  const newestNotice = above.slice(above.findLastIndex((line) => line.startsWith('•')))
  const withoutWrapsOrSpaces = newestNotice.join('').replace(/\s/g, '')
  return withoutWrapsOrSpaces.startsWith(`•Unrecognizedcommand'${name}'`)
}

const HOW_AN_ASK_BOX_ENDS = /\benter to (confirm or esc to cancel|submit)\b/i

// CODEX§49
export function codexShowsAnAsk(lines: string[]): boolean {
  const lastMarkedRow = lines.findLastIndex((line) =>
    line.trimStart().startsWith(CODEX_COMPOSER_MARK)
  )
  return lines.slice(lastMarkedRow + 1).some((line) => HOW_AN_ASK_BOX_ENDS.test(line))
}

const CODEX_PANEL_KEY_HINT = /^\s*←\/?→|\b(esc (back|cancel|close|exit)|q close)\b/

// CODEX§21
export function codexShowsAPanel(lines: string[]): true | undefined {
  const lastMarkedRow = lines.findLastIndex((line) => line.startsWith(CODEX_COMPOSER_MARK))
  return lines.slice(lastMarkedRow + 1).some((line) => CODEX_PANEL_KEY_HINT.test(line)) || undefined
}

export function codexShowsAPanelOnItsScreen(
  screenLines: (tabId: string) => Promise<string[] | undefined>,
  showsABoxNobodyWaitsFor: (tabId: string, lines: string[]) => boolean
): (tabId: string, screen?: string[]) => Promise<boolean | undefined> {
  return async (tabId, screen) => {
    const lines = screen ?? (await screenLines(tabId))
    const somethingDrawn = lines?.some((line) => line.trim())
    if (!lines || !somethingDrawn) return undefined
    return codexShowsAPanel(lines) || showsABoxNobodyWaitsFor(tabId, lines) || undefined
  }
}
