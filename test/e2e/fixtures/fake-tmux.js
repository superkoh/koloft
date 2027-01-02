#!/usr/bin/env node
const fs = require('fs')
const path = require('path')
const cp = require('child_process')

const STATE = process.env.KOLOFT_FAKE_SSH_STATE
const aliveDir = path.join(STATE, 'alive')
const ioDir = path.join(STATE, 'io')
fs.mkdirSync(aliveDir, { recursive: true })
fs.mkdirSync(ioDir, { recursive: true })

const raw = process.argv.slice(2)
fs.appendFileSync(path.join(STATE, 'tmux-log'), JSON.stringify(raw) + '\n')
let verb = null
const rest = []
for (let i = 0; i < raw.length; i++) {
  const a = raw[i]
  if (a === '-L' || a === '-f') {
    i++
    continue
  }
  if (a === '-u') continue
  if (!verb) verb = a
  else rest.push(a)
}
const flagVal = (f) => {
  const i = rest.indexOf(f)
  return i >= 0 ? rest[i + 1] : undefined
}
const sessionNamedExactly = () => flagVal('-t').replace(/^=(.*):$/, '$1')

const openFifoNeverSeeingEof = (fifo) => fs.openSync(fifo, fs.constants.O_RDWR)

const DCS_OPEN = '\x1bPtmux;'
const WHOLE_DCS = /^\x1bPtmux;(?:[^\x1b]|\x1b\x1b)*\x1b\\/
const DCS = /\x1bPtmux;((?:[^\x1b]|\x1b\x1b)*)\x1b\\/g

const aliveFile = (name) => path.join(aliveDir, name)
const envFile = (name) => path.join(STATE, `tmux-env-${name}.json`)
function sessionEnv(name) {
  try {
    return JSON.parse(fs.readFileSync(envFile(name), 'utf8'))
  } catch {
    return {}
  }
}
const fifoPath = (io) => path.join(ioDir, `${io}.in`)
const outPath = (io) => path.join(ioDir, `${io}.out`)
const clientsDir = path.join(STATE, 'tmux-clients')
fs.mkdirSync(clientsDir, { recursive: true })
const rawPaneMark = (io) => path.join(ioDir, `${io}.raw`)

