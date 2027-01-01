import { describe, it, expect, afterAll, beforeEach, afterEach, vi } from 'vitest'
import { execFileSync } from 'child_process'
import fs from 'fs'
import os from 'os'
import path from 'path'

import { once } from 'events'
import { PassThrough } from 'stream'
import {
  answerStreamOf,
  backgroundOptions,
  defaultControlDir,
  ensureControlDir,
  listenOverSsh,
  needsSignIn,
  problemOf,
  runSsh,
  runSshBytes,
  sshOptions,
  writeToMachineSocket
} from '../../src/main/remote/ssh'
import { remoteAnswerCommand, remoteShCommand } from '../../src/main/remote/install'
import { CONNECTION_FULL_NOTICE } from '@shared/types'
import { THIS_TEST_RUNS } from './helpers/endsWithThisTest'
import { A_STARTED_PROCESS_ACTS_ON_A_BUSY_MACHINE_WITHIN } from './helpers/busyMachine'

const UNIX_SOCKET_PATH_MAX_BYTES = 104

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'koloft-ssh-'))
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }))

describe('remote ssh options', () => {
  // PLATFORM§33
  it('U-SSH-1: creates the control folder ssh will not create for itself, private to this user', () => {
    const dir = path.join(tmp, 'ctl')
    ensureControlDir(dir)
    expect(fs.existsSync(dir)).toBe(true)
    expect(fs.statSync(dir).mode & 0o777).toBe(0o700)
  })

  it('tightens an existing world-readable folder instead of leaving it open', () => {
    const dir = path.join(tmp, 'loose')
    fs.mkdirSync(dir, { mode: 0o755 })
    ensureControlDir(dir)
    expect(fs.statSync(dir).mode & 0o777).toBe(0o700)
  })

  it('points every command at a socket inside that folder', () => {
    const dir = path.join(tmp, 'ctl')
    const opts = sshOptions(dir, false)
    expect(opts).toContain(`ControlPath=${dir}/%C`)
    expect(opts).toContain('ControlMaster=auto')
    expect(opts).toContain('ControlPersist=yes')
  })

  it('only a background command carries BatchMode — the tab shell must still be able to ask', () => {
    expect(sshOptions('/tmp/x', true)).toContain('BatchMode=yes')
    expect(sshOptions('/tmp/x', false)).not.toContain('BatchMode=yes')
  })

  it('the default folder is short and per-user', () => {
    expect(defaultControlDir()).toMatch(/^\/tmp\/koloft-\d+$/)
    // PLATFORM§3
    expect(`${defaultControlDir()}/%C`.length).toBeLessThan(UNIX_SOCKET_PATH_MAX_BYTES)
  })
})

// PLATFORM§33
describe("a user's ~/.ssh/config cannot turn Koloft's commands into something else", () => {
  const resolved = (args: string[]): string => {
    const config = path.join(tmp, 'user-config')
    fs.writeFileSync(config, 'Host *\n  RemoteCommand tmux attach\n  RequestTTY force\n')
    return execFileSync('/usr/bin/ssh', ['-G', '-F', config, ...args, 'devbox'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore']
    })
  }

  it('drops a RemoteCommand the config sets, for background commands and tabs alike', () => {
    expect(resolved(sshOptions('/tmp/x', true))).not.toMatch(/^remotecommand /m)
    expect(resolved(sshOptions('/tmp/x', false))).not.toMatch(/^remotecommand /m)
  })

  it('gives no command a terminal unless it asks with -t, so the bytes a tab pushes first arrive intact, while its session still gets one', () => {
    expect(resolved(['-n', ...sshOptions('/tmp/x', true)])).toMatch(/^requesttty false$/m)
    expect(resolved(sshOptions('/tmp/x', false))).toMatch(/^requesttty false$/m)
    expect(resolved(['-tt', ...sshOptions('/tmp/x', false)])).toMatch(/^requesttty force$/m)
    expect(resolved(['-t', ...sshOptions('/tmp/x', false)])).toMatch(/^requesttty true$/m)
  })
})

const bin = path.join(tmp, 'bin')
fs.mkdirSync(bin, { recursive: true })
const fakeSsh = (body: string): void => {
  fs.writeFileSync(path.join(bin, 'ssh'), `#!/bin/sh\n${body}\n`, { mode: 0o755 })
}
const savedPath = process.env.PATH
afterEach(() => (process.env.PATH = savedPath))

