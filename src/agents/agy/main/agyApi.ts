import http from 'http'
import { execFile, type ExecFileException } from 'child_process'
import { promisify } from 'util'
import { errorText } from '@core/errorText'
import { sleep } from '@core/sleep'
import { jsonRecord, nonEmptyString, record } from '@core/unknownValue'
import type { QuestionAnswer } from '@core/agent/ask'

const exec = promisify(execFile)

// AGY§16
export const SERVICE = '/exa.language_server_pb.LanguageServerService/'
export const CSRF_HEADER = 'x-codeium-csrf-token'
export const CSRF_FLAG = '--csrf_token'
export const CSRF_ENV = 'ANTIGRAVITY_SERVER_CSRF_TOKEN'
export const CSRF_ENV_TAKEN_SINCE = '1.5.10'
const CALL_TIMEOUT_MS = 15_000
const FIND_TIMEOUT_MS = 5_000
const LSOF_FOUND_NOTHING = 1

class ApiError extends Error {
  constructor(
    readonly status: number,
    body: string
  ) {
    super(`agy API ${status}: ${body.slice(0, 200)}`)
  }
}

class NoAnswerAfterPosting extends Error {}

function post(port: number, token: string, method: string, body: unknown): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        host: '127.0.0.1',
        port,
        path: SERVICE + method,
        method: 'POST',
        timeout: CALL_TIMEOUT_MS,
        headers: { 'content-type': 'application/json', [CSRF_HEADER]: token }
      },
      (res) => {
        let text = ''
        res.setEncoding('utf8')
        res.on('data', (chunk) => (text += chunk))
        res.on('end', () => {
          if (res.statusCode !== 200) return reject(new ApiError(res.statusCode ?? 0, text))
          try {
            resolve(text ? JSON.parse(text) : {})
          } catch (error) {
            reject(error)
          }
        })
      }
    )
    let posted = false
    req.on('finish', () => (posted = true))
    req.on('timeout', () =>
      req.destroy(
        posted
          ? new NoAnswerAfterPosting(`agy API took ${method} but did not answer`)
          : new Error('agy API timed out')
      )
    )
    req.on('error', reject)
    req.end(JSON.stringify(body))
  })
}

// AGY§16
async function listeningPorts(pid: number): Promise<number[]> {
  const { stdout } = await exec(
    'lsof',
    ['-nP', '-a', '-p', String(pid), '-iTCP', '-sTCP:LISTEN', '-Fn'],
    { timeout: FIND_TIMEOUT_MS }
  ).catch((error: ExecFileException & { stdout?: string }) => {
    if (error.code !== LSOF_FOUND_NOTHING)
      throw new Error(error.killed ? `lsof timed out after ${FIND_TIMEOUT_MS} ms` : error.message)
    return { stdout: error.stdout ?? '' }
  })
  return [
    ...new Set(
      stdout
        .split('\n')
        .flatMap((line) => (line.startsWith('n') ? [Number(/:(\d+)$/.exec(line)?.[1])] : []))
        .filter((port) => Number.isInteger(port) && port > 0)
    )
  ]
}

export interface AgyBackgroundTask {
  taskId: string
  toolName?: string
  toolSummary?: string
  description?: string
  startTime?: number
  stepIndex?: number
  logUri?: string
  isDaemon?: boolean
  conversationId: string
}

export interface AgyStateUpdate {
  modelAnswers?: boolean
  conversationId?: string
  status?: string
  executorLoopStatus?: string
  fullyIdle?: boolean
  activeHook?: string
  backgroundTasks?: AgyBackgroundTask[]
  backgroundTasksTotal?: number
}

const str = nonEmptyString

function timeMs(value: unknown): number | undefined {
  if (typeof value === 'number') return Number.isFinite(value) ? value : undefined
  if (typeof value !== 'string' || !value) return undefined
  const ms = Date.parse(value)
  return Number.isFinite(ms) ? ms : undefined
}

