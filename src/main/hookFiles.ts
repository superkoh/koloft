import fs from 'fs'
import path from 'path'
import { REMOTE_HOOK_DIR } from './remote/paths'
import { writeWholeInBackground } from './backgroundFile'
import { OWNER_WORDS_QUOTED_CHARS } from '@core/ownerWords'

export const NOTICE_ENV = 'KOLOFT_NOTICE'
export const NOTICE_SUFFIX = '.notice'
export const NOTICE_THIS_TURN = '.turn'

// ADR-0028
export const SENT_WORDS_SUFFIX = '.discord-said'
// ADR-0028
export const SENT_IDS_SUFFIX = '.discord-ids'

export const HANDED_OVER_TASK_COMES_FIRST = '.task-first'
export const SAID_TO_THE_STARTER = '.said-to-the-starter'

export const STATUS_LOG_SUFFIX = '.status.jsonl'

export const READ_ITS_TMUX_SESSION_INTO_TM = `tm=""
if [ "$KOLOFT_TMUX_FOLLOW" = "1" ] && [ -n "$TMUX" ]; then
  tm="$(tmux display-message -p -t "$TMUX_PANE" '#S' 2>/dev/null | tr -d '"\\\\[:cntrl:]')"
fi`

export const LEVEL_CHANGED_EVENT = 'level'
export const LEVEL_SHOWN_SUFFIX = '.level'

export function levelShownFile(regDir: string, tabId: string): string {
  return path.join(regDir, `${tabId}${LEVEL_SHOWN_SUFFIX}`)
}

export function statusLogOf(regDir: string, tabId: string): string {
  return path.join(regDir, `${tabId}${STATUS_LOG_SUFFIX}`)
}

function quotedOwnerWords(ownerWords: string): string {
  return JSON.stringify(ownerWords.slice(0, OWNER_WORDS_QUOTED_CHARS)).slice(1, -1)
}

// ADR-0031
export function seedOwnerWords(said: string, ownerWords: string): void {
  fs.writeFileSync(said, quotedOwnerWords(ownerWords))
}

// ADR-0031
export function handedOverOwnerWordsFiles(ownerWords: string): Record<string, string> {
  return {
    '': quotedOwnerWords(ownerWords),
    [HANDED_OVER_TASK_COMES_FIRST]: '',
    [SAID_TO_THE_STARTER]: ''
  }
}

// ADR-0031
export function seedHandedOverOwnerWords(said: string, ownerWords: string): void {
  for (const [suffix, text] of Object.entries(handedOverOwnerWordsFiles(ownerWords)))
    fs.writeFileSync(said + suffix, text)
}

export const SENT_NOTES_KEPT_PER_TAB = 100
export const SENT_NOTES_TRIMMED_ONCE_PAST = 2 * SENT_NOTES_KEPT_PER_TAB

export function sentIdsFile(regDir: string, tabId: string): string {
  return path.join(regDir, `${tabId}${SENT_IDS_SUFFIX}`)
}

export function remoteSentIdsFile(tabId: string): string {
  return `${REMOTE_HOOK_DIR}/${tabId}${SENT_IDS_SUFFIX}`
}

export function sentWordsFile(regDir: string, tabId: string): string {
  return path.join(regDir, `${tabId}${SENT_WORDS_SUFFIX}`)
}

export function saidFile(regDir: string, tabId: string): string {
  return path.join(regDir, `${tabId}.said`)
}

// ADR-0031
export function quotedPrompt(regDir: string, tabId: string): string | undefined {
  let escaped: string
  try {
    escaped = fs.readFileSync(saidFile(regDir, tabId), 'utf8').trimEnd()
  } catch {
    return undefined
  }
  return textOfNoticeLines(escaped) || undefined
}

export function noticeFile(regDir: string, tabId: string): string {
  return path.join(regDir, `${tabId}${NOTICE_SUFFIX}`)
}

export function remoteNoticeFile(tabId: string): string {
  return `${REMOTE_HOOK_DIR}/${tabId}${NOTICE_SUFFIX}`
}

export function remoteSentWordsFile(tabId: string): string {
  return `${REMOTE_HOOK_DIR}/${tabId}${SENT_WORDS_SUFFIX}`
}

export function sentWordsLine(text: string): string {
  return `${JSON.stringify(text).slice(1, -1)}\n`
}

export function noticeLine(text: string): string {
  return JSON.stringify(`${text}\n\n`).slice(1, -1)
}

export type NoticeKept = 'fresh' | 'merged'

export interface NoticeLeft {
  kept: NoticeKept
  unread: string
}

export interface NoticeFile {
  leave(fresh: string, merged?: string): Promise<NoticeLeft>
  drop(): Promise<void>
}

export function textOfNoticeLines(lines: string): string {
  try {
    return JSON.parse(`"${lines}"`) as string
  } catch {
    return ''
  }
}

function claimed(file: string): { text: string; put: string } | undefined {
  const put = `${file}.${process.pid}`
  try {
    fs.renameSync(file, put)
    return { text: fs.readFileSync(put, 'utf8'), put }
  } catch {
    return undefined
  }
}

export function localNotice(file: string, unreadUnder?: string): NoticeFile {
  const earlier = unreadUnder === file ? undefined : unreadUnder
  return {
    leave: async (fresh, merged) => {
      let kept: NoticeKept = 'fresh'
      const taken = earlier ? claimed(earlier) : undefined
      const before = taken?.text ?? ''
      const unreadIsStillThere = (): boolean => fs.existsSync(file)
      try {
        if (merged !== undefined && unreadIsStillThere()) {
          const text = before + noticeLine(merged)
          if (await writeWholeInBackground(file, text, unreadIsStillThere)) kept = 'merged'
        }
        if (kept === 'fresh') await writeWholeInBackground(file, before + noticeLine(fresh))
      } catch (error) {
        if (taken && earlier) fs.renameSync(taken.put, earlier)
        throw error
      }
      if (taken && earlier) {
        fs.rmSync(taken.put, { force: true })
        fs.rmSync(`${earlier}${NOTICE_THIS_TURN}`, { force: true })
      }
      return { kept, unread: textOfNoticeLines(before) }
    },
    drop: async () => {
      for (const f of [file, earlier].filter((f): f is string => !!f))
        for (const g of [f, `${f}${NOTICE_THIS_TURN}`]) fs.rmSync(g, { force: true })
    }
  }
}