describe('when the shared connection to a machine has no room for another command', () => {
  const calls = path.join(tmp, 'spill-calls')
  const sshThat = (body: string): void =>
    fakeSsh(`printf '%s\\n' "$*" >> ${JSON.stringify(calls)}\n${body}`)
  const socketsUsed = (): string[] =>
    fs
      .readFileSync(calls, 'utf8')
      .trim()
      .split('\n')
      .map((l) => /ControlPath=\S+\/(%C\S*)/.exec(l)?.[1] ?? '')
  beforeEach(() => {
    process.env.PATH = `${bin}:/usr/bin:/bin`
    fs.rmSync(calls, { force: true })
  })

  // PLATFORM§33 PLATFORM§34
  it('background commands move to a connection of their own where a login of one’s own works, and back once that one cannot be made: the command that finds out is asked again on the shared one, and only what that one says reads as a sign-in the machine wants', async () => {
    const opts = { controlDir: tmp }
    sshThat(
      'echo "mux_client_request_session: session request failed: Session open refused by peer" >&2'
    )
    await runSsh('full-box', 'true', opts)
    sshThat('exit 0')
    await runSsh('full-box', 'true', opts)
    await runSsh('other-box', 'true', opts)
    sshThat('echo "Permission denied (publickey,password)." >&2; exit 255')
    const askedOnBoth = await runSsh('full-box', 'true', opts)
    await runSsh('full-box', 'true', opts)
    expect(socketsUsed()).toEqual(['%C', '%C-spill', '%C', '%C-spill', '%C', '%C'])
    expect(problemOf(askedOnBoth)).toMatch(/sign in there/)
    expect(needsSignIn(askedOnBoth)).toBe(true)
  })

  // PLATFORM§33
  it.each([0, 1])(
    'a command the full connection refuses, that then runs over a login of its own and itself says "Permission denied", ending with %i, moves the ones after it to a connection of their own',
    async (code) => {
      sshThat(
        `echo "mux_client_request_session: session request failed: Session open refused by peer" >&2; echo koloft-answer-starts-here; echo "cat: secret: Permission denied" >&2; exit ${code}`
      )
      const host = `key-box-ends-with-${code}`
      expect((await runSsh(host, 'cat secret', { controlDir: tmp })).code).toBe(code)
      await runSsh(host, 'true', { controlDir: tmp })
      expect(socketsUsed()).toEqual(['%C', '%C-spill'])
    }
  )

  // PLATFORM§33
  it.each([
    { on: 'the shared connection', socket: '%C', movedOff: false },
    { on: 'the connection of its own', socket: '%C-spill', movedOff: true }
  ])(
    'a command that began on the machine and then lost its link, started on $on, is never run a second time, also when what it said reads as a refusal and a login turned down',
    async ({ socket, movedOff }) => {
      const refusal =
        'echo "mux_client_request_session: session request failed: Session open refused by peer" >&2'
      const host = `began-there-box-${movedOff}`
      sshThat(`${refusal}; exit 255`)
      if (movedOff) await runSsh(host, 'true', { controlDir: tmp })
      fs.rmSync(calls, { force: true })
      sshThat(
        `${refusal}; echo koloft-answer-starts-here; echo pushed; echo "git@github.com: Permission denied (publickey)." >&2; exit 255`
      )
      const pushed = await runSsh(host, 'git push', { controlDir: tmp })
      expect(pushed).toMatchObject({ code: 255, stdout: 'pushed\n' })
      expect(socketsUsed()).toEqual([socket])
    }
  )

  describe('on a machine that wants a password, where a connection of one’s own is turned down', () => {
    const opts = { controlDir: tmp }
    const roomAgain = path.join(tmp, 'room-again')
    const refusedThenTurnedDown =
      'echo "mux_client_request_session: session request failed: Session open refused by peer" >&2; echo "puser@devbox: Permission denied (publickey,password)." >&2; exit 255'
    beforeEach(() => fs.rmSync(roomAgain, { force: true }))

    // PLATFORM§33
    it('a command refused for a moment is asked again and answers, with all it was sent, and it and the ones after it stay on the shared connection', async () => {
      const flag = JSON.stringify(roomAgain)
      sshThat(`[ -f ${flag} ] || { : > ${flag}; ${refusedThenTurnedDown}; }\n/bin/cat`)
      const host = 'password-burst-box'
      const refusedOnce = await runSsh(host, 'cat', { ...opts, input: Buffer.from('sent') })
      expect(refusedOnce).toMatchObject({ code: 0, stdout: 'sent' })
      await runSsh(host, 'true', opts)
      expect(socketsUsed()).toEqual(['%C', '%C', '%C'])
    })

    it('a command refused again and again says too many tabs share one connection, never that the machine wants a sign-in, and the ones after it stay on the shared connection', async () => {
      sshThat(refusedThenTurnedDown)
      const host = 'password-full-box'
      const refused = await runSsh(host, 'true', opts)
      expect(problemOf(refused)).toBe(CONNECTION_FULL_NOTICE)
      expect(needsSignIn(refused)).toBe(false)
      await runSsh(host, 'true', opts)
      expect(new Set(socketsUsed())).toEqual(new Set(['%C']))
    })
  })

  // PLATFORM§33 CC§13
  it("a message for a session's socket on the machine rides whichever connection the machine is on, and never moves it either way, since a socket that is not there gets the very words a full connection gives", async () => {
    const opts = { controlDir: tmp }
    const host = 'socket-box'
    const deliver = (): Promise<void> =>
      writeToMachineSocket(host, '/tmp/session.sock', '{"type":"message"}\n', opts)
    const noSocketThere =
      'echo "Stdio forwarding request failed: Session open refused by peer" >&2; exit 255'
    sshThat(noSocketThere)
    await expect(deliver()).rejects.toThrow()
    sshThat('exit 0')
    await runSsh(host, 'true', opts)
    sshThat(
      'echo "mux_client_request_session: session request failed: Session open refused by peer" >&2; exit 255'
    )
    await runSsh(host, 'true', opts)
    sshThat('exit 0')
    await deliver()
    sshThat(noSocketThere)
    await expect(deliver()).rejects.toThrow()
    sshThat('exit 0')
    await runSsh(host, 'true', opts)
    expect(socketsUsed()).toEqual(['%C', '%C', '%C', '%C-spill', '%C-spill', '%C-spill'])
  })

  describe('a live stream Koloft listens on there', () => {
    const opts = { controlDir: tmp }
    const refusal =
      'echo "mux_client_request_session: session request failed: Session open refused by peer" >&2'
    const breakNow = path.join(tmp, 'stream-break-now')
    beforeEach(() => {
      fs.rmSync(breakNow, { force: true })
      sshThat(
        [
          'case "$*" in',
          `  *move-off*) ${refusal}; exit 255;;`,
          `  *turned-down-listen*) ${refusal}; /bin/sleep 0.2; echo "Permission denied (password)." >&2; exit 255;;`,
          `  *refused-listen*) ${refusal};;`,
          '  *listen*) ;;',
          '  *) exit 0;;',
          'esac',
          "trap 'exit 255' TERM",
          'echo koloft-answer-starts-here',
          'echo listening',
          'case "$*" in',
          '  *drops*) exit 255;;',
          `  *breaks-later*) while [ ! -f ${JSON.stringify(breakNow)} ] && ${THIS_TEST_RUNS}; do /bin/sleep 0.05; done; exit 255;;`,
          'esac',
          `while ${THIS_TEST_RUNS}; do /bin/sleep 0.05; done`
        ].join('\n')
      )
    })
    const nextBackgroundCommandUses = (host: string): string =>
      /ControlPath=\S+\/(%C\S*)/.exec(backgroundOptions(host, tmp).join(' '))?.[1] ?? ''
    const listen = async (
      host: string,
      cmd: string
    ): Promise<{ stop: () => void; ended: Promise<void> }> => {
      let heard!: () => void
      const listening = new Promise<void>((resolve) => (heard = resolve))
      let ended!: () => void
      const end = new Promise<void>((resolve) => (ended = resolve))
      const stop = listenOverSsh(host, cmd, opts, heard, ended)
      await listening
      return { stop, ended: end }
    }

    // PLATFORM§33
    it('one Koloft stops while the machine is on the connection of its own leaves the machine there, though ssh then exits as a broken link does', async () => {
      const host = 'stream-stopped-box'
      await runSsh(host, 'move-off', opts)
      const stream = await listen(host, 'listen-stays')
      stream.stop()
      await stream.ended
      await runSsh(host, 'true', opts)
      expect(socketsUsed()).toEqual(['%C', '%C-spill', '%C-spill'])
    })

    it('one whose link breaks on its own while the machine is on the connection of its own moves the machine back', async () => {
      const host = 'stream-broke-box'
      await runSsh(host, 'move-off', opts)
      const stream = await listen(host, 'listen-drops')
      await stream.ended
      await runSsh(host, 'true', opts)
      expect(socketsUsed()).toEqual(['%C', '%C-spill', '%C'])
    })

    it('one refused by a full shared connection moves the machine to a connection of its own, even when Koloft stops it afterwards', async () => {
      const host = 'stream-turned-away-box'
      const stream = await listen(host, 'refused-listen-stays')
      stream.stop()
      await stream.ended
      await runSsh(host, 'true', opts)
      expect(socketsUsed()).toEqual(['%C', '%C-spill'])
    })

    // PLATFORM§33
    it('one refused by a full shared connection of a machine that wants a password, which turns its own login down a moment later, leaves the machine on the shared connection', async () => {
      const host = 'stream-turned-down-box'
      await new Promise<void>((ended) => {
        listenOverSsh(host, 'turned-down-listen', opts, () => {}, ended)
      })
      expect(nextBackgroundCommandUses(host)).toBe('%C')
    })

    // PLATFORM§33
    it('one refused by a full shared connection that then goes on over a connection of its own moves the machine at once, while it still runs, and its own later break does not move the machine back', async () => {
      const host = 'stream-turned-away-runs-on-box'
      const stream = await listen(host, 'refused-listen-breaks-later')
      await vi.waitFor(
        () => expect(nextBackgroundCommandUses(host)).toBe('%C-spill'),
        A_STARTED_PROCESS_ACTS_ON_A_BUSY_MACHINE_WITHIN
      )
      await runSsh(host, 'true', opts)
      fs.writeFileSync(breakNow, '')
      await stream.ended
      await runSsh(host, 'true', opts)
      expect(socketsUsed()).toEqual(['%C', '%C-spill', '%C-spill'])
    })
  })

  describe('only a command started since the machine last moved can move it again', () => {
    const go = path.join(tmp, 'spill-go')
    const opts = { controlDir: tmp }
    const refusal =
      'echo "mux_client_request_session: session request failed: Session open refused by peer" >&2; exit 255'
    const waitForGo = `while [ ! -f ${JSON.stringify(go)} ] && ${THIS_TEST_RUNS}; do /bin/sleep 0.05; done`
    beforeEach(() => {
      fs.rmSync(go, { force: true })
      sshThat(
        [
          'case "$*" in',
          `  *drops-late*) ${waitForGo}; exit 255;;`,
          `  *refused-late*) ${waitForGo}; ${refusal};;`,
          '  *drops-now*) exit 255;;',
          `  *refused*) ${refusal};;`,
          'esac'
        ].join('\n')
      )
    })
    const started = (calls: number): Promise<void> =>
      vi.waitFor(
        () => expect(socketsUsed()).toHaveLength(calls),
        A_STARTED_PROCESS_ACTS_ON_A_BUSY_MACHINE_WITHIN
      )

    it('one refused late, started on the shared connection before the machine moved off it and back', async () => {
      const late = runSsh('stale-box', 'refused-late', opts)
      await started(1)
      await runSsh('stale-box', 'refused', opts)
      await runSsh('stale-box', 'drops-now', opts)
      fs.writeFileSync(go, '')
      await late
      await runSsh('stale-box', 'true', opts)
      expect(socketsUsed()).toEqual(['%C', '%C', '%C-spill', '%C'])
    })

    it('one started on the shared connection before another was refused there', async () => {
      const late = runSsh('late-on-shared', 'drops-late', opts)
      await runSsh('late-on-shared', 'refused', opts)
      fs.writeFileSync(go, '')
      await late
      await runSsh('late-on-shared', 'true', opts)
      expect(socketsUsed()).toEqual(['%C', '%C', '%C-spill'])
    })

    it('one started on the connection of its own before that one failed and the shared one refused again', async () => {
      await runSsh('late-on-spill', 'refused', opts)
      const late = runSsh('late-on-spill', 'drops-late', opts)
      await started(2)
      await runSsh('late-on-spill', 'drops-now', opts)
      await runSsh('late-on-spill', 'refused', opts)
      fs.writeFileSync(go, '')
      await late
      await runSsh('late-on-spill', 'true', opts)
      expect(socketsUsed()).toEqual(['%C', '%C-spill', '%C-spill', '%C', '%C-spill'])
    })
  })
})