// AGY§13
export function taskSnapshotOf(
  task: Record<string, unknown>,
  conversationId: string
): AgyBackgroundTask | undefined {
  const taskId = str(task.taskId)
  if (!taskId) return undefined
  const toolName = str(task.toolName)
  const toolSummary = str(task.toolSummary)
  const description = str(task.description)
  const startTime = timeMs(task.startTime)
  const stepIndex = typeof task.stepIndex === 'number' ? task.stepIndex : undefined
  const logUri = str(task.logUri)
  const isDaemon = typeof task.isDaemon === 'boolean' ? task.isDaemon : undefined
  return {
    taskId,
    conversationId,
    ...(toolName && { toolName }),
    ...(toolSummary && { toolSummary }),
    ...(description && { description }),
    ...(startTime !== undefined && { startTime }),
    ...(stepIndex !== undefined && { stepIndex }),
    ...(logUri && { logUri }),
    ...(isDaemon !== undefined && { isDaemon })
  }
}

// AGY§13
export function backgroundTasksIn(reply: unknown, conversationId: string): AgyBackgroundTask[] {
  const tasks = record(reply).tasks
  return (Array.isArray(tasks) ? tasks : []).flatMap((t) => {
    const entry = record(t)
    const parsed = taskSnapshotOf(record(entry.task), str(entry.conversationId) ?? conversationId)
    return parsed ? [parsed] : []
  })
}

export interface PendingInteraction {
  conversationId: string
  trajectoryId: string
  stepIndex: number
  waitingSince: string
  shownAt: number
  command?: string
  file?: { path: string; reads: boolean }
  mcp?: { target: string; call: Record<string, unknown> }
  otherwise?: string
  questions?: { question: string; options: { id: string; text: string }[]; multiSelect?: true }[]
}

export type ReadScreen = () => Promise<string[] | undefined>

export const WAITING = 'CORTEX_STEP_STATUS_WAITING'
const GENERATING = 'CORTEX_STEP_STATUS_GENERATING'

interface WaitingStep {
  stepIndex: number
  step: Record<string, unknown>
  since: string
}

function sortableTime(value: unknown): string {
  const [seconds = '', fraction = ''] = (str(value) ?? '').replace(/Z$/, '').split('.')
  return `${seconds}.${fraction.padEnd(9, '0')}`
}

function waitedFromTo(step: Record<string, unknown>): { since: string; left?: string } | undefined {
  const moves = record(record(step.metadata).internalMetadata).statusTransitions
  const all = (Array.isArray(moves) ? moves : []).map(record)
  const at = all.findIndex((m) => m.updatedStatus === WAITING)
  if (at < 0) return undefined
  const next = all[at + 1]
  return {
    since: sortableTime(all[at]!.timestamp),
    ...(next && { left: sortableTime(next.timestamp) })
  }
}

const withoutSpacesAndUnseen = (text: string): string => text.replace(/[\s\p{Cc}\p{Cf}]+/gu, '')

function escapeOf(character: string): string {
  if (character === '\t') return '\\t'
  if (character === '\r') return '\\r'
  const code = character.codePointAt(0)!
  const hex = code.toString(16)
  if (code < 0x80) return `\\x${hex.padStart(2, '0')}`
  return code <= 0xffff ? `\\u${hex.padStart(4, '0')}` : `\\U${hex.padStart(8, '0')}`
}

// AGY§10
const withUnseenCharactersEscaped = (text: string): string =>
  text.replaceAll('\r\n', '\n').replace(/(?!\n)[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\ufffd]/gu, escapeOf)

const LINES_A_BOX_SHOWS = 4
function foldedAsInABox(text: string): string {
  const lines = text.split('\n')
  const hidden = lines.length - LINES_A_BOX_SHOWS
  if (hidden <= 0) return text
  return `${lines.slice(0, LINES_A_BOX_SHOWS).join('\n')}⋯ (${hidden} lines hidden)`
}

const wholeAndFolded = (text: string): string[] =>
  [text, foldedAsInABox(text)].map(withoutSpacesAndUnseen)

const targetOf = (step: Record<string, unknown>): string =>
  str(record(record(record(step.requestedInteraction).permission).resource).target) ?? ''

