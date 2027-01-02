import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { randomUUID } from 'crypto'
import { spawnSync } from 'child_process'

vi.mock('electron', () => ({
  app: { getPath: () => base, getName: () => 'koloft-dev', isPackaged: false }
}))

import {
  bashEnvFileIn,
  forgetAnOuterKoloftsShell,
  removeOpenShim,
  writeOpenShim,
  type OpenShim
} from '../../src/main/openShimScript'
import { ownedByThisRun } from '../../src/main/leftovers'
import { everyAgentsShimScripts, setupShimAsKoloftDoes } from './helpers/agentShims'
import { LIVE_PID_NOT_OURS_TO_SIGNAL } from './helpers/pidNotOursToSignal'

let base: string
let cwd: string
let recordingRealOpenDir: string
let shim: OpenShim

beforeEach(() => {
  base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'koloft-cxopen-')))
  cwd = path.join(base, 'repo')
  fs.mkdirSync(cwd)
  fs.writeFileSync(path.join(cwd, 'page.html'), '<h1>page</h1>\n')
  fs.writeFileSync(path.join(cwd, 'data.xyz'), 'nope\n')
  recordingRealOpenDir = path.join(base, 'real')
  fs.mkdirSync(recordingRealOpenDir)
  fs.writeFileSync(
    path.join(recordingRealOpenDir, 'open'),
    '#!/usr/bin/env bash\nprintf "%s\\n" "$@" > "$ARGS_OUT"\nexit 0\n',
    { mode: 0o755 }
  )
  shim = writeOpenShim(path.join(base, 'codex-open'), randomUUID(), undefined)
})

afterEach(() => {
  if (fs.existsSync(shim.requestDir)) fs.chmodSync(shim.requestDir, 0o700)
  removeOpenShim(shim)
  fs.rmSync(base, { recursive: true, force: true })
})

function runShim(args: string[]): { stdout: string; drops: unknown[]; realArgs: string[] | null } {
  const argsOut = path.join(base, 'args-out')
  fs.rmSync(argsOut, { force: true })
  const res = spawnSync(path.join(shim.shimDir, 'open'), args, {
    cwd,
    env: {
      PATH: [shim.shimDir, recordingRealOpenDir, '/usr/bin', '/bin'].join(':'),
      PWD: cwd,
      ARGS_OUT: argsOut
    },
    encoding: 'utf8'
  })
  expect(res.status).toBe(0)
  const drops = fs.existsSync(shim.requestDir)
    ? fs
        .readdirSync(shim.requestDir)
        .map((f) => JSON.parse(fs.readFileSync(path.join(shim.requestDir, f), 'utf8')))
    : []
  const realArgs = fs.existsSync(argsOut)
    ? fs.readFileSync(argsOut, 'utf8').split('\n').filter(Boolean)
    : null
  return { stdout: res.stdout, drops, realArgs }
}

describe('Codex open shim', () => {
  it('asks Koloft to show a viewable file, says so on its output, and never runs the real open', () => {
    const { stdout, drops, realArgs } = runShim(['page.html'])
    expect(stdout.trim()).toBe('koloft-open:sent')
    expect(realArgs).toBeNull()
    expect(drops).toEqual([
      expect.objectContaining({ path: path.join(cwd, 'page.html'), url: '', cwd })
    ])
  })

  it('asks Koloft to show an http page the same way', () => {
    const { stdout, drops, realArgs } = runShim(['http://localhost:5173/a'])
    expect(stdout.trim()).toBe('koloft-open:sent')
    expect(realArgs).toBeNull()
    expect(drops).toEqual([expect.objectContaining({ url: 'http://localhost:5173/a', path: '' })])
  })

  it('when the sandbox lets it write nowhere it says it was blocked and still never runs the real open', () => {
    fs.chmodSync(shim.requestDir, 0o555)
    const { stdout, drops, realArgs } = runShim(['page.html'])
    expect(stdout.trim()).toBe('koloft-open:blocked')
    expect(realArgs).toBeNull()
    expect(drops).toEqual([])
  })

  it('passes anything it does not show to the real open, with the exact arguments', () => {
    for (const args of [['data.xyz'], ['-a', 'Safari', 'page.html'], ['missing.html']]) {
      const { stdout, drops, realArgs } = runShim(args)
      expect(realArgs, args.join(' ')).toEqual(args)
      expect(stdout, args.join(' ')).toBe('')
      expect(drops, args.join(' ')).toEqual([])
    }
  })

  it('passes everything to the real open once Koloft has removed the request folder', () => {
    fs.rmSync(shim.requestDir, { recursive: true })
    const { realArgs } = runShim(['page.html'])
    expect(realArgs).toEqual(['page.html'])
  })

  // ADR-0062
  it('while Koloft is away and the tab goes on, passes everything to the real open, and asks Koloft again once the next one is there, one the sandbox lets it send no signal to included', () => {
    const pidFile = path.join(base, 'the-koloft-there-is')
    shim = writeOpenShim(path.join(base, 'codex-open'), randomUUID(), undefined, undefined, pidFile)
    const gone = spawnSync('/usr/bin/true').pid
    for (const left of [undefined, '', gone]) {
      if (left !== undefined) fs.writeFileSync(pidFile, String(left))
      expect(runShim(['page.html'])).toEqual({ stdout: '', drops: [], realArgs: ['page.html'] })
    }
    for (const there of [process.pid, LIVE_PID_NOT_OURS_TO_SIGNAL]) {
      fs.writeFileSync(pidFile, String(there))
      expect(runShim(['page.html'])).toMatchObject({ drops: [{ cwd }], realArgs: null })
      for (const drop of fs.readdirSync(shim.requestDir))
        fs.rmSync(path.join(shim.requestDir, drop))
    }
  })
})

