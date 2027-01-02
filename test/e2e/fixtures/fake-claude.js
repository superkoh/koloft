#!/usr/bin/env node
const fs = require('fs')
const path = require('path')
const cp = require('child_process')

const FAKE_CLAUDE_VERSION = '9.9.9-fake'
const PRICED_MODEL_ID = 'claude-opus-4-8'
const VERSION_ABOVE_ANY_MINIMUM = '99.0.0'

const FULL_LENGTH_108_CHAR_SETUP_TOKEN =
  'sk-ant-oat01-A1b2C3d4E5f6G7h8I9j0A1b2C3d4E5f6G7h8I9j0A1b2C3d4E5f6G7h8I9j0A1b2C3d4E5f6G7h8I9j0K1L2M3N4O5P6Q7R'
const BROWSER_ROUND_TRIP_OUTLASTING_OPEN_DELIVERY_MS = 1500
const GAP_THAT_ENDS_A_PTY_READ_MS = 300
const NO_TOKEN = 'none'
const sleepBlockingMs = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)

// CC§9
const rawArgv = process.argv.slice(2)
const dashDashAt = rawArgv.indexOf('--')
const argv = dashDashAt >= 0 ? rawArgv.slice(0, dashDashAt) : rawArgv
const firstPrompt = dashDashAt >= 0 ? rawArgv.slice(dashDashAt + 1).join(' ') : null
const argVal = (flag) => {
  const i = argv.indexOf(flag)
  return i >= 0 ? argv[i + 1] : undefined
}

// CC§16
if (argv[0] === '--version') {
  process.stdout.write(`${VERSION_ABOVE_ANY_MINIMUM} (Claude Code)\n`)
  process.exit(0)
}

// CC§7
function accountEnv() {
  return Object.fromEntries(
    Object.entries(process.env).filter(
      ([k]) =>
        k === 'ANT_ACCOUNT' ||
        k === 'KOLOFT_ACCOUNT_PICKED' ||
        k === 'CLAUDE_CODE_OAUTH_TOKEN' ||
        k === 'CLAUDE_CODE_DISABLE_1M_CONTEXT' ||
        k.startsWith('ANTHROPIC_') ||
        k.startsWith('CLAUDE_CODE_SUBAGENT_MODEL')
    )
  )
}

