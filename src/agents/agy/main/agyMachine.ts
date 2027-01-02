import type { Machine } from '../../../main/host/machine'
import { needsSignIn, problemOf, sshLinkBroke, WantsSignIn } from '../../../main/remote/ssh'
import { noAnswerFrom } from '../../../main/resumePlan'
import { record } from '@core/unknownValue'
import {
  backgroundTasksIn,
  interactionBody,
  pendingOf,
  type ReadScreen,
  type AgyBackgroundTask,
  type InteractionReply,
  type PendingInteraction
} from './agyApi'
import { hidesScriptedRuns } from './agyAccounts'
import { leaveOutScriptedRuns, parseAnnotationTitle, type SummaryRow } from './agyStore'
import {
  AGY_HELD_ELSEWHERE_EXIT,
  AGY_SEND_SSH_OUTLASTS_THE_SCRIPT_MS,
  agyApiCmd,
  agyHeldCmd,
  agyTitleCmd,
  listAgyCmd,
  parseAgyConfig,
  readAgyConfigCmd,
  type AgyApiAction,
  type AgyMachineLaunch,
  type AgyMachinePlan,
  type RemoteAgyConfig
} from './agyTab'

export async function readAgyConfig(
  machine: Machine,
  account: string,
  saidWhenTheMachineWantsAPasswordFirst: string
): Promise<RemoteAgyConfig> {
  const r = await machine.run(readAgyConfigCmd(account))
  if (needsSignIn(r)) throw new Error(saidWhenTheMachineWantsAPasswordFirst)
  if (sshLinkBroke(r)) throw new Error(problemOf(r))
  return parseAgyConfig(r.stdout.toString('utf8'))
}

export async function agyHeldElsewhere(machine: Machine, conversationId: string): Promise<boolean> {
  return (await machine.run(agyHeldCmd(conversationId))).code === AGY_HELD_ELSEWHERE_EXIT
}

async function outputOfAgyApi(
  machine: Machine,
  tmuxName: string,
  conversationId: string,
  action: AgyApiAction,
  text: string
): Promise<string> {
  const r = await machine.run(agyApiCmd(tmuxName, conversationId, action), {
    input: Buffer.from(text),
    timeoutMs: AGY_SEND_SSH_OUTLASTS_THE_SCRIPT_MS
  })
  if (r.code !== 0) throw new Error(`its API on ${machine.name} did not take it: ${problemOf(r)}`)
  return r.stdout.toString('utf8')
}

export async function callAgyApi(...call: Parameters<typeof outputOfAgyApi>): Promise<void> {
  await outputOfAgyApi(...call)
}

export const agySend = (
  machine: Machine,
  tmuxName: string,
  conversationId: string,
  text: string
): Promise<void> => callAgyApi(machine, tmuxName, conversationId, 'send', text)

export const agyRename = (
  machine: Machine,
  tmuxName: string,
  conversationId: string,
  title: string
): Promise<void> => callAgyApi(machine, tmuxName, conversationId, 'rename', title)

export const agyCancelStep = (
  machine: Machine,
  tmuxName: string,
  conversationId: string,
  stepIndex: number
): Promise<void> => callAgyApi(machine, tmuxName, conversationId, 'cancel-step', String(stepIndex))

// AGY§13
export async function agyBackgroundTasks(
  machine: Machine,
  tmuxName: string,
  conversationId: string
): Promise<AgyBackgroundTask[]> {
  const reply = await askAgyApi(machine, tmuxName, conversationId, 'tasks', '')
  return backgroundTasksIn(reply, conversationId)
}

async function askAgyApi(...call: Parameters<typeof outputOfAgyApi>): Promise<unknown> {
  return JSON.parse((await outputOfAgyApi(...call)).trim().split('\n').pop() ?? '')
}

// AGY§16 AGY§29
export async function agyPendingAsk(
  machine: Machine,
  tmuxName: string,
  conversationId: string,
  subagents: string[],
  readScreen: ReadScreen
): Promise<PendingInteraction | undefined> {
  const ids = JSON.stringify(subagents)
  const read = record(await askAgyApi(machine, tmuxName, conversationId, 'read-ask', ids))
  const clockIsAheadByMs = typeof read.now === 'number' ? read.now - Date.now() : 0
  const id = String(read.conversationId)
  return pendingOf(id, record(read.trajectory), readScreen, clockIsAheadByMs)
}

// AGY§16 AGY§29
export const agyReply = (
  machine: Machine,
  tmuxName: string,
  pending: PendingInteraction,
  reply: InteractionReply
): Promise<void> =>
  callAgyApi(
    machine,
    tmuxName,
    pending.conversationId,
    'reply',
    JSON.stringify(interactionBody(pending, reply))
  )

export async function agyConversationTitle(
  machine: Machine,
  conversationId: string
): Promise<string | undefined> {
  const r = await machine.run(agyTitleCmd(conversationId))
  if (sshLinkBroke(r)) throw new Error(problemOf(r))
  if (r.code !== 0) return undefined
  const text = r.stdout.toString('utf8').trim()
  if (!text) return undefined
  try {
    const parsed = JSON.parse(text) as { title?: unknown; pbtxt?: unknown }
    if (typeof parsed.title === 'string' && parsed.title) return parsed.title
    if (typeof parsed.pbtxt === 'string' && parsed.pbtxt) return parseAnnotationTitle(parsed.pbtxt)
  } catch {}
  return undefined
}

interface ListedOnAMachine {
  rows: SummaryRow[]
  ownersSettings: unknown
  accountsSettings: unknown[]
}

export async function agyConversations(
  machine: Machine,
  accountNames: string[]
): Promise<SummaryRow[]> {
  const r = await machine.run(listAgyCmd(accountNames))
  if (needsSignIn(r)) throw new WantsSignIn(problemOf(r))
  if (sshLinkBroke(r)) throw noAnswerFrom(r, problemOf(r))
  if (r.code !== 0) throw new Error(problemOf(r))
  const { rows, ownersSettings, accountsSettings } = JSON.parse(
    r.stdout.toString('utf8')
  ) as ListedOnAMachine
  return leaveOutScriptedRuns(
    rows,
    hidesScriptedRuns(record(ownersSettings), accountsSettings.map(record))
  )
}

export async function launchAgy(machine: Machine, spec: AgyMachineLaunch): Promise<AgyMachinePlan> {
  await machine.ready()
  const opened = await machine.tmux.open(
    spec.resumeId ? { session: spec.resumeId } : { tab: spec.tabId }
  )
  const attach = opened.mode === 'attach'
  const loginPath = attach ? '' : await opened.loginPath
  // AGY§3
  const env = attach ? undefined : { ...(await spec.updateSwitchesNow()), ...spec.env }
  return {
    attach,
    tmuxName: opened.tmuxName,
    spawnCwd: opened.spawnCwd,
    shell: opened.shell,
    resized: opened.resized,
    launchCommand: () =>
      opened.launchCommand(spec.tabId, {
        cwd: machine.bare(spec.cwd),
        env,
        portOffset: spec.portOffset,
        standing: spec.standing,
        loginPath,
        program: attach ? { ...spec.program, files: {} } : spec.program
      })
  }
}