// AGY§10
const LINE_ABOVE_A_BOX = /─{20}/
const FIRST_CHOICE_IN_A_BOX = /^\W*1\. Yes/
const isDrawnWholeIn = (box: string, target: string): boolean =>
  box.includes(`Requestingpermissionfor:${target}Runthiscommand?`) ||
  box.includes(`Read:${target}Reason:`)

// AGY§10
function boxOn(screen: string[] = []): string | undefined {
  const end = screen.findLastIndex((line) => FIRST_CHOICE_IN_A_BOX.test(line))
  if (end < 0) return undefined
  const above = screen.slice(0, end)
  const start = above.findLastIndex((line) => LINE_ABOVE_A_BOX.test(line)) + 1
  return withoutSpacesAndUnseen(above.slice(start).join(''))
}

// AGY§10
export const showsChoices = (screen: string[] = []): boolean =>
  screen.some((line) => /^\W*1\. /.test(line))

const A_BOX_NOT_DRAWN_YET_IS_LOOKED_FOR_AGAIN_AFTER_MS = 500

async function drawnInTheBox(
  waiting: WaitingStep[],
  readScreen: ReadScreen
): Promise<WaitingStep[]> {
  let box = boxOn(await readScreen())
  if (box === undefined) {
    await sleep(A_BOX_NOT_DRAWN_YET_IS_LOOKED_FOR_AGAIN_AFTER_MS)
    box = boxOn(await readScreen()) ?? ''
  }
  const asks = waiting.map((w) => {
    const target = targetOf(w.step)
    const escaped = wholeAndFolded(withUnseenCharactersEscaped(target))
    return { w, escaped, drawn: [...escaped, ...wholeAndFolded(target)] }
  })
  const stepsDrawn = (as: (target: string) => boolean): WaitingStep[] =>
    asks.filter((a) => a.drawn.some(as)).map((a) => a.w)
  const isWhole = (target: string): boolean => isDrawnWholeIn(box!, target)
  const escaped = asks.filter((a) => a.escaped.some(isWhole)).map((a) => a.w)
  const whole = escaped.length ? escaped : stepsDrawn(isWhole)
  if (whole.length) return whole
  const longest = asks
    .flatMap((a) => a.drawn)
    .filter((target) => target && box!.includes(target))
    .sort((a, b) => b.length - a.length)[0]
  if (!longest) return []
  const mayBeALongerOneCutShort = asks.some(
    ({ drawn }) => !drawn.includes(longest) && drawn.some((target) => target.includes(longest))
  )
  return mayBeALongerOneCutShort ? [] : stepsDrawn((target) => target === longest)
}

// AGY§10 AGY§16
async function stepInTheBox(
  steps: Record<string, unknown>[],
  readScreen: ReadScreen
): Promise<WaitingStep | undefined> {
  let lastOneLeft = ''
  const waiting: WaitingStep[] = []
  for (const [stepIndex, step] of steps.entries()) {
    const waited = waitedFromTo(step)
    if (waited?.left && waited.left > lastOneLeft) lastOneLeft = waited.left
    if (step.status === WAITING) waiting.push({ stepIndex, step, since: waited?.since ?? '' })
  }
  const drawn = waiting.length > 1 ? await drawnInTheBox(waiting, readScreen) : []
  const maybe = drawn.length ? drawn : waiting
  const waitedAsTheLastOneLeft = maybe.find((w) => w.since <= lastOneLeft)
  return waitedAsTheLastOneLeft ?? maybe.sort((a, b) => (a.since < b.since ? -1 : 1))[0]
}