describe('what the sidebar says when a machine cannot be reached', () => {
  it("passes on ssh's own last word, and tells the user how to sign in when ssh needed someone to", () => {
    expect(
      problemOf({
        code: 255,
        stderr: 'ssh: Could not resolve hostname devbx: nodename nor servname\n'
      })
    ).toBe('ssh: Could not resolve hostname devbx: nodename nor servname')
    expect(
      problemOf({ code: 255, stderr: 'kuser@devbox: Permission denied (publickey,password).\n' })
    ).toBe(
      'kuser@devbox: Permission denied (publickey,password). — start a session on this machine and sign in there'
    )
    expect(problemOf({ code: 255, stderr: 'Host key verification failed.\n' })).toMatch(/sign in/)
    expect(problemOf({ code: null, stderr: '' })).toBe('ssh timed out')
  })

  it('names a full shared connection and a shell that prints at login, which ssh itself does not explain', () => {
    expect(
      problemOf({
        code: 255,
        stderr:
          'mux_client_request_session: session request failed: Session open refused by peer\nPermission denied (password).\n'
      })
    ).toMatch(/MaxSessions/)
    // PLATFORM§34
    expect(
      problemOf({ code: 1, stderr: 'rsync(73905): error: unexpected tag 103 (0x6e6f6320)\n' })
    ).toMatch(/prints text when it starts/)
  })

  it.each([
    ['bash', 'bash: line 1: rsync: command not found'],
    ['sh', 'sh: 1: rsync: not found'],
    ['zsh', 'zsh:1: command not found: rsync'],
    ['tcsh', 'rsync: Command not found.'],
    ['fish', 'fish: Unknown command: rsync'],
    ['ksh', 'ksh: rsync: not found'],
    ['mksh', 'mksh: rsync: inaccessible or not found']
  ])(
    'says a machine whose login shell is %s has no rsync and what to do about it, not rsync’s own last word',
    (_shell, itSays) => {
      const said = problemOf({
        code: 12,
        stderr: `${itSays}\nrsync(73905): error: unexpected end of file\n`
      })
      expect(said).toMatch(/has no rsync/)
      expect(said).toMatch(/start a session there/)
      expect(said).not.toContain('unexpected end of file')
    }
  )
})

