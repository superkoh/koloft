import { execFileSync, spawn, type ChildProcess } from 'child_process'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  screenKeyThatReconnects,
  screenThatEndsItsServer
} from '../../src/agents/codex/main/codexListening'
import { openAndHear, terminalsOfThisProcess } from './helpers/realTerminals'
import { processAlive } from '../e2e/helpers/processAlive'
import type { TerminalHost } from '../../src/main/terminals/terminalHost'

const THE_SERVER_OUTLIVES_ITS_SCREEN_BY_MS = 10_000
const A_CROWDED_MAC_GETS_THERE_WITHIN_MS = 8000
const LONGER_THAN_ANY_ONE_TEST_MS = 40_000
const ENTER = '\r'
const CTRL_R = '\x12'

describe('the key Koloft presses on a Codex screen that gave up finding its server', () => {
  it('is Enter on the menu with "1. Try again", Ctrl+R where the screen says to press it, and none on any other screen, one that tells the owner to start Codex again included', () => {
    const menu = [
      "Couldn't reconnect to the app server",
      'Check that the server is running. Copy unsent work before exiting.',
      '› 1. Try again',
      '  2. Exit',
      'enter select · esc back'
    ]
    expect(screenKeyThatReconnects(menu)).toBe(ENTER)
    expect(screenKeyThatReconnects(menu.map((line) => line.replace("'", '’')))).toBe(ENTER)
    expect(
      screenKeyThatReconnects([
        'Automatic reconnect failed. Check the server and press Ctrl+R to retry.',
        '⌃r reconnect · ⌃c quit'
      ])
    ).toBe(CTRL_R)
    for (const other of [
      [
        'Automatic reconnect could not restore this session… then reconnect with the same command.',
        'Reconnect failed — check the endpoint, then relaunch'
      ],
      ['Reconnecting to server… ⌃c quit'],
      ['› Explain this repo', 'gpt-5.5 high · 100% left'],
      []
    ])
      expect(screenKeyThatReconnects(other)).toBeUndefined()
    expect(screenKeyThatReconnects(undefined)).toBeUndefined()
  })

  // CODEX§47
  it('is the key of the newest prompt, the one lowest on the screen, when an older one is still drawn above it', () => {
    const menu = [
      "Couldn't reconnect to the app server",
      '› 1. Try again',
      '  2. Exit',
      'enter select · esc back'
    ]
    const ctrlR = [
      'Automatic reconnect failed. Check the server and press Ctrl+R to retry.',
      '⌃r reconnect · ⌃c quit'
    ]
    const between = ['Reconnecting to server…', 'Codex fixture reconnected 1234', '>']
    expect(screenKeyThatReconnects([...menu, ...between, ...ctrlR])).toBe(CTRL_R)
    expect(screenKeyThatReconnects([...ctrlR, ...between, ...menu])).toBe(ENTER)
  })
})

describe('the Codex screen of a tab on this Mac and the server behind it', () => {
  let terminals: TerminalHost
  const started: ChildProcess[] = []
  const folders: string[] = []
  afterEach(() => {
    terminals?.endAllAndWait()
    for (const child of started)
      try {
        process.kill(-child.pid!, 'SIGKILL')
      } catch {}
    started.length = 0
    for (const folder of folders) fs.rmSync(folder, { recursive: true, force: true })
    folders.length = 0
  })

  const aFolder = (): string => {
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'koloft-codex-screen-'))
    folders.push(folder)
    return folder
  }

  const aGroupOfItsOwn = (args: string[]): ChildProcess => {
    const child = spawn('/bin/sh', args, { detached: true, stdio: 'ignore' })
    started.push(child)
    return child
  }

  const childOf = (pid: number): number | undefined => {
    const rows = execFileSync('ps', ['-axo', 'pid=,ppid='], { encoding: 'utf8' })
      .trim()
      .split('\n')
      .map((line) => line.trim().split(/\s+/).map(Number))
    return rows.find(([, ppid]) => ppid === pid)?.[0]
  }

  const argsOf = (pid: number): string =>
    execFileSync('ps', ['-p', String(pid), '-o', 'args='], { encoding: 'utf8' }).trim()

  // PLATFORM§98
  it(
    'keeps the server while the screen runs, the screen being the program the terminal runs; once the screen and its whole terminal are killed, ends the server and what it started some seconds later',
    async () => {
      terminals = terminalsOfThisProcess()
      const folder = aFolder()
      const server = aGroupOfItsOwn(['-c', 'sleep 600; :', 'app-server'])
      await expect.poll(() => childOf(server.pid!)).toBeDefined()
      const itsCommand = childOf(server.pid!)!
      const pidFile = path.join(folder, 'server.pid')
      fs.writeFileSync(pidFile, String(server.pid))
      const { executable, argv } = screenThatEndsItsServer(pidFile, ['/bin/sleep', '601'])
      const screen = openAndHear(terminals, executable, argv)
      await expect.poll(() => screen.terminal.pid).toBeDefined()
      await expect.poll(() => argsOf(screen.terminal.pid!)).toBe('/bin/sleep 601')
      await new Promise((resolve) => setTimeout(resolve, 2000))
      expect([server.pid!, itsCommand].map(processAlive)).toEqual([true, true])

      process.kill(-screen.terminal.pid!, 'SIGKILL')
      await expect.poll(() => screen.end).toBeDefined()
      await expect
        .poll(() => [server.pid!, itsCommand].map(processAlive), {
          timeout: THE_SERVER_OUTLIVES_ITS_SCREEN_BY_MS + A_CROWDED_MAC_GETS_THERE_WITHIN_MS
        })
        .toEqual([false, false])
    },
    LONGER_THAN_ANY_ONE_TEST_MS
  )

  // PLATFORM§98
  it(
    'leaves alone a program the server’s pid file names once it is no Codex server, after a screen that ended by itself',
    async () => {
      terminals = terminalsOfThisProcess()
      const folder = aFolder()
      const bystander = aGroupOfItsOwn(['-c', 'sleep 600; :', 'not-a-codex'])
      const pidFile = path.join(folder, 'server.pid')
      fs.writeFileSync(pidFile, String(bystander.pid))
      const { executable, argv } = screenThatEndsItsServer(pidFile, ['/usr/bin/true'])
      const screen = openAndHear(terminals, executable, argv)
      await expect.poll(() => screen.end).toBeDefined()
      await new Promise((resolve) =>
        setTimeout(resolve, THE_SERVER_OUTLIVES_ITS_SCREEN_BY_MS + 3000)
      )
      expect(processAlive(bystander.pid!)).toBe(true)
    },
    LONGER_THAN_ANY_ONE_TEST_MS
  )
})