function recordOf(name) {
  try {
    const rec = JSON.parse(fs.readFileSync(aliveFile(name), 'utf8'))
    return { pid: Number(rec.pid), io: String(rec.io), cmd: String(rec.cmd ?? '') }
  } catch {
    return null
  }
}
const startCommandAsTmuxQuotesIt = ({ cmd }) => `"${cmd.replace(/["\\$]/g, '\\$&')}"`
function pidOf(name) {
  return recordOf(name)?.pid ?? 0
}
function alive(pid) {
  if (!pid) return false
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

function attach(name, paneJustStarted = false) {
  const rec = recordOf(name)
  const pid = rec?.pid ?? 0
  const io = rec?.io ?? name
  if (!alive(pid)) {
    try {
      fs.unlinkSync(aliveFile(name))
    } catch {}
    process.exit(1)
  }
  fs.writeFileSync(path.join(clientsDir, `${io}.${process.pid}`), '')
  const wfd = openFifoNeverSeeingEof(fifoPath(io))
  // PLATFORM§83
  process.stdout.write('\x1b[?1h\x1b=')
  process.on('exit', () => process.stdout.write('\x1b[?1l\x1b>'))
  const anotherClientAttached = () => process.exit(0)
  process.on('SIGUSR2', anotherClientAttached)
  const cursorKeysInNormalMode = (d) =>
    Buffer.from(d.toString('latin1').replace(/\x1bO([A-DHF])/g, '\x1b[$1'), 'latin1')
  process.stdin.on('data', (d) => {
    try {
      fs.writeSync(wfd, cursorKeysInNormalMode(d))
    } catch {}
  })
  process.stdin.resume()
  // PLATFORM§35
  const keysAtOnceOnceThePaneIsRaw = () => {
    if (!process.stdin.isTTY) return
    const raw = fs.existsSync(rawPaneMark(io))
    if (raw !== process.stdin.isRaw) process.stdin.setRawMode(raw)
  }
  keysAtOnceOnceThePaneIsRaw()

  let off = 0
  let held = ''
  const pump = (attached) => {
    keysAtOnceOnceThePaneIsRaw()
    try {
      const size = fs.statSync(outPath(io)).size
      if (size <= off) return
      const buf = Buffer.alloc(size - off)
      const fd = fs.openSync(outPath(io), 'r')
      fs.readSync(fd, buf, 0, buf.length, off)
      fs.closeSync(fd)
      off = size
      process.stdout.write(passThrough(buf, attached))
    } catch {}
  }
  // PLATFORM§35
  const passThrough = (buf, attached) => {
    let text = held + buf.toString('latin1')
    held = ''
    const open = text.lastIndexOf(DCS_OPEN)
    if (open >= 0 && !WHOLE_DCS.test(text.slice(open))) {
      held = text.slice(open)
      text = text.slice(0, open)
    }
    const passes = attached && !fs.existsSync(path.join(STATE, 'no-passthrough'))
    text = text.replace(DCS, (_, inner) => (passes ? inner.replace(/\x1b\x1b/g, '\x1b') : ''))
    return Buffer.from(text, 'latin1')
  }
  // PLATFORM§35
  pump(paneJustStarted)
  setInterval(() => pump(true), 80)
  setInterval(() => {
    if (alive(pid)) return
    pump(true)
    try {
      fs.unlinkSync(aliveFile(name))
    } catch {}
    setTimeout(() => process.exit(0), 150)
  }, 200)
}

// PLATFORM§35
const buffersDir = path.join(STATE, 'tmux-buffers')
const KEYS = { Enter: '\r', Escape: '\x1b' }
const PASTE_MARKS_ASKED_FOR = '\x1b[?2004h'
const PASTE_MARKS_NO_LONGER_ASKED_FOR = '\x1b[?2004l'
const paneIo = (args) => {
  const pane = args[args.indexOf('-t') + 1]
  if (args.includes('-t') && pane === process.env.TMUX_PANE) return process.env.KOLOFT_FAKE_TMUX_IO
  process.stderr.write(`can't find pane: ${pane}\n`)
  process.exit(1)
}
const typeInto = (io, text) => fs.writeFileSync(openFifoNeverSeeingEof(fifoPath(io)), text)
const asksForPasteMarks = (io) => {
  const drawn = fs.readFileSync(outPath(io), 'latin1')
  return (
    drawn.lastIndexOf(PASTE_MARKS_ASKED_FOR) > drawn.lastIndexOf(PASTE_MARKS_NO_LONGER_ASKED_FOR)
  )
}
const bufferNamedIn = (args) => path.join(buffersDir, args[args.indexOf('-b') + 1])
const TYPES_INTO_A_PANE = {
  'load-buffer': (args) => {
    fs.mkdirSync(buffersDir, { recursive: true })
    fs.copyFileSync(args[args.length - 1], bufferNamedIn(args))
  },
  'paste-buffer': (args) => {
    const io = paneIo(args)
    const held = fs.readFileSync(bufferNamedIn(args), 'utf8')
    const text = args.includes('-r') ? held : held.replace(/\n/g, '\r')
    typeInto(io, args.includes('-p') && asksForPasteMarks(io) ? `\x1b[200~${text}\x1b[201~` : text)
    if (args.includes('-d')) fs.rmSync(bufferNamedIn(args))
  },
  'send-keys': (args) => {
    const io = paneIo(args)
    for (const key of args.slice(args.indexOf('-t') + 2)) {
      if (!(key in KEYS)) throw new Error(`the stand-in tmux knows no key ${key}`)
      typeInto(io, KEYS[key])
    }
  }
}
const commandsOfThisCall = () => {
  const commands = [[]]
  for (const word of [verb, ...rest])
    if (word === ';') commands.push([])
    else commands.at(-1).push(word)
  return commands
}

const startedForTheNextAttach = (name) => path.join(STATE, `tmux-started-${name}`)

if (verb in TYPES_INTO_A_PANE) {
  for (const [command, ...args] of commandsOfThisCall()) TYPES_INTO_A_PANE[command](args)
  process.exit(0)
} else if (verb === 'new-session') {
  const name = flagVal('-s')
  const cmd = rest[rest.length - 1]
  const paneJustStarted = !alive(pidOf(name))
  const detached = rest.includes('-d')
  if (detached && !paneJustStarted) {
    process.stderr.write(`duplicate session: ${name}\n`)
    process.exit(1)
  }
  if (paneJustStarted) {
    const io = name
    const fifo = fifoPath(io)
    try {
      fs.unlinkSync(fifo)
    } catch {}
    cp.execFileSync('mkfifo', [fifo])
    fs.writeFileSync(outPath(io), '')
    fs.rmSync(rawPaneMark(io), { force: true })
    const inFd = openFifoNeverSeeingEof(fifo)
    const outFd = fs.openSync(outPath(io), 'a')
    const cmdSurvivingHangup = `trap "" HUP; ${cmd}`
    const child = cp.spawn('sh', ['-c', cmdSurvivingHangup], {
      detached: true,
      stdio: [inFd, outFd, outFd],
      cwd: process.cwd(),
      // PLATFORM§35
      env: {
        ...process.env,
        TMUX: `${ioDir}/${io}.sock,0,0`,
        TMUX_PANE: '%0',
        KOLOFT_FAKE_TMUX_IO: io,
        KOLOFT_FAKE_TMUX_RAW_MARK: rawPaneMark(io)
      }
    })
    child.unref()
    fs.writeFileSync(aliveFile(name), JSON.stringify({ pid: child.pid, io, cmd }))
  }
  if (detached) {
    fs.writeFileSync(startedForTheNextAttach(name), '')
    if (rest.includes('-P')) process.stdout.write(name + '\n')
    process.exit(0)
  }
  attach(name, paneJustStarted)
} else if (verb === 'attach') {
  const name = flagVal('-t').replace(/^=/, '')
  const justStarted = fs.existsSync(startedForTheNextAttach(name))
  fs.rmSync(startedForTheNextAttach(name), { force: true })
  attach(name, justStarted)
} else if (verb === 'list-clients') {
  const name = flagVal('-t')
  const rec = recordOf(name)
  if (!rec || !alive(rec.pid)) {
    process.stderr.write(`can't find session: ${name}\n`)
    process.exit(1)
  }
  for (const client of fs.readdirSync(clientsDir)) {
    const [io, pid] = client.split('.')
    if (io === rec.io && alive(Number(pid))) process.stdout.write(`client-${pid}: ${name}\n`)
  }
  process.exit(0)
} else if (verb === 'ls') {
  for (const name of fs.readdirSync(aliveDir)) {
    if (alive(pidOf(name))) process.stdout.write(name + '\n')
    else
      try {
        fs.unlinkSync(aliveFile(name))
      } catch {}
  }
  process.exit(0)
} else if (verb === 'list-panes' && flagVal('-F') === '#{session_name} #{pane_start_command}') {
  // PLATFORM§35
  for (const name of fs.readdirSync(aliveDir)) {
    const rec = recordOf(name)
    if (rec && alive(rec.pid)) process.stdout.write(`${name} ${startCommandAsTmuxQuotesIt(rec)}\n`)
  }
  process.exit(0)
} else if (verb === 'list-panes' && rest.includes('#{pane_start_command}')) {
  // PLATFORM§35
  const name = sessionNamedExactly()
  const rec = recordOf(name)
  if (!rec || !alive(rec.pid)) {
    process.stderr.write(`can't find session: ${name}\n`)
    process.exit(1)
  }
  process.stdout.write(`${startCommandAsTmuxQuotesIt(rec)}\n`)
  process.exit(0)
} else if (verb === 'list-panes' && rest.includes('-a')) {
  for (const name of fs.readdirSync(aliveDir)) {
    const pid = pidOf(name)
    if (alive(pid)) process.stdout.write(`${pid} ${name}\n`)
  }
  process.exit(0)
} else if (verb === 'list-panes') {
  const pid = pidOf(sessionNamedExactly())
  if (!alive(pid)) process.exit(1)
  process.stdout.write(pid + '\n')
  process.exit(0)
} else if (verb === 'display-message' || verb === 'display') {
  const io = process.env.KOLOFT_FAKE_TMUX_IO
  const me = fs.readdirSync(aliveDir).find((n) => (io ? recordOf(n)?.io === io : false)) ?? ''
  const last = rest[rest.length - 1]
  const format = last && !last.startsWith('-') ? last : '#S'
  const shown = format
    .replace(/#S|#\{session_name\}/g, me)
    .replace(/#\{window_id\}/g, '@0')
    .replace(/#\{pane_id\}/g, '%0')
  process.stdout.write((me ? shown : '') + '\n')
  process.exit(0)
} else if (verb === 'rename-session') {
  const to = rest[rest.length - 1]
  const io = process.env.KOLOFT_FAKE_TMUX_IO
  const from = fs
    .readdirSync(aliveDir)
    .find((n) => (io ? recordOf(n)?.io === io : n === flagVal('-t')))
  if (from && to && from !== to) {
    fs.renameSync(aliveFile(from), aliveFile(to))
    if (fs.existsSync(envFile(from))) fs.renameSync(envFile(from), envFile(to))
  }
  process.exit(0)
} else if (verb === 'source-file') {
  for (const line of fs.readFileSync(rest[rest.length - 1], 'utf8').split('\n')) {
    const [, name, key, quoted, plain] =
      /^set-environment -t (\S+) (\S+) (?:"([^"]*)"|(\S+))$/.exec(line) ?? []
    if (!name) continue
    fs.writeFileSync(envFile(name), JSON.stringify({ ...sessionEnv(name), [key]: quoted ?? plain }))
  }
  process.exit(0)
} else if (verb === 'show-environment') {
  const key = rest[rest.length - 1]
  const value = sessionEnv(flagVal('-t'))[key]
  if (value === undefined) process.exit(1)
  process.stdout.write(`${key}=${value}\n`)
  process.exit(0)
} else if (verb === 'has-session') {
  process.exit(alive(pidOf(flagVal('-t').replace(/^=/, ''))) ? 0 : 1)
} else if (verb === 'kill-session') {
  const name = flagVal('-t')
  const pid = pidOf(name)
  const running = alive(pid)
  if (running) {
    try {
      process.kill(-pid, 'SIGTERM')
    } catch {}
    cp.spawnSync('sleep', ['0.5'])
    if (alive(pid))
      try {
        process.kill(-pid, 'SIGKILL')
      } catch {}
  }
  try {
    fs.unlinkSync(aliveFile(name))
  } catch {}
  // PLATFORM§35
  if (!running) process.stderr.write(`can't find session: ${name}\n`)
  process.exit(running ? 0 : 1)
} else {
  process.exit(0)
}