describe('Codex open shim dotfile folder', () => {
  it("puts the shim first in a zsh login shell after the user's own profile has run, from $HOME or from the user's own ZDOTDIR", () => {
    for (const own of ['home', 'zdotdir'] as const) {
      const home = path.join(base, `home-${own}`)
      const userDir = own === 'home' ? home : path.join(base, 'user-zdotdir')
      fs.mkdirSync(userDir, { recursive: true })
      fs.mkdirSync(home, { recursive: true })
      fs.writeFileSync(
        path.join(userDir, '.zprofile'),
        `export PATH="${path.join(base, 'user-bin')}:$PATH"\n`
      )
      const run = writeOpenShim(
        path.join(base, `codex-open-${own}`),
        randomUUID(),
        own === 'zdotdir' ? userDir : undefined
      )
      try {
        const res = spawnSync('/bin/zsh', ['-lc', 'command -v open; printf "%s\\n" "$PATH"'], {
          env: { HOME: home, PATH: '/usr/bin:/bin', ZDOTDIR: run.zdotDir },
          encoding: 'utf8'
        })
        const [openPath, pathLine] = res.stdout.trim().split('\n')
        expect(openPath, own).toBe(path.join(run.shimDir, 'open'))
        expect(pathLine.split(':'), own).toContain(path.join(base, 'user-bin'))
      } finally {
        removeOpenShim(run)
      }
    }
  })

  it("keeps the shim first whatever the user's ~/.zshenv does to ZDOTDIR and however their later files reorder PATH, and runs their files from the folder zsh itself would, with ZDOTDIR as zsh would leave it", () => {
    const cases = [
      { zshenv: 'ZDOTDIR="${ZDOTDIR:-$HOME/.config/zsh}"', dir: '.config/zsh', saw: '.config/zsh' },
      { zshenv: 'unset ZDOTDIR', dir: '', saw: '(unset)' }
    ]
    for (const [i, { zshenv, dir, saw }] of cases.entries()) {
      const home = path.join(base, `home-own-zshenv-${i}`)
      fs.mkdirSync(path.join(home, dir), { recursive: true })
      fs.writeFileSync(path.join(home, '.zshenv'), `${zshenv}\n`)
      fs.writeFileSync(
        path.join(home, dir, '.zprofile'),
        `export PATH="${path.join(base, 'user-bin')}:$PATH"\nexport ZPROFILE_SAW="\${ZDOTDIR-(unset)}"\n`
      )
      fs.writeFileSync(path.join(home, dir, '.zlogin'), 'export PATH="/usr/bin:/bin:$PATH"\n')
      const res = spawnSync(
        '/bin/zsh',
        ['-lc', 'command -v open; printf "%s\\n" "$PATH" "$ZPROFILE_SAW"'],
        { env: { HOME: home, PATH: '/usr/bin:/bin', ZDOTDIR: shim.zdotDir }, encoding: 'utf8' }
      )
      const [openPath, pathLine, zprofileSaw] = res.stdout.trim().split('\n')
      expect(openPath, zshenv).toBe(path.join(shim.shimDir, 'open'))
      expect(pathLine.split(':'), zshenv).toContain(path.join(base, 'user-bin'))
      expect(zprofileSaw, zshenv).toBe(saw === '(unset)' ? saw : path.join(home, saw))
    }
  })

  it("runs the user's own files once, quietly, in a Koloft started from another Koloft's Codex tab, even after that tab has closed", () => {
    const cases = [
      { label: 'no ZDOTDIR', zshenv: '', dir: '' },
      {
        label: 'ZDOTDIR set in ~/.zshenv',
        zshenv: 'ZDOTDIR="${ZDOTDIR:-$HOME/.config/zsh}"',
        dir: '.config/zsh'
      }
    ]
    for (const [i, { label, zshenv, dir }] of cases.entries()) {
      const home = path.join(base, `home-nested-${i}`)
      const ran = path.join(home, 'ran.txt')
      fs.mkdirSync(path.join(home, dir), { recursive: true })
      fs.writeFileSync(path.join(home, '.zshenv'), `echo .zshenv >> ${ran}\n${zshenv}\n`)
      for (const name of ['.zprofile', '.zlogin'])
        fs.writeFileSync(path.join(home, dir, name), `echo ${name} >> ${ran}\n`)
      const loginShell = (zdotDir: string, cmd: string) =>
        spawnSync('/bin/zsh', ['-lc', cmd], {
          env: { HOME: home, PATH: '/usr/bin:/bin', ZDOTDIR: zdotDir },
          encoding: 'utf8'
        })
      const outer = writeOpenShim(
        path.join(base, `outer-${i}`),
        ownedByThisRun(randomUUID()),
        undefined
      )
      const innerEnv: NodeJS.ProcessEnv = {
        ZDOTDIR: loginShell(outer.zdotDir, 'printf %s "$ZDOTDIR"').stdout,
        BASH_ENV: bashEnvFileIn(outer.shimDir)
      }
      forgetAnOuterKoloftsShell(innerEnv)
      expect(innerEnv, label).toStrictEqual({})
      removeOpenShim(outer)
      fs.rmSync(ran, { force: true })
      const inner = writeOpenShim(
        path.join(base, `inner-${i}`),
        ownedByThisRun(randomUUID()),
        innerEnv.ZDOTDIR
      )
      try {
        const res = loginShell(inner.zdotDir, 'command -v open')
        expect(res.stderr, label).toBe('')
        expect(res.stdout.trim(), label).toBe(path.join(inner.shimDir, 'open'))
        expect(fs.readFileSync(ran, 'utf8').split('\n').filter(Boolean), label).toEqual([
          '.zshenv',
          '.zprofile',
          '.zlogin'
        ])
      } finally {
        removeOpenShim(inner)
      }
    }
  })

  it("keeps a ZDOTDIR, BASH_ENV and PATH of the owner's own at start, a folder called shim and one with their own open included, as only an outer Koloft tab's are dropped", () => {
    const ownShim = path.join(base, 'dotfiles', 'shim')
    fs.cpSync(recordingRealOpenDir, ownShim, { recursive: true })
    const own = {
      ZDOTDIR: path.join(base, '.config/zsh'),
      BASH_ENV: path.join(base, '.bashrc'),
      PATH: [
        path.join(base, '2024-tools'),
        ownShim,
        recordingRealOpenDir,
        '/opt/homebrew/bin',
        '/usr/bin',
        '/bin'
      ].join(':')
    }
    const env: NodeJS.ProcessEnv = { ...own }
    forgetAnOuterKoloftsShell(env)
    expect(env).toEqual(own)
  })

  it("takes an outer Koloft Codex tab's shim folder off the PATH it hands on, from zsh or bash, and keeps every other folder in its order", () => {
    const outer = writeOpenShim(
      path.join(base, 'outer-path'),
      ownedByThisRun(randomUUID()),
      undefined
    )
    const home = path.join(base, 'home-outer-path')
    fs.mkdirSync(home)
    const userBin = path.join(base, 'user-bin')
    try {
      const fromZsh = spawnSync('/bin/zsh', ['-lc', 'printf %s "$PATH"'], {
        env: { HOME: home, PATH: `${userBin}:/usr/bin:/bin`, ZDOTDIR: outer.zdotDir },
        encoding: 'utf8'
      }).stdout
      const fromBash = spawnSync('/bin/bash', ['-c', 'printf %s "$PATH"'], {
        env: { HOME: home, PATH: `${userBin}:/usr/bin:/bin`, BASH_ENV: outer.bashEnv },
        // PLATFORM§2
        stdio: ['ignore', 'pipe', 'pipe'],
        encoding: 'utf8'
      }).stdout
      for (const [shell, handedOn] of [
        ['zsh', fromZsh],
        ['bash', fromBash]
      ]) {
        const [first, ...rest] = handedOn.split(':')
        expect(first, shell).toBe(outer.shimDir)
        expect(rest, shell).toEqual(expect.arrayContaining([userBin, '/usr/bin', '/bin']))
        const env: NodeJS.ProcessEnv = { PATH: handedOn }
        forgetAnOuterKoloftsShell(env)
        expect(env.PATH?.split(':'), shell).toEqual(rest)
      }
    } finally {
      removeOpenShim(outer)
    }
  })

  it('takes the shim folder all tabs of an outer Koloft share off the PATH, first or after a folder a profile put ahead of it, and keeps every other folder in its order', () => {
    const { shimDir } = setupShimAsKoloftDoes(
      path.join(base, 'git-requests'),
      path.join(base, 'koloft-gh'),
      everyAgentsShimScripts()
    )
    const [ahead, ...after] = [
      path.join(base, 'user-bin'),
      recordingRealOpenDir,
      '/usr/bin',
      '/bin'
    ]
    for (const handedOn of [
      [shimDir, ahead, ...after],
      [ahead, shimDir, ...after]
    ]) {
      const env: NodeJS.ProcessEnv = { PATH: handedOn.join(':') }
      forgetAnOuterKoloftsShell(env)
      expect(env.PATH?.split(':')).toEqual([ahead, ...after])
    }
  })

  it("gives back the user's own ZDOTDIR and BASH_ENV, letter for letter, when an outer Koloft's tab passes on its own files", () => {
    const users = path.join(base, "it's zsh")
    for (const own of [path.join(base, "it's my env"), '$HOME/own-env', '~/own-env']) {
      const outer = writeOpenShim(
        path.join(base, 'outer-own'),
        ownedByThisRun(randomUUID()),
        users,
        own
      )
      try {
        const env: NodeJS.ProcessEnv = { ZDOTDIR: outer.zdotDir, BASH_ENV: outer.bashEnv }
        forgetAnOuterKoloftsShell(env)
        expect(env).toStrictEqual({ ZDOTDIR: users, BASH_ENV: own })
      } finally {
        removeOpenShim(outer)
      }
    }
  })

  it("lets an older Koloft started from one of its Codex tabs, whose wrapper sources this one's files as the user's, put its own shim first", () => {
    const home = path.join(base, 'home-older-inner')
    const ran = path.join(home, 'ran.txt')
    fs.mkdirSync(home, { recursive: true })
    for (const name of ['.zshenv', '.zprofile', '.zlogin'])
      fs.writeFileSync(path.join(home, name), `echo ${name} >> ${ran}\n`)
    const outer = writeOpenShim(
      path.join(base, 'outer-of-older'),
      ownedByThisRun(randomUUID()),
      undefined
    )
    const olderShim = path.join(base, 'older-inner', ownedByThisRun(randomUUID()))
    const olderZdot = path.join(olderShim, 'zdot')
    fs.mkdirSync(olderZdot, { recursive: true })
    fs.writeFileSync(path.join(olderShim, 'open'), '#!/bin/sh\n', { mode: 0o755 })
    for (const name of ['.zshenv', '.zprofile', '.zshrc', '.zlogin']) {
      const source = `[ -f '${outer.zdotDir}'/${name} ] && . '${outer.zdotDir}'/${name}\n`
      fs.writeFileSync(
        path.join(olderZdot, name),
        name === '.zprofile' ? `${source}export PATH='${olderShim}':"$PATH"\n` : source
      )
    }
    try {
      const res = spawnSync('/bin/zsh', ['-lc', 'command -v open'], {
        env: { HOME: home, PATH: '/usr/bin:/bin', ZDOTDIR: olderZdot },
        encoding: 'utf8'
      })
      expect(res.stderr).toBe('')
      expect(res.stdout.trim()).toBe(path.join(olderShim, 'open'))
      expect(fs.readFileSync(ran, 'utf8').split('\n').filter(Boolean)).toEqual([
        '.zshenv',
        '.zprofile',
        '.zlogin'
      ])
    } finally {
      removeOpenShim(outer)
    }
  })
})