describe("U-SSH-2: remote command result code is null on a local timeout, 127 for a missing binary, else the command's own", () => {
  beforeEach(() => (process.env.PATH = bin))

  it('a command that outlives the timeout comes back with no exit code', async () => {
    fakeSsh('/bin/sleep 5')
    const r = await runSsh('host', 'true', { controlDir: tmp, timeoutMs: 200 })
    expect(r.code).toBeNull()
  })

  it('a failing command keeps its own exit code and stderr', async () => {
    fakeSsh('echo boom >&2\nexit 3')
    const r = await runSsh('host', 'true', { controlDir: tmp })
    expect(r.code).toBe(3)
    expect(r.stderr).toContain('boom')
  })

  it('an ssh that exits before reading the input it was given keeps its exit code, with no EPIPE thrown', async () => {
    fakeSsh('exit 255')
    const r = await runSsh('host', 'cat', { controlDir: tmp, input: Buffer.alloc(4 * 1024 * 1024) })
    expect(r.code).toBe(255)
  })

  it('a missing ssh binary reads as 127, with the reason in stderr', async () => {
    process.env.PATH = tmp
    const r = await runSsh('host', 'true', { controlDir: tmp })
    expect(r.code).toBe(127)
    expect(r.stderr).toContain('ENOENT')
  })
})

