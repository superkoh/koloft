#!/usr/bin/env node
const fs = require('fs')
const path = require('path')
const crypto = require('crypto')
const readline = require('readline')
const { execFile, spawn, spawnSync } = require('child_process')

const VERSION_AT_KOLOFTS_MINIMUM = '0.161.0'
const versionFileBesideMe = path.join(path.dirname(process.argv[1]), 'fake-codex-version')
const MY_VERSION = fs.existsSync(versionFileBesideMe)
  ? fs.readFileSync(versionFileBesideMe, 'utf8').trim()
  : VERSION_AT_KOLOFTS_MINIMUM
const FLAGS_FOLLOWED_BY_A_VALUE = ['--remote', '-C', '-c', '-m', '-a', '-s']
const ASK_LATER_CHECKED_EVERY_MS = 200
const LOGIN_HOLD_CHECKED_EVERY_MS = 50
// CODEX§26
const TOOL_APPROVAL_ROWS = [
  {
    label: 'Allow',
    description: 'Run the tool and continue',
    result: { action: 'accept', content: null, _meta: null }
  },
  {
    label: 'Allow for this session',
    description: 'Run the tool and remember this choice for this session',
    result: { action: 'accept', _meta: { persist: 'session' } }
  },
  {
    label: 'Always allow',
    description: 'Run the tool and remember this choice for future tool calls',
    result: { action: 'accept', _meta: { persist: 'always' } }
  },
  {
    label: 'Cancel',
    description: 'Cancel this tool call',
    result: {
      action: 'cancel',
      content: null,
      _meta: { codex_approval_cancellation_reason: 'user' }
    }
  }
]
const TOOL_APPROVAL_CANCEL = TOOL_APPROVAL_ROWS[3]
// CODEX§49
const KEEPS_THE_BOX_OF_A_HELPER_ANSWERED_BY_ID = Number(MY_VERSION.split('.')[1]) >= 180
// CODEX§34
const RECONNECTS_AFTER_MS = [0, 1000, 2000, 4000]
const RECONNECTS_EVERY_MS_AFTER_THOSE = 8000
const GIVES_UP_RECONNECTING_AFTER_MS = 120_000
const COULD_NOT_RECONNECT_MENU =
  "\r\nCouldn't reconnect to the app server\r\n› 1. Try again\r\n  2. Exit\r\n\r\n  enter select · esc back\r\n"