describe('Codex open shim BASH_ENV file', () => {
  function runBash(flag: '-lc' | '-c', home: string, bashEnv: string) {
    return spawnSync(
      '/bin/bash',
      [flag, 'command -v open; printf "%s\\n" "$PATH" "rc=$FROM_BASHRC" "own=$FROM_OWN_FILE"'],
      {
        env: { HOME: home, PATH: '/usr/bin:/bin', BASH_ENV: bashEnv },
        // PLATFORM§2
        stdio: ['ignore', 'pipe', 'pipe'],
        encoding: 'utf8'
      }
    )
  }

  function bash(flag: '-lc' | '-c', home: string): string[] {
    return runBash(flag, home, shim.bashEnv).stdout.trim().split('\n')
  }

  function bashWithOwnBashEnv(flag: '-lc' | '-c', home: string, own: string) {
    const run = writeOpenShim(path.join(base, 'own-bash-env'), randomUUID(), undefined, own)
    try {
      const { stdout, stderr } = runBash(flag, home, run.bashEnv)
      const [openPath, , rc, fromOwnFile] = stdout.trim().split('\n')
      return { shimIsFirst: openPath === path.join(run.shimDir, 'open'), rc, fromOwnFile, stderr }
    } finally {
      removeOpenShim(run)
    }
  }

  function homeWithBashrc(name: string): string {
    const home = path.join(base, name)
    fs.mkdirSync(home)
    fs.writeFileSync(path.join(home, '.bashrc'), 'export FROM_BASHRC=1\n')
    return home
  }

  const OWN_FILE = 'export FROM_OWN_FILE=1\nexport PATH="/usr/bin:/bin"\n'

  it("puts the shim first in a bash login shell after the user's profile and ~/.bashrc have run, since Codex skips ~/.bashrc once BASH_ENV is set, and loads ~/.bashrc in no other bash", () => {
    const home = path.join(base, 'home-bash')
    fs.mkdirSync(home)
    fs.writeFileSync(
      path.join(home, '.bash_profile'),
      `export PATH="${path.join(base, 'user-bin')}:$PATH"\n`
    )
    fs.writeFileSync(
      path.join(home, '.bashrc'),
      'export FROM_BASHRC=1\nexport PATH="/usr/bin:/bin:$PATH"\n'
    )
    const [openPath, pathLine, rc] = bash('-lc', home)
    expect(openPath).toBe(path.join(shim.shimDir, 'open'))
    expect(pathLine.split(':')).toContain(path.join(base, 'user-bin'))
    expect(rc).toBe('rc=1')
    const [nonLoginOpen, , nonLoginRc] = bash('-c', home)
    expect(nonLoginOpen).toBe(path.join(shim.shimDir, 'open'))
    expect(nonLoginRc).toBe('rc=')
  })

  it("runs the user's own BASH_ENV file in login and non-login bash and still puts the shim first when that file rebuilds PATH, and leaves ~/.bashrc to them as Codex does", () => {
    const home = homeWithBashrc('home-own-bash-env')
    const own = path.join(home, "it's my env")
    fs.writeFileSync(own, OWN_FILE)
    for (const flag of ['-lc', '-c'] as const)
      expect(bashWithOwnBashEnv(flag, home, own), flag).toEqual({
        shimIsFirst: true,
        rc: 'rc=',
        fromOwnFile: 'own=1',
        stderr: ''
      })
  })

  it("runs the user's own BASH_ENV file however they wrote its path, as bash does: with $HOME, ~, ~name or ~+ left to fill in, with a double quote, escaped or not, or with a backslash at the end", () => {
    const home = homeWithBashrc('home-unexpanded-bash-env')
    const file = path.join(home, 'own-env')
    for (const name of ['own-env', 'own"env', 'own-env\\'])
      fs.writeFileSync(path.join(home, name), OWN_FILE)
    const { username, homedir } = os.userInfo()
    const ways = [
      '$HOME/own-env',
      '~/own-env',
      `~${username}/${path.relative(fs.realpathSync(homedir), file)}`,
      `~+/${path.relative(process.cwd(), file)}`,
      `${home}/own"env`,
      `${home}/own\\"env`
    ]
    // PLATFORM§2
    const bashItselfReadsPastItsEnd = `${home}/own-env\\`
    for (const own of ways)
      expect(runBash('-lc', home, own).stdout, `bash itself: ${own}`).toContain('own=1')
    for (const own of [...ways, bashItselfReadsPastItsEnd])
      expect(bashWithOwnBashEnv('-lc', home, own), own).toEqual({
        shimIsFirst: true,
        rc: 'rc=',
        fromOwnFile: 'own=1',
        stderr: ''
      })
  })

  it("puts the shim first without a word of error when the user's own BASH_ENV names a file that is not there", () => {
    const home = homeWithBashrc('home-missing-bash-env')
    for (const flag of ['-lc', '-c'] as const)
      expect(bashWithOwnBashEnv(flag, home, path.join(home, 'gone')), flag).toEqual({
        shimIsFirst: true,
        rc: 'rc=',
        fromOwnFile: 'own=',
        stderr: ''
      })
  })
})