// PLATFORM§33
describe.each(['/bin/bash', '/bin/tcsh'])(
  'a command of a length macOS ssh cannot hand to the shared connection, when the login shell there is %s',
  (loginShell) => {
    const WHAT_THE_CONNECTION_READS_AT_ONCE = 8192
    const FIRST_LENGTH_REFUSED = 8085
    const REFUSAL = 'mm_send_fd: sendmsg(0): Message too long'
    const typed = Buffer.from('\n\0\xff $c \\ first\n\nlast', 'latin1')
    beforeEach(() => {
      process.env.PATH = `${bin}:/usr/bin:/bin`
      fakeSsh(
        [
          'given=/dev/stdin',
          '[ "$1" != -n ] || given=/dev/null',
          'shift $(($# - 1))',
          `if [ $((\${#1} % ${WHAT_THE_CONNECTION_READS_AT_ONCE})) -ge ${FIRST_LENGTH_REFUSED} ]; then echo "${REFUSAL}" >&2; exit 255; fi`,
          `exec ${loginShell} -c "$1" < "$given"`
        ].join('\n')
      )
    })
    const ofLength = (length: number, script: string): string =>
      `${remoteAnswerCommand(script)} `.padEnd(length, 'x')

    it.each(
      [1, 2, 3, 4].map((n) => FIRST_LENGTH_REFUSED + (n - 1) * WHAT_THE_CONNECTION_READS_AT_ONCE)
    )(
      'one of %i bytes still runs, prints what it printed, gets the input it was given or none, and keeps its exit code',
      async (length) => {
        const cmd = ofLength(length, "cat; printf 'it\\ncomplains' >&2; exit 3")
        const fed = await runSshBytes('host', cmd, { controlDir: tmp, input: typed })
        expect(fed).toEqual({ code: 3, stdout: typed, stderr: 'it\ncomplains' })
        const unfed = await runSshBytes('host', cmd, { controlDir: tmp })
        expect(unfed).toEqual({ code: 3, stdout: Buffer.alloc(0), stderr: 'it\ncomplains' })
      }
    )
  }
)

