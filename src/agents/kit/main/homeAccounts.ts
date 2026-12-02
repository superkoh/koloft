import type { AccountAddResult, BackendId, SignInFolderKind } from '@shared/types'
import type { HomeAccountsDeps } from '../../../main/agentServices'

export type { HomeAccountsDeps }

interface UtilTerminalPick {
  account: string
  home: string
  banner?: string
  warning?: string
  kind?: 'apikey'
}

export function terminalPickOf(
  picked: { account: string; home: string; banner?: string; notice?: string } | undefined
): UtilTerminalPick | undefined {
  return (
    picked && {
      account: picked.account,
      home: picked.home,
      banner: picked.banner,
      warning: picked.notice
    }
  )
}

export async function answerOfTerminalPick(
  backend: BackendId,
  pick: () => UtilTerminalPick | undefined
): Promise<object> {
  let picked: UtilTerminalPick | undefined
  try {
    picked = pick()
  } catch (err) {
    console.error(`[koloft] picking a ${backend} account for a terminal failed:`, err)
  }
  return picked ?? {}
}

export async function addHomeKey(
  kind: SignInFolderKind,
  name: string,
  key: string,
  own: {
    storeHomeKey(name: string, key: string): Promise<void>
    probeHomeAccount(name: string): Promise<void>
  },
  deps: Pick<HomeAccountsDeps, 'noteHomeAccount' | 'accountViews'>
): Promise<AccountAddResult> {
  const { noteHomeAccount, accountViews } = deps
  try {
    await own.storeHomeKey(name, key)
  } catch {
    return { ok: false, error: 'unknown' }
  }
  noteHomeAccount(name, kind)
  await own.probeHomeAccount(name)
  const account = accountViews().find((a) => a.kind === kind && a.name === name)
  return { ok: account?.status === 'ok', account }
}
