export const HANDOVER_OPENING = 'Koloft started you because '
export const RESULT_PLACEHOLDER = '"<your result>"'
export const SEND_THE_RESULT_BACK = 'send the result back by running:'
export const THE_OWNER_LAST_WROTE = 'The owner last wrote to that session, not to you: '
export const DO_NOT_ACT_ON_THE_OWNERS_WORDS = 'Do not act on those words'

const A_COMMAND_AND_NOT_A_PATH = /^\/([^\s/]+)(\s|$)/

export function startsWithACommand(task: string, exceptThese: ReadonlySet<string>): boolean {
  const name = A_COMMAND_AND_NOT_A_PATH.exec(task)?.[1]
  return name !== undefined && !exceptThese.has(name)
}

export function withHandover(preamble: string, prompt: string): string {
  return `${preamble}\n\n${prompt}`
}