describe('a machine whose shell prints a greeting and a title escape as it starts, before the command ssh hands it', () => {
  const ANSWER = 'PATH=/from/the/script\nkoloft-answer-starts-here\n'
  beforeEach(() => {
    process.env.PATH = `${bin}:/usr/bin:/bin`
    fakeSsh(
      `printf 'Welcome to the box\\n\\033]0;box\\007'\nshift $(($# - 1))\nexec /bin/sh -c "$1"`
    )
  })

  it('an answer Koloft reads comes back exactly as the script printed it, byte for byte', async () => {
    const script = "printf 'PATH=/from/the/script\\nkoloft-answer-starts-here\\n\\000\\377'"
    const r = await runSshBytes('host', remoteAnswerCommand(script), { controlDir: tmp })
    expect(r.stdout).toEqual(Buffer.concat([Buffer.from(ANSWER), Buffer.from([0, 0xff])]))
  })

  it('a read built without the mark loses the greeting too, so a new read cannot forget it', async () => {
    const r = await runSsh('host', remoteShCommand("printf 'README.md\\n'"), { controlDir: tmp })
    expect(r.stdout).toBe('README.md\n')
  })

  it('a command fed input that only reports its exit code gets all its input and keeps its exit code', async () => {
    const r = await runSsh('host', remoteShCommand('cat; exit 3'), {
      controlDir: tmp,
      input: Buffer.from('typed text')
    })
    expect(r).toMatchObject({ code: 3, stdout: 'typed text' })
  })

  it('a live stream loses the greeting too, even a title escape with no newline after it, and gets every line its command printed', async () => {
    const lines: string[] = []
    await new Promise<void>((ended) =>
      listenOverSsh(
        'host',
        remoteShCommand("echo 'hooks changed'; echo 'still here'"),
        { controlDir: tmp },
        (line) => lines.push(line),
        ended
      )
    )
    expect(lines).toEqual(['hooks changed', 'still here'])
  })

  it('a live stream Koloft reads loses the greeting even when the mark comes split across reads, and keeps what follows byte for byte', async () => {
    const stdout = new PassThrough()
    const read = answerStreamOf(remoteAnswerCommand('true'), stdout)
    const got: Buffer[] = []
    read.on('data', (b: Buffer) => got.push(b))
    for (const piece of [
      'Welcome to the box\nkoloft-answer-st',
      'arts-here',
      '\n{"id":1}\n',
      '\0\xff'
    ])
      stdout.write(Buffer.from(piece, 'latin1'))
    stdout.end()
    await once(read, 'end')
    expect(Buffer.concat(got)).toEqual(Buffer.from('{"id":1}\n\0\xff', 'latin1'))
  })

  it('an error on the ssh stdout of a live stream reaches the stream Koloft reads, so it never goes unheard in the main process', async () => {
    const stdout = new PassThrough()
    const read = answerStreamOf(remoteAnswerCommand('true'), stdout)
    const heard = once(read, 'error')
    stdout.destroy(new Error('read ECONNRESET'))
    const [error] = (await heard) as [Error]
    expect(error.message).toBe('read ECONNRESET')
  })
})
