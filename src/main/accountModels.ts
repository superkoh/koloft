import type { AccountMeta, BackendId } from '@shared/types'
import { ACCOUNT_KINDS_OF, usableAccounts } from '@shared/accountUsage'
import { modelsOfEveryAccount, type ListedModel, type ModelChoices } from '@shared/modelNames'

const PICKERS_OPENED_WITHIN_IT_SHARE_ONE_READ_MS = 60_000
const A_START_GOES_BY_A_LIST_READ_WITHIN_MS = 3_600_000

export interface AccountModelsDeps {
  accounts(): readonly Pick<AccountMeta, 'name' | 'kind' | 'enabled' | 'status'>[]
  read(backend: BackendId, account: string): Promise<ListedModel[] | undefined>
  now(): number
}

export interface AccountModels {
  choices(backend: BackendId, waitForTheAccounts: boolean): Promise<ModelChoices>
  ofEveryAccount(backend: BackendId): Promise<ListedModel[] | undefined>
  lastReadOfEveryAccount(backend: BackendId): ListedModel[] | undefined
}

const together = (lists: readonly (ListedModel[] | undefined)[]): ListedModel[] | undefined => {
  const all = lists.flatMap((list) => list ?? [])
  return all.length ? all : undefined
}

export function accountModels(deps: AccountModelsDeps): AccountModels {
  const reads = new Map<string, { at: number; listed: Promise<ListedModel[] | undefined> }>()
  const lastRead = new Map<string, ListedModel[]>()
  const keyOf = (backend: BackendId, account: string): string => `${backend}\n${account}`
  const usableNames = (backend: BackendId): string[] =>
    usableAccounts(deps.accounts(), ACCOUNT_KINDS_OF[backend]).map((a) => a.name)

  function read(
    backend: BackendId,
    account: string,
    keptFor: number
  ): Promise<ListedModel[] | undefined> {
    const key = keyOf(backend, account)
    const kept = reads.get(key)
    if (kept && deps.now() - kept.at < keptFor) return kept.listed
    const listed = deps.read(backend, account).catch(() => undefined)
    reads.set(key, { at: deps.now(), listed })
    void listed.then((models) => {
      if (models?.length) lastRead.set(key, models)
      else if (reads.get(key)?.listed === listed) reads.delete(key)
    })
    return listed
  }

  const lastSeen = (backend: BackendId): (ListedModel[] | undefined)[] =>
    usableNames(backend).map((name) => lastRead.get(keyOf(backend, name)))

  return {
    async choices(backend, waitForTheAccounts) {
      const names = usableNames(backend)
      if (!names.length) return { notListed: 'no account' }
      if (waitForTheAccounts)
        return modelsOfEveryAccount(
          backend,
          await Promise.all(
            names.map((name) => read(backend, name, PICKERS_OPENED_WITHIN_IT_SHARE_ONE_READ_MS))
          )
        )
      const seen = lastSeen(backend)
      return seen.some(Boolean) ? modelsOfEveryAccount(backend, seen) : { notListed: 'reading' }
    },
    ofEveryAccount: async (backend) =>
      together(
        await Promise.all(
          usableNames(backend).map((name) =>
            read(backend, name, A_START_GOES_BY_A_LIST_READ_WITHIN_MS)
          )
        )
      ),
    lastReadOfEveryAccount: (backend) => together(lastSeen(backend))
  }
}