// AGY§16 AGY§26
export async function pendingOf(
  conversationId: string,
  trajectory: Record<string, unknown>,
  readScreen: ReadScreen,
  itsClockIsAheadByMs = 0
): Promise<PendingInteraction | undefined> {
  const steps = (Array.isArray(trajectory.steps) ? trajectory.steps : []).map(record)
  const box = await stepInTheBox(steps, readScreen)
  if (!box || typeof trajectory.trajectoryId !== 'string') return undefined
  const asked = record(box.step.requestedInteraction)
  const base = {
    conversationId,
    trajectoryId: trajectory.trajectoryId,
    stepIndex: box.stepIndex,
    waitingSince: box.since,
    shownAt: Date.parse(`${box.since}Z`) - itsClockIsAheadByMs || Date.now()
  }
  const questions = record(asked.askQuestion).questions
  if (Array.isArray(questions))
    return {
      ...base,
      questions: questions.map((q) => {
        const r = record(q)
        return {
          question: typeof r.question === 'string' ? r.question : '',
          options: (Array.isArray(r.options) ? r.options : []).map((o) => {
            const opt = record(o)
            return { id: String(opt.id ?? ''), text: typeof opt.text === 'string' ? opt.text : '' }
          }),
          ...(r.isMultiSelect === true && { multiSelect: true as const })
        }
      })
    }
  if (!asked.permission) return undefined
  const permission = record(asked.permission)
  const resource = record(permission.resource)
  const target = str(resource.target)
  if (target && resource.action === 'command') return { ...base, command: target }
  if (target && (resource.action === 'write_file' || resource.action === 'read_file'))
    return { ...base, file: { path: target, reads: resource.action === 'read_file' } }
  if (target && resource.action === 'mcp')
    return { ...base, mcp: { target, call: jsonRecord(toolCallOf(box.step).argumentsJson) } }
  const named = [str(resource.action), target].filter(Boolean).join(': ')
  return { ...base, otherwise: str(permission.actionDescription) ?? named }
}

const toolCallOf = (step: Record<string, unknown>): Record<string, unknown> =>
  record(record(step.metadata).toolCall)

export type InteractionReply =
  | { permission: { allow: boolean; userDenyInstruction?: string } }
  | { askQuestion: { cancelled: true } | { responses: Record<string, unknown>[] } }

// AGY§14 AGY§16
export function replyToQuestions(
  pending: PendingInteraction,
  answers: QuestionAnswer[]
): InteractionReply {
  const responses = (pending.questions ?? []).map(({ question, options }, i) => {
    const a = answers[i]!
    if ('words' in a) return { question, writeInResponse: a.words }
    const picks = 'pick' in a ? [a.pick] : a.picks
    return { question, selectedOptionIds: picks.map((n) => options[n - 1]!.id) }
  })
  return { askQuestion: { responses } }
}

// AGY§16
export function interactionBody(pending: PendingInteraction, reply: InteractionReply): unknown {
  const { conversationId, trajectoryId, stepIndex } = pending
  return { cascadeId: conversationId, interaction: { trajectoryId, stepIndex, ...reply } }
}

// AGY§16
function latestUserConfig(trajectory: Record<string, unknown>): unknown {
  const steps = Array.isArray(trajectory.steps) ? trajectory.steps : []
  for (let i = steps.length - 1; i >= 0; i--) {
    const config = record(record(steps[i]).userInput).userConfig
    if (config && typeof config === 'object') return config
  }
  return undefined
}

const AN_ESC_IS_CHECKED_EVERY_MS = 100
const AN_ESC_SETTLES_WITHIN_MS = 5_000

export interface AgyTerminal {
  readonly pid: number | undefined
}

export class AgyApi {
  private port?: number
  private finding?: Promise<number>

  constructor(
    private terminal: AgyTerminal,
    private token: string
  ) {}

  private findPort(): Promise<number> {
    const { pid } = this.terminal
    if (pid === undefined) return Promise.reject(new Error('its process is not known yet'))
    return (this.finding ??= (async () => {
      try {
        const refused: string[] = []
        for (const port of await listeningPorts(pid)) {
          try {
            await post(port, this.token, 'GetStatus', {})
            this.port = port
            return port
          } catch (error) {
            refused.push(`port ${port}: ${errorText(error)}`)
          }
        }
        throw new Error(
          refused.length ? refused.join('; ') : `process ${pid} listens on no TCP port`
        )
      } finally {
        this.finding = undefined
      }
    })())
  }