const argv = process.argv.slice(2)
const colsAtStart = process.stdout.columns ?? null
const home = process.env.HOME
const codexHome = process.env.CODEX_HOME || path.join(home, '.codex')
const sessions = path.join(codexHome, 'sessions')
fs.mkdirSync(sessions, { recursive: true })
const file = (name) => path.join(home, name)
const flag = (name) => fs.existsSync(file(name))
const SAID_BY_KOLOFT = '(From Koloft:) '
const read = (name, fallback = '') => {
  try {
    return fs.readFileSync(file(name), 'utf8').trim()
  } catch {
    return fallback
  }
}
const shellQuoted = (s) => `'${s.replace(/'/g, `'\\''`)}'`
const append = (name, value) => fs.appendFileSync(file(name), JSON.stringify(value) + '\n')
// ADR-0039 CODEX§16
const readsWithoutHolding =
  fs.lstatSync(sessions).isSymbolicLink() &&
  fs.readlinkSync(sessions).endsWith(path.join('.koloft', 'codex-home', 'sessions'))
const wireLog = readsWithoutHolding ? 'fake-codex-reader-wire.jsonl' : 'fake-codex-wire.jsonl'
const load = (id) => {
  if (!/^[a-zA-Z0-9-]+$/.test(id)) return undefined
  try {
    return JSON.parse(fs.readFileSync(path.join(sessions, id + '.json'), 'utf8'))
  } catch {
    return undefined
  }
}
const save = (thread) => {
  const target = path.join(sessions, thread.id + '.json')
  fs.writeFileSync(target + '.tmp', JSON.stringify(thread))
  fs.renameSync(target + '.tmp', target)
}
// CODEX§15
const threadsThisHomeLoaded = path.join(codexHome, 'fake-codex-loaded')
const markLoadedHere = (id) => {
  fs.mkdirSync(threadsThisHomeLoaded, { recursive: true })
  fs.writeFileSync(path.join(threadsThisHomeLoaded, id), '')
}
// CODEX§17
const queues = path.join(codexHome, 'fake-codex-queues')
const queueOf = (id) => {
  try {
    return JSON.parse(fs.readFileSync(path.join(queues, id + '.json'), 'utf8'))
  } catch {
    return { lastTurnInterrupted: false, waiting: [] }
  }
}
const changeQueue = (id, change) => {
  const queue = queueOf(id)
  const changed = change(queue)
  fs.mkdirSync(queues, { recursive: true })
  const target = path.join(queues, id + '.json')
  fs.writeFileSync(target + '.tmp', JSON.stringify(queue))
  fs.renameSync(target + '.tmp', target)
  return changed
}
const noteLastTurnInterrupted = (id, interrupted) =>
  changeQueue(id, (queue) => {
    queue.lastTurnInterrupted = interrupted
  })
// CODEX§11
const approverFile = (id) => path.join(sessions, id + '.approver')
const rememberApprover = (id, approver) => fs.writeFileSync(approverFile(id), approver)
const approverOf = (id) =>
  fs.existsSync(approverFile(id)) ? fs.readFileSync(approverFile(id), 'utf8') : 'user'
const approverOfNewThreads = () =>
  argv.map((arg) => /^approvals_reviewer="(\w+)"$/.exec(arg)?.[1]).find(Boolean) ??
  topLevelStringInConfig('approvals_reviewer') ??
  'user'
const SANDBOX_POLICY_OF = {
  'read-only': 'readOnly',
  'workspace-write': 'workspaceWrite',
  'danger-full-access': 'dangerFullAccess',
  ':read-only': 'readOnly',
  ':workspace': 'workspaceWrite',
  ':danger-full-access': 'dangerFullAccess'
}
const limitsNamedIn = ({ approvalPolicy, sandbox, permissions, sandboxPolicy }) => {
  const type = SANDBOX_POLICY_OF[sandbox ?? permissions] ?? sandboxPolicy?.type
  return { ...(approvalPolicy && { approvalPolicy }), ...(type && { sandbox: { type } }) }
}
const limitsFile = (id) => path.join(sessions, id + '.limits')
const rememberLimits = (id, limits) => fs.writeFileSync(limitsFile(id), JSON.stringify(limits))
// CODEX§4
const helperFile = (id) => path.join(sessions, id + '.helper')
const rememberHelper = (id, childId) => fs.writeFileSync(helperFile(id), childId)
const helperSpawnedIn = (id) =>
  fs.existsSync(helperFile(id)) ? fs.readFileSync(helperFile(id), 'utf8') : undefined
const saidToThisServer = (key) =>
  argv.map((arg) => new RegExp(`^${key}="([\\w-]+)"$`).exec(arg)?.[1]).find(Boolean) ??
  topLevelStringInConfig(key)
const limitsOf = (id) =>
  id && fs.existsSync(limitsFile(id))
    ? JSON.parse(fs.readFileSync(limitsFile(id), 'utf8'))
    : {
        approvalPolicy: 'on-request',
        sandbox: { type: 'workspaceWrite' },
        ...(!id &&
          limitsNamedIn({
            approvalPolicy: saidToThisServer('approval_policy'),
            sandbox: saidToThisServer('sandbox_mode')
          }))
      }
const turnsSeenHere = (thread) =>
  fs.existsSync(path.join(threadsThisHomeLoaded, thread.id)) ? thread.turns : []
const savedThreads = () =>
  fs
    .readdirSync(sessions)
    .filter((n) => n.endsWith('.json'))
    .map((n) => load(n.slice(0, -5)))
    .filter(Boolean)
const persistTurn = (thread, text) => {
  thread.preview ||= text
  fs.appendFileSync(
    thread.path,
    JSON.stringify({ type: 'event_msg', payload: { type: 'user_message', message: text } }) + '\n'
  )
  save(thread)
}
// CODEX§20
const toRollout = (thread, type, payload) =>
  fs.appendFileSync(
    thread.path,
    JSON.stringify({ timestamp: new Date().toISOString(), type, payload }) + '\n'
  )
const newThread = (cwd, predecessor) => {
  const now = Math.floor(Date.now() / 1000)
  const id = crypto.randomUUID()
  return {
    id,
    cwd,
    path: path.join(sessions, id + '.jsonl'),
    name: null,
    preview: predecessor?.preview || '',
    createdAt: now,
    updatedAt: now,
    cliVersion: MY_VERSION,
    forkedFromId: predecessor?.id ?? null,
    model: 'gpt-5.5',
    modelProvider: 'openai',
    source: 'cli',
    threadSource: 'user',
    ephemeral: false,
    canAcceptDirectInput: true,
    status: { type: 'idle' },
    turns: []
  }
}

if (argv.includes('--version')) {
  const versionProbeBlockingDelayMs = Number(read('fake-codex-version-delay')) || 0
  if (versionProbeBlockingDelayMs > 0)
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, versionProbeBlockingDelayMs)
  console.log(`codex-cli ${MY_VERSION}`)
  process.exit(0)
}

if (argv[0] === 'features' && argv[1] === 'list') process.exit(0)

if (argv[0] === 'login' && flag('fake-codex-login-waits')) {
  fs.writeSync(1, 'Open this page to sign in: https://auth.openai.com/oauth/authorize?fake=1\n')
  const sleeper = new Int32Array(new SharedArrayBuffer(4))
  while (flag('fake-codex-login-waits')) Atomics.wait(sleeper, 0, 0, LOGIN_HOLD_CHECKED_EVERY_MS)
}

if (argv[0] === 'login' && argv[1] === '--with-api-key') {
  const key = fs.readFileSync(0, 'utf8').trim()
  if (flag('fake-codex-key-login-fails')) {
    console.error('Error: A default keychain could not be found')
    process.exit(1)
  }
  fs.writeFileSync(
    path.join(codexHome, 'auth.json'),
    JSON.stringify({ auth_mode: 'apikey', OPENAI_API_KEY: key })
  )
  console.log('Successfully logged in')
  process.exit(0)
}

if (argv[0] === 'login') {
  const usedPercent = Number(read('fake-codex-login-used')) || 30
  fs.writeFileSync(
    path.join(codexHome, 'fake-codex-login-keys-seen.json'),
    JSON.stringify(['CODEX_API_KEY', 'OPENAI_API_KEY'].filter((k) => k in process.env))
  )
  fs.writeFileSync(path.join(codexHome, 'auth.json'), JSON.stringify({ usedPercent }))
  console.log('Successfully logged in')
  process.exit(0)
}

// CODEX§16
const SHELL = fs.existsSync('/bin/zsh') ? '/bin/zsh' : process.env.SHELL || '/bin/sh'
const SHELL_FLAG = argv.includes('allow_login_shell=false') ? '-c' : '-lc'
// CODEX§10
const inThread = (thread) => ({
  cwd: thread.cwd,
  env: { ...process.env, CODEX_THREAD_ID: thread.id, CODEX_SESSION_ID: thread.id }
})

let loginFromTheClient = null
// CODEX§15
let keyLoginThisProcessKeeps = null

function signIn() {
  if (loginFromTheClient) return loginFromTheClient
  if (keyLoginThisProcessKeeps) return keyLoginThisProcessKeeps
  try {
    const login = JSON.parse(fs.readFileSync(path.join(codexHome, 'auth.json'), 'utf8'))
    if (login.auth_mode === 'apikey') keyLoginThisProcessKeeps = login
    return login
  } catch {
    return codexHome === path.join(home, '.codex') ? {} : null
  }
}

const argValue = (key) => {
  const i = argv.indexOf(key)
  return i >= 0 ? argv[i + 1] : undefined
}

if (argv[0] === 'app-server' && argv[1] === 'proxy') {
  const net = require('net')
  const requested = argValue('--sock')
  let target = requested
  try {
    target = fs.realpathSync(requested)
  } catch {}
  // CODEX§34
  const endStdoutThenExitOne = (why) => {
    fs.writeSync(2, `Error: ${why}\n`)
    fs.closeSync(1)
    setTimeout(() => process.exit(1), 1)
  }
  const refusals = {
    ECONNREFUSED: 'Connection refused (os error 61)',
    ENOENT: 'No such file or directory (os error 2)'
  }
  const nextWriteFindsTheServerGone = () =>
    endStdoutThenExitOne(
      'failed to relay data between stdio and socket\n\nCaused by:\n    Broken pipe (os error 32)'
    )
  const socket = net.connect(target)
  let aWriteFailed = false
  socket.on('error', (error) => {
    aWriteFailed ||= error.syscall === 'write'
    if (error.syscall === 'connect')
      endStdoutThenExitOne(
        `failed to connect to socket at ${requested}\n\nCaused by:\n    ${refusals[error.code] ?? error.message}`
      )
  })
  socket.on('connect', () => {
    process.stdin.pipe(socket)
    socket.pipe(process.stdout)
    socket.on('close', () => {
      if (process.stdin.readableEnded) process.exit(0)
      if (aWriteFailed) return nextWriteFindsTheServerGone()
      process.stdin.unpipe(socket)
      process.stdin.once('data', nextWriteFindsTheServerGone)
      process.stdin.on('end', () => process.exit(0))
      process.stdin.resume()
    })
  })
} else if (argv[0] === 'app-server') {
  append('fake-codex-server-calls.jsonl', {
    pid: process.pid,
    argv,
    cwd: process.cwd(),
    codexHome,
    tabId: process.env.KOLOFT_TAB_ID || null,
    portOffset: process.env.KOLOFT_PORT_OFFSET || null,
    playwrightMcpEndpoint: process.env.PLAYWRIGHT_MCP_CDP_ENDPOINT || null,
    codexGate: process.env.KOLOFT_CODEX_GATE || null,
    gitConfigIncludes: Object.keys(process.env)
      .filter((k) => /^GIT_CONFIG_VALUE_\d+$/.test(k))
      .map((k) => process.env[k])
  })
  // CODEX§27
  const STRING = '("(?:[^"\\\\]|\\\\.)*")'
  const sessionHooks = argv.flatMap((value) => {
    const event = /^hooks\.(\w+)=/.exec(value)?.[1]
    if (!event) return []
    const groups = new RegExp(
      `\\{(?:matcher=${STRING},)?hooks=\\[\\{type="command",command=${STRING}`,
      'g'
    )
    return [...value.matchAll(groups)].map((m, group) => ({
      event,
      group,
      matcher: m[1] ? JSON.parse(m[1]) : undefined,
      command: JSON.parse(m[2])
    }))
  })
  const snakeCase = (event) => event.replace(/[A-Z]/g, (c, i) => (i ? '_' : '') + c.toLowerCase())
  const gateHooks = () => {
    let config = ''
    try {
      config = fs.readFileSync(path.join(codexHome, 'config.toml'), 'utf8')
    } catch {}
    const lines = config.split('\n')
    const hooks = []
    for (const { event, group, matcher, command } of sessionHooks) {
      const key = `/<session-flags>/config.toml:${snakeCase(event)}:${group}:0`
      const table = `[hooks.state."${key}"]`
      const currentHash = 'sha256:' + crypto.createHash('sha256').update(command).digest('hex')
      if (lines.filter((line) => line.trim() === table).length > 1)
        return { hooks: [], errors: [{ path: process.cwd(), message: 'duplicate key' }] }
      const at = lines.findIndex((line) => line.trim() === table)
      const saved =
        at < 0 ? undefined : /^trusted_hash = "(.*)"$/.exec(lines[at + 1]?.trim() ?? '')?.[1]
      const trustStatus = flag('fake-codex-hook-untrusted')
        ? 'untrusted'
        : saved === currentHash
          ? 'trusted'
          : saved
            ? 'modified'
            : 'untrusted'
      const eventName = event.charAt(0).toLowerCase() + event.slice(1)
      hooks.push({
        key,
        eventName,
        command,
        matcher,
        source: 'sessionFlags',
        currentHash,
        trustStatus
      })
    }
    return { hooks, errors: [] }
  }
  const runHook = (event, payload) => {
    const eventName = event.charAt(0).toLowerCase() + event.slice(1)
    const hooks = gateHooks().hooks.filter(
      (h) =>
        h.eventName === eventName &&
        h.trustStatus === 'trusted' &&
        (!h.matcher || h.matcher === payload.tool_name)
    )
    let stdout = ''
    for (const hook of hooks) {
      const ran = spawnSync('/bin/sh', ['-c', hook.command], {
        input: JSON.stringify({ ...payload, hook_event_name: event }),
        encoding: 'utf8'
      })
      append('fake-codex-hook-output.jsonl', { event, stdout: ran.stdout })
      stdout += ran.stdout
    }
    return hooks.length ? stdout : undefined
  }
  const threadsWorkingHere = new Set()
  const backgroundTerminals = new Map()
  const helperThreads = new Map()
  const serve = (write, { initializedByEachConnection = false } = {}) => {
    let initialized = initializedByEachConnection
    let active
    let activeTurn
    let pendingApproval
    const spawnedChildren = new Map()
    const spawnedTasks = new Map()
    const loadedHere = new Set()
    const live = new Map()
    const lettingGo = new Map()
    const emit = (frame) => {
      append(wireLog, { direction: 'server', frame })
      write(JSON.stringify(frame), frame)
    }
    const result = (id, value) => emit({ id, result: value })
    const error = (id, message) => emit({ id, error: { code: -32000, message } })
    const event = (method, params) => emit({ method, params })
    const status = (thread, value) => {
      thread.status = value
      save(thread)
      event('thread/status/changed', { threadId: thread.id, status: value })
    }
    // CODEX§20
    const messageDone = (thread, turn, item) => {
      turn.items.push(item)
      const type = { userMessage: 'UserMessage', agentMessage: 'AgentMessage' }[item.type]
      toRollout(thread, 'event_msg', { type: 'item_completed', item: { type, id: item.id } })
      event('item/completed', { threadId: thread.id, turnId: turn.id, item })
    }
    // CODEX§20
    const questionAnswered = (thread, { callId, questions }, answers) => {
      const given = ({ id }) => answers[id]?.answers
      const pickedLine = ({ options }, [label]) => {
        const option = options.find((o) => o.label === label)
        return option ? `\n${label}: ${option.description}` : ''
      }
      const answered = questions.filter(given)
      if (answered.length)
        toRollout(thread, 'retained_context', {
          type: 'verified_answer',
          call_id: callId,
          questions: answered.map((q) => ({
            question: q.question + pickedLine(q, given(q)),
            answer: given(q).join('\n')
          }))
        })
      toRollout(thread, 'response_item', {
        type: 'function_call_output',
        call_id: callId,
        output: JSON.stringify({ answers })
      })
    }
    // CODEX§27
    const keepGoingIfStopped = (thread, turn) => {
      const stop = (active) =>
        runHook('Stop', {
          session_id: thread.id,
          cwd: thread.cwd,
          turn_id: turn.id,
          stop_hook_active: active
        })
      let reason
      try {
        const parsed = JSON.parse(stop(false) || '')
        if (parsed.decision === 'block') reason = parsed.reason
      } catch {
        return
      }
      if (typeof reason !== 'string') return
      const prompt = { type: 'hookPrompt', id: crypto.randomUUID(), text: reason }
      const answer = { type: 'agentMessage', id: crypto.randomUUID(), text: `Stop said: ${reason}` }
      turn.items.push(prompt)
      event('item/completed', { threadId: thread.id, turnId: turn.id, item: prompt })
      messageDone(thread, turn, answer)
      stop(true)
    }
    const interrupt = (thread, turn) => {
      turn.status = 'interrupted'
      threadsWorkingHere.delete(thread.id)
      noteLastTurnInterrupted(thread.id, true)
      status(thread, { type: 'idle' })
      event('turn/completed', { threadId: thread.id, turn })
    }
    const complete = (thread, turn) => {
      if (turn.status === 'interrupted') return
      turn.status = 'completed'
      threadsWorkingHere.delete(thread.id)
      thread.updatedAt = Math.floor(Date.now() / 1000)
      const desired = read('fake-codex-next-title')
      if (desired) {
        fs.unlinkSync(file('fake-codex-next-title'))
        thread.name = desired
      } else thread.name ||= thread.preview.slice(0, 60) || 'Codex fixture session'
      const asked = turn.items.find((item) => item.type === 'userMessage')?.content[0].text
      keepGoingIfStopped(thread, turn)
      const reply = {
        type: 'agentMessage',
        id: crypto.randomUUID(),
        text: `Codex fixture answered: ${asked}`,
        phase: 'final_answer'
      }
      messageDone(thread, turn, reply)
      thread.turns.push(turn)
      status(thread, { type: 'idle' })
      event('thread/name/updated', { threadId: thread.id, threadName: thread.name })
      event('thread/tokenUsage/updated', {
        threadId: thread.id,
        turnId: turn.id,
        tokenUsage: {
          total: { inputTokens: 120, outputTokens: 25, cachedInputTokens: 10, totalTokens: 145 },
          last: { inputTokens: 120, outputTokens: 25, totalTokens: 145 },
          modelContextWindow: 272000
        }
      })
      event('turn/completed', { threadId: thread.id, turn })
      startWaitingMessage(thread)
    }
    // CODEX§39
    const dropStreamUntilTurnFails = (thread, turn) => {
      const held = Number(read('fake-codex-busy-ms', '15000'))
      const streamCut =
        'stream disconnected before completion: Transport error: network error: error decoding response body'
      const notice = (error, willRetry) =>
        event('error', { error, willRetry, threadId: thread.id, turnId: turn.id })
      for (const attempt of [1, 2])
        setTimeout(
          () =>
            turn.status === 'inProgress' &&
            notice(
              {
                message: `Reconnecting... ${attempt}/2`,
                codexErrorInfo: { responseStreamDisconnected: { httpStatusCode: null } },
                additionalDetails: streamCut,
                misalignment: null
              },
              true
            ),
          (held * attempt) / 4
        )
      setTimeout(() => {
        if (turn.status !== 'inProgress') return
        const error = {
          message: streamCut,
          codexErrorInfo: 'other',
          additionalDetails: null,
          misalignment: null
        }
        turn.status = 'failed'
        turn.error = error
        threadsWorkingHere.delete(thread.id)
        thread.turns.push(turn)
        status(thread, { type: 'systemError' })
        notice(error, false)
        event('turn/completed', { threadId: thread.id, turn })
      }, held)
    }
    // CODEX§45
    const waitOnABusyModelThenAnswer = (thread, turn) => {
      const held = Number(read('fake-codex-busy-ms', '15000'))
      const tries = [
        { n: 1, codexErrorInfo: 'serverOverloaded' },
        { n: 2, codexErrorInfo: { responseStreamDisconnected: { httpStatusCode: null } } }
      ]
      for (const { n, codexErrorInfo } of tries)
        setTimeout(
          () =>
            turn.status === 'inProgress' &&
            event('error', {
              error: {
                message: `Reconnecting... ${n}/5`,
                codexErrorInfo,
                additionalDetails: 'Selected model is at capacity. Please try a different model.',
                misalignment: null
              },
              willRetry: true,
              threadId: thread.id,
              turnId: turn.id
            }),
          (held * n) / 4
        )
      setTimeout(() => complete(thread, turn), held)
    }
    // CODEX§4
    const loadHelper = (thread, childId, agentPath = null) => {
      const helper = {
        ...newThread(thread.cwd),
        id: childId,
        parentThreadId: thread.id,
        source: {
          subAgent: {
            thread_spawn: {
              parent_thread_id: thread.id,
              depth: 1,
              agent_path: agentPath,
              agent_nickname: 'Pauli',
              agent_role: null
            }
          }
        }
      }
      let turn
      const is = (value) => {
        helper.status = value
        event('thread/status/changed', { threadId: childId, status: value })
      }
      const endsAs = (type, status) => {
        is({ type })
        turn.status = status
        event('turn/completed', { threadId: childId, turn })
      }
      helperThreads.set(childId, helper)
      loadedHere.add(childId)
      is({ type: 'idle' })
      return {
        turnId: () => turn.id,
        starts: () => {
          turn = { id: crypto.randomUUID(), status: 'inProgress', items: [], error: null }
          helper.turns = [turn]
          is({ type: 'active', activeFlags: [] })
          event('turn/started', { threadId: childId, turn })
        },
        ends: (status = 'completed') => endsAs('idle', status),
        fails: () => endsAs('systemError', 'failed')
      }
    }
    const spawnTask = (thread, turn, taskName) => {
      const childId = crypto.randomUUID()
      const agentPath = `/root/${taskName}`
      const tells = (method, kind, inTurn = turn, id = `${kind}-${inTurn.id}`) =>
        event(method, {
          threadId: thread.id,
          turnId: inTurn.id,
          item: {
            type: 'subAgentActivity',
            id,
            kind,
            agentThreadId: childId,
            agentPath
          }
        })
      tells('item/started', 'started')
      tells('item/completed', 'started')
      const helper = loadHelper(thread, childId, agentPath)
      helper.starts()
      const task = {
        childId,
        fails: helper.fails,
        turnId: helper.turnId(),
        starts: helper.starts,
        isSpokenToIn: (laterTurn) => {
          tells('item/started', 'interacted', laterTurn)
          tells('item/completed', 'interacted', laterTurn)
        },
        isInterrupted: () => {
          tells('item/started', 'interrupted')
          tells('item/completed', 'interrupted')
          helper.ends('interrupted')
        },
        ends: () => {
          const id = `subagent-completed-${helper.turnId()}`
          tells('item/started', 'completed', turn, id)
          helper.ends()
          tells('item/completed', 'completed', turn, id)
        }
      }
      spawnedTasks.set(thread.id, task)
      return task
    }
    const endsOnceItsTimeIsUp = (childId, { ends, fails }) => {
      const helper = helperThreads.get(childId)
      const began = Date.now()
      const looks = setInterval(() => {
        const closed = helperThreads.get(childId) !== helper
        const worksForMs = Number(read('fake-codex-child-ms', '4000') || Infinity)
        if (!closed && Date.now() - began < worksForMs) return
        clearInterval(looks)
        if (!closed) (flag('fake-codex-child-fails') ? fails : ends)()
      }, 50)
    }
    // CODEX§4
    const followUp = (thread, turn, task) => {
      task.isSpokenToIn(turn)
      task.starts()
      setTimeout(() => complete(thread, turn), 120)
      endsOnceItsTimeIsUp(task.childId, task)
    }
    // CODEX§4 CODEX§49
    const helpersAsks = new Map()
    const aHelperAsks = (thread, turn, command) => {
      const threadId = crypto.randomUUID()
      const helperTurn = { id: crypto.randomUUID(), status: 'inProgress', items: [] }
      const tellsAbout = (kind) =>
        event('item/completed', {
          threadId: thread.id,
          turnId: turn.id,
          item: {
            type: 'subAgentActivity',
            id: `${kind}-${threadId}`,
            kind,
            agentThreadId: threadId,
            agentPath: '/root/helper'
          }
        })
      tellsAbout('started')
      event('turn/started', { threadId, turn: helperTurn })
      event('thread/status/changed', {
        threadId,
        status: { type: 'active', activeFlags: ['waitingOnApproval'] }
      })
      const id = `helper-approval-${helperTurn.id}`
      helpersAsks.set(id, ({ decision }) => {
        event('serverRequest/resolved', { threadId, requestId: id })
        if (decision === 'accept') spawnSync('/bin/sh', ['-c', command], { cwd: thread.cwd })
        event('thread/status/changed', { threadId, status: { type: 'idle' } })
        const status = decision === 'cancel' ? 'interrupted' : 'completed'
        event('turn/completed', { threadId, turn: { ...helperTurn, status } })
        tellsAbout('completed')
      })
      emit({
        id,
        method: 'item/commandExecution/requestApproval',
        params: { threadId, turnId: helperTurn.id, itemId: 'command-1', command, cwd: thread.cwd }
      })
    }
    // CODEX§17
    const startFirstOf = (thread, started) => {
      const { text, clientId } = changeQueue(thread.id, ({ waiting }) => waiting.shift())
      startTurn(thread, text, clientId, started)
    }
    const startWaitingMessage = (thread) => {
      const { lastTurnInterrupted, waiting } = queueOf(thread.id)
      if (activeTurn?.status !== 'inProgress' && !lastTurnInterrupted && waiting.length)
        startFirstOf(thread)
    }
    const startTurn = (thread, text, clientId, started) => {
      persistTurn(thread, text)
      noteLastTurnInterrupted(thread.id, false)
      const approverOfThisTurn = approverOf(thread.id)
      const turn = { id: crypto.randomUUID(), status: 'inProgress', items: [], error: null }
      activeTurn = turn
      append('fake-codex-turn-keys.jsonl', {
        threadId: thread.id,
        key: signIn()?.OPENAI_API_KEY ?? null
      })
      threadsWorkingHere.add(thread.id)
      live.set(thread.id, thread)
      started?.(turn)
      status(thread, { type: 'active', activeFlags: [] })
      event('turn/started', { threadId: thread.id, turn })
      // CODEX§19
      const asked = {
        type: 'userMessage',
        id: crypto.randomUUID(),
        clientId,
        content: [{ type: 'text', text, text_elements: [] }]
      }
      messageDone(thread, turn, asked)
      // CODEX§34
      const diesOn = read('fake-codex-server-dies-on')
      if (diesOn && text.includes(diesOn)) {
        fs.unlinkSync(file('fake-codex-server-dies-on'))
        append('fake-codex-server-deaths.jsonl', { pid: process.pid, text })
        process.exit(1)
      }
      runHook('UserPromptSubmit', { session_id: thread.id, cwd: thread.cwd, prompt: text })
      const asksWhenKoloftSpeaks = read('fake-codex-asks-when-koloft-speaks')
      if (text.includes(SAID_BY_KOLOFT) && asksWhenKoloftSpeaks) text = asksWhenKoloftSpeaks
      if (text.startsWith('open ')) {
        const shell = spawnSync(SHELL, [SHELL_FLAG, text], {
          ...inThread(thread),
          encoding: 'utf8'
        })
        event('item/completed', {
          threadId: thread.id,
          turnId: turn.id,
          item: {
            type: 'commandExecution',
            id: 'open-' + turn.id,
            status: shell.status === 0 ? 'completed' : 'failed',
            exitCode: shell.status,
            aggregatedOutput: (shell.stdout || '') + (shell.stderr || ''),
            command: `${SHELL} ${SHELL_FLAG} '${text}'`,
            cwd: thread.cwd,
            commandActions: [{ type: 'unknown', command: text }]
          }
        })
      }
      if (text.startsWith('/write ')) {
        const target = path.join(thread.cwd, text.slice('/write '.length).trim())
        const diff = 'written by Codex\n'
        const write = () => {
          fs.writeFileSync(target, diff)
          const item = {
            type: 'fileChange',
            id: 'write-' + turn.id,
            status: 'completed',
            changes: [{ path: target, kind: { type: 'add' }, diff }]
          }
          turn.items.push(item)
          // CODEX§12
          event('item/completed', { threadId: thread.id, turnId: turn.id, item })
        }
        const writeAtMs = Number(read('fake-codex-write-at-ms', '0'))
        if (writeAtMs) setTimeout(write, writeAtMs)
        else write()
      }
      const runTool = (tool, command, then) => {
        const call = {
          session_id: thread.id,
          cwd: thread.cwd,
          tool_name: 'Bash',
          tool_input: { command },
          tool_use_id: `call-${turn.id}`
        }
        runHook('PreToolUse', call)
        execFile(SHELL, [SHELL_FLAG, command], inThread(thread), (e, out, err) => {
          const exitCode = e ? (typeof e.code === 'number' ? e.code : 1) : 0
          event('item/completed', {
            threadId: thread.id,
            turnId: turn.id,
            item: {
              type: 'commandExecution',
              id: `${tool}-${turn.id}`,
              status: exitCode === 0 ? 'completed' : 'failed',
              exitCode,
              aggregatedOutput: `${out}${err}`,
              command: `${SHELL} ${SHELL_FLAG} '${command}'`,
              cwd: thread.cwd,
              commandActions: [{ type: 'unknown', command }]
            }
          })
          runHook('PostToolUse', call)
          then()
        })
      }
      const ran = /^\/(koloft|sh) (.+)$/s.exec(text)
      if (ran) {
        const [, tool, rest] = ran
        const command = tool === 'koloft' ? `koloft ${rest.trim()}` : rest.trim()
        runTool(tool, command, () => complete(thread, turn))
        return
      }
      // CODEX§4
      const leaveRunning = (threadId, turnId, command) => {
        const child = spawn(SHELL, ['-c', command], { ...inThread(thread), stdio: 'pipe' })
        const item = {
          type: 'commandExecution',
          id: 'bg-' + turnId,
          status: 'inProgress',
          command,
          cwd: thread.cwd,
          processId: String(child.pid),
          source: 'unifiedExecStartup'
        }
        const ended = (status, exitCode) =>
          event('item/completed', { threadId, turnId, item: { ...item, status, exitCode } })
        backgroundTerminals.set(item.processId, { child, threadId, item, ended })
        event('item/started', { threadId, turnId, item })
        child.stdout.on('data', (d) =>
          event('item/commandExecution/outputDelta', {
            threadId,
            turnId,
            itemId: item.id,
            delta: String(d)
          })
        )
        child.on('exit', (code) => {
          if (backgroundTerminals.delete(item.processId))
            ended(code === 0 ? 'completed' : 'failed', code)
        })
      }
      const leftRunning = /^\/bg (.+)$/s.exec(text)
      if (leftRunning) {
        leaveRunning(thread.id, turn.id, leftRunning[1].trim())
        setTimeout(() => complete(thread, turn), 120)
        return
      }
      const helperLeftRunning = /^\/helper-bg (.+)$/s.exec(text)
      if (helperLeftRunning) {
        const helper = spawnTask(thread, turn, 'dev_server')
        complete(thread, turn)
        leaveRunning(helper.childId, helper.turnId, helperLeftRunning[1].trim())
        setTimeout(helper.ends, 120)
        return
      }
      const interruptedHelperLeftRunning = /^\/interrupted-helper-bg (.+)$/s.exec(text)
      if (interruptedHelperLeftRunning) {
        const helper = spawnTask(thread, turn, 'dev_server')
        leaveRunning(helper.childId, helper.turnId, interruptedHelperLeftRunning[1].trim())
        setTimeout(() => {
          helper.isInterrupted()
          complete(thread, turn)
        }, 120)
        return
      }
      // CODEX§26
      if (text.includes('call the probe tool')) {
        pendingApproval = { id: 'tool-approval-' + turn.id, thread, turn }
        status(thread, { type: 'active', activeFlags: ['waitingOnApproval'] })
        emit({
          id: pendingApproval.id,
          method: 'mcpServer/elicitation/request',
          params: {
            threadId: thread.id,
            turnId: turn.id,
            serverName: 'probe',
            mode: 'form',
            _meta: {
              codex_approval_kind: 'mcp_tool_call',
              persist: ['session', 'always'],
              tool_name: 'ping',
              tool_description: 'Ping a host',
              tool_params: { host: 'example.com' },
              tool_params_display: [{ name: 'host', value: 'example.com', display_name: 'host' }]
            },
            message: 'Allow the probe MCP server to run tool "ping"?',
            requestedSchema: { type: 'object', properties: {} }
          }
        })
        return
      }
      // CODEX§49
      const severalAsk = /^several ask to run (.+)$/s.exec(text)?.[1].split(' | ')
      if (severalAsk) {
        text = `approve and run ${severalAsk.pop()}`
        for (const command of severalAsk) aHelperAsks(thread, turn, command)
        const looks = setInterval(() => {
          const command = read('fake-codex-one-more-helper-asks')
          if (!command) return
          clearInterval(looks)
          fs.unlinkSync(file('fake-codex-one-more-helper-asks'))
          aHelperAsks(thread, turn, command)
        }, 50)
      }
      const risky = /^approve and run (.+)$/s.exec(text)?.[1]
      const runIt = () => runTool('sh', risky ?? 'echo approved', () => complete(thread, turn))
      // CODEX§11
      if (text.includes('approve') && approverOfThisTurn === 'auto_review') {
        runIt()
        return
      }
      if (text.includes('approve both')) {
        const asked = [
          ['first', 'echo first'],
          ['second', 'echo second']
        ]
        pendingApproval = { ids: asked.map(([n]) => `approval-${n}-${turn.id}`), thread, turn }
        status(thread, { type: 'active', activeFlags: ['waitingOnApproval'] })
        // CODEX§3
        for (const [n, command] of asked)
          emit({
            id: `approval-${n}-${turn.id}`,
            method: 'item/commandExecution/requestApproval',
            params: {
              threadId: thread.id,
              turnId: turn.id,
              itemId: `command-${n}`,
              command,
              cwd: thread.cwd
            }
          })
      } else if (text.includes('approve')) {
        const askNow = () => {
          pendingApproval = { id: 'approval-' + turn.id, thread, turn, onYes: risky && runIt }
          status(thread, { type: 'active', activeFlags: ['waitingOnApproval'] })
          emit({
            id: pendingApproval.id,
            method: 'item/commandExecution/requestApproval',
            params: {
              threadId: thread.id,
              turnId: turn.id,
              itemId: 'command-1',
              command: risky ?? 'echo approved',
              cwd: thread.cwd
            }
          })
        }
        if (!text.includes('approve later')) return askNow()
        const looks = setInterval(() => {
          if (!flag('fake-codex-approve-now')) return
          clearInterval(looks)
          fs.unlinkSync(file('fake-codex-approve-now'))
          askNow()
        }, 50)
      } else if (text.includes('ask me')) {
        const askNow = () => {
          const questions = [
            {
              id: 'colour',
              header: 'Colour',
              question: 'Which colour do you prefer?',
              options: [
                { label: 'Red', description: 'Choose red.' },
                { label: 'Green', description: 'Choose green.' }
              ]
            }
          ]
          const asked = { callId: 'call-' + turn.id, questions }
          pendingApproval = { id: 'question-' + turn.id, thread, turn, asked }
          status(thread, { type: 'active', activeFlags: ['waitingOnUserInput'] })
          // CODEX§20
          toRollout(thread, 'response_item', {
            type: 'function_call',
            name: 'request_user_input',
            arguments: JSON.stringify({ questions }),
            call_id: asked.callId
          })
          emit({
            id: pendingApproval.id,
            method: 'item/tool/requestUserInput',
            params: {
              threadId: thread.id,
              turnId: turn.id,
              itemId: 'call-1',
              questions: questions.map((q) => ({ ...q, isOther: true, isSecret: false })),
              isBlocking: false,
              autoResolutionMs: null
            }
          })
        }
        const shownFirst = read('fake-codex-open-before-ask')
        if (shownFirst) {
          fs.unlinkSync(file('fake-codex-open-before-ask'))
          runTool('koloft', `koloft open ${shellQuoted(shownFirst)}`, askNow)
        } else askNow()
      } else if (text.includes('spawn child')) {
        // CODEX§4
        const childId = crypto.randomUUID()
        spawnedChildren.set(thread.id, childId)
        rememberHelper(thread.id, childId)
        event('item/completed', {
          threadId: thread.id,
          turnId: turn.id,
          item: {
            type: 'collabAgentToolCall',
            id: 'spawn-' + turn.id,
            tool: 'spawnAgent',
            status: 'completed',
            senderThreadId: thread.id,
            receiverThreadIds: [childId],
            prompt: 'Check the lint config',
            agentsStates: { [childId]: { status: 'pendingInit' } }
          }
        })
        const helper = loadHelper(thread, childId)
        helper.starts()
        setTimeout(() => complete(thread, turn), 120)
        endsOnceItsTimeIsUp(childId, helper)
      } else if (text === 'bring child back' && helperSpawnedIn(thread.id)) {
        // CODEX§4
        const childId = helperSpawnedIn(thread.id)
        const calls = (tool) =>
          event('item/completed', {
            threadId: thread.id,
            turnId: turn.id,
            item: {
              type: 'collabAgentToolCall',
              id: `${tool}-${turn.id}`,
              tool,
              status: 'completed',
              senderThreadId: thread.id,
              receiverThreadIds: [childId],
              agentsStates: { [childId]: { status: 'pendingInit' } }
            }
          })
        spawnedChildren.set(thread.id, childId)
        const helper = loadHelper(thread, childId)
        calls('resumeAgent')
        calls('sendInput')
        helper.starts()
        setTimeout(() => complete(thread, turn), 120)
        endsOnceItsTimeIsUp(childId, helper)
      } else if (text === 'close child' && spawnedChildren.has(thread.id)) {
        const childId = spawnedChildren.get(thread.id)
        // CODEX§4
        helperThreads.delete(childId)
        loadedHere.delete(childId)
        event('thread/status/changed', { threadId: childId, status: { type: 'notLoaded' } })
        event('item/completed', {
          threadId: thread.id,
          turnId: turn.id,
          item: {
            type: 'collabAgentToolCall',
            id: 'close-' + turn.id,
            tool: 'closeAgent',
            status: 'completed',
            senderThreadId: thread.id,
            receiverThreadIds: [childId],
            agentsStates: { [childId]: { status: 'completed' } }
          }
        })
        spawnedChildren.delete(thread.id)
        setTimeout(() => complete(thread, turn), 120)
      } else if (text.startsWith('spawn task ')) {
        const helper = spawnTask(thread, turn, text.slice('spawn task '.length).trim())
        setTimeout(() => complete(thread, turn), 120)
        endsOnceItsTimeIsUp(helper.childId, helper)
      } else if (text === 'message task' && spawnedTasks.has(thread.id)) {
        // CODEX§4
        spawnedTasks.get(thread.id).isSpokenToIn(turn)
        setTimeout(() => complete(thread, turn), 120)
      } else if (text === 'follow up task' && spawnedTasks.has(thread.id)) {
        followUp(thread, turn, spawnedTasks.get(thread.id))
      } else if (text.startsWith('spawn and follow up task ')) {
        const task = spawnTask(thread, turn, text.slice('spawn and follow up task '.length).trim())
        setTimeout(() => {
          task.ends()
          followUp(thread, turn, task)
        }, 120)
      } else if (text === '/busy')
        setTimeout(() => complete(thread, turn), Number(read('fake-codex-busy-ms', '15000')))
      else if (text === '/stream-drops') dropStreamUntilTurnFails(thread, turn)
      else if (text === '/model-busy') waitOnABusyModelThenAnswer(thread, turn)
      else if (text.includes(SAID_BY_KOLOFT) || !/\bhold\b/.test(text)) {
        const completeOnceLetGo = () =>
          flag('fake-codex-turn-held') ? setTimeout(completeOnceLetGo, 120) : complete(thread, turn)
        setTimeout(completeOnceLetGo, 120)
      }
    }
    // CODEX§4
    const letGoLater = (threadId) => {
      clearTimeout(lettingGo.get(threadId))
      const letGo = () => {
        const works =
          threadsWorkingHere.has(threadId) || helperThreads.get(threadId)?.status.type === 'active'
        if (works || !loadedHere.delete(threadId)) return
        live.delete(threadId)
        helperThreads.delete(threadId)
        for (const [processId, { child, threadId: owner }] of backgroundTerminals)
          if (owner === threadId) {
            backgroundTerminals.delete(processId)
            child.kill()
          }
        event('thread/status/changed', { threadId, status: { type: 'notLoaded' } })
        event('thread/closed', { threadId })
      }
      const heldMs = Number(read('fake-codex-holds-a-left-thread-ms', '60000'))
      lettingGo.set(threadId, setTimeout(letGo, heldMs).unref())
    }
    const receive = (line) => {
      let frame
      try {
        frame = JSON.parse(line)
      } catch {
        process.exit(2)
      }
      append(wireLog, { direction: 'client', frame })
      const { id, method, params: p = {} } = frame
      // CODEX§34
      if (method === 'initialize' && initialized) {
        emit({ error: { code: -32600, message: 'Already initialized' }, id })
        return
      }
      if (method === 'initialize') {
        result(id, {
          userAgent: `fake-codex/${MY_VERSION}`,
          platformFamily: 'unix'
        })
        return
      }
      if (method === 'initialized') {
        initialized = true
        return
      }
      if (!initialized) {
        error(id, 'Not initialized')
        return
      }
      // CODEX§49
      const itsAnswer = !method && helpersAsks.get(id)
      if (itsAnswer) {
        helpersAsks.delete(id)
        itsAnswer(frame.result ?? {})
        return
      }
      if (
        !method &&
        pendingApproval &&
        (id === pendingApproval.id || pendingApproval.ids?.includes(id))
      )
        event('serverRequest/resolved', { threadId: pendingApproval.thread.id, requestId: id })
      if (!method && pendingApproval?.ids?.includes(id) && frame.result?.decision !== 'cancel') {
        pendingApproval.ids = pendingApproval.ids.filter((x) => x !== id)
        if (pendingApproval.ids.length) return
        const { thread, turn } = pendingApproval
        pendingApproval = undefined
        status(thread, { type: 'active', activeFlags: [] })
        complete(thread, turn)
        return
      }
      if (
        !method &&
        pendingApproval &&
        (id === pendingApproval.id || pendingApproval.ids?.includes(id))
      ) {
        const { thread, turn, asked, onYes } = pendingApproval
        pendingApproval = undefined
        if (asked) questionAnswered(thread, asked, frame.result?.answers ?? {})
        status(thread, { type: 'active', activeFlags: [] })
        // CODEX§3
        if (frame.result?.decision === 'cancel') interrupt(thread, turn)
        else if (onYes && frame.result?.decision === 'accept') onYes()
        else complete(thread, turn)
        return
      }
      if (method === 'thread/list') {
        if (flag('fake-codex-history-error')) {
          error(id, 'History is unavailable')
          return
        }
        const renamedElsewhere = read('fake-codex-renamed-elsewhere')
        const listed = (p.archived ? [] : savedThreads()).map((thread) =>
          renamedElsewhere ? { ...thread, name: renamedElsewhere } : thread
        )
        result(id, { data: listed, nextCursor: null })
        return
      }
      const said = (thread) =>
        thread.turns
          .flatMap((turn) => turn.items)
          .map((item) =>
            item.type === 'agentMessage'
              ? item.text
              : (item.content ?? []).map((c) => c.text).join(' ')
          )
          .filter(Boolean)
      // CODEX§24
      if (method === 'thread/search') {
        const term = String(p.searchTerm).toLowerCase()
        const environment = (thread) =>
          `<environment_context> <cwd>${thread.cwd}</cwd> <shell>zsh</shell> </environment_context>`
        const data = (p.archived ? [] : savedThreads()).flatMap((thread) => {
          const snippet = [environment(thread), ...said(thread)].find((text) =>
            text.toLowerCase().includes(term)
          )
          return snippet ? [{ snippet, thread }] : []
        })
        const answer = () => result(id, { data, nextCursor: null, backwardsCursor: null })
        if (!flag('fake-codex-search-waits')) return answer()
        const looks = setInterval(() => {
          if (flag('fake-codex-search-waits')) return
          clearInterval(looks)
          answer()
        }, 50)
        return
      }
      if (method === 'thread/searchOccurrences') {
        const term = String(p.searchTerm).toLowerCase()
        const thread = load(p.threadId)
        const snippet = thread && said(thread).find((text) => text.toLowerCase().includes(term))
        result(id, { data: snippet ? [{ snippet }] : [], nextCursor: null })
        return
      }
      if (method === 'thread/turns/list') {
        const helper = helperThreads.get(p.threadId)
        const thread = helper ?? load(p.threadId)
        if (!thread) error(id, 'Thread not found')
        else result(id, { data: helper?.turns ?? turnsSeenHere(thread), nextCursor: null })
        return
      }
      if (method === 'thread/read') {
        const thread = helperThreads.get(p.threadId) ?? load(p.threadId)
        if (!thread) error(id, 'Thread not found')
        else result(id, { thread: { ...thread, turns: turnsSeenHere(thread) } })
        return
      }
      if (method === 'thread/resume' && helperThreads.has(p.threadId)) {
        clearTimeout(lettingGo.get(p.threadId))
        const helper = helperThreads.get(p.threadId)
        result(id, { thread: helper, model: helper.model, cwd: helper.cwd })
        return
      }
      if (['thread/start', 'thread/resume', 'thread/fork'].includes(method)) {
        const previous = p.threadId
          ? (threadsWorkingHere.has(p.threadId) && live.get(p.threadId)) || load(p.threadId)
          : undefined
        if (method !== 'thread/start' && !previous) {
          error(id, 'Thread not found')
          return
        }
        // CODEX§34
        if (method === 'thread/resume' && !previous.preview && !fs.existsSync(previous.path)) {
          const message = `no rollout found for thread id ${previous.id}`
          emit({ id, error: { code: -32600, message } })
          return
        }
        active = method === 'thread/resume' ? previous : newThread(p.cwd || process.cwd(), previous)
        live.set(active.id, active)
        loadedHere.add(active.id)
        clearTimeout(lettingGo.get(active.id))
        // CODEX§34
        if (method === 'thread/resume' && !threadsWorkingHere.has(active.id))
          active.status = { type: 'idle' }
        if (p.cwd) active.cwd = p.cwd
        // CODEX§11
        if (method !== 'thread/resume')
          rememberApprover(
            active.id,
            p.approvalsReviewer ?? (previous ? approverOf(previous.id) : approverOfNewThreads())
          )
        rememberLimits(active.id, { ...limitsOf(previous?.id), ...limitsNamedIn(p) })
        if (method === 'thread/fork' && previous.path)
          persistTurn(active, previous.preview || 'Forked session')
        save(active)
        markLoadedHere(active.id)
        const opened = active
        setTimeout(
          () => {
            result(id, {
              thread: opened,
              model: opened.model,
              modelProvider: 'openai',
              cwd: opened.cwd,
              approvalsReviewer: approverOf(opened.id),
              ...limitsOf(opened.id),
              reasoningEffort: 'medium'
            })
            // CODEX§34
            if (method !== 'thread/resume') event('thread/started', { thread: opened })
            else startWaitingMessage(opened)
          },
          Number(read('fake-codex-delay', '0')) || 0
        )
        return
      }
      // CODEX§11
      if (method === 'thread/settings/update') {
        if (!live.has(p.threadId)) {
          error(id, 'Thread not found')
          return
        }
        if (p.approvalsReviewer) rememberApprover(p.threadId, p.approvalsReviewer)
        rememberLimits(p.threadId, { ...limitsOf(p.threadId), ...limitsNamedIn(p) })
        result(id, {})
        return
      }
      if (method === 'thread/unsubscribe') {
        result(id, { status: 'unsubscribed' })
        letGoLater(p.threadId)
        return
      }
      // CODEX§17
      if (method === 'thread/name/set') {
        const thread = active?.id === p.threadId ? active : load(p.threadId)
        if (!thread) {
          error(id, 'Thread not found')
          return
        }
        thread.name = p.name
        save(thread)
        result(id, {})
        event('thread/name/updated', { threadId: thread.id, threadName: thread.name })
        return
      }
      if (method === 'turn/start' || method === 'thread/queue/add') {
        const thread = active?.id === p.threadId ? active : load(p.threadId)
        if (!thread) {
          error(id, 'Thread not found')
          return
        }
        const text = (p.input || []).map((item) => item.text || '').join('\n')
        // CODEX§17
        if (method === 'thread/queue/add') {
          const message = { id: crypto.randomUUID(), text, clientId: p.clientUserMessageId ?? null }
          changeQueue(thread.id, ({ waiting }) => waiting.push(message))
          result(id, { queuedSubmission: { id: message.id } })
          startWaitingMessage(thread)
          return
        }
        startTurn(thread, text, p.clientUserMessageId ?? null, (turn) => result(id, { turn }))
        return
      }
      // CODEX§17
      if (method === 'thread/queue/start') {
        const thread = active?.id === p.threadId ? active : load(p.threadId)
        if (!thread) error(id, 'Thread not found')
        else if (activeTurn?.status === 'inProgress')
          error(id, 'thread already has an active or pending turn')
        else if (!queueOf(thread.id).waiting.length) error(id, 'queue is empty')
        else startFirstOf(thread, (turn) => result(id, { turn }))
        return
      }
      if (method === 'thread/queue/list') {
        const data = queueOf(p.threadId).waiting.map((message) => ({
          id: message.id,
          clientUserMessageId: message.clientId,
          input: [{ type: 'text', text: message.text, text_elements: [] }]
        }))
        result(id, { data, nextCursor: null })
        return
      }
      if (method === 'thread/queue/delete') {
        const deleted = changeQueue(p.threadId, ({ waiting }) => {
          const at = waiting.findIndex((message) => message.id === p.queuedSubmissionId)
          return at >= 0 && waiting.splice(at, 1).length === 1
        })
        result(id, { deleted })
        return
      }
      // CODEX§21
      if (method === 'thread/compact/start') {
        const thread = active?.id === p.threadId ? active : load(p.threadId)
        if (!thread) {
          error(id, 'Thread not found')
          return
        }
        result(id, {})
        const turn = { id: crypto.randomUUID(), status: 'inProgress', items: [], error: null }
        const item = { type: 'contextCompaction', id: crypto.randomUUID() }
        activeTurn = turn
        noteLastTurnInterrupted(thread.id, false)
        status(thread, { type: 'active', activeFlags: [] })
        event('turn/started', { threadId: thread.id, turn })
        event('item/started', { threadId: thread.id, turnId: turn.id, item })
        setTimeout(() => {
          event('item/completed', { threadId: thread.id, turnId: turn.id, item })
          turn.status = 'completed'
          status(thread, { type: 'idle' })
          event('turn/completed', { threadId: thread.id, turn })
          startWaitingMessage(thread)
        }, 120)
        return
      }
      // CODEX§4
      if (method === 'thread/backgroundTerminals/terminate') {
        const running = backgroundTerminals.get(p.processId)
        const terminated = running?.threadId === p.threadId
        if (terminated) {
          backgroundTerminals.delete(p.processId)
          running.child.kill()
        }
        result(id, { terminated })
        if (terminated) running.ended('failed', -1)
        return
      }
      // CODEX§4 CODEX§47
      if (method === 'thread/backgroundTerminals/list') {
        const data = [...backgroundTerminals.values()]
          .filter((running) => running.threadId === p.threadId)
          .map(({ item }) => ({
            itemId: item.id,
            processId: item.processId,
            command: item.command,
            cwd: item.cwd,
            osPid: null,
            cpuPercent: null,
            rssKb: null
          }))
        result(id, { data, nextCursor: null })
        return
      }
      if (method === 'turn/interrupt') {
        result(id, {})
        pendingApproval = undefined
        const interrupted = live.get(p.threadId) ?? active
        if (interrupted && activeTurn) interrupt(interrupted, activeTurn)
        return
      }
      if (method === 'config/read') {
        const mcpServers = read('fake-codex-mcp-servers.json')
        const developerInstructions = topLevelStringInConfig('developer_instructions')
        const config = {
          model: 'gpt-5.5',
          approval_policy: topLevelStringInConfig('approval_policy') ?? null,
          sandbox_mode: topLevelStringInConfig('sandbox_mode') ?? null,
          ...(mcpServers && { mcp_servers: JSON.parse(mcpServers) }),
          ...(developerInstructions !== undefined && {
            developer_instructions: developerInstructions
          }),
          ...foldersWithAnAnswer()
        }
        const project = p.cwd && projectLayerOf(p.cwd)
        const user = { name: { type: 'user', file: path.join(codexHome, 'config.toml') }, config }
        result(id, {
          config: project && !project.disabledReason ? { ...config, ...project.config } : config,
          origins: {},
          layers: project ? [project, user] : []
        })
        return
      }
      // CODEX§11
      if (method === 'fs/readDirectory' || method === 'fs/readFile') {
        try {
          if (method === 'fs/readFile')
            result(id, { dataBase64: fs.readFileSync(p.path).toString('base64') })
          else result(id, { entries: fs.readdirSync(p.path).map((fileName) => ({ fileName })) })
        } catch {
          error(id, 'No such file or directory (os error 2)')
        }
        return
      }
      if (method === 'account/read' && flag('fake-codex-account-read-fails')) {
        append('fake-codex-account-read-failures.jsonl', { codexHome, signedIn: !!signIn() })
        error(id, 'stream disconnected before completion')
        return
      }
      if (method === 'account/read') {
        const auth = signIn()
        append('fake-codex-account-reads.jsonl', { codexHome })
        result(id, {
          account: !auth
            ? null
            : auth.OPENAI_API_KEY
              ? { type: 'apiKey' }
              : { type: 'chatgpt', email: 'fixture@example.invalid', planType: 'plus' },
          requiresOpenaiAuth: false
        })
        return
      }
      if (method === 'account/rateLimits/read') {
        const auth = signIn()
        // CODEX§15
        if (auth?.OPENAI_API_KEY) {
          emit({
            id,
            error: { code: -32600, message: 'chatgpt authentication required to read rate limits' }
          })
          return
        }
        const now = Number(read('fake-codex-now')) || Math.floor(Date.now() / 1000)
        const windowOf = (w) =>
          w
            ? {
                usedPercent: w.usedPercent,
                windowDurationMins: w.mins,
                resetsAt: now + w.resetsInMins * 60
              }
            : null
        const windows =
          auth?.windows ??
          (auth?.usedPercent !== undefined
            ? [{ mins: 10080, usedPercent: auth.usedPercent, resetsInMins: 3 * 1440 }]
            : null)
        result(id, {
          rateLimits: windows
            ? {
                limitId: 'codex',
                primary: windowOf(windows[0]),
                secondary: windowOf(windows[1]),
                credits:
                  auth.balance !== undefined
                    ? { hasCredits: true, unlimited: false, balance: auth.balance }
                    : null,
                rateLimitReachedType: windows.some((w) => w.usedPercent >= 100)
                  ? 'rate_limit_reached'
                  : null
              }
            : null,
          rateLimitResetCredits:
            auth && auth.resets !== undefined
              ? {
                  availableCount: auth.resets,
                  credits: Array.from({ length: auth.resets }, (_, i) => ({
                    id: `fake-reset-${i}`,
                    resetType: 'codexRateLimits',
                    status: 'available',
                    grantedAt: now,
                    expiresAt: now + (i + 1) * 86400,
                    title: 'Full reset'
                  }))
                }
              : null,
          rateLimitsByLimitId: {}
        })
        return
      }
      if (method === 'account/rateLimitResetCredit/consume') {
        const auth = signIn() || {}
        append('fake-codex-reset-calls.jsonl', { codexHome, params: p })
        const outcome = !auth.resets
          ? 'noCredit'
          : auth.usedPercent >= 100
            ? 'reset'
            : 'nothingToReset'
        if (outcome === 'reset')
          fs.writeFileSync(
            path.join(codexHome, 'auth.json'),
            JSON.stringify({ ...auth, usedPercent: 0, resets: auth.resets - 1 })
          )
        result(id, { outcome })
        return
      }
      if (method === 'hooks/list') {
        result(id, {
          data: (p.cwds || []).map((cwd) => ({ cwd, warnings: [], ...gateHooks() }))
        })
        return
      }
      if (method === 'model/list') {
        const efforts = ['low', 'medium', 'high'].map((reasoningEffort) => ({ reasoningEffort }))
        result(id, {
          data: ['gpt-6.1-sol', 'gpt-6-astra', 'gpt-6-sol', 'gpt-6-luna'].map((model) => ({
            id: model,
            supportedReasoningEfforts: efforts
          })),
          nextCursor: null
        })
        return
      }
      if (method === 'thread/loaded/list') {
        result(id, { data: [...loadedHere] })
        return
      }
      // CODEX§16
      if (method === 'account/login/start') {
        append('fake-codex-logins.jsonl', {
          type: p.type,
          accessToken: p.accessToken ?? null,
          accountId: p.chatgptAccountId ?? null,
          ...(p.apiKey && { apiKey: p.apiKey })
        })
        loginFromTheClient = { type: 'chatgpt', usedPercent: 10 }
        result(id, {})
        event('account/login/completed', { loginId: null, success: true, error: null })
        return
      }
      if (id !== undefined) result(id, {})
    }
    return { receive, letGoLater }
  }
  // CODEX§17
  const endInterruptingItsTurns = () => {
    for (const id of threadsWorkingHere) {
      noteLastTurnInterrupted(id, true)
      save({ ...load(id), status: { type: 'idle' } })
    }
    process.exit(0)
  }
  const listen = argValue('--listen')
  if (listen && flag('fake-codex-server-fails-to-start')) process.exit(1)
  if (listen) {
    const http = require('http')
    const { WebSocketServer } = require('ws')
    const overTcp = listen.startsWith('ws://')
    const connections = new Set()
    const askedBy = new Map()
    const turnOwners = new Map()
    const unanswered = new Map()
    const heardFromItsStart = new WeakSet()
    let subscriptions = 0
    const idKey = (id) => JSON.stringify(id)
    const give = (connection, line) => {
      if (connection.ws.readyState === 1) connection.ws.send(line)
    }
    const say = (connection, frame) => {
      append(wireLog, { direction: 'server', frame })
      give(connection, JSON.stringify(frame))
    }
    // CODEX§47
    const ownerOf = (threadId) => {
      const owner = turnOwners.get(threadId)
      if (connections.has(owner)) return owner
      let latest
      for (const c of connections)
        if (
          c.threads.has(threadId) &&
          (!latest || c.threads.get(threadId) > latest.threads.get(threadId))
        )
          latest = c
      if (latest) turnOwners.set(threadId, latest)
      return latest
    }
    const EVERY_CONNECTION_HEARS = ['thread/started', 'thread/status/changed']
    const { receive, letGoLater } = serve(
      (line, frame) => {
        if (frame.method === undefined) {
          const waiting = askedBy.get(idKey(frame.id))
          const asker = waiting?.shift()
          if (!waiting?.length) askedBy.delete(idKey(frame.id))
          if (!asker) return
          give(asker, line)
          const opening = asker.opening.get(idKey(frame.id))
          const threadId = frame.result?.thread?.id
          asker.opening.delete(idKey(frame.id))
          if (!opening || !threadId) return
          asker.threads.set(threadId, ++subscriptions)
          if (opening !== 'thread/resume') return
          if (!connections.has(turnOwners.get(threadId))) turnOwners.set(threadId, asker)
          for (const request of unanswered.values())
            if (request.frame.params?.threadId === threadId) give(asker, request.line)
          return
        }
        const threadId = frame.params?.threadId
        const helper = frame.params?.item?.agentThreadId
        if (helper && !turnOwners.has(helper)) turnOwners.set(helper, ownerOf(threadId))
        if (frame.id !== undefined) {
          unanswered.set(idKey(frame.id), { line, frame })
          const owner = ownerOf(threadId)
          if (owner) give(owner, line)
          return
        }
        if (frame.method === 'turn/completed')
          for (const [key, request] of unanswered)
            if (request.frame.params?.threadId === threadId) unanswered.delete(key)
        // CODEX§4
        const loadedHelper = helperThreads.get(threadId)
        if (loadedHelper && !heardFromItsStart.has(loadedHelper)) {
          heardFromItsStart.add(loadedHelper)
          for (const c of connections)
            if (c.threads.has(loadedHelper.parentThreadId)) c.threads.set(threadId, ++subscriptions)
        }
        const subscribers = [...connections].filter((c) => c.threads.has(threadId))
        const hearers =
          EVERY_CONNECTION_HEARS.includes(frame.method) || (!subscribers.length && !loadedHelper)
            ? [...connections]
            : subscribers
        for (const c of hearers) if (c.initialized && !c.optOut.has(frame.method)) give(c, line)
      },
      { initializedByEachConnection: true }
    )
    const heard = (connection, line) => {
      let frame
      try {
        frame = JSON.parse(line)
      } catch {
        return
      }
      const { id, method, params: p = {} } = frame
      // CODEX§34
      if (method === 'initialize') {
        append(wireLog, { direction: 'client', frame })
        if (connection.greeted) {
          say(connection, { error: { code: -32600, message: 'Already initialized' }, id })
          return
        }
        connection.greeted = true
        connection.optOut = new Set(p.capabilities?.optOutNotificationMethods ?? [])
        say(connection, {
          id,
          result: { userAgent: `fake-codex/${MY_VERSION}`, platformFamily: 'unix' }
        })
        return
      }
      if (method === 'initialized') {
        append(wireLog, { direction: 'client', frame })
        connection.initialized = true
        return
      }
      if (!connection.initialized) {
        append(wireLog, { direction: 'client', frame })
        if (id !== undefined)
          say(connection, { id, error: { code: -32000, message: 'Not initialized' } })
        return
      }
      if (id !== undefined && method) {
        const waiting = askedBy.get(idKey(id)) ?? []
        waiting.push(connection)
        askedBy.set(idKey(id), waiting)
        if (['thread/start', 'thread/resume', 'thread/fork'].includes(method))
          connection.opening.set(idKey(id), method)
        if (
          ['turn/start', 'thread/queue/add', 'thread/compact/start'].includes(method) &&
          p.threadId
        )
          turnOwners.set(p.threadId, connection)
      } else if (id !== undefined) unanswered.delete(idKey(id))
      if (method === 'thread/unsubscribe') connection.threads.delete(p.threadId)
      receive(line)
    }
    const meets = (ws) => {
      const connection = {
        ws,
        greeted: false,
        initialized: false,
        optOut: new Set(),
        threads: new Map(),
        opening: new Map()
      }
      connections.add(connection)
      ws.on('message', (data) => heard(connection, String(data)))
      ws.on('close', () => {
        connections.delete(connection)
        // CODEX§4
        for (const threadId of connection.threads.keys())
          if (helperThreads.has(threadId) && ![...connections].some((c) => c.threads.has(threadId)))
            letGoLater(threadId)
      })
    }
    if (overTcp) {
      const tokenHash = argValue('--ws-token-sha256')
      const holdsTheToken = ({ req }) => {
        const token = /^Bearer (.+)$/.exec(req.headers.authorization ?? '')?.[1]
        return !!token && crypto.createHash('sha256').update(token).digest('hex') === tokenHash
      }
      const server = http.createServer((req, res) =>
        res.writeHead(['/readyz', '/healthz'].includes(req.url) ? 200 : 404).end()
      )
      const wss = new WebSocketServer({ server, ...(tokenHash && { verifyClient: holdsTheToken }) })
      wss.on('connection', meets)
      // CODEX§47
      const endWithItsCommands = () => {
        for (const { child } of backgroundTerminals.values()) child.kill('SIGTERM')
        if (flag('fake-codex-cut-turns-count-as-interrupted')) endInterruptingItsTurns()
        process.exit(0)
      }
      process.on('SIGTERM', endWithItsCommands)
      process.on('SIGHUP', endWithItsCommands)
      // CODEX§47
      const coloursItsLog = [process.env.FORCE_COLOR, process.env.CLICOLOR_FORCE].includes('1')
      const inColour = (code, text) => (coloursItsLog ? `\x1b[${code}m${text}\x1b[0m` : text)
      server.listen(0, '127.0.0.1', () =>
        console.error(
          `${inColour(2, 'listening on:')} ${inColour(32, `ws://127.0.0.1:${server.address().port}`)}`
        )
      )
    } else {
      const requested = listen.replace(/^unix:\/\//, '')
      // CODEX§16
      if (fs.statSync(path.dirname(requested)).mode & 0o022) {
        console.error(
          'Error: socket parent must be owned by the user or root and prevent other users from replacing socket entries'
        )
        process.exit(1)
      }
      const short = `/tmp/fcx-${crypto.createHash('sha1').update(requested).digest('hex').slice(0, 12)}.sock`
      fs.rmSync(short, { force: true })
      const server = http.createServer((_req, res) => res.writeHead(404).end())
      const wss = new WebSocketServer({ server })
      wss.on('connection', meets)
      process.on('SIGTERM', () => {
        if (flag('fake-codex-cut-turns-count-as-interrupted')) endInterruptingItsTurns()
      })
      process.on('SIGHUP', () => {})
      server.listen(short, () => {
        fs.rmSync(requested, { force: true })
        fs.symlinkSync(short, requested)
      })
    }
  } else {
    const { receive } = serve((line) => process.stdout.write(line + '\n'))
    readline.createInterface({ input: process.stdin }).on('line', receive)
    process.stdin.on('end', endInterruptingItsTurns)
    process.on('SIGTERM', endInterruptingItsTurns)
  }
} else {
  void startTui()
}

function topLevelStringInConfig(key) {
  let config = ''
  try {
    config = fs.readFileSync(path.join(codexHome, 'config.toml'), 'utf8')
  } catch {}
  for (const line of config.split('\n')) {
    const t = line.trim()
    if (t.startsWith('[')) return undefined
    const m = new RegExp(`^${key}\\s*=\\s*(".*")$`).exec(t)
    if (m) return JSON.parse(m[1])
  }
  return undefined
}

// CODEX§11
function projectLayerOf(cwd) {
  const dotCodexFolder = path.join(cwd, '.codex')
  const configFile = path.join(dotCodexFolder, 'config.toml')
  if (dotCodexFolder === codexHome || !fs.existsSync(dotCodexFolder)) return undefined
  const config = {}
  let table = config
  for (const line of fs.existsSync(configFile)
    ? fs.readFileSync(configFile, 'utf8').split('\n')
    : []) {
    const header = /^\[([\w.-]+)\]$/.exec(line)?.[1]
    const [, key, value] = /^([\w-]+) = (.+)$/.exec(line) ?? []
    if (header) {
      table = config
      for (const name of header.split('.')) table = table[name] ??= {}
    } else if (key) table[key] = JSON.parse(value)
  }
  const realDir = fs.realpathSync(cwd)
  const held = argv.some((a) => a.startsWith('projects=') && a.includes(JSON.stringify(realDir)))
  return {
    name: { type: 'project', dotCodexFolder },
    config,
    ...((held || !trustedInConfig(cwd)) && {
      disabledReason: `To load project-local config, add ${realDir} as a trusted project`
    })
  }
}

// CODEX§11
function foldersWithAnAnswer() {
  let config = ''
  try {
    config = fs.readFileSync(path.join(codexHome, 'config.toml'), 'utf8')
  } catch {}
  const tables = [...config.matchAll(/^\[projects\.(".+"|'.+')\][^\n]*\n((?:(?!\[).*\n?)*)/gm)]
  if (!tables.length) return {}
  return {
    projects: Object.fromEntries(
      tables.map(([, quoted, body]) => [
        quoted.startsWith('"') ? JSON.parse(quoted) : quoted.slice(1, -1),
        { trust_level: /^trust_level\s*=\s*["']([^"']*)["']/m.exec(body)?.[1] ?? null }
      ])
    )
  }
}

function trustedInConfig(dir) {
  const header = `[projects.${JSON.stringify(fs.realpathSync(dir))}]`
  const config = path.join(codexHome, 'config.toml')
  const lines = fs.existsSync(config) ? fs.readFileSync(config, 'utf8').split('\n') : []
  const at = lines.findIndex((line) => line.trim() === header)
  return at >= 0 && lines[at + 1]?.trim() === 'trust_level = "trusted"'
}

async function startTui() {
  if (flag('fake-codex-exit')) {
    console.error('Codex fixture startup failure')
    process.exit(Number(read('fake-codex-exit')) || 1)
  }
  if (flag('fake-codex-screen-hangs')) return void setInterval(() => {}, 1 << 30)
  // CODEX§42
  process.stdout.write('\x1b[?2004h\x1b[?1004h')
  process.on('exit', () => process.stdout.write('\x1b[?1004l\x1b[?2004l'))
  process.stdin.setRawMode?.(true)
  const resume = argv.indexOf('resume')
  if (resume >= 0 && flag('fake-codex-confirm-resume')) {
    process.stdin.resume()
    process.stdout.write('Resume ' + argv[resume + 1] + ': press Enter to continue\r\n')
    await new Promise((resolve) => {
      const confirm = (bytes) => {
        if (!bytes.toString().includes('\r')) return
        process.stdin.off('data', confirm)
        resolve()
      }
      process.stdin.on('data', confirm)
    })
    process.stdin.pause()
  }
  const value = (key) => {
    const i = argv.indexOf(key)
    return i >= 0 ? argv[i + 1] : undefined
  }
  const url = value('--remote')
  const cwd = value('-C') || process.cwd()
  // CODEX§11
  if (flag('fake-codex-asks-trust') && !trustedInConfig(cwd)) {
    process.stdout.write(`Trust this folder?\r\n${cwd}\r\n› 1. Trust and continue\r\n`)
    process.stdin.resume()
    return
  }
  // CODEX§14
  let firstPrompt = argv.find(
    (arg, i) => !arg.startsWith('-') && !FLAGS_FOLLOWED_BY_A_VALUE.includes(argv[i - 1])
  )
  if (argv.includes('resume')) firstPrompt = undefined
  if (!url) {
    console.error('fake-codex needs --remote')
    process.exit(2)
  }
  const WebSocket = require('ws')
  const connectTo = () =>
    new WebSocket(url.startsWith('unix://') ? 'ws+unix://' + url.slice(7) + ':/' : url)
  let ws = connectTo()
  let leaving = false
  let id = 0
  let thread
  let turnId
  let working = false
  // CODEX§49
  let approvals = []
  let toolApproval
  let question
  let typed = ''
  // CODEX§3 CODEX§20 CODEX§26
  const boxRows = () => {
    if (toolApproval) return toolApproval.rows
    if (approvals.length)
      return [
        'Approve command? [y/n]',
        `  $ ${approvals[0].command}`,
        '› 1. Yes, proceed (y)',
        "  2. Yes, and don't ask again (p)",
        '  3. No, and tell Codex what to do differently (esc)',
        '  Press enter to confirm or esc to cancel'
      ]
    return question?.rows
  }
  const print = process.stdout.write.bind(process.stdout)
  let rowsDrawn = 0
  const eraseTheBox = () => {
    if (rowsDrawn) print(`${rowsDrawn > 1 ? `\x1b[${rowsDrawn - 1}A` : ''}\r\x1b[J`)
    rowsDrawn = 0
  }
  const drawTheBox = () => {
    eraseTheBox()
    const rows = boxRows()
    if (!rows) return
    const widest = (process.stdout.columns ?? 80) - 1
    print('\r\n' + rows.map((row) => row.slice(0, widest)).join('\r\n'))
    rowsDrawn = rows.length
  }
  process.stdout.write = (...said) => {
    eraseTheBox()
    const flushed = print(...said)
    drawTheBox()
    return flushed
  }
  const boxMark = () => (flag('fake-codex-draws-its-box') ? '› ' : '> ')
  const pending = new Map()
  const send = (method, params = {}) =>
    new Promise((resolve, reject) => {
      const requestId = ++id
      pending.set(requestId, { resolve, reject })
      ws.send(JSON.stringify({ id: requestId, method, params }))
    })
  const prompt = (text) =>
    send('turn/start', {
      threadId: thread.id,
      clientUserMessageId: crypto.randomUUID(),
      input: [{ type: 'text', text }]
    })
  setInterval(() => {
    if (leaving || working || !thread || !flag('fake-codex-ask-later')) return
    fs.rmSync(file('fake-codex-ask-later'), { force: true })
    prompt('ask me').catch(() => {})
  }, ASK_LATER_CHECKED_EVERY_MS).unref()
  // CODEX§21
  const leftInThisTab = new Set()
  const helpersOf = new Map()
  const putOnScreen = (next) => {
    if (thread && thread.id !== next.id) {
      leftInThisTab.add(thread.id)
      if (!working)
        for (const threadId of [thread.id, ...(helpersOf.get(thread.id) ?? [])])
          send('thread/unsubscribe', { threadId }).catch(() => {})
      working = next.status?.type === 'active'
    }
    leftInThisTab.delete(next.id)
    thread = next
  }
  const open = async (method, params) => {
    await send(method, params)
    append('fake-codex-calls.jsonl', {
      pid: process.pid,
      program: process.argv[1],
      argv,
      cwd,
      effectiveCwd: thread.cwd,
      sessionId: thread.id,
      method,
      ts: Date.now(),
      cols: colsAtStart,
      backend: 'codex',
      codexHome: process.env.CODEX_HOME || null,
      oauthToken: process.env.CLAUDE_CODE_OAUTH_TOKEN || null,
      cdpEndpoint: process.env.KOLOFT_BROWSER_CDP || null
    })
    process.stdout.write('\r\nCodex fixture ready ' + thread.id + '\r\n' + boxMark())
    const first = firstPrompt
    firstPrompt = undefined
    if (method === 'thread/start' && !flag('fake-codex-lazy'))
      await prompt(first ?? read('fake-codex-next-title', 'Codex fixture session'))
  }
  const exit = async () => {
    leaving = true
    if (thread) await send('thread/unsubscribe', { threadId: thread.id }).catch(() => {})
    ws.close()
  }
  // CODEX§11
  const COMMAND_LINE_LIMITS = { approvalPolicy: value('-a'), sandbox: value('-s') }
  let limitsTheScreenNames = COMMAND_LINE_LIMITS
  let picksAPermission = false
  const PERMISSION_ROWS = [
    {
      label: 'Ask for approval',
      approvalPolicy: 'on-request',
      approvalsReviewer: 'user',
      permissions: ':workspace'
    },
    {
      label: 'Approve for me',
      approvalPolicy: 'on-request',
      approvalsReviewer: 'auto_review',
      permissions: ':workspace'
    },
    {
      label: 'Full Access',
      approvalPolicy: 'never',
      approvalsReviewer: 'user',
      permissions: ':danger-full-access'
    }
  ]
  const pickPermission = async (key) => {
    const row = PERMISSION_ROWS[Number(key) - 1]
    if (!row) return
    picksAPermission = false
    const { label, ...picked } = row
    await send('thread/settings/update', { threadId: thread.id, sandboxPolicy: null, ...picked })
    limitsTheScreenNames = { sandbox: null, ...picked }
    process.stdout.write(`\r\nPermissions set: ${label}\r\n> `)
  }
  // CODEX§21
  let statusReport
  const drawStatusReport = () => {
    const { pages, at, rowsDrawn } = statusReport
    const keys =
      (process.stdout.columns ?? 80) < 54
        ? '  ←→  ↑/↓/j/k  c all  esc'
        : '  ←/→ tabs · ↑/↓/j/k select · c copy all · esc close'
    const rows = [
      '',
      '  >_ Session status  v0.180.0',
      '',
      '   Overview   Configuration   Session',
      '',
      ...pages[at],
      '',
      keys
    ]
    const overTheLastPage = rowsDrawn ? `\x1b[${rowsDrawn - 1}A\r\x1b[J` : ''
    process.stdout.write(overTheLastPage + rows.join('\r\n'))
    statusReport.rowsDrawn = rows.length
  }
  const pressInStatusReport = (key) => {
    if (key === '\x1b[C') {
      statusReport.at = (statusReport.at + 1) % statusReport.pages.length
      drawStatusReport()
    } else if (key === '\x1b') {
      process.stdout.write(`\x1b[${statusReport.rowsDrawn - 1}A\r\x1b[J> `)
      statusReport = undefined
    }
  }
  // CODEX§49
  const answerTheBox = (decision) => {
    const { id, dead } = approvals.shift()
    if (!dead) ws.send(JSON.stringify({ id, result: { decision } }))
  }
  const input = async (raw) => {
    const text = raw.trim()
    if (!text) return
    if (approvals.length) answerTheBox(text.toLowerCase().startsWith('y') ? 'accept' : 'decline')
    else if (text === '/exit' || text === '/quit') await exit()
    else if (text === '/permissions') {
      picksAPermission = true
      const rows = PERMISSION_ROWS.map(({ label }, i) => `  ${i + 1}. ${label}`)
      process.stdout.write(rows.join('\r\n') + '\r\n')
    } else if (text === '/drop') ws.terminate()
    else if (text === '/new' || text === '/clear')
      await open('thread/start', { cwd, ...limitsTheScreenNames })
    // CODEX§21
    else if (text === '/compact') await send('thread/compact/start', { threadId: thread.id })
    else if (text === '/status' && flag('fake-codex-status-report')) {
      statusReport = { pages: JSON.parse(read('fake-codex-status-report')), at: 0, rowsDrawn: 0 }
      drawStatusReport()
    } else if (text === '/status') process.stdout.write('  Model: fake-codex\r\n> ')
    else if (text === '/fork') await open('thread/fork', { threadId: thread.id, cwd })
    else if (text.startsWith('/resume ')) {
      await open('thread/resume', { threadId: text.slice(8).trim(), cwd })
      limitsTheScreenNames = COMMAND_LINE_LIMITS
    } else await prompt(text)
  }
  const onMessage = (bytes) => {
    hear(bytes)
    drawTheBox()
  }
  const hear = (bytes) => {
    const frame = JSON.parse(bytes.toString())
    const { agentThreadId } = frame.params?.item ?? {}
    if (agentThreadId)
      helpersOf.set(
        frame.params.threadId,
        new Set(helpersOf.get(frame.params.threadId)).add(agentThreadId)
      )
    if (leftInThisTab.has(frame.params?.threadId)) return
    const ofAHelper = !!frame.params?.threadId && frame.params.threadId !== thread?.id
    if (frame.method === 'item/commandExecution/requestApproval') {
      const { threadId, command } = frame.params
      approvals.splice(1, 0, { id: frame.id, threadId, command })
    } else if (frame.method === 'serverRequest/resolved') {
      const { requestId } = frame.params
      const [up] = approvals
      if (KEEPS_THE_BOX_OF_A_HELPER_ANSWERED_BY_ID && up?.id === requestId && ofAHelper)
        up.dead = true
      else approvals = approvals.filter(({ id }) => id !== requestId)
      if (toolApproval?.id === requestId) toolApproval = undefined
      if (question?.id === requestId) question = undefined
    } else if (
      frame.method === 'mcpServer/elicitation/request' &&
      frame.params._meta?.codex_approval_kind === 'mcp_tool_call'
    ) {
      // CODEX§26
      const { message, _meta } = frame.params
      const params = _meta.tool_params_display
        .slice(0, 3)
        .map((p) => `${p.display_name}: ${p.value}`)
      const shown = TOOL_APPROVAL_ROWS.map(
        (row, i) => `${i ? ' ' : '›'} ${i + 1}. ${row.label}  ${row.description}`
      )
      toolApproval = {
        id: frame.id,
        rows: ['Field 1/1', message, '', ...params, '', ...shown, 'enter to submit | esc to cancel']
      }
    } else if (frame.method === 'item/tool/requestUserInput') {
      const [q] = frame.params.questions
      const labels = q.options.map((o) => o.label)
      question = {
        id: frame.id,
        key: q.id,
        labels,
        rows: [
          `${q.question} ${labels.join(' / ')}`,
          'tab to add notes | enter to submit answer | esc to interrupt'
        ]
      }
      // CODEX§20
      const givesUpMs = Number(read('fake-codex-question-gives-up-ms')) || 0
      if (givesUpMs && !frame.params.isBlocking)
        setTimeout(() => {
          if (question?.id !== frame.id) return
          ws.send(JSON.stringify({ id: frame.id, result: { answers: {} } }))
          question = undefined
          drawTheBox()
        }, givesUpMs)
    } else if (frame.method === 'item/completed' && /^(koloft|sh)-/.test(frame.params.item.id)) {
      const { aggregatedOutput, exitCode, id } = frame.params.item
      const said = aggregatedOutput.replace(/\r?\n/g, '\r\n')
      const tool = id.slice(0, id.indexOf('-'))
      process.stdout.write(`\r\n${said}[fake-codex] ${tool} exit=${exitCode}\r\n> `)
    } else if (frame.method === 'turn/started' && !ofAHelper) {
      working = true
      turnId = frame.params.turn.id
    } else if (frame.method === 'turn/completed' && !ofAHelper) {
      working = false
      toolApproval = undefined
      question = undefined
      approvals = approvals.filter(({ threadId }) => threadId !== thread.id)
      if (frame.params.turn.status === 'interrupted')
        process.stdout.write('\r\n■ Conversation interrupted')
      process.stdout.write('\r\nCodex done\r\n' + boxMark())
    } else if (!frame.method && pending.has(frame.id)) {
      const waiting = pending.get(frame.id)
      pending.delete(frame.id)
      if (frame.result?.thread) putOnScreen(frame.result.thread)
      if (frame.error) waiting.reject(new Error(frame.error.message))
      else waiting.resolve(frame.result)
    }
  }
  const initialize = async () => {
    await send('initialize', {
      clientInfo: { name: 'codex_cli_rs', version: MY_VERSION },
      capabilities: { experimentalApi: true }
    })
    ws.send(JSON.stringify({ method: 'initialized' }))
  }
  // CODEX§34
  const reconnects = () => !leaving && !!thread && flag('fake-codex-reconnects')
  let reconnecting
  const reconnect = () => {
    ws = connectTo()
    attach(ws, async () => {
      try {
        await initialize()
        thread = (await send('thread/resume', { threadId: thread.id, excludeTurns: true })).thread
        reconnecting = undefined
        append('fake-codex-reconnects.jsonl', { pid: process.pid, sessionId: thread.id })
        process.stdout.write('Codex fixture reconnected ' + thread.id + '\r\n> ')
        // CODEX§34
        if (working && thread.status.type === 'idle') {
          working = false
          process.stdout.write('\r\n■ Conversation interrupted\r\n> ')
        }
      } catch (error) {
        process.stdout.write(error.message + '\r\n')
        ws.terminate()
      }
    })
  }
  const attach = (socket, opened) => {
    let reached = false
    socket.on('message', onMessage)
    socket.on('error', (error) => {
      if (reconnects()) return
      console.error(error.message)
      process.exit(1)
    })
    socket.on('close', () => {
      if (!reconnects()) process.exit(0)
      for (const waiting of pending.values()) waiting.reject(new Error('Reconnecting to server…'))
      pending.clear()
      approvals = []
      toolApproval = undefined
      question = undefined
      drawTheBox()
      // CODEX§47
      if (!reached && flag('fake-codex-gives-up-reconnecting')) {
        const withCtrlR = read('fake-codex-gives-up-reconnecting') === 'ctrl-r'
        retriesOn = withCtrlR ? '\x12' : '\r'
        process.stdout.write(
          withCtrlR
            ? '\r\nAutomatic reconnect failed. Check the server and press Ctrl+R to retry.\r\n⌃r reconnect · ⌃c quit\r\n'
            : COULD_NOT_RECONNECT_MENU
        )
        return
      }
      // CODEX§34
      if (!reconnecting) {
        reconnecting = { since: Date.now(), tries: 0 }
        process.stdout.write('\r\nReconnecting to server…\r\n')
      }
      if (Date.now() - reconnecting.since >= GIVES_UP_RECONNECTING_AFTER_MS) {
        reconnecting = undefined
        retriesOn = '\r'
        process.stdout.write(COULD_NOT_RECONNECT_MENU)
        return
      }
      setTimeout(
        reconnect,
        RECONNECTS_AFTER_MS[reconnecting.tries++] ?? RECONNECTS_EVERY_MS_AFTER_THOSE
      )
    })
    socket.on('open', () => {
      reached = true
      opened()
    })
  }
  let retriesOn
  // CODEX§14
  const askAboutTheRetiringModel = () =>
    new Promise((resolve) => {
      process.stdout.write(
        fs.readFileSync(path.join(__dirname, 'codex-model-retirement-question.bin'))
      )
      process.stdin.resume()
      const pick = (bytes) => {
        const key = bytes.toString()
        const kept = key === '2'
        if (!kept && !['1', '\r', '\x1b'].includes(key)) return
        process.stdin.off('data', pick)
        process.stdin.pause()
        fs.rmSync(file('fake-codex-retiring-model'), { force: true })
        append('fake-codex-model-picks.jsonl', { pid: process.pid, kept })
        resolve()
      }
      process.stdin.on('data', pick)
    })
  attach(ws, async () => {
    try {
      await initialize()
      if (flag('fake-codex-retiring-model')) await askAboutTheRetiringModel()
      const resume = argv.indexOf('resume')
      await open(
        resume >= 0 ? 'thread/resume' : 'thread/start',
        resume >= 0 ? { threadId: argv[resume + 1], cwd } : { cwd, ...COMMAND_LINE_LIMITS }
      )
      process.stdin.resume()
      // CODEX§3 CODEX§20 CODEX§25
      const pressEsc = () => {
        if (toolApproval) {
          ws.send(JSON.stringify({ id: toolApproval.id, result: TOOL_APPROVAL_CANCEL.result }))
          toolApproval = undefined
        } else if (approvals.length) {
          const dropsTheOthersToo = !approvals[0].dead
          answerTheBox('cancel')
          if (dropsTheOthersToo) approvals = []
        } else if (question?.note !== undefined) question.note = undefined
        else if (working) {
          question = undefined
          send('turn/interrupt', { threadId: thread.id, turnId }).catch(() => {})
        }
      }
      const typeIn = (part) => {
        // CODEX§47
        if (retriesOn) {
          if (!part.includes(retriesOn)) return
          retriesOn = undefined
          reconnecting = { since: Date.now(), tries: 0 }
          process.stdout.write('\r\nReconnecting to server…\r\n')
          return reconnect()
        }
        if (statusReport) return pressInStatusReport(part)
        if (picksAPermission) return void pickPermission(part)
        if (part === '\u001b') return pressEsc()
        for (const ch of part) {
          // CODEX§26
          if (toolApproval) {
            const row =
              ch === '\r'
                ? TOOL_APPROVAL_ROWS[0]
                : ch === '\u0003'
                  ? TOOL_APPROVAL_CANCEL
                  : TOOL_APPROVAL_ROWS[Number(ch) - 1]
            if (row) {
              ws.send(JSON.stringify({ id: toolApproval.id, result: row.result }))
              toolApproval = undefined
            }
            continue
          }
          // CODEX§3
          if (approvals.length && ['y', '1', 'p', 'n', '3'].includes(ch)) {
            answerTheBox(['n', '3'].includes(ch) ? 'cancel' : 'accept')
            continue
          }
          // CODEX§20
          if (question?.note !== undefined) {
            if (ch !== '\r') question.note += ch
            else {
              const answers = {
                [question.key]: { answers: ['None of the above', `user_note: ${question.note}`] }
              }
              ws.send(JSON.stringify({ id: question.id, result: { answers } }))
              question = undefined
            }
            continue
          }
          if (question && ch === '\t') {
            question.note = ''
            continue
          }
          const picked = question?.labels[Number(ch) - 1]
          if (picked) {
            const answers = { [question.key]: { answers: [picked] } }
            ws.send(JSON.stringify({ id: question.id, result: { answers } }))
            question = undefined
            continue
          }
          if (ch === '\u0003') {
            if (working) void send('turn/interrupt', { threadId: thread.id, turnId })
            else void exit()
            return 'stop'
          }
          // CODEX§2
          if (ch === '\r') {
            const line = typed
            typed = ''
            process.stdout.write('\r\n')
            void input(line).catch((error) => process.stdout.write(error.message + '\r\n'))
          } else if (ch === '\n') {
            typed += ch
            process.stdout.write('\r\n')
          } else if (ch === '\u007f') typed = typed.slice(0, -1)
          // CODEX§21
          else if (ch === '\u0015') typed = ''
          else if (ch === '\u001b' || ch === '\u0005') continue
          else {
            typed += ch
            process.stdout.write(ch)
          }
        }
      }
      let pasting = false
      process.stdin.on('data', (bytes) => {
        // CODEX§23
        for (const part of bytes.toString('utf8').split(/(\x1b\[20[01]~|\x1b\[[IO])/)) {
          if (part === '\x1b[200~' || part === '\x1b[201~') {
            pasting = part === '\x1b[200~'
          } else if (pasting) {
            typed += part
            process.stdout.write(part.replace(/\n/g, '\r\n'))
          } else if (part === '\x1b[I' || part === '\x1b[O') continue
          else if (typeIn(part) === 'stop') return
        }
        drawTheBox()
      })
    } catch (error) {
      console.error(error.message)
      process.exit(1)
    }
  })
}
