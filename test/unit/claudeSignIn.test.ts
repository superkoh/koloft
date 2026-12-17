import { afterAll, afterEach, describe, expect, it, vi } from 'vitest'
import fs from 'fs'

vi.mock('electron', async () => {
  const nfs = await import('node:fs')
  const nos = await import('node:os')
  const npath = await import('node:path')
  const base = nfs.mkdtempSync(npath.join(nos.tmpdir(), 'koloft-claude-sign-in-'))
  return { app: { getPath: () => base, getName: () => 'koloft', isPackaged: false } }
})
vi.mock('../../src/agents/claude/main/claudeAccountProbe', async (orig) => ({
  ...(await orig<object>()),
  probeAccount: vi.fn()
}))
vi.mock('../../src/main/accounts', async (orig) => ({
  ...(await orig<object>()),
  keychainWrite: vi.fn(async () => false)
}))

import { app } from 'electron'
import {
  claudeAccountsOf,
  type ClaudeAccountDeps
} from '../../src/agents/claude/main/claudeAccounts'
import { probeAccount, type ProbeResult } from '../../src/agents/claude/main/claudeAccountProbe'
import { keychainWrite } from '../../src/main/accounts'

afterAll(() => fs.rmSync(app.getPath('userData'), { recursive: true, force: true }))
afterEach(() => vi.clearAllMocks())

const SIGN_IN_OUTPUT_STARTS = '\x1b]7600;koloft-sign-in\x07'
const TOKEN = `sk-ant-oat01-${'a'.repeat(40)}`
const SETUP_LINE_WITH_A_PATH_IN_THE_USERS_FOLDER =
  'export PATH="/Users/someone/Library/Application Support/koloft-dev/shim:$PATH"; hash -r 2>/dev/null; clear'
const PROMPT_WITH_USER_AND_MAC_NAME = 'someone@Some-Mac ~ % '
const LONGER_THAN_THE_SIGN_IN_WAITS_MS = 11 * 60_000
const ENDED_FIRST = 'The shell ended before setup-token started'
const NEVER_STARTED = 'Sign-in timed out: the shell never started setup-token'
const zshDrawsItsPrompt = (prompt: string): string =>
  `\x1b[1m\x1b[7m%\x1b[27m\x1b[1m\x1b[0m${' '.repeat(79)}\r \r\r\x1b[0m\x1b[27m\x1b[24m\x1b[J${prompt}`

function signInsWithFakeTerminals(
  availability: () => Promise<{ available: boolean }> = async () => ({ available: true })
) {
  let next = 0
  const alive = new Set<string>()
  const said = new Map<string, (data: string) => void>()
  const ended = new Map<string, () => void>()
  const typed = new Map<string, { setupCommand?: string; launchCommand: string }>()
  const progress: { phase: string; tail?: string }[] = []
  const deps = {
    ptyMgr: {
      create: (args: { setupCommand?: string; launchCommand: string }) => {
        const id = `login-${++next}`
        alive.add(id)
        typed.set(id, args)
        return { id }
      },
      get: (id: string) => (alive.has(id) ? { alive: true, cwd: '/' } : undefined),
      kill: (id: string) => alive.delete(id)
    },
    signInChanged: (p: { phase: string; tail?: string }) => progress.push(p),
    claudeBackend: {
      picked: () => {},
      forgetAvailability: () => {},
      availability
    },
    cronTestMs: (_name: string, dflt: number) => dflt,
    setupLine: () => SETUP_LINE_WITH_A_PATH_IN_THE_USERS_FOLDER,
    signInsWithoutATab: {
      opened: (
        id: string,
        w: { said: (data: string) => void; endedBeforeItWasDone: () => void }
      ) => {
        said.set(id, w.said)
        ended.set(id, w.endedBeforeItWasDone)
      },
      done: () => {}
    }
  } as unknown as ClaudeAccountDeps
  const failureShown = (): string | undefined =>
    progress.filter((p) => p.phase === 'failed').at(-1)?.tail
  return { accounts: claudeAccountsOf(deps).accounts, alive, said, ended, typed, failureShown }
}