  // AGY§16
  private async call(method: string, body: unknown, postedOnlyOnce = false): Promise<unknown> {
    let lost = ''
    if (this.port) {
      try {
        return await post(this.port, this.token, method, body)
      } catch (error) {
        if (postedOnlyOnce && error instanceof NoAnswerAfterPosting) throw error
        if (error instanceof ApiError && error.status !== 404) throw error
        lost = `port ${this.port} failed (${errorText(error)}), then `
        this.port = undefined
      }
    }
    const port = await this.findPort().catch((error: unknown) => {
      throw new Error(`${lost}agy API not found: ${errorText(error)}`)
    })
    return post(port, this.token, method, body)
  }

  private async trajectory(conversationId: string): Promise<Record<string, unknown>> {
    return record(
      record(await this.call('GetCascadeTrajectory', { cascadeId: conversationId })).trajectory
    )
  }

  // AGY§16
  async pending(
    conversationId: string,
    subagents: string[],
    readScreen: ReadScreen
  ): Promise<PendingInteraction | undefined> {
    const own = await pendingOf(conversationId, await this.trajectory(conversationId), readScreen)
    if (own) return own
    for (const id of subagents) {
      const its = await pendingOf(id, await this.trajectory(id).catch(() => ({})), readScreen)
      if (its) return its
    }
    return undefined
  }

  // AGY§13
  async backgroundTasks(conversationId: string): Promise<AgyBackgroundTask[]> {
    return backgroundTasksIn(
      await this.call('ListBackgroundTasks', { cascadeId: conversationId }),
      conversationId
    )
  }

  // AGY§16
  async send(conversationId: string, text: string): Promise<void> {
    const cascadeConfig = latestUserConfig(await this.trajectory(conversationId))
    if (!cascadeConfig) throw new Error('its conversation holds no settings to send with')
    await this.call(
      'SendUserCascadeMessage',
      { cascadeId: conversationId, items: [{ text }], cascadeConfig },
      true
    ).catch((error: unknown) => {
      if (!(error instanceof NoAnswerAfterPosting)) throw error
    })
  }

  // AGY§16
  async carryOnAfterAnEsc(cascadeId: string, hasUnread: () => boolean): Promise<void> {
    const giveUpAt = Date.now() + AN_ESC_SETTLES_WITHIN_MS
    let reply: Record<string, unknown>
    do {
      if (!hasUnread() || Date.now() > giveUpAt) return
      await sleep(AN_ESC_IS_CHECKED_EVERY_MS)
      reply = record(await this.call('GetCascadeTrajectory', { cascadeId }))
    } while (reply.status === 'CASCADE_RUN_STATUS_CANCELING')
    const trajectory = record(reply.trajectory)
    const cascadeConfig = latestUserConfig(trajectory)
    const why = record([trajectory.executorMetadatas].flat().at(-1)).terminationReason
    const stopped = why === 'EXECUTOR_TERMINATION_REASON_USER_CANCELED'
    const idle = reply.status === 'CASCADE_RUN_STATUS_IDLE'
    if (!this.port || !cascadeConfig || !idle || !stopped || !hasUnread()) return
    const body = { cascadeId, items: [], cascadeConfig, continueExecution: true }
    await post(this.port, this.token, 'SendUserCascadeMessage', body)
  }

  // AGY§13
  async cancelStep(conversationId: string, stepIndex: number): Promise<void> {
    await this.call('CancelCascadeSteps', { cascadeId: conversationId, stepIndices: [stepIndex] })
  }

  // AGY§16
  async rename(conversationId: string, title: string): Promise<void> {
    await this.call('UpdateConversationAnnotations', {
      cascadeId: conversationId,
      annotations: { title },
      mergeAnnotations: true
    })
  }

  // AGY§16
  async reply(pending: PendingInteraction, reply: InteractionReply): Promise<void> {
    await this.call('GetStatus', {})
    if (!this.port) throw new Error('agy API not found')
    const body = interactionBody(pending, reply)
    await post(this.port, this.token, 'HandleCascadeUserInteraction', body)
  }

