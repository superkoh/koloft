import type { AskWhat, PendingAsk, Question } from '@core/agent/ask'

import {
  AN_ASK_IS_READY_FOR_KEYS_WITHIN_MS,
  A_TAKEN_ANSWER_SHOWS_WITHIN_MS,
  PLAN_IS_IN_ITS_SESSION,
  questionText
} from '@core/agent/ask'

export { A_TAKEN_ANSWER_SHOWS_WITHIN_MS, PLAN_IS_IN_ITS_SESSION }
export const THE_TURN_ENDS_AFTER_A_NO_WITHIN_MS = A_TAKEN_ANSWER_SHOWS_WITHIN_MS
export const A_NO_AND_THE_WORDS_AFTER_IT_GO_IN_WITHIN_MS =
  AN_ASK_IS_READY_FOR_KEYS_WITHIN_MS +
  A_TAKEN_ANSWER_SHOWS_WITHIN_MS +
  THE_TURN_ENDS_AFTER_A_NO_WITHIN_MS

const REPLY_YES_OR_SAY_WHAT_TO_CHANGE = 'Reply yes to approve, or say what to change.'
const REPLY_YES_OR_SAY_WHAT_INSTEAD = 'Reply yes or no, or say what to do instead.'

const asksTo = (who: string, verb: string, what: string): string =>
  `${who} asks to ${verb}: ${what}`

type Approval = Extract<AskWhat, { kind: 'approval' }>

const FENCE = '```'
const UNSEEN_OR_STARTS_A_LINE_UNSEEN =
  /\r(?!\n)|[\u0085\u200b-\u200f\u2028-\u202e\u2060\u2066-\u2069\ufeff]/g
const MAY_START_ANY_LINE = /\r\n?|[\n\u0085\u2028\u2029]/g
const A_BACKTICK_NEXT_TO_ANOTHER = /`(?=`)/g
const KEPT_APART = '`\u200b'

const named = (c: string): string =>
  `<U+${c.charCodeAt(0).toString(16).toUpperCase().padStart(4, '0')}>`

function asCodeAsItIs(text: string): string {
  const shown = text
    .replace(UNSEEN_OR_STARTS_A_LINE_UNSEEN, named)
    .replace(A_BACKTICK_NEXT_TO_ANOTHER, KEPT_APART)
  return `${FENCE}\n${shown}\n${FENCE}`
}

function asCodeOnOneLine(text: string): string {
  const shown = text
    .replace(MAY_START_ANY_LINE, ' ')
    .replace(UNSEEN_OR_STARTS_A_LINE_UNSEEN, named)
    .replace(A_BACKTICK_NEXT_TO_ANOTHER, KEPT_APART)
  return shown.includes('`') ? `\`\` ${shown} \`\`` : `\`${shown}\``
}

function approvalText(a: Approval, who: string): string {
  const why = a.reason ? ` (${asCodeOnOneLine(a.reason)})` : ''
  const withInput = (head: string): string =>
    a.input === undefined ? head : `${head}\n${asCodeAsItIs(a.input)}`
  if (a.file)
    return withInput(
      asksTo(who, a.file.reads ? 'read' : 'edit', asCodeOnOneLine(a.file.path) + why)
    )
  if (a.command) return `${who} asks to run${why}:\n${asCodeAsItIs(a.command)}`
  if (a.tool) return withInput(`${who} asks to use ${asCodeOnOneLine(a.tool.name)}${why}:`)
  return `${who} asks for your approval${a.reason ? `: ${asCodeOnOneLine(a.reason)}` : ''}`
}

function planText(plan: string): string {
  return `Approve this plan?\n\n${plan}`
}

export interface Choice {
  label: string
  reply: string
  style: 'secondary' | 'success' | 'danger'
}

export const YES_OR_NO: Choice[] = [
  { label: 'Yes', reply: 'yes', style: 'success' },
  { label: 'No', reply: 'no', style: 'danger' }
]

const APPROVE_OR_REJECT: Choice[] = [
  { label: 'Approve', reply: 'yes', style: 'success' },
  { label: 'Reject', reply: 'no', style: 'danger' }
]

export function optionChoices(q: Question): Choice[] {
  return q.options.map((o, i) => ({
    label: `${i + 1}. ${o.label}`,
    reply: String(i + 1),
    style: 'secondary'
  }))
}

export interface DialogView {
  text: string
  choices: Choice[]
}

// CC§14
export function dialogView(ask: PendingAsk, who: string): DialogView {
  const what = ask.what
  if (what.kind === 'plan')
    return { text: planText(what.plan ?? PLAN_IS_IN_ITS_SESSION), choices: APPROVE_OR_REJECT }
  if (what.kind === 'approval') return { text: approvalText(what, who), choices: YES_OR_NO }
  const [only, ...more] = what.questions
  return {
    text: what.questions.map(questionText).join('\n\n'),
    choices: only && !more.length && !only.picksSeveral ? optionChoices(only) : []
  }
}

export const ONE_LINE_PER_QUESTION =
  'Reply with one line per question: a number or your own answer.'
const ONE_LINE_PER_QUESTION_SOME_PICK_SEVERAL =
  'Reply with one line per question: a number (or several, split by commas, where it takes more than one) or your own answer.'
const PICK_SEVERAL =
  'Reply with the numbers of the options you pick, split by commas, or your own answer.'

function severalPicksHow(qs: Question[]): string | undefined {
  if (!qs.some((q) => q.picksSeveral)) return undefined
  return qs.length > 1 ? ONE_LINE_PER_QUESTION_SOME_PICK_SEVERAL : PICK_SEVERAL
}

export const PICK_ONE_OPTION = 'Reply with the number or the name of one option.'
export const PICK_OR_OWN_WORDS =
  'Reply with the number or the name of one option, or with your own answer.'
export const NO_OWN_WORDS =
  'Tap a button, or reply with the number or the name of one option. To answer in your own words, answer it at the Mac.'

const ONE_LINE_PER_PICK = 'Reply with one line per question: the number or the name of one option.'

function onePickHow(qs: Question[]): string {
  const ownWords = qs.some((x) => x.takesOwnWords)
  if (qs.length > 1) return ownWords ? ONE_LINE_PER_QUESTION : ONE_LINE_PER_PICK
  return ownWords ? PICK_OR_OWN_WORDS : PICK_ONE_OPTION
}

export function howToAnswer(qs: Question[]): string {
  return severalPicksHow(qs) ?? onePickHow(qs)
}

export function cannotAnswer(qs: Question[]): string {
  const how = howToAnswer(qs)
  return how === PICK_ONE_OPTION ? NO_OWN_WORDS : how
}

export function askHow(ask: PendingAsk): string {
  const what = ask.what
  if (what.kind === 'questions') return howToAnswer(what.questions)
  return what.kind === 'plan' ? REPLY_YES_OR_SAY_WHAT_TO_CHANGE : REPLY_YES_OR_SAY_WHAT_INSTEAD
}

export const ANSWER_NOT_TAKEN = 'Koloft sent your answer, but the session still waits for it.'
const SAID_NO_WITHOUT_THE_WORDS = 'Koloft said no for you, but did not send your words'
export const noTakenWordsNotSent = (why: string): string => `${SAID_NO_WITHOUT_THE_WORDS}: ${why}`
export const NO_TAKEN_WORDS_NOT_SENT = noTakenWordsNotSent(
  'the session did not get ready for them. Send them again as a message.'
)
export const saidNoWithoutTheWords = (error: string): boolean =>
  error.startsWith(SAID_NO_WITHOUT_THE_WORDS)
