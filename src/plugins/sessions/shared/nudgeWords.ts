import { PLAN_IS_IN_ITS_SESSION } from '@core/agent/ask'

// CC§42 AGY§40
export const SHOW_PLAN_AGAIN =
  'Your session stopped while your plan waited for the owner, so it no longer shows on your screen. Ask the owner to approve the same plan again, the same way as before; if you are no longer in plan mode, enter it first.'

export const askTheOwnerWhatIsNext = (questionTool: string): string =>
  `Your turn ended without a question to the owner, and nobody has spoken to you for a while. First decide whether the owner needs to hear from you now. Ask nothing, and end with one short line, only when the owner said they will come back to you once something is done (such as "wait until the migration finishes"), or when you only wait on work you started (another session, a background command) and nothing needs the owner's decision yet. If you stopped for the owner's go-ahead, ask for it with ${questionTool}. If something waits on the owner's decision (such as a pull request ready to merge), ask about it now with ${questionTool}, even while other work still runs. Otherwise ask the owner what comes next with ${questionTool}. Ask in the owner's language. If work toward your task is left, offer the next steps you would take, your pick first. If the task is done, ask whether to close this session (koloft session close), and offer first the concrete things still worth doing, never a bare "keep this session". Never put closing or deleting as the first option. Do nothing else in this turn.`

export const askTheOwnerAboutNotClosing = (questionTool: string, why: string): string =>
  `This scheduled run is set to close when done, but Koloft could not close it: ${why}. Tell the owner what is holding it open and ask what to do with ${questionTool}, in the owner's language, unless the task says not to ask. Offer concrete options, your pick first, and never put deleting or discarding work as the first option. Do nothing else in this turn.`

export const askYourQuestionAgain = (questionTool: string, question?: string): string =>
  `Koloft closed your open question; the owner did not dismiss it. Ask it again with ${questionTool}.` +
  (question ? ` Your record of this conversation may not hold it. It was:\n${question}` : '')

export const showYourPlanAgain = (plan?: string): string =>
  SHOW_PLAN_AGAIN +
  (plan && plan !== PLAN_IS_IN_ITS_SESSION
    ? ` Your record of this conversation may not hold it. It was:\n${plan}`
    : '')

const listOf = (commands: { id: string; label: string }[]): string =>
  commands.map((c) => `- ${c.id} · ${c.label.replace(/\s*\n\s*/g, ' ')}`).join('\n')

// CC§40
export const checkYourWaitingCommands = (
  commands: { id: string; label: string }[],
  quietMinutes: number
): string =>
  `These background commands have used no CPU and printed nothing for ${quietMinutes} minutes:\n${listOf(commands)}\nFor each one, check whether what it waits for can still happen.`

// CODEX§4 AGY§13
export const checkYourLongOpenCommands = (
  commands: { id: string; label: string }[],
  openMinutes: number
): string =>
  `These background commands are still running ${openMinutes} minutes after your turn ended:\n${listOf(commands)}\nFor each one, check whether what it waits for can still happen.`

export const reportToYourStarter = (starterSessionId: string): string =>
  `You stopped, and the session that started you has not heard how it went. Send it your result, or what you are stuck on: koloft session send ${starterSessionId} "<your result>".`