  // AGY§16 AGY§17
  streamState(
    conversationId: string,
    onMessage: (message: Record<string, unknown>) => void
  ): { close(): void } {
    let req: http.ClientRequest | undefined
    let closed = false
    const start = async (): Promise<void> => {
      await this.call('GetStatus', {})
      if (closed || !this.port) return
      const payload = Buffer.from(JSON.stringify({ conversationId }))
      const head = Buffer.alloc(5)
      head.writeUInt32BE(payload.length, 1)
      req = http.request(
        {
          host: '127.0.0.1',
          port: this.port,
          path: SERVICE + 'StreamAgentStateUpdates',
          method: 'POST',
          headers: {
            'content-type': 'application/connect+json',
            'connect-protocol-version': '1',
            [CSRF_HEADER]: this.token
          }
        },
        (res) => {
          let buf = Buffer.alloc(0)
          res.on('data', (chunk: Buffer) => {
            if (closed) return
            buf = Buffer.concat([buf, chunk])
            while (!closed && buf.length >= 5) {
              const len = buf.readUInt32BE(1)
              if (buf.length < 5 + len) break
              const flags = buf.readUInt8(0)
              const text = buf.subarray(5, 5 + len).toString('utf8')
              buf = buf.subarray(5 + len)
              if (flags !== 0) continue
              try {
                onMessage(record(JSON.parse(text)))
              } catch {}
            }
          })
        }
      )
      req.on('error', () => undefined)
      req.end(Buffer.concat([head, payload]))
    }
    void start().catch(() => undefined)
    return {
      close: () => {
        closed = true
        req?.destroy()
      }
    }
  }
}

// AGY§22
const isTheModelAnswering = (step: Record<string, unknown>): boolean =>
  step.type === 'CORTEX_STEP_TYPE_PLANNER_RESPONSE' && step.status === GENERATING

// AGY§16 AGY§17
export function agentStateUpdate(message: Record<string, unknown>): AgyStateUpdate {
  const update = 'update' in message ? record(message.update) : message
  const conversationId = str(update.conversationId)
  const status = str(update.status)
  const executorLoopStatus = str(update.executorLoopStatus)
  const fullyIdle = typeof update.fullyIdle === 'boolean' ? update.fullyIdle : undefined
  const activeHook = str(record(update.activeHook).hookName)
  const hasBtu =
    'backgroundTasksUpdate' in update &&
    update.backgroundTasksUpdate !== null &&
    typeof update.backgroundTasksUpdate === 'object'
  const btu = record(update.backgroundTasksUpdate)
  const rawList = Array.isArray(btu.backgroundTasks)
    ? btu.backgroundTasks
    : Array.isArray(update.backgroundTasks)
      ? update.backgroundTasks
      : hasBtu && btu.totalLength === undefined && !Array.isArray(btu.indices)
        ? []
        : undefined
  const backgroundTasks = rawList?.flatMap((entry) => {
    const e = record(entry)
    const snap = 'taskSnapshot' in e ? record(e.taskSnapshot) : 'task' in e ? record(e.task) : e
    const parsed = taskSnapshotOf(snap, conversationId ?? '')
    return parsed ? [parsed] : []
  })
  const backgroundTasksTotal =
    typeof btu.totalLength === 'number'
      ? btu.totalLength
      : hasBtu && !Array.isArray(btu.indices) && !Array.isArray(btu.backgroundTasks)
        ? 0
        : Array.isArray(update.backgroundTasks)
          ? update.backgroundTasks.length
          : undefined
  const { steps } = record(record(update.mainTrajectoryUpdate).stepsUpdate)
  const modelAnswers = Array.isArray(steps) && steps.map(record).some(isTheModelAnswering)
  return {
    ...(modelAnswers && { modelAnswers }),
    ...(conversationId && { conversationId }),
    ...(status && { status }),
    ...(executorLoopStatus && { executorLoopStatus }),
    ...(fullyIdle !== undefined && { fullyIdle }),
    ...(activeHook && { activeHook }),
    ...(backgroundTasks !== undefined && { backgroundTasks }),
    ...(backgroundTasksTotal !== undefined && { backgroundTasksTotal })
  }
}
