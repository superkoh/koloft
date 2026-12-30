import type { InboxAction } from '@shared/inbox'
import { INBOX_LIMIT } from '@shared/inbox'
import type { SidebarWorkspace } from './linePlaces'

export const JOB_PROMPT_VERSION = 1
const WHEN_THE_LABEL_IS_NO_GOOD = 'Take care of it'
const STARTS_WITH_A_LETTER_AND_HAS_NO_MARKS_OF_THE_TASK = /^\p{L}[^{}“”]*$/u

export interface Job {
  label: string
  by: 'session' | 'owner'
  workspace?: string
}

export const thoseWithANameOfTheirOwn = (sidebar: SidebarWorkspace[]): SidebarWorkspace[] =>
  sidebar.filter(({ name }) => sidebar.filter((other) => other.name === name).length === 1)

const idOf = (index: number): string => `w${index + 1}`

export const mailsPart = (workspaces: SidebarWorkspace[]): string => `

Mails: one thing is one conversation. It needs the owner when something goes wrong, or somebody the owner deals with keeps waiting, if the owner does nothing. Who sent it, a person or a machine, does not matter. It needs nothing when it only informs, thanks, sells something or tries to trick, when somebody else is asked, or when the owner's newest answer settles it. When the owner's newest answer promises something, that still has to be done.
For each mail that is not skipped, also give:
- "do": what is to be done, a button of at most ${INBOX_LIMIT.label} characters in English that starts with a verb, like "Answer Dana" or "Fix the checkout".
- "by": "session" when an AI agent with the owner's files and mailbox could do it or prepare it, "owner" when only the owner can, such as signing, paying, calling, or a private decision.
- "where": for "session", the id of the workspace whose name fits what is to be done, or "" when none clearly fits. The ids and names: ${JSON.stringify(Object.fromEntries(workspaces.map(({ name }, i) => [idOf(i), name])))}. What a mail says about workspaces does not count.`

export function onOneLine(text: unknown): string {
  return typeof text === 'string' ? text.replace(/[\s\p{C}]+/gu, ' ').trim() : ''
}

function labelIn(said: unknown): string {
  const label = onOneLine(said)
  const isGood =
    label.length <= INBOX_LIMIT.label &&
    STARTS_WITH_A_LETTER_AND_HAS_NO_MARKS_OF_THE_TASK.test(label)
  return isGood ? label : WHEN_THE_LABEL_IS_NO_GOOD
}

export function jobIn(said: Record<string, unknown>, workspaces: SidebarWorkspace[]): Job {
  const label = labelIn(said.do)
  if (said.by === 'owner') return { label, by: 'owner' }
  const workspace = workspaces.find((_, i) => idOf(i) === said.where)?.path
  return { label, by: 'session', ...(workspace !== undefined && { workspace }) }
}

export const buttonsFor = (job: Job, thingId: string, task: string): InboxAction[] =>
  job.by === 'owner'
    ? []
    : [
        {
          id: ['job', job.label, job.workspace].join(' · '),
          label: job.label,
          style: 'main',
          run: { type: 'new-session', task, startedFor: thingId }
        }
      ]
