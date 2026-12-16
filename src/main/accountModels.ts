import type { AccountMeta, BackendId } from '@shared/types'
import { ACCOUNT_KINDS_OF, usableAccounts } from '@shared/accountUsage'
import { modelsOfEveryAccount, type ListedModel, type ModelChoices } from '@shared/modelNames'
import type { ListOfAnAccount } from '@shared/modelCheck'

const A_LIST_READ_SERVES_FOR_MS = 60_000

export interface AccountModelsDeps {
  accounts(): readonly Pick<AccountMeta, 'name' | 'kind' | 'enabled' | 'status'>[]
  read(backend: BackendId, account: string): Promise<ListedModel[] | undefined>
  now(): number
}

export interface AccountModels {
  choices(backend: BackendId, waitForTheAccounts: boolean): Promise<ModelChoices>
  ofEachAccount(
    backend: BackendId,
    waitMs: number,
    lastReadWillDo: boolean
  ): Promise<ListOfAnAccount[]>
}

const upTo = <T>(promise: Promise<T>, ms: number): Promise<T | undefined> =>
  Promise.race([
    promise,
    new Promise<undefined>((resolve) => setTimeout(() => resolve(undefined), ms).unref?.())
  ])

export function accountModels(deps: AccountModelsDeps): AccountModels {
  const reads = new Map<string, { at: number; listed: Promise<ListedModel[] | undefined> }>()
  const lastRead = new Map<string, ListedModel[]>()
  const keyOf = (backend: BackendId, account: string): string => `${backend}\n${account}`
  const usableNames = (backend: BackendId): string[] =>
    usableAccounts(deps.accounts(), ACCOUNT_KINDS_OF[backend]).map((a) => a.name)

  function read(backend: BackendId, account: string): Promise<ListedModel[] | undefined> {
    const key = keyOf(backend, account)
    const kept = reads.get(key)
    if (kept && deps.now() - kept.at < A_LIST_READ_SERVES_FOR_MS) return kept.listed
    const listed = deps.read(backend, account).catch(() => undefined)
    reads.set(key, { at: deps.now(), listed })
    void listed.then((models) => {
      if (models?.length) lastRead.set(key, models)
      else if (reads.get(key)?.listed === listed) reads.delete(key)
    })
    return listed
  }

  return {
    async choices(backend, waitForTheAccounts) {
      const names = usableNames(backend)
      if (!names.length) return { notListed: 'no account' }
      if (waitForTheAccounts)
        return modelsOfEveryAccount(
          backend,
          await Promise.all(names.map((name) => read(backend, name)))
        )
      const seen = names.map((name) => lastRead.get(keyOf(backend, name)))
      return seen.some(Boolean) ? modelsOfEveryAccount(backend, seen) : { notListed: 'reading' }
    },
    ofEachAccount: (backend, waitMs, lastReadWillDo) =>
      Promise.all(
        usableNames(backend).map(async (account) => {
          const last = lastRead.get(keyOf(backend, account))
          const fresh =
            lastReadWillDo && last ? undefined : await upTo(read(backend, account), waitMs)
          return { account, listed: fresh?.length ? fresh : last }
        })
      )
  }
}