describe('Claude guided sign-in', () => {
  it('ending an account whose sign-in already gave way leaves the sign-in of another account running', async () => {
    vi.useFakeTimers()
    try {
      const { accounts, alive } = signInsWithFakeTerminals()
      await accounts.signIn('oauth', 'first', false)
      await accounts.signIn('oauth', 'second', false)
      expect([...alive]).toEqual(['login-2'])

      accounts.cancelSignIn('oauth', 'first')
      expect([...alive]).toEqual(['login-2'])

      accounts.cancelSignIn('oauth', 'second')
      expect([...alive]).toEqual([])
    } finally {
      vi.useRealTimers()
    }
  })

  it('a cancel while Koloft still checks whether Claude Code is installed stops the sign-in before its terminal opens; a sign-in nobody cancels opens one', async () => {
    let installed!: () => void
    const { accounts, alive } = signInsWithFakeTerminals(
      () => new Promise((done) => (installed = () => done({ available: true })))
    )
    const cancelled = accounts.signIn('oauth', 'early', false)
    accounts.cancelSignIn('oauth', 'early')
    installed()
    await cancelled
    expect([...alive]).toEqual([])

    const kept = accounts.signIn('oauth', 'early', false)
    installed()
    await kept
    expect([...alive]).toEqual(['login-1'])
    accounts.cancelSignIn('oauth', 'early')
  })

  it('a cancel while the printed token is being checked saves no account and closes its terminal, even when a sign-in of the same name starts again before the check ends; a sign-in nobody cancels goes on to write its token to the Keychain', async () => {
    const checked: ((r: ProbeResult) => void)[] = []
    vi.mocked(probeAccount).mockImplementation(
      () => new Promise<ProbeResult>((done) => void checked.push(done))
    )
    const { accounts, alive, said } = signInsWithFakeTerminals()
    const printToken = (tab: string): void => said.get(tab)!(`${SIGN_IN_OUTPUT_STARTS}${TOKEN}\r\n`)

    await accounts.signIn('oauth', 'kept', false)
    printToken('login-1')
    await vi.waitFor(() => expect(checked).toHaveLength(1))
    checked[0]({ ok: false, error: 'unknown' })
    await vi.waitFor(() => expect(keychainWrite).toHaveBeenCalledWith('oauth', 'kept', TOKEN))

    await accounts.signIn('oauth', 'dropped', false)
    printToken('login-2')
    await vi.waitFor(() => expect(checked).toHaveLength(2))
    accounts.cancelSignIn('oauth', 'dropped')
    await accounts.signIn('oauth', 'dropped', false)
    checked[1]({ ok: false, error: 'unknown' })
    await vi.waitFor(() => expect(alive.has('login-2')).toBe(false))
    expect(keychainWrite).not.toHaveBeenCalledWith('oauth', 'dropped', TOKEN)
    accounts.cancelSignIn('oauth', 'dropped')
  })
})