// CC§9
const typedInATerminal = require('tty').isatty(0) && require('tty').isatty(1)
if (argv[0] === '-p' && !typedInATerminal) {
  const promptArg = argv[1] && !argv[1].startsWith('-') ? argv[1] : ''
  const input = require('tty').isatty(0) ? promptArg : fs.readFileSync(0, 'utf8')
  const sentinelHome = process.env.HOME || require('os').homedir()
  fs.appendFileSync(
    path.join(sentinelHome, 'fake-claude-print-calls.jsonl'),
    JSON.stringify({ argv, account: accountEnv() }) + '\n'
  )
  const assistReply = path.join(sentinelHome, 'fake-claude-assist-reply')
  const assistReplies = path.join(sentinelHome, 'fake-claude-assist-replies.json')
  if (fs.existsSync(assistReply) || fs.existsSync(assistReplies)) {
    fs.appendFileSync(path.join(sentinelHome, 'fake-claude-assist-asked.txt'), input + '\n')
    const waitMsFile = path.join(sentinelHome, 'fake-claude-assist-ms')
    if (fs.existsSync(waitMsFile)) sleepBlockingMs(Number(fs.readFileSync(waitMsFile, 'utf8')))
    const replyToThis = fs.existsSync(assistReplies)
      ? Object.entries(JSON.parse(fs.readFileSync(assistReplies, 'utf8'))).find(([words]) =>
          input.includes(words)
        )?.[1]
      : fs.readFileSync(assistReply, 'utf8')
    process.stdout.write(replyToThis ?? '')
    process.exit(0)
  }
  const WRITTEN_LIST = 'Files the agent wrote this turn:\n'
  if (input.includes(WRITTEN_LIST)) {
    const [asked, written] = input.split(WRITTEN_LIST)
    const reply = asked.split('Agent replied:\n').pop()
    const picks = [
      ...written
        .split('\n')
        .filter((l) => l.startsWith('/') && !path.basename(l).startsWith('draft-')),
      ...(reply.match(/(?<![\w.~-])\/[^\s`'"]+\.(?:md|html)\b/g) ?? [])
    ]
    process.stdout.write(`${[...new Set(picks)].join('\n') || 'NONE'}\n`)
    process.exit(0)
  }
  const task = input.split('Task:\n').pop()
  const firstLine = task.split('\n').find((l) => l.trim()) ?? ''
  process.stdout.write(`${firstLine.trim()} (titled)\n`)
  process.exit(0)
}

// CC§7
if (argv[0] === 'setup-token') {
  const tok = process.env.KOLOFT_FAKE_SETUP_TOKEN || FULL_LENGTH_108_CHAR_SETUP_TOKEN
  const cols = process.stdout.columns || 80
  const inkHardWrappedToken = tok.match(new RegExp(`.{1,${cols}}`, 'g')).join('\r\n')
  const authUrl = process.env.KOLOFT_FAKE_SETUP_URL
  if (authUrl) {
    const printed = `\r\nBrowser didn't open? Visit: \x1b]8;;${authUrl}\x07${authUrl}\x1b]8;;\x07\r\n`
    const midLink = printed.indexOf(authUrl) + Math.floor(authUrl.length / 2)
    process.stdout.write(printed.slice(0, midLink))
    sleepBlockingMs(GAP_THAT_ENDS_A_PTY_READ_MS)
    process.stdout.write(printed.slice(midLink))
    require('child_process').spawnSync('/bin/sh', ['-c', 'open "$0"', authUrl], {
      stdio: 'ignore'
    })
    sleepBlockingMs(BROWSER_ROUND_TRIP_OUTLASTING_OPEN_DELIVERY_MS)
  }
  if (tok === NO_TOKEN) sleepBlockingMs(Infinity)
  process.stdout.write(
    `\r\nPaste this token into your environment:\r\n\r\n${inkHardWrappedToken}\r\n\r\n`
  )
  process.exit(0)
}

// PLATFORM§29
const stdioOpenedBeforeTheSighupHandlerSoAHungUpPtyStillKillsUs = [
  process.stdin,
  process.stdout,
  process.stderr
]

let sessionId = argVal('--session-id') || argVal('--resume') || require('crypto').randomUUID()
let settingsPath = argVal('--settings')
// CC§2
const launchCwd = fs.realpathSync(process.cwd())
const launchedInTheButlersFolder = path.basename(path.dirname(launchCwd)) === 'conductors'
const home = process.env.HOME || require('os').homedir()

const callLog = process.env.KOLOFT_FAKE_CLAUDE_LOG || path.join(home, 'fake-claude-calls.jsonl')
function writeCallLog(effCwd) {
  try {
    fs.appendFileSync(
      callLog,
      JSON.stringify({
        pid: process.pid,
        program: process.argv[1],
        argv: rawArgv,
        cwd: launchCwd,
        effectiveCwd: effCwd,
        sessionId,
        firstPrompt,
        ts: Date.now(),
        cols: process.stdout.columns ?? null,
        oauthToken: process.env.CLAUDE_CODE_OAUTH_TOKEN || null,
        apiKey: process.env.ANTHROPIC_API_KEY || null,
        disable1mContext: process.env.CLAUDE_CODE_DISABLE_1M_CONTEXT || null,
        account: accountEnv(),
        cdpEndpoint: process.env.KOLOFT_BROWSER_CDP || null,
        playwrightMcpEndpoint: process.env.PLAYWRIGHT_MCP_CDP_ENDPOINT || null,
        playwrightCliSession: process.env.PLAYWRIGHT_CLI_SESSION || null,
        portOffset: process.env.KOLOFT_PORT_OFFSET || null,
        termProgram: process.env.TERM_PROGRAM ?? null,
        forceSyncOutput: process.env.CLAUDE_CODE_FORCE_SYNC_OUTPUT ?? null,
        decstbm: process.env.CLAUDE_CODE_DECSTBM ?? null
      }) + '\n'
    )
  } catch {}
}

// CC§5
const jobDir = process.env.CLAUDE_JOB_DIR
const jobDirOf = (jobId) => path.join(home, '.claude', 'jobs', jobId)
const jobStateIn = (dir) => path.join(dir, 'state.json')
const settingsOfItsScreenIn = (dir) => path.join(dir, 'fake-screen-settings')
let isASpare = !!jobDir && !fs.existsSync(jobStateIn(jobDir))
let namedByItsJob = isASpare
const screenOf = (jobId) => path.join(require('os').tmpdir(), `kfc-job-${jobId}.sock`)
function runningJobs() {
  const registry = path.join(home, '.claude', 'sessions')
  if (!fs.existsSync(registry)) return []
  return fs.readdirSync(registry).flatMap((name) => {
    try {
      const entry = JSON.parse(fs.readFileSync(path.join(registry, name), 'utf8'))
      process.kill(entry.pid, 0)
      return entry.kind === 'bg' ? [entry] : []
    } catch {
      return []
    }
  })
}

// CC§5
if (argv.includes('attach')) {
  const jobId = argVal('attach')
  writeCallLog(launchCwd)
  if (process.stdin.isTTY) process.stdin.setRawMode(true)
  if (process.env.KOLOFT_FAKE_TMUX_RAW_MARK)
    fs.writeFileSync(process.env.KOLOFT_FAKE_TMUX_RAW_MARK, '')
  const screen = require('net').createConnection(screenOf(jobId))
  screen.on('connect', () =>
    fs.writeFileSync(settingsOfItsScreenIn(jobDirOf(jobId)), settingsPath ?? '')
  )
  screen.on('error', () => {
    process.stdout.write(`No session matching '${jobId}'\r\n`)
    process.exit(1)
  })
  screen.on('data', (drawn) => process.stdout.write(drawn))
  screen.on('close', () => {
    process.stdout.write(`\r\nSession ${jobId} has exited.\r\n`)
    process.exit(0)
  })
  process.stdin.on('data', (keys) => screen.write(keys))
  process.stdin.on('end', () => process.exit(0))
  return
}

// CC§5
if (argv[0] === 'stop') {
  const job = runningJobs().find((entry) => entry.jobId === argVal('stop'))
  writeCallLog(launchCwd)
  if (!job) {
    process.stdout.write(`No session matching '${argVal('stop')}'\n`)
    process.exit(1)
  }
  process.kill(job.pid, 'SIGTERM')
  while (runningJobs().some((entry) => entry.jobId === job.jobId)) sleepBlockingMs(50)
  process.exit(0)
}

// CC§5
const runsAsAJob = runningJobs().find((entry) => entry.sessionId === argVal('--resume'))
if (runsAsAJob) {
  const { jobId } = runsAsAJob
  writeCallLog(launchCwd)
  process.stdout.write(
    `Error: That session is running in the background (${jobId}). Run \`claude attach ${jobId}\` to open it, or \`claude stop ${jobId}\` first to resume it here.\r\n`
  )
  process.exit(1)
}

const attachedScreens = new Set()
if (jobDir) {
  let drawn = ''
  process.stdout.write = (text) => {
    drawn += text
    for (const screen of attachedScreens) screen.write(text)
    return true
  }
  const screenSocket = screenOf(path.basename(jobDir))
  require('net')
    .createServer((screen) => {
      screen.write(drawn)
      attachedScreens.add(screen)
      screen.setEncoding('utf8')
      screen.on('data', (keys) => takeKeys(keys))
      screen.on('error', () => undefined)
      screen.on('close', () => attachedScreens.delete(screen))
    })
    .listen(screenSocket)
  process.on('exit', () => fs.rmSync(screenSocket, { force: true }))
}

try {
  const raw = fs.readFileSync(path.join(home, 'fake-claude-exit'), 'utf8').trim()
  writeCallLog(launchCwd)
  process.stdout.write('\r\n[fake-claude] fatal: E2E_EARLY_EXIT simulated launch failure\r\n')
  const code = Number(raw)
  process.exit(Number.isFinite(code) ? code : 1)
} catch {}

if (fs.existsSync(path.join(home, 'fake-claude-hang'))) {
  writeCallLog(launchCwd)
  if (fs.readFileSync(path.join(home, 'fake-claude-hang'), 'utf8') !== 'silently')
    process.stdout.write('\r\n[fake-claude] hanging: never binds\r\n')
  setInterval(() => {}, 1 << 30)
  return
}

let effectiveCwd = launchCwd
const wtName = argVal('-w')

// CC§3

function makeWorktree(name, fatal = false) {
  const wtRel = path.join('.claude', 'worktrees', name)
  const wtDir = path.join(launchCwd, wtRel)
  if (!fs.existsSync(wtDir)) {
    try {
      cp.execSync(
        `git worktree add ${JSON.stringify(wtRel)} -b ${JSON.stringify('worktree-' + name)}`,
        { cwd: launchCwd, stdio: 'pipe' }
      )
    } catch {
      try {
        cp.execSync(
          `git worktree add ${JSON.stringify(wtRel)} ${JSON.stringify('worktree-' + name)}`,
          { cwd: launchCwd, stdio: 'pipe' }
        )
      } catch (err) {
        if (!fatal) return null
        writeCallLog(launchCwd)
        process.stdout.write(`\r\n[fake-claude] worktree add failed: ${String(err)}\r\n`)
        process.exit(1)
      }
    }
  }
  return fs.realpathSync(wtDir)
}

// CC§9
function seededTrustRefuses(dir) {
  let projects
  try {
    projects = JSON.parse(fs.readFileSync(path.join(home, '.claude.json'), 'utf8')).projects ?? {}
  } catch {
    return false
  }
  for (let p = fs.realpathSync(dir); ; p = path.dirname(p)) {
    if (projects[p]?.hasTrustDialogAccepted === true) return false
    if (path.dirname(p) === p) return true
  }
}

if (wtName && seededTrustRefuses(launchCwd)) {
  process.stdout.write(
    'Error creating worktree: Workspace trust not yet accepted. Run `claude` once in this ' +
      'directory and accept the trust dialog, then retry with --worktree.\r\n'
  )
  process.exit(1)
}

if (wtName) effectiveCwd = makeWorktree(wtName, true)
let cwd = effectiveCwd

const encodeCwd = (c) => c.replace(/[^a-zA-Z0-9]/g, '-')
const slugDir = (c) => path.join(home, '.claude', 'projects', encodeCwd(c))
// CC§2
const projDir = slugDir(wtName ? launchCwd : cwd)
fs.mkdirSync(projDir, { recursive: true })
if (wtName) fs.mkdirSync(slugDir(cwd), { recursive: true })

// CC§3
function existingTranscript(id) {
  const root = path.join(home, '.claude', 'projects')
  try {
    for (const d of fs.readdirSync(root)) {
      const f = path.join(root, d, id + '.jsonl')
      if (fs.existsSync(f)) return f
    }
  } catch {}
  return null
}
const resumeId = argVal('--resume')
let transcript =
  (resumeId && existingTranscript(resumeId)) || path.join(projDir, sessionId + '.jsonl')

if (!jobDir) writeCallLog(cwd)

function delayMs() {
  try {
    const v = fs.readFileSync(path.join(home, 'fake-claude-delay'), 'utf8').trim()
    if (v) return Number(v) || 0
  } catch {}
  return Number(process.env.KOLOFT_FAKE_START_DELAY_MS || 0) || 0
}

function reportedBackgroundMs() {
  try {
    const v = fs.readFileSync(path.join(home, 'fake-claude-bg-ms'), 'utf8').trim()
    if (v) return Number(v) || SECOND_STOP_AFTER_MS_OUTLASTING_A_MISSED_WATCH_POLL
  } catch {}
  return SECOND_STOP_AFTER_MS_OUTLASTING_A_MISSED_WATCH_POLL
}

const BUSY_TICK_MS = 250
const BUSY_TICKS_BY_DEFAULT = 120

function busyTicks() {
  try {
    const v = fs.readFileSync(path.join(home, 'fake-claude-busy-ms'), 'utf8').trim()
    if (v) return Math.ceil(Number(v) / BUSY_TICK_MS) || BUSY_TICKS_BY_DEFAULT
  } catch {}
  return BUSY_TICKS_BY_DEFAULT
}

function itsBusyTurnIsToldToEnd() {
  return fs.existsSync(path.join(home, `fake-claude-busy-over-${sessionId}`))
}

function nextFreshLaunchTitleFromFile() {
  if (argVal('--resume') || launchedInTheButlersFolder) return null
  const f = path.join(home, 'fake-claude-next-title')
  try {
    const v = fs.readFileSync(f, 'utf8').trim()
    fs.unlinkSync(f)
    if (v) return v
  } catch {}
  return null
}

const ONLY_START_SOURCE_BINDSESSION_SEEDS_NO_STATUS_FOR = 'compact'
const SECOND_STOP_AFTER_MS_OUTLASTING_A_MISSED_WATCH_POLL = 5000
const MID_TURN_WRITE_HOLD_MS_OUTLASTING_500MS_JSONL_POLL = 2500

let resolvedTitle = null
function sessionTitle() {
  if (resolvedTitle) return resolvedTitle
  return (resolvedTitle = resolveSessionTitle())
}
function resolveSessionTitle() {
  try {
    const prev = fs.readFileSync(transcript, 'utf8').split('\n')
    for (let i = prev.length - 1; i >= 0; i--) {
      if (!prev[i]) continue
      try {
        const rec = JSON.parse(prev[i])
        if (rec && rec.type === 'ai-title' && rec.aiTitle) return rec.aiTitle
      } catch {}
    }
  } catch {}
  return (
    nextFreshLaunchTitleFromFile() || process.env.KOLOFT_FAKE_TITLE || 'Fake session: project notes'
  )
}

let hooks = {}
let statusLine = null
function takeItsSettings() {
  try {
    const injected = JSON.parse(fs.readFileSync(settingsPath, 'utf8'))
    hooks = injected.hooks || {}
    statusLine = injected.statusLine || null
  } catch {}
}
if (settingsPath) takeItsSettings()
const EVENT_KEY = {
  start: 'SessionStart',
  end: 'SessionEnd',
  prompt: 'UserPromptSubmit',
  stop: 'Stop',
  stopFailure: 'StopFailure',
  interrupt: 'Interrupt',
  notify: 'Notification',
  ask: 'PermissionRequest',
  compacting: 'PreCompact'
}
// CC§2
let turnId
const beginTurn = () => (turnId = require('crypto').randomUUID())
const OUTSIDE_ANY_TURN = new Set(['start', 'end'])
const withItsTurn = (event, payload) =>
  OUTSIDE_ANY_TURN.has(event) ? payload : { prompt_id: turnId, ...payload }
// CC§13
const envOfAToolHook = () => ({ ...process.env, CLAUDE_CODE_MESSAGING_SOCKET: peerSocket })
function fireToolHooks(event, payload) {
  for (const group of hooks?.[event] ?? []) {
    if (group.matcher !== '*' && group.matcher !== payload.tool_name) continue
    for (const hook of group.hooks ?? [])
      try {
        cp.execSync(hook.command, {
          input: JSON.stringify({ session_id: sessionId, prompt_id: turnId, ...payload }),
          stdio: ['pipe', 'ignore', 'ignore'],
          env: envOfAToolHook()
        })
      } catch {}
  }
}
// CC§44
function showWhatTheOtherStartHooksSay(source) {
  for (const { matcher, hooks: started } of (hooks?.SessionStart ?? []).slice(1)) {
    if (!new RegExp(`^(${matcher || '.*'})$`).test(source)) continue
    for (const { command } of started)
      try {
        const { systemMessage } = JSON.parse(cp.execSync(command, { encoding: 'utf8' }))
        if (systemMessage) process.stdout.write(`\r\n${systemMessage}\r\n`)
      } catch {}
  }
}
function fireHook(event, payload, env = process.env) {
  if (event === 'start') showWhatTheOtherStartHooksSay(payload.source)
  if (event === 'prompt') {
    jobPromptedAt = Date.now()
    jobSays('busy')
  }
  if (event === 'stop') {
    namedByItsJob = false
    jobSays('idle')
  }
  const cmd = hooks?.[EVENT_KEY[event]]?.[0]?.hooks?.[0]?.command
  if (!cmd) return ''
  // CC§1
  const body = 'session_id' in payload ? payload : { ...payload, session_id: sessionId }
  let out = ''
  try {
    out = cp.execSync(cmd, {
      input: JSON.stringify(withItsTurn(event, body)),
      stdio: ['pipe', 'pipe', 'ignore'],
      encoding: 'utf8',
      env
    })
  } catch {
    return ''
  }
  if (event === 'stop' && !payload.stop_hook_active) keepGoingIfStopped(out, payload)
  return out
}

// CC§21
function keepGoingIfStopped(out, payload) {
  let reason
  try {
    const parsed = JSON.parse(out)
    if (parsed.decision === 'block') reason = parsed.reason
  } catch {
    return
  }
  if (typeof reason !== 'string') return
  append([
    {
      type: 'user',
      isMeta: true,
      message: { role: 'user', content: `Stop hook feedback:\n${reason}` },
      cwd
    },
    {
      type: 'assistant',
      timestamp: new Date().toISOString(),
      message: { role: 'assistant', content: [{ type: 'text', text: `Stop said: ${reason}` }] },
      cwd
    }
  ])
  fireHook('stop', { ...payload, stop_hook_active: true })
}

// CC§2
const ALWAYS_HAS_A_TIME = new Set(['user', 'assistant', 'attachment'])
function append(lines, to = transcript) {
  const timestamp = new Date().toISOString()
  const timed = lines.map((l) => ({
    ...(ALWAYS_HAS_A_TIME.has(l.type) && { timestamp }),
    ...(l.type === 'user' && { promptId: turnId }),
    ...l
  }))
  fs.appendFileSync(to, timed.map((l) => JSON.stringify(l)).join('\n') + '\n')
}

function git(args, at) {
  try {
    return cp.execSync(`git ${args}`, { cwd: at, stdio: 'pipe' }).toString().trim()
  } catch {
    return ''
  }
}

// CC§2
function appendWorktreeState() {
  append([
    {
      type: 'worktree-state',
      worktreeSession: {
        originalCwd: launchCwd,
        preEnterOriginalCwd: launchCwd,
        worktreePath: cwd,
        worktreeName: wtName,
        worktreeBranch: 'worktree-' + wtName,
        originalBranch: git('symbolic-ref --short HEAD', launchCwd) || 'main',
        originalHeadCommit: git('rev-parse HEAD', launchCwd),
        sessionId
      }
    }
  ])
}

const promptCacheFile = path.join(home, 'fake-claude-prompt-cache')

function promptCacheAfterTheLastReply() {
  try {
    return JSON.parse(fs.readFileSync(promptCacheFile, 'utf8'))
  } catch {
    return null
  }
}

// CC§3
const LEVEL_WHEN_NONE_IS_NAMED = 'xhigh'
const LEVELS_THE_KEYS_REACH = ['low', 'medium', 'high', 'xhigh']
let level = argVal('--effort') || LEVEL_WHEN_NONE_IS_NAMED
function setLevel(next) {
  if (next === level) return
  level = next
  renderStatuslineWithoutBlockingSessionStart()
}
function moveLevel(by) {
  const at = LEVELS_THE_KEYS_REACH.indexOf(level)
  if (at >= 0) setLevel(LEVELS_THE_KEYS_REACH[at + by] ?? level)
}

// CC§6 PLATFORM§36
function renderStatuslineWithoutBlockingSessionStart() {
  if (!statusLine || statusLine.type !== 'command' || !statusLine.command) return
  const payload = {
    hook_event_name: 'Status',
    session_id: sessionId,
    transcript_path: transcript,
    cwd,
    model: { id: PRICED_MODEL_ID, display_name: 'Opus 4.8' },
    effort: { level },
    workspace: { current_dir: cwd, project_dir: cwd, added_dirs: [] },
    version: FAKE_CLAUDE_VERSION,
    cost: {
      total_cost_usd: 0.01,
      total_duration_ms: 1000,
      total_api_duration_ms: 500,
      total_lines_added: 1,
      total_lines_removed: 0
    },
    context_window: {
      total_input_tokens: 42000,
      total_output_tokens: 350,
      context_window_size: 200000,
      current_usage: {
        input_tokens: 8,
        output_tokens: 350,
        cache_creation_input_tokens: 12000,
        cache_read_input_tokens: 30000
      },
      used_percentage: 21,
      remaining_percentage: 79
    },
    prompt_cache: promptCacheAfterTheLastReply()
  }
  try {
    const child = cp.exec(
      statusLine.command,
      {
        cwd: fs.existsSync(cwd) ? cwd : home,
        env: { ...process.env, COLUMNS: '120' },
        timeout: 20000,
        encoding: 'utf8'
      },
      (err, stdout) => {
        if (err || !stdout) return
        try {
          fs.writeFileSync(path.join(home, 'fake-claude-statusline.out'), stdout)
        } catch {}
      }
    )
    child.stdin.write(JSON.stringify(payload) + '\n')
    child.stdin.end()
  } catch {}
}

function taskNotification(taskId, toolUseId, status, summary) {
  return (
    `<task-notification>\n<task-id>${taskId}</task-id>\n` +
    `<tool-use-id>${toolUseId}</tool-use-id>\n<status>${status}</status>\n` +
    `<summary>${summary}</summary>\n</task-notification>`
  )
}

let uniqueAssistantIdSeq = 0
function usageMeta() {
  uniqueAssistantIdSeq += 1
  return {
    id: `msg_fake_${uniqueAssistantIdSeq}`,
    requestId: `req_fake_${uniqueAssistantIdSeq}`,
    model: PRICED_MODEL_ID,
    usage: {
      input_tokens: 8,
      output_tokens: 350,
      cache_creation_input_tokens: 12000,
      cache_read_input_tokens: 30000
    }
  }
}

function noStatus() {
  return fs.existsSync(path.join(home, 'fake-claude-no-status'))
}

// CC§5
let jobStatus = 'idle'
let jobStatusUpdatedAt
let jobPromptedAt
function jobSays(status, needs) {
  if (!jobDir) return
  if (status !== jobStatus) jobStatusUpdatedAt = Date.now()
  jobStatus = status
  const file = jobStateIn(jobDir)
  const state = JSON.parse(fs.readFileSync(file, 'utf8'))
  fs.writeFileSync(file, JSON.stringify({ ...state, needs }))
  registerPeer()
}
const JOB_STATUS_OF = { working: 'busy', idle: 'idle', blocked: 'waiting' }
function jobSaysWhatItsScreenReports(body) {
  const [, state, msg] = /^state=(\w+)(?:.*:msg=(\S+))?/.exec(body)
  jobSays(JOB_STATUS_OF[state], msg && Buffer.from(msg, 'base64').toString('utf8'))
}

// CC§2
function lazyTranscript() {
  return !resumeId && fs.existsSync(path.join(home, 'fake-claude-lazy'))
}

// CC§3
function resumesWithNoTurnAsTheRealOneDoes() {
  return !!resumeId && fs.existsSync(path.join(home, 'fake-claude-resume-runs-no-turn'))
}

// CC§8
function noteTheWorkCutOffBeforeThisResume() {
  if (!fs.existsSync(transcript)) return
  const history = fs.readFileSync(transcript, 'utf8')
  for (const line of history.split('\n').filter((l) => l.includes('"backgroundTaskId"'))) {
    const { toolUseResult, message } = JSON.parse(line)
    const taskId = toolUseResult.backgroundTaskId
    if (history.includes(`<task-id>${taskId}</task-id>`)) continue
    const content = taskNotification(
      taskId,
      message.content[0].tool_use_id,
      'stopped',
      "Background shell command didn't finish before the previous session ended"
    )
    appendToTheQueueLog('enqueue', { content })
    append([
      {
        type: 'user',
        origin: { kind: 'task-notification' },
        queueTranscriptOnly: true,
        message: { role: 'user', content },
        cwd
      }
    ])
  }
}

// CC§1
const startCwd = resumeId ? launchCwd : cwd

// ADR-0071
function koloftWillTypeItsFirstPrompt() {
  const tabs = path.join(home, '.koloft', 'tabs')
  const pieces = `${process.env.KOLOFT_TAB_ID}.first-`
  return fs.existsSync(tabs) && fs.readdirSync(tabs).some((name) => name.startsWith(pieces))
}
let firstPromptStillToBeTyped = koloftWillTypeItsFirstPrompt()
function takeTheTypedFirstPrompt(line) {
  firstPromptStillToBeTyped = false
  fs.appendFileSync(
    path.join(path.dirname(callLog), 'fake-claude-typed-first-prompts.jsonl'),
    JSON.stringify({ pid: process.pid, firstPrompt: line.trim() }) + '\n'
  )
  return inPlaceOf(line)
}

function inPlaceOf(task) {
  const taskLine = path.join(home, 'fake-claude-task-line')
  if (!fs.existsSync(taskLine)) return task
  const line = fs.readFileSync(taskLine, 'utf8').trim()
  fs.unlinkSync(taskLine)
  return line || task
}

function startupTurn() {
  if (noStatus()) {
    fs.appendFileSync(transcript, '')
    fireHook('start', {
      session_id: sessionId,
      transcript_path: transcript,
      cwd: startCwd,
      hook_event_name: 'SessionStart',
      source: ONLY_START_SOURCE_BINDSESSION_SEEDS_NO_STATUS_FOR
    })
    process.stdout.write(`\r\n[fake-claude] session ${sessionId} bound, no status\r\n> `)
    return
  }

  if (lazyTranscript()) {
    fireHook('start', {
      session_id: sessionId,
      transcript_path: transcript,
      cwd: startCwd,
      hook_event_name: 'SessionStart',
      source: 'startup'
    })
    process.stdout.write(`\r\n[fake-claude] session ${sessionId} bound, no transcript yet\r\n> `)
    return
  }

  if (resumesWithNoTurnAsTheRealOneDoes()) {
    fireHook('start', {
      session_id: sessionId,
      transcript_path: transcript,
      cwd: startCwd,
      hook_event_name: 'SessionStart',
      source: 'resume'
    })
    noteTheWorkCutOffBeforeThisResume()
    process.stdout.write(`\r\n[fake-claude] session ${sessionId} resumed in ${cwd}\r\n> `)
    return
  }

  fireHook('start', {
    session_id: sessionId,
    transcript_path: transcript,
    cwd: startCwd,
    hook_event_name: 'SessionStart',
    source: jobDir && !isASpare ? 'fork' : 'startup',
    ...(isASpare && { agent_type: 'claude' })
  })
  if (isASpare) return void setImmediate(runTheTaskItIsGiven)
  if (resumeId) noteTheWorkCutOffBeforeThisResume()
  // CC§9
  const launchName = argVal('--name')
  if (launchName && !resumeId) {
    append([
      { type: 'custom-title', customTitle: launchName, sessionId },
      { type: 'agent-name', agentName: launchName, sessionId }
    ])
  }
  if (wtName) appendWorktreeState()

  // ADR-0020
  if (firstPrompt || firstPromptStillToBeTyped) {
    if (firstPrompt) {
      const line = inPlaceOf(firstPrompt)
      setImmediate(() => handleLine(line))
    }
    renderStatuslineWithoutBlockingSessionStart()
    process.stdout.write(`\r\n[fake-claude] session ${sessionId} ready in ${cwd}\r\n> `)
    return
  }

  if (jobDir) return

  beginTurn()
  const noteRel = 'NOTES.md'
  const noteBody = '# Session notes\n\nWritten by the fake claude session for the E2E run.\n'
  fs.writeFileSync(path.join(cwd, noteRel), noteBody)
  const meta = usageMeta()
  append([
    { type: 'user', message: { role: 'user', content: 'Set up the project notes' }, cwd },
    { type: 'ai-title', aiTitle: sessionTitle() },
    { type: 'summary', summary: sessionTitle() },
    {
      type: 'assistant',
      version: FAKE_CLAUDE_VERSION,
      requestId: meta.requestId,
      timestamp: new Date().toISOString(),
      message: {
        role: 'assistant',
        id: meta.id,
        model: meta.model,
        content: [
          { type: 'text', text: 'Creating NOTES.md.' },
          { type: 'tool_use', name: 'Write', input: { file_path: noteRel, content: noteBody } }
        ],
        usage: meta.usage
      },
      cwd
    }
  ])
  fireHook('prompt', { hook_event_name: 'UserPromptSubmit' })
  fireHook('stop', { hook_event_name: 'Stop' })
  renderStatuslineWithoutBlockingSessionStart()

  process.stdout.write(`\r\n[fake-claude] session ${sessionId} ready in ${cwd}\r\n> `)
}

let linesSentBeforeTheStart = []
function startThenTakeTheLinesSentMeanwhile() {
  startupTurn()
  const lines = linesSentBeforeTheStart
  linesSentBeforeTheStart = null
  setImmediate(() => lines.forEach(handleLine))
}

function startAfterDelay() {
  const startDelay = delayMs()
  if (startDelay > 0) {
    process.stdout.write(`\r\n[fake-claude] delayed bind in ${startDelay}ms\r\n`)
    setTimeout(startThenTakeTheLinesSentMeanwhile, startDelay)
  } else {
    startThenTakeTheLinesSentMeanwhile()
  }
}

// CC§14
function messageBoxDrawnUnderTheOutput(fixture) {
  const print = process.stdout.write.bind(process.stdout)
  let rowsDrawn = 0
  const erase = () => {
    if (rowsDrawn) print(`\r\x1b[${rowsDrawn - 1}A\x1b[J`)
  }
  const draw = () => {
    const rows = box.rows()
    rowsDrawn = rows.length
    print(rows.join('\r\n'))
  }
  const box = require(fixture)({
    changed: () => {
      erase()
      draw()
    },
    sent: (line) => send(line)
  })
  process.stdout.write = (text) => {
    if (text.startsWith('\x1b')) return print(text)
    erase()
    print(text.replace(/(?:\r\n)?(?:> )?$/, '\r\n'))
    draw()
    return true
  }
  return box
}
const messageBoxFile = path.join(home, 'fake-claude-message-box')
const messageBox = fs.existsSync(messageBoxFile)
  ? messageBoxDrawnUnderTheOutput(fs.readFileSync(messageBoxFile, 'utf8').trim())
  : undefined

// CC§12
if (process.stdin.isTTY) process.stdin.setRawMode(true)
// PLATFORM§35
if (process.env.KOLOFT_FAKE_TMUX_RAW_MARK)
  fs.writeFileSync(process.env.KOLOFT_FAKE_TMUX_RAW_MARK, '')
// CC§12 CC§18
process.stdout.write('\x1b[?2004h')
process.on('exit', () => process.stdout.write('\x1b[?2004l'))

// CC§9
async function askTrustThenStart(question) {
  let trusted = false
  const draw = () =>
    process.stdout.write(
      '\r\nQuick safety check: Is this a project you created or one you trust?\r\n' +
        `${trusted ? ' ' : '❯'} No, exit\r\n${trusted ? '❯' : ' '} Yes, I trust this folder\r\n`
    )
  draw()
  for (;;) {
    const key = await keyOnTheDialog()
    if (key.includes('\x1b[B') || key.includes('\x1b[A')) trusted = !trusted
    if (key.includes('\r')) break
    draw()
  }
  if (!trusted) process.exit(1)
  fs.rmSync(question, { force: true })
  startAfterDelay()
}

function asksTrustFor(file) {
  try {
    return fs.readFileSync(file, 'utf8').trim() === resumeId
  } catch {
    return false
  }
}

const trustQuestion = path.join(home, 'fake-claude-trust-question')
if (resumeId && asksTrustFor(trustQuestion))
  setImmediate(() => void askTrustThenStart(trustQuestion))
else startAfterDelay()

const waitingHooks = new Set()
const endWaitingHooks = () => waitingHooks.forEach((hook) => hook.kill('SIGTERM'))
// CC§14
function fireWaitingHook(event, payload, started = () => {}) {
  const cmd = hooks?.[EVENT_KEY[event]]?.[0]?.hooks?.[0]?.command
  if (!cmd) return Promise.resolve('')
  return new Promise((resolve) => {
    const child = cp.spawn('/bin/sh', ['-c', cmd], { stdio: ['pipe', 'pipe', 'ignore'] })
    waitingHooks.add(child)
    started(child)
    let out = ''
    child.stdout.on('data', (c) => (out += c))
    child.on('error', () => resolve(''))
    child.on('close', () => {
      waitingHooks.delete(child)
      resolve(out)
    })
    child.stdin.end(JSON.stringify({ session_id: sessionId, ...withItsTurn(event, payload) }))
  })
}

const CRASH_AFTER_SESSION_END_MS = 1500

function shutdown(reason, exitCode = 0) {
  endWaitingHooks()
  fireHook('end', { session_id: sessionId, transcript_path: transcript, cwd, reason })
  const crashFile = path.join(home, 'fake-claude-crash-after-end')
  let crashCode
  try {
    crashCode = Number(fs.readFileSync(crashFile, 'utf8'))
    fs.rmSync(crashFile)
  } catch {
    process.exit(exitCode)
  }
  setTimeout(() => process.exit(crashCode), CRASH_AFTER_SESSION_END_MS)
}

function dirtyCount() {
  return git('status --porcelain', cwd).split('\n').filter(Boolean).length
}

function removalMs() {
  try {
    return Number(fs.readFileSync(path.join(home, 'fake-claude-remove-ms'), 'utf8').trim()) || 0
  } catch {
    return 0
  }
}

// CC§4
const CLAUDE_WRITES_ITS_EMPTY_TITLE_AND_THE_LINE_SEPARATELY_MS = 50

// CC§1
const A_FLAG_VALUE_CLAUDE_REPEATS_IN_ITS_RESUME_HINT = /^[\w./:+][\w./:@=+-]*$/

// CC§1
function flagsRepeatedInTheResumeHint() {
  return settingsPath && A_FLAG_VALUE_CLAUDE_REPEATS_IN_ITS_RESUME_HINT.test(settingsPath)
    ? `--settings ${settingsPath} `
    : ''
}

// CC§4
function removeWorktree(then) {
  const hasMessage = fs.existsSync(transcript) && fs.statSync(transcript).size > 0
  const resumeHint = hasMessage
    ? `\x1b[2m\x1b[22m\r\n\x1b[2mResume this session with:\x1b[22m\r\n\x1b[2mclaude ${flagsRepeatedInTheResumeHint()}--resume ${sessionId}\x1b[22m\r\n\x1b[2m\x1b[22m`
    : ''
  const remove = () => {
    if (fs.existsSync(path.join(home, 'fake-claude-remove-fails'))) {
      process.stdout.write(
        `Could not finish removing the worktree at ${cwd}; it may be partly deleted. Delete the folder if you no longer need it.\r\n`
      )
      return then()
    }
    git(`worktree remove --force ${JSON.stringify(cwd)}`, launchCwd)
    git(`branch -D ${JSON.stringify('worktree-' + wtName)}`, launchCwd)
    process.stdout.write('Worktree removed.\r\n')
    then()
  }
  process.stdout.write('\x1b]0;\x07')
  setTimeout(() => {
    process.stdout.write(`${resumeHint}Removing worktree…\r\n`)
    setTimeout(remove, removalMs())
  }, CLAUDE_WRITES_ITS_EMPTY_TITLE_AND_THE_LINE_SEPARATELY_MS)
}

let worktreeChoicePending = false
// CC§4
function exitSession() {
  if (!wtName) return shutdown('prompt_input_exit')
  const dirty = dirtyCount()
  if (!dirty) return removeWorktree(() => shutdown('prompt_input_exit'))
  worktreeChoicePending = true
  process.stdout.write(
    `\r\nExiting worktree session\r\n` +
      `You have ${dirty} uncommitted file(s) in this worktree\r\n` +
      `1. Keep worktree\r\n` +
      `2. Remove worktree\r\n> `
  )
}

// CC§7 PLATFORM§2
function openEnvRoutingPastShimToRecordingFakeOpen() {
  const parts = (process.env.PATH || '').split(':').filter(Boolean)
  const isShimDir = (d) => {
    try {
      return fs.readFileSync(path.join(d, 'open'), 'utf8').includes('koloft open shim')
    } catch {
      return false
    }
  }
  const selfDir = path.dirname(process.argv[1] || '')
  const PATH = [...parts.filter(isShimDir), selfDir, ...parts].join(':')
  return { ...process.env, PATH }
}

// CC§11
const peerSocket = path.join(require('os').tmpdir(), `kfc-${process.pid}.sock`)
const peerEntry = path.join(home, '.claude', 'sessions', `${process.pid}.json`)
function startAsClaudeWritesIt() {
  const stat = `/proc/${process.pid}/stat`
  if (fs.existsSync(stat)) {
    const text = fs.readFileSync(stat, 'utf8')
    return text.slice(text.lastIndexOf(')') + 2).split(' ')[19]
  }
  return cp
    .execFileSync('ps', ['-o', 'lstart=', '-p', String(process.pid)], {
      env: { ...process.env, LC_ALL: 'C', TZ: 'UTC' }
    })
    .toString()
    .trim()
}
const startedAt = Date.now()
function registerPeer(sessionSince) {
  const procStart = startAsClaudeWritesIt()
  const itsJobDir = process.env.CLAUDE_JOB_DIR
  const itsName = () => (namedByItsJob ? path.basename(jobDir) : sessionTitle())
  const name = jobDir ? itsName() : argVal('--name')
  fs.mkdirSync(path.dirname(peerEntry), { recursive: true })
  fs.writeFileSync(
    peerEntry,
    JSON.stringify({
      pid: process.pid,
      sessionId,
      procStart,
      messagingSocketPath: peerSocket,
      startedAt,
      sessionSince,
      ...(itsJobDir
        ? {
            kind: 'bg',
            jobId: path.basename(itsJobDir),
            ...(isASpare && { spare: true }),
            cwd,
            status: jobStatus,
            statusUpdatedAt: jobStatusUpdatedAt,
            promptedAt: jobPromptedAt
          }
        : { tmux: tmuxPane() }),
      ...(name ? { name } : {})
    })
  )
}
// CC§11
function tmuxPane() {
  if (!process.env.TMUX || !process.env.TMUX_PANE) return undefined
  try {
    return (
      cp
        .execFileSync(
          'tmux',
          [
            'display-message',
            '-p',
            '-t',
            process.env.TMUX_PANE,
            '#{session_name}:#{window_id}.#{pane_id}'
          ],
          { timeout: 1000 }
        )
        .toString()
        .trim() || undefined
    )
  } catch {
    return undefined
  }
}
// CC§17
function hookContext(output) {
  try {
    const text = JSON.parse(output).hookSpecificOutput.additionalContext
    return [
      { type: 'attachment', attachment: { type: 'hook_additional_context', content: [text] } }
    ]
  } catch {
    return []
  }
}
const ASKED_FOR_THE_PLAN_AGAIN = 'approve the same plan again'
function lastPlanAsked() {
  if (!fs.existsSync(transcript)) return undefined
  return fs
    .readFileSync(transcript, 'utf8')
    .split('\n')
    .flatMap((line) => {
      try {
        return JSON.parse(line).message.content
      } catch {
        return []
      }
    })
    .filter((c) => c?.type === 'tool_use' && c.name === 'ExitPlanMode')
    .map((c) => c.input.plan)
    .at(-1)
}
let turnHeld = false
let dialogOnScreen = false
let peerTurnRuns = false
const waitedForItsTurn = []
const typedDuringThePeerTurn = []
let lastWordsNotYetWritten = []
const SAID_BY_KOLOFT = '(From Koloft:) '
const DISCORD_LINE = '[Discord] '
const backgroundStillRunning = new Map()
let stopTheShellInTheTasksMenu = () => {}
// CC§13
const SHORTEST_REPLY_AFTER_A_SEND_MS = 700
// CC§13
function appendToTheQueueLog(operation, more) {
  append([
    {
      type: 'queue-operation',
      operation,
      timestamp: new Date().toISOString(),
      sessionId,
      ...more
    }
  ])
}
const takeFromTheQueue = (content) =>
  appendToTheQueueLog('remove', { reason: 'absorbed_mid_turn', content })
// CC§13 CC§14
function peerTurn(content) {
  if (dialogOnScreen || peerTurnRuns) return void waitedForItsTurn.push(content)
  if (turnHeld) {
    takeFromTheQueue(content)
    fireHook('prompt', { hook_event_name: 'UserPromptSubmit', prompt: content })
    append([
      {
        type: 'attachment',
        attachment: { type: 'queued_command', prompt: content, origin: { kind: 'peer' } },
        isMeta: true,
        cwd
      }
    ])
    process.stdout.write('[fake-claude] took a peer message into the running turn\r\n')
    return
  }
  beginTurn()
  const plan = content.includes(ASKED_FOR_THE_PLAN_AGAIN) ? lastPlanAsked() : undefined
  if (plan !== undefined) {
    takeFromTheQueue(content)
    return handleLine(`/plan ${plan}`)
  }
  const forAnySession = path.join(home, 'fake-claude-asks-when-koloft-speaks')
  const forThisSession = `${forAnySession}-${sessionId}`
  const asksWhenKoloftSpeaks = fs.existsSync(forThisSession) ? forThisSession : forAnySession
  const koloftSpeaks = content.includes(SAID_BY_KOLOFT) || content.includes(DISCORD_LINE)
  if (koloftSpeaks && fs.existsSync(asksWhenKoloftSpeaks)) {
    takeFromTheQueue(content)
    return handleLine(fs.readFileSync(asksWhenKoloftSpeaks, 'utf8').trim(), content)
  }
  appendToTheQueueLog('dequeue')
  const context = hookContext(
    fireHook('prompt', { hook_event_name: 'UserPromptSubmit', prompt: content })
  )
  const heldWhile = fs
    .readdirSync(home)
    .filter((name) => name.startsWith('fake-claude-peer-turn-held'))
    .map((name) => path.join(home, name))
    .find((file) => content.includes(fs.readFileSync(file, 'utf8')))
  if (heldWhile) {
    append([
      {
        type: 'user',
        isMeta: true,
        origin: { kind: 'peer' },
        message: { role: 'user', content },
        cwd
      }
    ])
    process.stdout.write('[fake-claude] working on a peer message\r\n')
    peerTurnRuns = true
    return void untilGone(heldWhile).then(() => {
      peerTurnRuns = false
      if (typedDuringThePeerTurn.length) return stopThenTakeWhatWasTypedThenWriteTheReply(content)
      replyToThePeer(content)
      takeWhatWaitedForItsTurn()
    })
  }
  replyToThePeer(content, [
    {
      type: 'user',
      isMeta: true,
      origin: { kind: 'peer', from: 'unknown' },
      message: {
        role: 'user',
        content: `Another Claude session sent a message:\n${content}\n\nThis came from another Claude session — not typed by your user.`
      },
      cwd
    },
    ...context
  ])
}
const repeatedInAReply = (content) =>
  fs.existsSync(path.join(home, 'fake-claude-repeats-no-tags'))
    ? content.replace(/<\/?cross-session-message[^>]*>/g, '').trim()
    : content
const peerReply = (content) => ({
  type: 'assistant',
  timestamp: new Date().toISOString(),
  message: {
    role: 'assistant',
    content: [{ type: 'text', text: `Peer said: ${repeatedInAReply(content)}` }]
  },
  cwd
})
// CC§8
const stopThePeerTurn = () =>
  fireHook('stop', {
    hook_event_name: 'Stop',
    ...(backgroundStillRunning.size
      ? { background_tasks: [...backgroundStillRunning.values()] }
      : {})
  })
// CC§2
const A_TYPED_LINE_RUNS_AFTER_THE_STOP_MS = 200
const THE_LAST_WORDS_ARE_WRITTEN_AFTER_THAT_MS = 300
function stopThenTakeWhatWasTypedThenWriteTheReply(content) {
  const itsTranscript = transcript
  lastWordsNotYetWritten = [peerReply(content)]
  stopThePeerTurn()
  setTimeout(() => {
    typedDuringThePeerTurn.splice(0).forEach(handleLine)
    setTimeout(() => {
      append(lastWordsNotYetWritten.splice(0), itsTranscript)
      process.stdout.write('[fake-claude] wrote its last words after the move\r\n> ')
      takeWhatWaitedForItsTurn()
    }, THE_LAST_WORDS_ARE_WRITTEN_AFTER_THAT_MS)
  }, A_TYPED_LINE_RUNS_AFTER_THE_STOP_MS)
}
function replyToThePeer(content, before = []) {
  append([...before, peerReply(content)])
  stopThePeerTurn()
  process.stdout.write('[fake-claude] took a peer message\r\n> ')
}
fs.rmSync(peerSocket, { force: true })
require('net')
  .createServer((c) => {
    let got = ''
    c.on('data', (b) => (got += b))
    c.on('end', () => {
      c.end()
      fs.appendFileSync(path.join(home, 'fake-claude-peer.jsonl'), got)
      for (const line of got.split('\n').filter(Boolean)) {
        const { content } = JSON.parse(line).message
        appendToTheQueueLog('enqueue', { content })
        peerTurn(content)
      }
    })
  })
  .listen(peerSocket, () => registerPeer())
process.on('exit', () => {
  fs.rmSync(peerEntry, { force: true })
  fs.rmSync(peerSocket, { force: true })
})

const NOTIFICATION_TRAILS_AN_UNANSWERED_DIALOG_MS = 6000
const A_MOVE_ASKS_LONG_ENOUGH_FOR_KOLOFT_TO_SHOW_IT_MS = 300
let dialogKey = null
const ESC = /\x1b/g
// CC§12
const STATUS_REPLY = /\x1b\]7501;\?[^\x07\x1b]*(?:\x07|\x1b\\)/
const statusQueried = !!process.env.KOLOFT_FAKE_PROGRAM_STATUS && process.stdin.isTTY
let reportsState = false
const reportState = (body) => {
  jobSaysWhatItsScreenReports(body)
  if (reportsState) process.stdout.write(`\x1b]7501;${body}:app=claude-code\x07`)
}
if (statusQueried) process.stdout.write('\x1b]7501;?\x07')
if (!jobDir) process.stdin.setEncoding('utf8')
if (!jobDir)
  process.stdin.on('data', (chunk) => {
    if (statusQueried && STATUS_REPLY.test(chunk)) {
      reportsState = true
      chunk = chunk.replace(STATUS_REPLY, '')
    }
    takeKeys(chunk)
  })
if (!jobDir) process.stdin.on('end', () => shutdown('other'))
const ESC_ALONE = '\x1b'
const INTERRUPTED = Symbol('interrupted')
// CC§1
function escStoppedTheTurn(reason = 'stop') {
  fireHook('interrupt', {
    transcript_path: transcript,
    cwd,
    hook_event_name: 'Interrupt',
    source: 'user',
    reason,
    via: 'terminal'
  })
  process.stdout.write('[fake-claude] Interrupted · What should Claude do instead?\r\n> ')
}
// CC§2 CC§13 CC§14
function interruptTheTurn(rejectedToolUseId) {
  const at = new Date().toISOString()
  const said = (content) => ({
    type: 'user',
    timestamp: at,
    message: { role: 'user', content },
    cwd
  })
  append(
    rejectedToolUseId
      ? [
          said([
            {
              type: 'tool_result',
              tool_use_id: rejectedToolUseId,
              is_error: true,
              content:
                "The user doesn't want to proceed with this tool use. The tool use was rejected."
            }
          ]),
          said([{ type: 'text', text: '[Request interrupted by user for tool use]' }])
        ]
      : [said([{ type: 'text', text: '[Request interrupted by user]' }])]
  )
  escStoppedTheTurn(rejectedToolUseId ? 'permission_denied' : 'stop')
}
// CC§13 CC§14
function keysOnTheDialog(
  answerOnceDone,
  { shownState = 'state=blocked:kind=permission', escEndsTheTurn = false, rows = [] } = {}
) {
  return new Promise((resolve) => {
    reportState(shownState)
    const dropKey = path.join(home, 'fake-claude-drop-key')
    dialogKey = (key) => {
      if (fs.existsSync(dropKey)) return void fs.rmSync(dropKey, { force: true })
      const answer = escEndsTheTurn && key === ESC_ALONE ? INTERRUPTED : answerOnceDone(key)
      if (answer === undefined) return
      dialogKey = null
      messageBox?.closeDialog()
      reportState(
        answer === INTERRUPTED && !waitedForItsTurn.length ? 'state=idle' : 'state=working'
      )
      resolve(answer)
    }
    messageBox?.openDialog({ rows, takeKeys: (keys) => dialogKey(keys) })
  })
}
const keyOnTheDialog = () => keysOnTheDialog((key) => key)
function takeWhatWaitedForItsTurn() {
  dialogOnScreen = false
  for (const content of waitedForItsTurn.splice(0)) peerTurn(content)
}
// CC§14
const HOOKS_OF_ONE_REPLY_COME_APART_MS = 20
const A_MAIN_ASK_DRAWS_BEFORE_ITS_HOOK_MS = 30
// CC§14
function askAllAtOnce(asks, over) {
  let waiting = asks
  let shown
  let first
  const notifyWhileItWaits = (a) =>
    setTimeout(() => {
      if (shown === a)
        fireHook('notify', {
          hook_event_name: 'Notification',
          message: `Claude needs your permission to use ${a.tool}`
        })
    }, NOTIFICATION_TRAILS_AN_UNANSWERED_DIALOG_MS)
  const draw = (stateAfterTheLast) => {
    const before = shown
    shown = waiting.find((a) => a === before) ?? waiting.find((a) => a.mayDraw)
    if (shown === before) return
    if (!shown) {
      dialogKey = null
      reportState(`state=${stateAfterTheLast}`)
      return takeWhatWaitedForItsTurn()
    }
    if (!first) notifyWhileItWaits((first = shown))
    dialogKey = press
    dialogOnScreen = true
    process.stdout.write(`[fake-claude] dialog on screen: ${shown.words}\r\n`)
    if (shown.words !== before?.words)
      reportState(
        `state=blocked:kind=permission:msg=${Buffer.from(shown.words).toString('base64')}`
      )
  }
  const end = (ended, ran) => {
    waiting = waiting.filter((a) => !ended.includes(a))
    for (const a of ended) {
      if (!ran) a.hook?.kill('SIGTERM')
      else if (a.input.command)
        cp.spawnSync('/bin/sh', ['-c', a.input.command], { cwd, stdio: 'ignore' })
      process.stdout.write(`[fake-claude] ${ran ? 'Ran' : 'Denied'}: ${a.subject}\r\n`)
    }
    draw(ran ? 'working' : 'idle')
    over(ended, ran, waiting)
  }
  const press = (key) => {
    if (key[0] === '1') end([shown], true)
    else if (key === ESC_ALONE)
      end(shown.agentId ? [shown] : waiting.filter((a) => !a.agentId), false)
  }
  const fire = async (a) => {
    if (!waiting.includes(a)) return
    const out = await fireWaitingHook(
      'ask',
      {
        hook_event_name: 'PermissionRequest',
        tool_name: a.tool,
        tool_input: a.input,
        ...(a.agentId && { agent_id: a.agentId })
      },
      (hook) => (a.hook = hook)
    )
    if (!waiting.includes(a)) return
    let decision
    try {
      decision = JSON.parse(out).hookSpecificOutput.decision
    } catch {}
    if (decision) return end([a], decision.behavior === 'allow')
    a.mayDraw = true
    draw()
  }
  for (const a of asks) a.mayDraw = !a.agentId
  draw()
  asks.forEach((a, i) =>
    setTimeout(
      () => void fire(a),
      A_MAIN_ASK_DRAWS_BEFORE_ITS_HOOK_MS + i * HOOKS_OF_ONE_REPLY_COME_APART_MS
    )
  )
}
const until = (isSo) =>
  new Promise((resolve) => {
    const tick = setInterval(() => {
      if (!isSo()) return
      clearInterval(tick)
      resolve()
    }, 200)
  })
const untilExists = (file) => until(() => fs.existsSync(file))
const untilGone = (file) => until(() => !fs.existsSync(file))
const DOWN_KEYS = ['\x1b[B', '\x1bOB']
const UP_KEYS = ['\x1b[A', '\x1bOA']
const BACK_A_TAB = '\x1b[Z'
// CC§14
function questionDialogKeys(questions) {
  const reviewPage = questions.length > 1 || questions[0].multiSelect
  const state = questions.map(() => ({
    ticked: new Set(),
    words: '',
    wordsUnticked: false,
    pick: 0
  }))
  let at = 0
  let row = 0
  let typing = false
  const next = () => {
    at += 1
    row = 0
    typing = false
  }
  const answerOf = (q, s) =>
    q.multiSelect
      ? [
          ...[...s.ticked].sort((a, b) => a - b).map((n) => q.labels[n - 1]),
          ...(s.words && !s.wordsUnticked ? [s.words] : [])
        ].join(', ')
      : s.words || q.labels[s.pick - 1]
  const answers = () => questions.map((q, i) => answerOf(q, state[i]))
  const press = (key) => {
    const q = questions[at]
    const s = state[at]
    const options = q.labels.length
    const chatRow = q.multiSelect ? options + 2 : options + 1
    const tick = (n) => (s.ticked.has(n) ? s.ticked.delete(n) : s.ticked.add(n))
    const moved = DOWN_KEYS.includes(key)
      ? Math.min(row + 1, chatRow)
      : UP_KEYS.includes(key)
        ? (row || options + 1) - 1
        : undefined
    if (moved !== undefined) {
      row = moved
      typing = row === options
      return
    }
    if (typing) {
      if (key === BACK_A_TAB) return
      if (key === '\x15') s.words = ''
      else if (q.multiSelect && key === '\t') {
        typing = false
        row = options + 1
      } else if (key === '\r' && q.multiSelect) s.wordsUnticked = !s.wordsUnticked
      else if (key === '\r') next()
      else s.words += key
      return
    }
    if (key === BACK_A_TAB) {
      if (row < options && at > 0) {
        at -= 1
        row = 0
      }
      return
    }
    if (row === chatRow) return
    if (/^\d$/.test(key) && Number(key) >= 1 && Number(key) <= options) {
      if (q.multiSelect) tick(Number(key))
      else {
        s.pick = Number(key)
        s.words = ''
        next()
      }
    } else if (!q.multiSelect && key === String(options + 1)) {
      typing = true
      row = options
    } else if (q.multiSelect && key === '\t') next()
    else if (q.multiSelect && key === '\r') {
      if (row === options + 1) next()
      else tick(row + 1)
    }
  }
  return (key) => {
    if (at === questions.length && reviewPage && key === BACK_A_TAB) {
      at -= 1
      row = 0
      return undefined
    }
    if (at === questions.length)
      return reviewPage && (key === '1' || key === '\r') ? answers() : undefined
    press(key)
    return at === questions.length && !reviewPage ? answers() : undefined
  }
}
const PASTE_START = '\x1b[200~'
const PASTE_END = '\x1b[201~'
const PASTE_MARKERS = [PASTE_START, PASTE_END]
const ESCAPE_SEQUENCE = /^\x1b(?:\[[0-?]*[ -/]*[@-~]|O.|\][^\x07\x1b]*(?:\x07|\x1b\\))?/
const ERASE_KEYS = ['\x7f', '\b']
const CLEAR_THE_LINE = '\x15'
const CTRL_C = '\x03'
const CTRL_D = '\x04'
// CC§3
const KEYS_THAT_MOVE_THE_LEVEL = { '\x1b[1;2A': 1, '\x1b[1;2B': -1 }
const SECOND_QUIT_PRESS_WITHIN_MS = 800
let typed = ''
let pasting = false
let unread = ''
let quitPressed = null
let echo = ''
const showTheEcho = () => {
  process.stdout.write(echo)
  echo = ''
}
const clearTheLine = () => {
  typed = ''
  echo += '\r\x1b[K'
}
const send = (sent) => {
  const isTheFirstPrompt = firstPromptStillToBeTyped
  const line = isTheFirstPrompt ? takeTheTypedFirstPrompt(sent) : sent
  if (isTheFirstPrompt && lazyTranscript()) return
  if (linesSentBeforeTheStart) linesSentBeforeTheStart.push(line)
  else handleLine(line)
}
// CC§12 CC§18
function takeKeys(chunk) {
  if (messageBox) return messageBox.press(chunk)
  let rest = unread + chunk
  unread = ''
  while (rest) {
    if (dialogKey) return void (showTheEcho(), dialogKey(rest))
    const marker = PASTE_MARKERS.find((m) => rest.startsWith(m))
    if (marker) {
      pasting = marker === PASTE_START
      rest = rest.slice(marker.length)
      continue
    }
    if (PASTE_MARKERS.some((m) => m.startsWith(rest))) {
      unread = rest
      break
    }
    if (rest[0] === ESC_ALONE && !pasting) {
      const [sequence] = rest.match(ESCAPE_SEQUENCE)
      if (sequence in KEYS_THAT_MOVE_THE_LEVEL) moveLevel(KEYS_THAT_MOVE_THE_LEVEL[sequence])
      rest = rest.slice(sequence.length)
      continue
    }
    const key = String.fromCodePoint(rest.codePointAt(0))
    rest = rest.slice(key.length)
    const quitKey = !typed && !pasting && (key === CTRL_C || key === CTRL_D)
    const quitsNow =
      quitKey &&
      quitPressed?.key === key &&
      Date.now() - quitPressed.at < SECOND_QUIT_PRESS_WITHIN_MS
    quitPressed = quitKey && !quitsNow ? { key, at: Date.now() } : null
    if (pasting) {
      typed += key === '\r' ? '\n' : key
      echo += key === '\r' || key === '\n' ? '\r\n' : key
    } else if (key === '\r') {
      const line = typed
      typed = ''
      echo += '\r\n'
      showTheEcho()
      send(line)
    } else if (key === '\n') {
      typed += key
      echo += '\r\n'
    } else if (ERASE_KEYS.includes(key)) {
      if (typed) echo += '\b \b'
      typed = Array.from(typed).slice(0, -1).join('')
    } else if (key === CLEAR_THE_LINE || (key === CTRL_C && typed)) clearTheLine()
    else if (quitsNow) {
      showTheEcho()
      return exitSession()
    } else if (key >= ' ' || key === '\t') {
      typed += key
      echo += key
    }
  }
  showTheEcho()
}
// CC§1
function compact(trigger, firstRecord, lastRecord) {
  fireHook('compacting', { hook_event_name: 'PreCompact', trigger })
  fireHook('start', {
    session_id: sessionId,
    transcript_path: transcript,
    cwd,
    hook_event_name: 'SessionStart',
    source: 'compact'
  })
  append([
    firstRecord,
    {
      type: 'user',
      isCompactSummary: true,
      isVisibleInTranscriptOnly: true,
      message: {
        role: 'user',
        content: 'This session is being continued from a previous conversation.'
      },
      cwd
    },
    lastRecord
  ])
}

// CC§5
let movedTo = null
let theListIsOpen = false
const envOfTheWindowThatStartedTheService = path.join(home, 'fake-claude-service-env.json')
const itsFlags = (settings) => ({ respawnFlags: settings ? ['--settings', settings] : [] })
const taskIn = (dir) => path.join(dir, 'fake-task')
function backgroundProcess(state) {
  const id = require('crypto').randomUUID()
  const itsJobDir = jobDirOf(id.slice(0, 8))
  fs.mkdirSync(itsJobDir, { recursive: true })
  if (state) fs.writeFileSync(jobStateIn(itsJobDir), JSON.stringify(state))
  if (!fs.existsSync(envOfTheWindowThatStartedTheService))
    fs.writeFileSync(envOfTheWindowThatStartedTheService, JSON.stringify(process.env))
  const env = {
    ...JSON.parse(fs.readFileSync(envOfTheWindowThatStartedTheService, 'utf8')),
    CLAUDE_JOB_DIR: itsJobDir
  }
  delete env.TMUX
  delete env.TMUX_PANE
  return { id, transcript: path.join(path.dirname(transcript), id + '.jsonl'), env }
}
function runInTheBackground({ id, env }, prompt) {
  const outlivesThisProcess = '"$@" </dev/null >/dev/null 2>&1 &'
  cp.spawnSync(
    '/bin/sh',
    [
      ...['-c', outlivesThisProcess, 'sh', process.execPath, process.argv[1]],
      ...(settingsPath ? ['--settings', settingsPath] : []),
      ...['--session-id', id],
      ...(prompt ? ['--', prompt] : [])
    ],
    { cwd, detached: true, stdio: 'ignore', env }
  )
}
const theUnusedSpare = () =>
  runningJobs().find(({ spare, jobId }) => spare && !fs.existsSync(taskIn(jobDirOf(jobId))))
function openTheList() {
  theListIsOpen = true
  if (!theUnusedSpare()) runInTheBackground(backgroundProcess())
}
function startATask(text) {
  const settings = jobDir ? fs.readFileSync(settingsOfItsScreenIn(jobDir), 'utf8') : settingsPath
  while (!theUnusedSpare()) sleepBlockingMs(50)
  const { jobId } = theUnusedSpare()
  fs.writeFileSync(
    jobStateIn(jobDirOf(jobId)),
    JSON.stringify({
      template: 'claude',
      interactiveLineage: true,
      originCwd: cwd,
      createdAt: new Date().toISOString(),
      intent: text,
      ...itsFlags(settings)
    })
  )
  fs.writeFileSync(taskIn(jobDirOf(jobId)), text)
  runInTheBackground(backgroundProcess())
  process.stdout.write(`\r\n[fake-claude] task -> ${jobId}\r\n> `)
}
async function runTheTaskItIsGiven() {
  await untilExists(taskIn(jobDir))
  const task = fs.readFileSync(taskIn(jobDir), 'utf8')
  isASpare = false
  settingsPath = JSON.parse(fs.readFileSync(jobStateIn(jobDir), 'utf8')).respawnFlags[1]
  hooks = {}
  takeItsSettings()
  append([{ type: 'ai-title', aiTitle: task }])
  handleLine(inPlaceOf(task))
}
function moveToTheBackground() {
  const next = backgroundProcess({
    template: 'bg',
    interactiveLineage: true,
    movedFromSessionId: sessionId,
    ...itsFlags(settingsPath)
  })
  const conversation = fs.readFileSync(transcript, 'utf8')
  append([
    {
      type: 'continued-in',
      timestamp: new Date().toISOString(),
      sessionId,
      continuedInSessionId: next.id
    }
  ])
  const title = sessionTitle()
  fs.writeFileSync(
    next.transcript,
    [
      { type: 'ai-title', aiTitle: title, sessionId: next.id },
      { type: 'agent-name', agentName: title, sessionId: next.id }
    ]
      .map((record) => JSON.stringify(record) + '\n')
      .join('')
  )
  const started = { hook_event_name: 'SessionStart', source: 'fork' }
  fireHook(
    'start',
    { session_id: next.id, transcript_path: next.transcript, cwd, ...started },
    next.env
  )
  movedTo = { ...next, conversation }
}
function goOnInTheBackground() {
  fs.appendFileSync(movedTo.transcript, movedTo.conversation)
  sessionId = movedTo.id
  transcript = movedTo.transcript
  process.env = movedTo.env
  movedTo = null
  registerPeer()
}

let theLaterLinesInOrder = Promise.resolve()
function handleLine(line, peerMessage) {
  if (peerTurnRuns) return void typedDuringThePeerTurn.push(line)
  let text = line.replace(ESC, '').trim()
  if (worktreeChoicePending) {
    // CC§4
    if (text === '2') return removeWorktree(() => shutdown('prompt_input_exit'))
    return shutdown('prompt_input_exit')
  }
  beginTurn()
  if (text.startsWith(DISCORD_LINE)) return handleLine(`/answer ${text}`)
  if (text === '/exit' || text === 'exit' || text === '/quit') return exitSession()
  if (theListIsOpen && text) return startATask(text)
  theListIsOpen = false
  if (movedTo && text) goOnInTheBackground()
  // CC§1 CC§2
  if (text === '/clear') {
    fireHook('end', { session_id: sessionId, transcript_path: transcript, cwd, reason: 'clear' })
    sessionId = require('crypto').randomUUID()
    transcript = path.join(projDir, sessionId + '.jsonl')
    fs.writeFileSync(transcript, '')
    jobPromptedAt = undefined
    registerPeer(Date.now())
    fireHook('start', {
      session_id: sessionId,
      transcript_path: transcript,
      cwd,
      hook_event_name: 'SessionStart',
      source: 'clear'
    })
    process.stdout.write(`\r\n[fake-claude] cleared -> session ${sessionId}\r\n> `)
    return
  }
  // CC§5
  if (text === '/fork' || text.startsWith('/fork ')) {
    if (argv.includes('--append-system-prompt-file')) {
      process.stdout.write(
        `\r\nCan't fork: this session was started with launch flags a copy would not get\r\n> `
      )
      return
    }
    const words = text.slice('/fork '.length).trim()
    const copy = backgroundProcess({
      template: 'bg',
      interactiveLineage: true,
      forkParentSessionId: sessionId,
      ...itsFlags(settingsPath),
      needs: words ? undefined : 'send a prompt to start'
    })
    fs.mkdirSync(slugDir(cwd), { recursive: true })
    const itsTitle = { type: 'ai-title', aiTitle: `${sessionTitle()} ⑂ ${words}`.trim() }
    const copied = fs
      .readFileSync(transcript, 'utf8')
      .split('\n')
      .filter((record) => !record.includes('"type":"ai-title"'))
    fs.writeFileSync(
      path.join(slugDir(cwd), copy.id + '.jsonl'),
      [JSON.stringify(itsTitle), ...copied].join('\n')
    )
    runInTheBackground(copy, words)
    process.stdout.write(`\r\n[fake-claude] forked -> ${copy.id.slice(0, 8)}\r\n> `)
    return
  }
  // CC§5 CC§8
  if (text === '/branch' || text.startsWith('/branch ')) {
    const left = sessionId
    const history = fs
      .readFileSync(transcript, 'utf8')
      .split('\n')
      .filter(Boolean)
      .map((record) => JSON.parse(record))
      .filter(({ type }) => ['user', 'assistant', 'attachment', 'system'].includes(type))
      .concat(lastWordsNotYetWritten)
    const itsFirstPrompt = history.find(
      ({ type, message }) => type === 'user' && typeof message.content === 'string'
    ).message.content
    const name = text.slice('/branch '.length).trim() || `${itsFirstPrompt} (Branch)`
    fireHook('end', { session_id: left, transcript_path: transcript, cwd, reason: 'resume' })
    sessionId = require('crypto').randomUUID()
    transcript = path.join(path.dirname(transcript), sessionId + '.jsonl')
    append(
      history.map((record) => ({
        ...record,
        sessionId,
        forkedFrom: {
          sessionId: left,
          messageUuid: record.uuid ?? require('crypto').randomUUID()
        }
      }))
    )
    append([
      { type: 'custom-title', customTitle: name, sessionId },
      { type: 'agent-name', agentName: name, sessionId }
    ])
    registerPeer(Date.now())
    fireHook('start', {
      session_id: sessionId,
      transcript_path: transcript,
      cwd,
      hook_event_name: 'SessionStart',
      source: 'fork',
      session_title: name
    })
    const said = `Branched session. You're now in the new one. Back to the original: /resume ${left}`
    append(
      [
        '<command-name>/branch</command-name>',
        `<local-command-stdout>${said}</local-command-stdout>`
      ].map((content) => ({ type: 'system', subtype: 'local_command', content, cwd }))
    )
    process.stdout.write(`\r\n[fake-claude] branched -> session ${sessionId}\r\n> `)
    return
  }
  // CC§5
  if (text === '/move-to-background') {
    if (!jobDir) {
      moveToTheBackground()
      process.stdout.write(`\r\n[fake-claude] moved -> session ${movedTo.id}\r\n`)
    }
    openTheList()
    process.stdout.write('[fake-claude] list of sessions, type a task\r\n> ')
    return
  }
  // CC§2 CC§4
  if (text.startsWith('/enter-worktree ') || text === '/exit-worktree') {
    const entering = text !== '/exit-worktree'
    const name = entering ? text.slice('/enter-worktree '.length).trim() : ''
    if (entering && !name) return void process.stdout.write('> ')
    const dest = entering ? makeWorktree(name) : launchCwd
    if (!dest) return void process.stdout.write('> ')
    const destDir = slugDir(dest)
    fs.mkdirSync(destDir, { recursive: true })
    const moved = path.join(destDir, path.basename(transcript))
    if (fs.existsSync(transcript)) fs.renameSync(transcript, moved)
    else fs.writeFileSync(moved, '')
    transcript = moved
    if (entering) cwd = dest
    append([
      { type: 'relocated', sessionId, relocatedCwd: dest },
      {
        type: 'worktree-state',
        sessionId,
        worktreeSession: entering
          ? {
              originalCwd: launchCwd,
              preEnterOriginalCwd: launchCwd,
              worktreePath: dest,
              worktreeName: name,
              worktreeBranch: 'worktree-' + name,
              originalBranch: 'main',
              originalHeadCommit: git('rev-parse HEAD', launchCwd),
              sessionId
            }
          : null
      }
    ])
    process.stdout.write(`\r\n[fake-claude] ${entering ? 'entered' : 'left'} ${dest}\r\n> `)
    return
  }
  if (text === '/compact') {
    compact(
      'manual',
      { type: 'user', message: { role: 'user', content: '/compact' }, cwd },
      {
        type: 'system',
        subtype: 'local_command',
        content:
          '<local-command-stdout>Compacted (ctrl+o to see full summary)</local-command-stdout>',
        cwd
      }
    )
    process.stdout.write(`\r\n[fake-claude] compacted -> session ${sessionId}\r\n> `)
    return
  }
  if (text === '/compact-while-idle') {
    fireHook('notify', {
      hook_event_name: 'Notification',
      message: 'Claude is waiting for your input',
      notification_type: 'idle_prompt'
    })
    compact(
      'auto',
      { type: 'system', subtype: 'compact_boundary', compactMetadata: { trigger: 'auto' }, cwd },
      {
        type: 'system',
        subtype: 'informational',
        content: 'Compacted while idle, before the prompt cache expired',
        cwd
      }
    )
    process.stdout.write(`\r\n[fake-claude] compacted while idle\r\n> `)
    return
  }
  // CC§3
  if (text.startsWith('/effort ')) {
    const asked = text.slice('/effort '.length).trim()
    const kept = asked === 'max' ? 'this session only' : 'saved as your default for new sessions'
    const said =
      asked === 'auto' ? 'Effort level set to auto' : `Set effort level to ${asked} (${kept})`
    append([
      {
        type: 'user',
        timestamp: new Date().toISOString(),
        message: {
          role: 'user',
          content: `<local-command-stdout>${said}</local-command-stdout>`
        },
        cwd
      }
    ])
    setLevel(asked === 'auto' ? LEVEL_WHEN_NONE_IS_NAMED : asked)
    process.stdout.write(`\r\n[fake-claude] ${said}\r\n> `)
    return
  }
  // CC§2 CC§9
  if (text.startsWith('/rename ')) {
    const name = text.slice('/rename '.length).trim()
    append([
      { type: 'custom-title', customTitle: name, sessionId },
      { type: 'agent-name', agentName: name, sessionId },
      ...(resolvedTitle ? [{ type: 'ai-title', aiTitle: resolvedTitle }] : [])
    ])
    process.stdout.write(`\r\n[fake-claude] renamed to: ${name}\r\n> `)
    return
  }
  // CC§2 CC§17
  if (/^\/nosuch(\s|$)/.test(text)) {
    const refused = [
      'Unknown command: /nosuch',
      `Args from unknown skill: ${text.slice('/nosuch'.length).trim()}`
    ]
    append(
      refused.map((content) => ({
        type: 'system',
        subtype: 'informational',
        level: 'warning',
        content,
        cwd
      }))
    )
    process.stdout.write(`[fake-claude] ${refused[0]}\r\n> `)
    return
  }
  // CC§2
  if (text === '/context') {
    append([
      {
        type: 'system',
        subtype: 'local_command',
        content: '<local-command-stdout>Context Usage 14%</local-command-stdout>',
        cwd
      },
      {
        type: 'user',
        isMeta: true,
        message: { role: 'user', content: '## Context Usage\n\n**Tokens:** 28.5k / 200k (14%)' },
        cwd
      }
    ])
    process.stdout.write('\r\n[fake-claude] context shown\r\n> ')
    return
  }
  // CC§1
  if (text.startsWith('/resume ')) {
    const target = text.slice('/resume '.length).trim()
    if (!target) return void process.stdout.write('> ')
    fireHook('end', { session_id: sessionId, transcript_path: transcript, cwd, reason: 'other' })
    sessionId = target
    transcript = path.join(projDir, sessionId + '.jsonl')
    if (!fs.existsSync(transcript)) fs.writeFileSync(transcript, '')
    registerPeer(Date.now())
    fireHook('start', {
      session_id: sessionId,
      transcript_path: transcript,
      cwd,
      hook_event_name: 'SessionStart',
      source: 'resume'
    })
    process.stdout.write(`\r\n[fake-claude] resumed session ${sessionId}\r\n> `)
    return
  }
  // CC§8
  if (text === '/bg-work') {
    fireHook('prompt', { hook_event_name: 'UserPromptSubmit' })
    const bgToolUseId = 'toolu_bg_e2e'
    const meta = usageMeta()
    append([
      { type: 'user', message: { role: 'user', content: text }, cwd },
      {
        type: 'assistant',
        version: FAKE_CLAUDE_VERSION,
        requestId: meta.requestId,
        timestamp: new Date().toISOString(),
        message: {
          role: 'assistant',
          id: meta.id,
          model: meta.model,
          content: [{ type: 'tool_use', id: bgToolUseId, name: 'Agent', input: { prompt: 'bg' } }],
          usage: meta.usage
        },
        cwd
      },
      {
        type: 'user',
        timestamp: new Date().toISOString(),
        toolUseResult: { isAsync: true, status: 'async_launched', agentId: 'abg_e2e' },
        message: {
          role: 'user',
          content: [
            { type: 'tool_result', tool_use_id: bgToolUseId, content: 'Spawned successfully.' }
          ]
        },
        cwd
      }
    ])
    fireHook('stop', {
      hook_event_name: 'Stop',
      background_tasks: [{ id: 'abg_e2e', type: 'subagent', status: 'running', description: 'bg' }]
    })

    const subDir = path.join(projDir, sessionId, 'subagents')
    fs.mkdirSync(subDir, { recursive: true })
    const subFile = path.join(subDir, 'agent-abg_e2e.jsonl')
    let steps = 0
    const iv = setInterval(() => {
      steps += 1
      fs.appendFileSync(
        subFile,
        JSON.stringify({
          type: 'assistant',
          timestamp: new Date().toISOString(),
          agentId: 'abg_e2e',
          isSidechain: true,
          message: {
            role: 'assistant',
            stop_reason: steps >= 10 ? 'end_turn' : 'tool_use',
            content: [{ type: 'text', text: `bg step ${steps}` }]
          }
        }) + '\n'
      )
      if (steps >= 10) {
        clearInterval(iv)
        const done = usageMeta()
        append([
          {
            type: 'queue-operation',
            operation: 'enqueue',
            timestamp: new Date().toISOString(),
            content: taskNotification('abg_e2e', bgToolUseId, 'completed', 'background work done')
          },
          {
            type: 'attachment',
            timestamp: new Date().toISOString(),
            attachment: {
              type: 'queued_command',
              prompt: taskNotification('abg_e2e', bgToolUseId, 'completed', 'background work done'),
              commandMode: 'task-notification'
            },
            cwd
          },
          {
            type: 'assistant',
            version: FAKE_CLAUDE_VERSION,
            requestId: done.requestId,
            timestamp: new Date().toISOString(),
            message: {
              role: 'assistant',
              id: done.id,
              model: done.model,
              content: [{ type: 'text', text: 'Background work finished.' }],
              usage: done.usage
            },
            cwd
          }
        ])
        fireHook('stop', { hook_event_name: 'Stop', background_tasks: [] })
        process.stdout.write('[fake-claude] bg-work finished\r\n> ')
      }
    }, 500)
    process.stdout.write('[fake-claude] bg-work running\r\n> ')
    return
  }
  // CC§8
  const reportedWork = /^\/bg-reported(?: (.+))?$/.exec(text)
  if (reportedWork) {
    fireHook('prompt', { hook_event_name: 'UserPromptSubmit' })
    const meta = usageMeta()
    append([
      { type: 'user', message: { role: 'user', content: text }, cwd },
      {
        type: 'assistant',
        version: FAKE_CLAUDE_VERSION,
        requestId: meta.requestId,
        timestamp: new Date().toISOString(),
        message: {
          role: 'assistant',
          id: meta.id,
          model: meta.model,
          content: [
            { type: 'tool_use', name: 'Agent', input: { prompt: 'reported work' } },
            { type: 'text', text: 'kicked it off' }
          ],
          usage: meta.usage
        },
        cwd
      }
    ])
    fireHook('stop', {
      hook_event_name: 'Stop',
      background_tasks: [
        { id: 'arep_e2e', type: 'subagent', status: 'running', description: 'reported work' }
      ]
    })
    const reportItOver = () => {
      const done = usageMeta()
      append([
        {
          type: 'assistant',
          version: FAKE_CLAUDE_VERSION,
          requestId: done.requestId,
          timestamp: new Date().toISOString(),
          message: {
            role: 'assistant',
            id: done.id,
            model: done.model,
            content: [{ type: 'text', text: 'reported work finished.' }],
            usage: done.usage
          },
          cwd
        }
      ])
      fireHook('stop', { hook_event_name: 'Stop', background_tasks: [] })
      process.stdout.write('[fake-claude] bg-reported finished\r\n> ')
    }
    const [, endsOnceThere] = reportedWork
    if (endsOnceThere) void untilExists(endsOnceThere).then(reportItOver)
    else setTimeout(reportItOver, reportedBackgroundMs())
    process.stdout.write('[fake-claude] bg-reported running\r\n> ')
    return
  }
  // CC§8
  if (text === '/bg-plugin-monitor') {
    const notification =
      '<task-notification>\n<task-id>mon_plugin_e2e</task-id>\n' +
      '<summary>Monitor event: "service errors"</summary>\n' +
      '<event>15:05 ERROR connection dropped</event>\n</task-notification>'
    fireHook('prompt', { hook_event_name: 'UserPromptSubmit', prompt: notification })
    const meta = usageMeta()
    append([
      {
        type: 'user',
        timestamp: new Date().toISOString(),
        origin: { kind: 'task-notification', producer: 'session-task' },
        message: { role: 'user', content: notification },
        cwd
      },
      {
        type: 'assistant',
        version: FAKE_CLAUDE_VERSION,
        requestId: meta.requestId,
        timestamp: new Date().toISOString(),
        message: {
          role: 'assistant',
          id: meta.id,
          model: meta.model,
          content: [{ type: 'text', text: 'A network blip, nothing for you to do.' }],
          usage: meta.usage
        },
        cwd
      }
    ])
    fireHook('stop', {
      hook_event_name: 'Stop',
      background_tasks: [
        { id: 'mon_plugin_e2e', type: 'shell', status: 'running', description: 'watch.sh' }
      ]
    })
    process.stdout.write('[fake-claude] plugin monitor event answered\r\n> ')
    return
  }
  // CC§8
  if (text === '/bg-monitor' || text === '/bg-monitor 2.1.329') {
    fireHook('prompt', { hook_event_name: 'UserPromptSubmit' })
    const monToolUseId = 'toolu_monitor_e2e'
    const reportedAsMonitor = text.endsWith('2.1.329')
    const monTaskId = reportedAsMonitor ? 'bmon_e2e' : 'mon_e2e'
    const meta = usageMeta()
    append([
      { type: 'user', message: { role: 'user', content: text }, cwd },
      {
        type: 'assistant',
        version: FAKE_CLAUDE_VERSION,
        requestId: meta.requestId,
        timestamp: new Date().toISOString(),
        message: {
          role: 'assistant',
          id: meta.id,
          model: meta.model,
          content: [
            {
              type: 'tool_use',
              id: monToolUseId,
              name: 'Monitor',
              input: { command: 'tail -f bot.log' }
            }
          ],
          usage: meta.usage
        },
        cwd
      },
      {
        type: 'user',
        timestamp: new Date().toISOString(),
        toolUseResult: { taskId: monTaskId, timeoutMs: 0, persistent: true },
        message: {
          role: 'user',
          content: [
            {
              type: 'tool_result',
              tool_use_id: monToolUseId,
              content: `Monitor started (task ${monTaskId}).`
            }
          ]
        },
        cwd
      }
    ])
    fireHook('stop', {
      hook_event_name: 'Stop',
      background_tasks: [
        {
          id: monTaskId,
          type: reportedAsMonitor ? 'monitor' : 'shell',
          status: 'running',
          description: 'tail -f bot.log'
        }
      ]
    })
    process.stdout.write('[fake-claude] bg-monitor parked\r\n> ')
    return
  }
  // CC§8
  if (text === '/tasks x') return stopTheShellInTheTasksMenu()
  // CC§8
  const asksInTheSameTurn = text.startsWith('/bg-shell /ask ')
  if (text === '/bg-shell' || text === '/bg-shell exec to a file' || asksInTheSameTurn) {
    const seconds = reportedBackgroundMs() / 1000
    const sleeps = `sleep ${seconds}`
    const toAFile = text === '/bg-shell exec to a file'
    const runs = toAFile ? `exec ${sleeps} > run.log 2>&1` : sleeps
    const command = toAFile ? runs : 'npm test'
    fireHook('prompt', { hook_event_name: 'UserPromptSubmit' })
    const shToolUseId = 'toolu_shell_e2e'
    const { randomInt } = require('crypto')
    const shTaskId = 'b' + Array.from({ length: 8 }, () => randomInt(36).toString(36)).join('')
    const meta = usageMeta()
    append([
      { type: 'user', message: { role: 'user', content: text }, cwd },
      {
        type: 'assistant',
        version: FAKE_CLAUDE_VERSION,
        requestId: meta.requestId,
        timestamp: new Date().toISOString(),
        message: {
          role: 'assistant',
          id: meta.id,
          model: meta.model,
          content: [{ type: 'tool_use', id: shToolUseId, name: 'Bash', input: { command } }],
          usage: meta.usage
        },
        cwd
      },
      {
        type: 'user',
        timestamp: new Date().toISOString(),
        toolUseResult: {
          stdout: '',
          stderr: '',
          interrupted: false,
          backgroundTaskId: shTaskId,
          timedOutAfterMs: 120000
        },
        message: {
          role: 'user',
          content: [
            {
              type: 'tool_result',
              tool_use_id: shToolUseId,
              content: `Command timed out and was moved to the background (ID: ${shTaskId}).`
            }
          ]
        },
        cwd
      }
    ])
    // CC§8
    const tasksDir = path.join(home, '.claude-tmp', sessionId, 'tasks')
    fs.mkdirSync(tasksDir, { recursive: true })
    const outputFd = fs.openSync(path.join(tasksDir, `${shTaskId}.output`), 'a')
    const toolShell = cp.spawn('/bin/sh', ['-c', `snap=shell-snapshots; eval "${runs}"; true`], {
      stdio: ['ignore', outputFd, 'ignore'],
      detached: true
    })
    fs.closeSync(outputFd)
    process.on('exit', () => {
      try {
        process.kill(-toolShell.pid)
      } catch {}
    })
    const listed = { id: shTaskId, type: 'shell', status: 'running', description: command }
    backgroundStillRunning.set(listed.id, listed)
    if (!asksInTheSameTurn)
      fireHook('stop', { hook_event_name: 'Stop', background_tasks: [listed] })

    let stoppedInTheTasksMenu = false
    stopTheShellInTheTasksMenu = () => {
      stoppedInTheTasksMenu = true
      process.kill(-toolShell.pid)
    }
    toolShell.on('exit', () => {
      backgroundStillRunning.delete(listed.id)
      if (stoppedInTheTasksMenu) {
        appendToTheQueueLog('enqueue', {
          content: taskNotification(listed.id, shToolUseId, 'killed', `${command} was stopped`)
        })
        return
      }
      const itEnded = taskNotification(
        shTaskId,
        shToolUseId,
        'completed',
        'Background command completed'
      )
      if (dialogOnScreen) return appendToTheQueueLog('enqueue', { content: itEnded })
      const done = usageMeta()
      append([
        {
          type: 'attachment',
          timestamp: new Date().toISOString(),
          attachment: {
            type: 'queued_command',
            prompt: itEnded,
            commandMode: 'task-notification'
          },
          cwd
        },
        {
          type: 'assistant',
          version: FAKE_CLAUDE_VERSION,
          requestId: done.requestId,
          timestamp: new Date().toISOString(),
          message: {
            role: 'assistant',
            id: done.id,
            model: done.model,
            content: [{ type: 'text', text: 'The suite passed.' }],
            usage: done.usage
          },
          cwd
        }
      ])
      fireHook('stop', { hook_event_name: 'Stop', background_tasks: [] })
      process.stdout.write('[fake-claude] bg-shell finished\r\n> ')
    })
    process.stdout.write('[fake-claude] bg-shell running\r\n> ')
    if (!asksInTheSameTurn) return
    text = text.slice('/bg-shell '.length)
  }
  if (text.startsWith('/write ')) {
    const rel = text.slice('/write '.length).trim()
    if (!rel) return void process.stdout.write('> ')
    fireHook('prompt', { hook_event_name: 'UserPromptSubmit' })
    // CC§2
    const abs = path.isAbsolute(rel) ? rel : path.join(cwd, rel)
    fs.mkdirSync(path.dirname(abs), { recursive: true })
    const body = `# ${rel}\n\nWritten mid-turn by the fake claude session.\n`
    fs.writeFileSync(abs, body)
    const meta = usageMeta()
    append([
      {
        type: 'user',
        timestamp: new Date().toISOString(),
        message: { role: 'user', content: text },
        cwd
      },
      {
        type: 'assistant',
        version: FAKE_CLAUDE_VERSION,
        requestId: meta.requestId,
        timestamp: new Date().toISOString(),
        message: {
          role: 'assistant',
          id: meta.id,
          model: meta.model,
          content: [
            { type: 'text', text: `Writing ${rel}.` },
            { type: 'tool_use', name: 'Write', input: { file_path: rel, content: body } }
          ],
          usage: meta.usage
        },
        cwd
      }
    ])
    setTimeout(() => {
      fireHook('stop', { hook_event_name: 'Stop' })
      process.stdout.write(`[fake-claude] wrote ${rel}\r\n> `)
    }, MID_TURN_WRITE_HOLD_MS_OUTLASTING_500MS_JSONL_POLL)
    return
  }
  if (text.startsWith('/run ')) {
    const command = text.slice('/run '.length).trim()
    fireHook('prompt', { hook_event_name: 'UserPromptSubmit', prompt: text })
    const meta = usageMeta()
    const toolUseId = `toolu_run_${require('crypto').randomUUID()}`
    const call = { tool_name: 'Bash', tool_input: { command }, tool_use_id: toolUseId, cwd }
    append([
      {
        type: 'user',
        timestamp: new Date().toISOString(),
        origin: { kind: 'human' },
        message: { role: 'user', content: text },
        cwd
      },
      {
        type: 'assistant',
        version: FAKE_CLAUDE_VERSION,
        requestId: meta.requestId,
        timestamp: new Date().toISOString(),
        message: {
          role: 'assistant',
          id: meta.id,
          model: meta.model,
          content: [{ type: 'tool_use', id: toolUseId, name: 'Bash', input: { command } }],
          usage: meta.usage
        },
        cwd
      }
    ])
    fireToolHooks('PreToolUse', { hook_event_name: 'PreToolUse', ...call })
    cp.execFile('/bin/sh', ['-c', command], { cwd, env: process.env }, (e, out, err) => {
      fireToolHooks('PostToolUse', {
        hook_event_name: 'PostToolUse',
        ...call,
        tool_response: { stdout: out, stderr: err }
      })
      const done = usageMeta()
      append([
        {
          type: 'assistant',
          version: FAKE_CLAUDE_VERSION,
          requestId: done.requestId,
          timestamp: new Date().toISOString(),
          message: {
            role: 'assistant',
            id: done.id,
            model: done.model,
            content: [{ type: 'text', text: `Ran ${command}.` }],
            usage: done.usage
          },
          cwd
        }
      ])
      fireHook('stop', { hook_event_name: 'Stop' })
      process.stdout.write(`[fake-claude] ran ${command}\r\n> `)
    })
    return
  }
  // CC§13
  if (text.startsWith('/send-message uds:')) {
    const [to, ...words] = text.slice('/send-message '.length).trim().split(' ')
    const message = words.join(' ')
    fireHook('prompt', { hook_event_name: 'UserPromptSubmit', prompt: text })
    append([{ type: 'user', message: { role: 'user', content: text }, cwd }])
    const content = `<cross-session-message from="uds:${peerSocket}" from-name="${argVal('--name') ?? 'fake'}" from-mode="bypass">\n${message}\n</cross-session-message>`
    const c = require('net').createConnection(to.slice('uds:'.length), () =>
      c.end(JSON.stringify({ type: 'user', message: { role: 'user', content } }) + '\n')
    )
    c.on('error', () => undefined)
    c.on('close', (failed) => {
      fireToolHooks('PostToolUse', {
        hook_event_name: 'PostToolUse',
        tool_name: 'SendMessage',
        tool_input: { to, message },
        tool_response: { success: !failed, message: `→ ${to}` },
        tool_use_id: `toolu_send_${require('crypto').randomUUID()}`
      })
      setTimeout(() => saidAndStopped(), SHORTEST_REPLY_AFTER_A_SEND_MS)
    })
    const saidAndStopped = () => {
      append([
        {
          type: 'assistant',
          timestamp: new Date().toISOString(),
          message: { role: 'assistant', content: [{ type: 'text', text: `Sent to ${to}.` }] },
          cwd
        }
      ])
      fireHook('stop', { hook_event_name: 'Stop' })
      process.stdout.write(`[fake-claude] sent to ${to}\r\n> `)
    }
    return
  }
  // CC§2
  if (text.startsWith('/scratch ')) {
    const name = text.slice('/scratch '.length).trim()
    if (!name) return void process.stdout.write('> ')
    const base = process.env.KOLOFT_SCRATCHPAD_BASE || `/tmp/claude-${process.getuid?.() ?? 0}`
    const dir = path.join(base, path.basename(projDir), sessionId, 'scratchpad')
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(path.join(dir, name), `koloft_e2e_scratch_body for ${name}\n`)
    process.stdout.write(`[fake-claude] scratched ${name}\r\n> `)
    return
  }
  if (text.startsWith('/later ')) {
    const later = text.slice('/later '.length)
    const marker = path.join(home, 'go-later')
    theLaterLinesInOrder = theLaterLinesInOrder
      .then(() => untilExists(marker))
      .then(() => {
        fs.rmSync(marker, { force: true })
        handleLine(later)
      })
    process.stdout.write(`[fake-claude] armed ${later}\r\n> `)
    return
  }
  if (text.startsWith('/open-later ')) {
    const target = text.slice('/open-later '.length).trim()
    if (!target) return void process.stdout.write('> ')
    void untilExists(path.join(home, 'go-open')).then(() => {
      try {
        cp.execFileSync('open', [target], {
          cwd,
          stdio: 'ignore',
          env: openEnvRoutingPastShimToRecordingFakeOpen()
        })
      } catch {}
    })
    process.stdout.write(`[fake-claude] armed open ${target}\r\n> `)
    return
  }
  if (text.startsWith('/open ')) {
    const target = text.slice('/open '.length).trim()
    if (!target) return void process.stdout.write('> ')
    try {
      cp.execFileSync('open', [target], {
        cwd,
        stdio: 'ignore',
        env: openEnvRoutingPastShimToRecordingFakeOpen()
      })
      process.stdout.write(`[fake-claude] opened ${target}\r\n> `)
    } catch (e) {
      process.stdout.write(`[fake-claude] open failed ${target}: ${e.message}\r\n> `)
    }
    return
  }
  const runAndEcho = (label, command) =>
    cp.execFile('/bin/sh', ['-c', command], { cwd, env: process.env }, (e, out, err) => {
      const code = e ? (typeof e.code === 'number' ? e.code : 1) : 0
      const said = `${out}${err}`.replace(/\r?\n/g, '\r\n')
      process.stdout.write(`${said}[fake-claude] ${label} exit=${code}\r\n> `)
    })
  if (text.startsWith('/koloft ')) {
    runAndEcho('koloft', `koloft ${text.slice('/koloft '.length).trim()}`)
    return
  }
  if (text.startsWith('/sh ')) {
    runAndEcho('sh', text.slice('/sh '.length).trim())
    return
  }
  if (text === '/busy') {
    fireHook('prompt', { hook_event_name: 'UserPromptSubmit' })
    append([{ type: 'user', message: { role: 'user', content: text }, cwd }])
    let ticks = 0
    const lastTick = busyTicks()
    const busy = setInterval(() => {
      ticks += 1
      process.stdout.write(`[fake-claude] busy ${ticks}\r\n`)
      if (ticks >= lastTick || itsBusyTurnIsToldToEnd()) {
        clearInterval(busy)
        const meta = usageMeta()
        append([
          {
            type: 'assistant',
            version: FAKE_CLAUDE_VERSION,
            requestId: meta.requestId,
            timestamp: new Date().toISOString(),
            message: {
              role: 'assistant',
              id: meta.id,
              model: meta.model,
              content: [{ type: 'text', text: 'Busy turn finished.' }],
              usage: meta.usage
            },
            cwd
          }
        ])
        fireHook('stop', { hook_event_name: 'Stop' })
        process.stdout.write('[fake-claude] busy finished\r\n> ')
      }
    }, BUSY_TICK_MS)
    return
  }
  // CC§34
  if (text === '/rate-limited') {
    fireHook('prompt', { hook_event_name: 'UserPromptSubmit', prompt: text })
    append([{ type: 'user', message: { role: 'user', content: text }, cwd }])
    let ticks = 0
    const lastTick = busyTicks()
    const retrying = setInterval(() => {
      ticks += 1
      process.stdout.write(`[fake-claude] retrying ${ticks}\r\n`)
      if (ticks < lastTick) return
      clearInterval(retrying)
      const line = `API Error: Request rejected (429) · This request would exceed your account's rate limit. Please try again later.`
      append([
        {
          type: 'assistant',
          version: FAKE_CLAUDE_VERSION,
          timestamp: new Date().toISOString(),
          message: {
            role: 'assistant',
            model: '<synthetic>',
            stop_reason: 'stop_sequence',
            content: [{ type: 'text', text: line }]
          },
          error: 'rate_limit',
          isApiErrorMessage: true,
          apiErrorStatus: 429,
          cwd
        }
      ])
      fireHook('stopFailure', {
        transcript_path: transcript,
        cwd,
        hook_event_name: 'StopFailure',
        error: 'rate_limit',
        last_assistant_message: line
      })
      process.stdout.write(`[fake-claude] ${line}\r\n> `)
    }, BUSY_TICK_MS)
    return
  }
  // CC§1 CC§13
  if (text === '/hold' || text === '/hold-before-any-text') {
    fireHook('prompt', { hook_event_name: 'UserPromptSubmit' })
    append([{ type: 'user', message: { role: 'user', content: text }, cwd }])
    process.stdout.write('[fake-claude] holding the turn until Esc\r\n')
    turnHeld = true
    return void keysOnTheDialog(() => undefined, {
      shownState: 'state=working',
      escEndsTheTurn: true
    }).then(() => {
      turnHeld = false
      if (text === '/hold') interruptTheTurn()
      else escStoppedTheTurn()
    })
  }
  if (text.startsWith('/answer ')) {
    const question = text.slice('/answer '.length)
    fireHook('prompt', { hook_event_name: 'UserPromptSubmit' })
    append([
      { type: 'user', message: { role: 'user', content: question }, cwd },
      {
        type: 'assistant',
        timestamp: new Date().toISOString(),
        message: { role: 'assistant', content: [{ type: 'text', text: `Answer to: ${question}` }] },
        cwd
      }
    ])
    fireHook('stop', { hook_event_name: 'Stop' })
    process.stdout.write(`[fake-claude] answered: ${question}\r\n> `)
    return
  }
  if (text.startsWith('/long ')) {
    const lines = Number(text.slice('/long '.length)) || 1
    fireHook('prompt', { hook_event_name: 'UserPromptSubmit' })
    const reply = Array.from({ length: lines }, (_, i) => `line ${i + 1}`).join('\n')
    append([
      { type: 'user', message: { role: 'user', content: text }, cwd },
      {
        type: 'assistant',
        timestamp: new Date().toISOString(),
        message: { role: 'assistant', content: [{ type: 'text', text: reply }] },
        cwd
      }
    ])
    fireHook('stop', { hook_event_name: 'Stop' })
    process.stdout.write(`[fake-claude] wrote ${lines} lines\r\n> `)
    return
  }
  // CC§8
  if (text.startsWith('/loop ') || text === '/loop-stop') {
    const prompt = text === '/loop-stop' ? '' : text
    fireHook('prompt', { hook_event_name: 'UserPromptSubmit' })
    append([
      { type: 'user', message: { role: 'user', content: text }, cwd },
      {
        type: 'assistant',
        timestamp: new Date().toISOString(),
        message: {
          role: 'assistant',
          content: [
            { type: 'tool_use', name: 'ScheduleWakeup', input: { prompt } },
            { type: 'text', text: prompt ? 'Wakeup scheduled' : 'Loop stopped' }
          ]
        },
        cwd
      }
    ])
    fireHook('stop', {
      hook_event_name: 'Stop',
      background_tasks: [],
      session_crons: prompt
        ? [{ id: '8044b6e3', schedule: '4 15 * * *', recurring: false, prompt }]
        : []
    })
    process.stdout.write(`[fake-claude] ${prompt ? 'loop scheduled' : 'loop stopped'}\r\n> `)
    return
  }
  // CC§14
  const ask = async (...asked) => {
    dialogOnScreen = true
    try {
      return await askOnce(...asked)
    } finally {
      takeWhatWaitedForItsTurn()
    }
  }
  const askOnce = async (
    name,
    input,
    allowed,
    keyed,
    dialogKeys = (key) => key,
    toolUseResult = () => undefined,
    {
      call = { name, input },
      beforeItsStop = async () => {},
      shownState,
      suggestions,
      asksForAtLeastMs = 0
    } = {}
  ) => {
    const toolUseId = `toolu_ask_${Date.now()}`
    fireHook('prompt', {
      hook_event_name: 'UserPromptSubmit',
      ...(peerMessage !== undefined && { prompt: peerMessage })
    })
    const showFirst = path.join(home, 'fake-claude-open-before-ask')
    if (fs.existsSync(showFirst)) {
      const target = fs.readFileSync(showFirst, 'utf8').trim()
      fs.unlinkSync(showFirst)
      await new Promise((shown) =>
        cp.execFile('koloft', ['open', target], { cwd, env: process.env }, (e, out, err) => {
          process.stdout.write(`${out}${err}`.replace(/\r?\n/g, '\r\n'))
          shown()
        })
      )
    }
    append([
      { type: 'user', message: { role: 'user', content: text }, cwd },
      {
        type: 'assistant',
        timestamp: new Date().toISOString(),
        message: {
          role: 'assistant',
          content: [{ type: 'tool_use', id: toolUseId, ...call }]
        },
        cwd
      }
    ])
    process.stdout.write(`[fake-claude] asking: ${name}\r\n`)
    const askedLongEnough = new Promise((over) => setTimeout(over, asksForAtLeastMs))
    const key = keysOnTheDialog(dialogKeys, {
      shownState,
      escEndsTheTurn: name === 'Bash' || name === 'AskUserQuestion',
      rows: [
        input.questions?.[0].question ?? input.command ?? input.plan,
        ...(input.questions?.[0].options.map((o) => o.label) ?? ['Yes', 'No']).map(
          (label, i) => `${i + 1}. ${label}`
        )
      ]
    })
    const thisDialog = dialogKey
    // CC§14
    setTimeout(() => {
      if (dialogKey === thisDialog)
        fireHook('notify', {
          hook_event_name: 'Notification',
          message: `Claude needs your permission to use ${name}`
        })
    }, NOTIFICATION_TRAILS_AN_UNANSWERED_DIALOG_MS)
    const first = await Promise.race([
      fireWaitingHook('ask', {
        transcript_path: transcript,
        cwd,
        permission_mode: argVal('--permission-mode') || 'default',
        hook_event_name: 'PermissionRequest',
        tool_name: name,
        tool_input: input,
        permission_suggestions: suggestions
      }).then(async (out) => {
        await askedLongEnough
        return { out }
      }),
      key.then((pressed) => ({ pressed }))
    ])
    let decision = {}
    try {
      decision = JSON.parse(first.out).hookSpecificOutput.decision
    } catch {}
    const hookAnswered = decision.behavior === 'allow' || decision.behavior === 'deny'
    if (hookAnswered && dialogKey === thisDialog) {
      dialogKey = null
      messageBox?.closeDialog()
      reportState('state=working')
    }
    let picked
    if ('pressed' in first) {
      // CC§14
      const aNo = first.pressed === INTERRUPTED || (name === 'Bash' && first.pressed !== '1')
      if (aNo) endWaitingHooks()
      if (first.pressed === INTERRUPTED) return interruptTheTurn(toolUseId)
      picked = await keyed(first.pressed)
    } else if (decision.behavior === 'allow') picked = allowed(decision.updatedInput)
    else if (decision.behavior === 'deny') picked = `Denied: ${decision.message}`
    else {
      process.stdout.write('[fake-claude] dialog on screen: press a key\r\n')
      const pressed = await key
      if (pressed === INTERRUPTED) return interruptTheTurn(toolUseId)
      picked = await keyed(pressed)
    }
    append([
      {
        type: 'user',
        timestamp: new Date().toISOString(),
        message: {
          role: 'user',
          content: [{ type: 'tool_result', tool_use_id: toolUseId, content: picked }]
        },
        toolUseResult: toolUseResult(),
        cwd
      },
      {
        type: 'assistant',
        timestamp: new Date().toISOString(),
        message: { role: 'assistant', content: [{ type: 'text', text: picked }] },
        cwd
      }
    ])
    await beforeItsStop()
    fireHook('stop', { hook_event_name: 'Stop' })
    process.stdout.write(`[fake-claude] ${picked}\r\n> `)
  }
  if (text.startsWith('/ask ')) {
    const questions = text
      .slice('/ask '.length)
      .split('||')
      .map((part) => {
        const [question, ...labels] = part.split('|')
        const multiSelect = question.startsWith('+')
        return { question: multiSelect ? question.slice(1) : question, labels, multiSelect }
      })
    const input = {
      questions: questions.map((q) => ({
        question: q.question,
        header: 'Pick',
        options: q.labels.map((label) => ({ label, description: `The ${label} one` })),
        multiSelect: q.multiSelect
      }))
    }
    let answers
    const picked = (given) => {
      answers = given
      return `Picked: ${Object.values(given).join(', ')}`
    }
    return ask(
      'AskUserQuestion',
      input,
      (updated) => picked(updated.answers),
      (given) => picked(Object.fromEntries(questions.map((q, i) => [q.question, given[i]]))),
      questionDialogKeys(questions),
      () => answers && { ...input, answers, annotations: {} }
    )
  }
  // CC§8
  if (text.startsWith('/mcp-sign-in ')) {
    const server = text.slice('/mcp-sign-in '.length)
    const question = `MCP server "${server}" needs you to sign in to use this tool. Sign in now?`
    const labels = ['Not now', 'Sign in with browser']
    const signedIn = async ([label]) => {
      if (label === labels[0]) return 'Not signed in'
      dialogOnScreen = false
      await untilExists(path.join(home, 'go-signed-in'))
      return 'Signed in and searched'
    }
    return ask(
      'AskUserQuestion',
      {
        questions: [{ question, header: 'MCP', options: labels.map((label) => ({ label })) }],
        metadata: { source: 'mcp_step_up_reauth' }
      },
      () => 'Answered by its hook',
      signedIn,
      questionDialogKeys([{ question, labels, multiSelect: false }]),
      () => undefined,
      {
        call: { name: `mcp__${server}__search`, input: {} },
        beforeItsStop: () => untilExists(path.join(home, 'go-stop'))
      }
    )
  }
  if (text.startsWith('/bash ')) {
    const command = text.slice('/bash '.length)
    const moves = command.startsWith('mv ')
    const ran = `Ran: ${command}`
    const allowed = () => {
      if (moves) cp.execFileSync('/bin/sh', ['-c', command], { cwd })
      return ran
    }
    const runs = async () => {
      if (command.startsWith('slow ')) {
        dialogOnScreen = false
        process.stdout.write(`[fake-claude] running: ${command}\r\n`)
        await untilExists(path.join(home, 'go-run'))
      }
      return allowed()
    }
    return ask(
      'Bash',
      { command, description: 'A command' },
      allowed,
      (key) => (key === '1' ? runs() : `Denied: key ${JSON.stringify(key)}`),
      undefined,
      undefined,
      // CC§14
      {
        shownState: `state=blocked:kind=permission:msg=${Buffer.from(`approve Bash: ${command}`).toString('base64')}`,
        suggestions: [
          {
            type: 'addRules',
            rules: [{ toolName: 'Bash', ruleContent: command }],
            behavior: 'allow',
            destination: 'localSettings'
          }
        ],
        asksForAtLeastMs: moves ? A_MOVE_ASKS_LONG_ENOUGH_FOR_KOLOFT_TO_SHOW_IT_MS : 0
      }
    )
  }
  if (text.startsWith('/plan ')) {
    const approved = () => 'Plan approved'
    return ask('ExitPlanMode', { plan: text.slice('/plan '.length) }, approved, approved, (key) =>
      key.includes(BACK_A_TAB) ? key : undefined
    )
  }
  // CC§8 CC§14
  if (text.startsWith('/helpers ')) {
    const asks = text
      .slice('/helpers '.length)
      .split('||')
      .map((command, i) => ({
        tool: 'Bash',
        input: { command, description: 'A command' },
        subject: command,
        words: `approve Bash: ${command}`,
        agentId: `ahelper${i + 1}_e2e`
      }))
    for (const { agentId: id, subject: description } of asks)
      backgroundStillRunning.set(id, { id, type: 'subagent', status: 'running', description })
    const stop = () =>
      fireHook('stop', {
        hook_event_name: 'Stop',
        background_tasks: [...backgroundStillRunning.values()]
      })
    fireHook('prompt', { hook_event_name: 'UserPromptSubmit' })
    append([
      { type: 'user', message: { role: 'user', content: text }, cwd },
      {
        type: 'assistant',
        message: { role: 'assistant', content: [{ type: 'text', text: 'Started the helpers' }] },
        cwd
      }
    ])
    stop()
    return askAllAtOnce(asks, ([{ agentId, subject }]) => {
      backgroundStillRunning.delete(agentId)
      beginTurn()
      fireHook('prompt', {
        hook_event_name: 'UserPromptSubmit',
        prompt: taskNotification(agentId, `toolu_${agentId}`, 'completed', subject)
      })
      stop()
    })
  }
  // CC§14
  if (text.startsWith('/reads ')) {
    const asks = text
      .slice('/reads '.length)
      .split('||')
      .map((file, i) => ({
        tool: 'Read',
        input: { file_path: file },
        subject: file,
        words: `approve Read: ${file}`,
        toolUseId: `toolu_read_${Date.now()}_${i}`
      }))
    fireHook('prompt', { hook_event_name: 'UserPromptSubmit' })
    append([
      { type: 'user', message: { role: 'user', content: text }, cwd },
      {
        type: 'assistant',
        message: {
          role: 'assistant',
          content: asks.map(({ tool: name, input, toolUseId: id }) => ({
            type: 'tool_use',
            id,
            name,
            input
          }))
        },
        cwd
      }
    ])
    return askAllAtOnce(asks, ([{ toolUseId }], ran, waiting) => {
      if (!ran) return interruptTheTurn(toolUseId)
      append([
        {
          type: 'user',
          message: {
            role: 'user',
            content: [{ type: 'tool_result', tool_use_id: toolUseId, content: 'read' }]
          },
          cwd
        }
      ])
      if (!waiting.length) fireHook('stop', { hook_event_name: 'Stop' })
    })
  }
  if (text === '/need-approval') {
    fireHook('notify', {
      hook_event_name: 'Notification',
      message: 'Claude needs your permission to use Bash'
    })
    process.stdout.write('[fake-claude] awaiting approval\r\n> ')
    return
  }
  if (!text) return void process.stdout.write('> ')
  const context = hookContext(
    fireHook('prompt', { hook_event_name: 'UserPromptSubmit', prompt: text })
  )
  const meta = usageMeta()
  append([
    { type: 'user', message: { role: 'user', content: text }, cwd },
    ...context,
    {
      type: 'assistant',
      version: FAKE_CLAUDE_VERSION,
      requestId: meta.requestId,
      timestamp: new Date().toISOString(),
      message: {
        role: 'assistant',
        id: meta.id,
        model: meta.model,
        content: [{ type: 'tool_use', name: 'Read', input: { file_path: text } }],
        usage: meta.usage
      },
      cwd
    }
  ])
  fireHook('stop', { hook_event_name: 'Stop' })
  if (!fs.existsSync(cwd) || fs.existsSync(promptCacheFile))
    renderStatuslineWithoutBlockingSessionStart()
  process.stdout.write(`[fake-claude] handled: ${text}\r\n> `)
}
// CC§1 CC§12
function shutdownBySignal(_signal, signalNumber) {
  process.stdout.write(`\r\nResume this session with:\r\nclaude --resume ${sessionId}\r\n`)
  shutdown('other', 128 + signalNumber)
}
process.on('SIGTERM', shutdownBySignal)
process.on('SIGHUP', shutdownBySignal)
process.on('SIGWINCH', () => {
  process.stdout.write(`[fake-claude] winch ${process.stdout.columns}x${process.stdout.rows}\r\n> `)
})
