import {
  BACKEND_OF_SIGN_IN_FOLDER,
  keepsSecretInKeychain,
  type AccountKind,
  type AccountMeta,
  type AccountView,
  type BackendId,
  type SignInCommand,
  type SignInFolderKind,
  type SignInProgress,
  type SignInStart
} from '@shared/types'
import { shq } from '@shared/shellQuote'
import { MARK_OUTPUT_START, SignInOutput } from './signInOutput'
import { findAccount, keychainDelete, validateNewAccount } from './accounts'
import { A_PLAIN_SHELL_ENV } from './ptyManager'
import { installThen, type InstallTab, type RunningInstall } from './toolInstall'

interface OwnTerminalSignIn {
  homeLogin(name: string): Promise<SignInCommand>
  probeHomeAccount(name: string): Promise<void>
}

interface HomeSignInTab {
  kind: SignInFolderKind
  name: string
  again: boolean
  output: SignInOutput
  probeHomeAccount(name: string): Promise<void>
}

export interface TerminalSignInDeps {
  usageViews: Map<string, Omit<AccountView, keyof AccountMeta>>
  viewKey(name: string, kind: AccountKind): string
  forgetAccount(name: string, kind: AccountKind): void
  noteHomeAccount(name: string, kind: SignInFolderKind): void
  homeShellTab(
    launchCommand: string,
    envSetForThisTab?: Record<string, string>
  ): { tabId: string; cwd: string }
  installCommand(backend: BackendId): string
  installStarted(backend: BackendId, install: RunningInstall): void
  installTabOf(backend: BackendId): InstallTab | null
  signInChanged(progress: SignInProgress): void
  heldSignInFailure(): SignInProgress | null
  forgetHeldSignInFailure(): void
}

const KEY_HANDED_TO_THE_TAB = 'KOLOFT_SIGN_IN_KEY'
const FISH_UNSETS = 'set -e'

export function terminalSignInsOf(deps: TerminalSignInDeps) {
  const {
    usageViews,
    viewKey,
    forgetAccount,
    noteHomeAccount,
    homeShellTab,
    installCommand,
    installStarted,
    installTabOf,
    signInChanged,
    heldSignInFailure,
    forgetHeldSignInFailure
  } = deps

  const signInPtys = new Map<string, HomeSignInTab>()

  async function endHomeSignIn(s: HomeSignInTab): Promise<void> {
    const probeAnswered = await s.probeHomeAccount(s.name).then(
      () => !usageViews.get(viewKey(s.name, s.kind))?.probeError,
      () => false
    )
    const account = findAccount(s.name, s.kind)
    if (!probeAnswered || !account || account.status === 'ok') return
    if (!s.again) forgetAccount(s.name, s.kind)
    signInChanged({
      kind: s.kind,
      name: s.name,
      again: s.again,
      phase: 'failed',
      tail: s.output.tail()
    })
  }

  async function signInToHome(
    kind: SignInFolderKind,
    name: string,
    again: boolean,
    own: OwnTerminalSignIn
  ): Promise<SignInStart> {
    const v = again
      ? findAccount(name, kind)
        ? 'ok'
        : 'invalid-name'
      : validateNewAccount(name, kind)
    if (v !== 'ok') return { ok: false, error: v }
    const backend = BACKEND_OF_SIGN_IN_FOLDER[kind]
    const runningInstallBroughtForward = (tab: InstallTab): SignInStart => ({
      ok: true,
      progress: { kind, name, again, phase: 'inATab', tab }
    })
    const installingBefore = installTabOf(backend)
    if (installingBefore) return runningInstallBroughtForward(installingBefore)
    if (!again && keepsSecretInKeychain(kind) && !(await keychainDelete(kind, name)))
      return { ok: false, error: 'keychain' }
    if (heldSignInFailure()) forgetHeldSignInFailure()
    const login = await own.homeLogin(name)
    if (again && !findAccount(name, kind)) return { ok: false, error: 'invalid-name' }
    const installingSince = login.binary ? null : installTabOf(backend)
    if (installingSince) return runningInstallBroughtForward(installingSince)
    noteHomeAccount(name, kind)
    const { key } = login
    const envChanges = [
      ...[A_PLAIN_SHELL_ENV, ...login.envThatWouldSignItInAsAnotherAccount]
        .filter((k) => k !== key?.env)
        .map((k) => `-u ${k}`),
      ...Object.entries(login.env).map(([k, val]) => `${k}=${shq(val)}`)
    ]
    const args = (login.args ?? ['login']).map(shq).join(' ')
    // PLATFORM§63
    const signIn = (quotedBinary: string): string => {
      const run = `exec env ${envChanges.join(' ')} ${quotedBinary} ${args}`
      if (!key) return run
      const takeTheKey = `export ${key.env}="$${KEY_HANDED_TO_THE_TAB}"; unset ${KEY_HANDED_TO_THE_TAB}`
      return `exec /bin/sh -c ${shq(`${takeTheKey}; ${run}`)}`
    }
    const installAndSignIn = (): string => {
      const line = installThen(
        backend,
        installCommand(backend),
        signIn,
        process.env.KOLOFT_TEST_TOOL_INSTALLER
      )
      return key
        ? `env -u ${KEY_HANDED_TO_THE_TAB} ${line}; unset ${KEY_HANDED_TO_THE_TAB} 2>/dev/null || ${FISH_UNSETS} ${KEY_HANDED_TO_THE_TAB}`
        : line
    }
    const tab = homeShellTab(
      `${MARK_OUTPUT_START}; ${login.binary ? signIn(shq(login.binary)) : installAndSignIn()}`,
      key && { [KEY_HANDED_TO_THE_TAB]: key.value }
    )
    signInPtys.set(tab.tabId, {
      kind,
      name,
      again,
      output: new SignInOutput(),
      probeHomeAccount: own.probeHomeAccount
    })
    if (!login.binary) installStarted(backend, { tab, shown: true })
    const progress: SignInProgress = { kind, name, again, phase: 'inATab', tab }
    signInChanged(progress)
    return { ok: true, progress }
  }

  return { signInPtys, endHomeSignIn, signInToHome }
}
