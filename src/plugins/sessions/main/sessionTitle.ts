import type { Assist } from '@core/assistModels'
import type { SessionsAssistJobId } from '../shared/assistJobs'
import { NEW_WORKTREE_NAME_MAX_CHARS, newWorktreeNameFrom } from '@shared/worktreeName'

const NAME_MAX_CHARS = 40
const TASK_MAX_CHARS_SENT_FOR_A_TITLE = 4000

export const TITLE_SYSTEM = 'You write short titles.'

const FULL_WIDTH_PUNCTUATION = /[\u3000-\u303f\uff00-\uff3f]/g
const CODE_AND_PATHS = /`[^`]*`|\S*\/\S*/g
const LANGUAGE_THE_LETTERS_TELL: [RegExp, string][] = [
  [/\p{Script=Hiragana}/u, 'Japanese'],
  [/\p{Script=Hangul}/u, 'Korean'],
  [/\p{Script=Han}/u, 'Chinese']
]
const QUOTED_NAME = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]+/gu
const WORD_WITH_A_DIGIT = /[!-~]*[0-9][!-~]*/g
const LATIN_WORD = /[A-Za-z]{2,}/g
const LATIN_WORDS_THAT_OUTWEIGH_ONE_QUOTED_NAME = 3

function onlyQuotesAName(line: string): boolean {
  const names = line.match(QUOTED_NAME)?.length ?? 0
  const latin = line.replace(WORD_WITH_A_DIGIT, ' ').match(LATIN_WORD)?.length ?? 0
  return names === 0 || latin > names * LATIN_WORDS_THAT_OUTWEIGH_ONE_QUOTED_NAME
}

// ADR-0031
function languageLine(ownerWords: string | undefined): string {
  if (!ownerWords) return 'Write it in the language of the task. '
  const words = ownerWords.replace(FULL_WIDTH_PUNCTUATION, ' ').replace(CODE_AND_PATHS, ' ')
  const language = words.split('\n').every(onlyQuotesAName)
    ? undefined
    : LANGUAGE_THE_LETTERS_TELL.find(([letters]) => letters.test(words))?.[1]
  return language
    ? `Write it in ${language}, whatever language the task is in. `
    : `Write it in the language of these words of the person, whatever language the task is in: «${ownerWords.replace(QUOTED_NAME, '…')}». `
}

const titleInstructions = (ownerWords: string | undefined): string =>
  'Give the task below a very short title, so a person sees at a glance what this session is doing. ' +
  languageLine(ownerWords) +
  'At most 16 characters in Chinese or Japanese, at most 6 words otherwise. ' +
  'Leave out background, rules and filler such as "research a question". ' +
  'Reply with the title alone, no quotes, no full stop.\n\nTask:\n'

const nonEmptyLines = (text: string): string[] =>
  text
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)

const lineAsName = (line: string | undefined): string =>
  (line ?? '')
    .replace(/^-+\s*/, '')
    .slice(0, NAME_MAX_CHARS)
    .trim()

const ENDS_LIKE_A_SENTENCE = /[，,。.：:；;!！?？…]$/

const looksLikeATitle = (line: string): boolean =>
  line.length <= NAME_MAX_CHARS && !ENDS_LIKE_A_SENTENCE.test(line) && /\p{L}/u.test(line)

const firstLineName = (text: string): string => lineAsName(nonEmptyLines(text)[0])

const HTML_TAG = /<\/?(?:br|p|div|span|b|i|u|em|strong|hr|code|h[1-6])\b[^<>]*>/gi

function nameFromReply(reply: string): string {
  const lines = nonEmptyLines(reply.split(HTML_TAG).join(''))
  return lineAsName(lines.find(looksLikeATitle) ?? lines[0])
    .replace(/^["'“‘「『]+|["'”’」』。.!！]+$/g, '')
    .trim()
}

export function distinctTitle(name: string, taken: Set<string>): string {
  if (!taken.has(name)) return name
  let n = 2
  while (taken.has(`${name} ${n}`)) n++
  return `${name} ${n}`
}

const WORKTREE_NAME_SYSTEM = 'You name git worktrees.'
const WAIT_FOR_A_WORKTREE_NAME_BEFORE_THE_TIME_STAMP_MS = 8_000

const worktreeNameInstructions =
  'Give the task below a short kebab-case English name for the git worktree it will be done in, ' +
  `at most ${NEW_WORKTREE_NAME_MAX_CHARS} characters, saying what the work is. ` +
  'Reply with the name alone.\n\nTask:\n'

const NAME_LIKE_LINE = /^(?:[-*#>]+\s+)?[*`"'“‘]*([A-Za-z0-9][A-Za-z0-9_-]*)[*`"'”’.]*$/

function worktreeNameFromReply(reply: string): string | null {
  const bare = nonEmptyLines(reply).flatMap((line) => NAME_LIKE_LINE.exec(line)?.[1] ?? [])
  return newWorktreeNameFrom(bare.find((n) => n.includes('-')) ?? bare[0] ?? '')
}

const nullWhenAborted = (signal: AbortSignal): Promise<null> =>
  new Promise((done) => signal.addEventListener('abort', () => done(null), { once: true }))

export async function worktreeNameForTask(
  task: string,
  assist: Assist<SessionsAssistJobId>,
  signal?: AbortSignal
): Promise<string | null> {
  const waited = AbortSignal.timeout(WAIT_FOR_A_WORKTREE_NAME_BEFORE_THE_TIME_STAMP_MS)
  const stop = signal ? AbortSignal.any([signal, waited]) : waited
  const reply = await Promise.race([
    assist({
      row: 'title',
      system: WORKTREE_NAME_SYSTEM,
      prompt: worktreeNameInstructions + task.slice(0, TASK_MAX_CHARS_SENT_FOR_A_TITLE),
      signal: stop
    }).catch(() => null),
    nullWhenAborted(stop)
  ])
  return reply ? worktreeNameFromReply(reply) : null
}

export async function titleForTask(
  task: string,
  assist: Assist<SessionsAssistJobId>,
  ownerWords?: string
): Promise<string> {
  const reply = await assist({
    row: 'title',
    system: TITLE_SYSTEM,
    prompt: titleInstructions(ownerWords) + task.slice(0, TASK_MAX_CHARS_SENT_FOR_A_TITLE)
  })
  return (reply && nameFromReply(reply)) || firstLineName(task)
}