describe('Claude guided sign-in whose hidden shell never starts setup-token', () => {
  it('a shell whose rc file fails and exits first says the shell ended before setup-token started, and shows what the rc file printed', async () => {
    const { accounts, said, ended, failureShown } = signInsWithFakeTerminals()
    await accounts.signIn('oauth', 'broken-rc', false)
    said.get('login-1')!('zshrc: something broke\r\n')
    ended.get('login-1')!()

    expect(failureShown()).toBe([ENDED_FIRST, 'zshrc: something broke'].join('\n'))
  })

  it('a slow rc file that prints its error only after Koloft typed its lines, then exits, still shows that error, without the typed lines the terminal echoed raw before it', async () => {
    const { accounts, said, ended, typed, failureShown } = signInsWithFakeTerminals()
    await accounts.signIn('oauth', 'slow-rc', false)
    const { setupCommand, launchCommand } = typed.get('login-1')!
    said.get('login-1')!(`${setupCommand}\r\n${launchCommand}\r\n`)
    said.get('login-1')!('zshrc: late error\r\n')
    ended.get('login-1')!()

    expect(failureShown()).toBe([ENDED_FIRST, 'zshrc: late error'].join('\n'))
  })

  it('a shell whose rc file hangs says at the time limit that the shell never started setup-token, and shows what the rc file printed but not the lines Koloft typed, which the terminal echoed raw', async () => {
    vi.useFakeTimers()
    try {
      const { accounts, said, typed, failureShown } = signInsWithFakeTerminals()
      await accounts.signIn('oauth', 'hung-rc', false)
      const { setupCommand, launchCommand } = typed.get('login-1')!
      said.get('login-1')!(`zshrc: loading plugins\r\n${setupCommand}\r\n${launchCommand}\r\n`)
      vi.advanceTimersByTime(LONGER_THAN_THE_SIGN_IN_WAITS_MS)

      expect(failureShown()).toBe([NEVER_STARTED, 'zshrc: loading plugins'].join('\n'))
    } finally {
      vi.useRealTimers()
    }
  })

  it('a shell that drew its prompt, took the typed line and then ended before setup-token started shows the rc file’s lines but not the prompt with the user and Mac name, nor the typed line as its line editor drew it in colour', async () => {
    const { accounts, said, ended, typed, failureShown } = signInsWithFakeTerminals()
    await accounts.signIn('oauth', 'prompt-then-ended', false)
    const { setupCommand } = typed.get('login-1')!
    const [firstWord, ...rest] = setupCommand!.split(' ')
    said.get('login-1')!(
      `zshrc: hello\r\n${zshDrawsItsPrompt(PROMPT_WITH_USER_AND_MAC_NAME)}\x1b[K\x1b[?2004h`
    )
    said.get('login-1')!(`\x1b[32m${firstWord}\x1b[39m ${rest.join(' ')}\x1b[?2004l\r\r\n`)
    ended.get('login-1')!()

    expect(failureShown()).toBe([ENDED_FIRST, 'zshrc: hello'].join('\n'))
  })

  it('a zsh with bracketed paste turned off, whose line editor never announces it reads, shows the rc file’s lines at the time limit but not its prompt nor the typed line it redrew in place', async () => {
    vi.useFakeTimers()
    try {
      const { accounts, said, typed, failureShown } = signInsWithFakeTerminals()
      await accounts.signIn('oauth', 'no-bracketed-paste', false)
      const { setupCommand } = typed.get('login-1')!
      const wrapsAt = setupCommand!.indexOf('2>/d') + '2>/d'.length
      said.get('login-1')!(
        `zshrc: hello\r\n${zshDrawsItsPrompt(PROMPT_WITH_USER_AND_MAC_NAME)}\x1b[Ke\x08${setupCommand!.slice(0, wrapsAt)} \r\x1b[Ke\r${setupCommand!.slice(wrapsAt)}\r\r\n\x1b[3J\x1b[H\x1b[2J${zshDrawsItsPrompt(PROMPT_WITH_USER_AND_MAC_NAME)}\x1b[K`
      )
      vi.advanceTimersByTime(LONGER_THAN_THE_SIGN_IN_WAITS_MS)

      expect(failureShown()).toBe([NEVER_STARTED, 'zshrc: hello'].join('\n'))
    } finally {
      vi.useRealTimers()
    }
  })

  it('a zsh whose prompt takes two lines shows the rc file’s lines but never the prompt’s top line', async () => {
    const { accounts, said, ended, failureShown } = signInsWithFakeTerminals()
    await accounts.signIn('oauth', 'two-line-prompt', false)
    said.get('login-1')!(
      `zshrc: hello\r\n${zshDrawsItsPrompt('top-line someone\r\n> ')}\x1b[K\x1b[?2004h`
    )
    ended.get('login-1')!()

    expect(failureShown()).toBe([ENDED_FIRST, 'zshrc: hello'].join('\n'))
  })

  it('a bash login shell shows the notice it printed before its line editor started, but never its prompt nor the typed line', async () => {
    const { accounts, said, ended, typed, failureShown } = signInsWithFakeTerminals()
    await accounts.signIn('oauth', 'bash', false)
    const { setupCommand } = typed.get('login-1')!
    const notice = [
      'The default interactive shell is now zsh.',
      'To update your account to use zsh, please run `chsh -s /bin/zsh`.',
      'For more details, please visit https://support.apple.com/kb/HT208050.'
    ]
    said.get('login-1')!(
      `\r\n${notice.join('\r\n')}\r\n\x1b[?1034hSome-Mac:~ someone$ ${setupCommand}\r\n`
    )
    ended.get('login-1')!()

    expect(failureShown()).toBe([ENDED_FIRST, ...notice].join('\n'))
  })
})
