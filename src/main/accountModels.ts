import type { AccountMeta, BackendId } from '@shared/types'
import { ACCOUNT_KINDS_OF, usableAccounts } from '@shared/accountUsage'
import { modelsOfEveryAccount, type ListedModel, type ModelChoices } from '@shared/modelNames'
import type { ListOfAnAccount } from '@shared/modelCheck'
import { within } from '@core/within'

const A_LIST_READ_SERVES_FOR_MS = 60_000

// AGY§21
const A_START_WAITS_FOR_THE_ACCOUNTS_MODEL_LISTS_MS = 5000

export interface AccountModelsDeps {
  accounts(): readonly Pick<AccountMeta, 'name' | 'kind' | 'enabled' | 'status'>[]
  read(backend: BackendId, account: string): Promise<ListedModel[] | undefined>
  now(): number
}

export interface AccountModels {
  choices(backend: BackendId, waitForTheAccounts: boolean): Promise<ModelChoices>
  ofEachAccount(backend: BackendId, lastReadWillDo: boolean): Promise<ListOfAnAccount[]>
  ofOneAccount(backend: BackendId, account: string): Promise<ListedModel[] | undefined>
  forget(backend: BackendId, account: string): void
}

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
      if (reads.get(key)?.listed !== listed) return
      if (models?.length) lastRead.set(key, models)
      else reads.delete(key)
    })
    return listed
  }

  async function freshOrLastRead(
    backend: BackendId,
    account: string
  ): Promise<ListedModel[] | undefined> {
    const fresh = await within(
      read(backend, account),
      A_START_WAITS_FOR_THE_ACCOUNTS_MODEL_LISTS_MS,
      'the model list'
    ).catch(() => undefined)
    return fresh?.length ? fresh : lastRead.get(keyOf(backend, account))
  }

  return {
    ofOneAccount: freshOrLastRead,
    forget(backend, account) {
      const key = keyOf(backend, account)
      reads.delete(key)
      lastRead.delete(key)
    },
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
    ofEachAccount(backend, lastReadWillDo) {
      const names = usableNames(backend)
      const last = names.map((account) => lastRead.get(keyOf(backend, account)))
      const goByTheLastRead = lastReadWillDo && last.some(Boolean)
      return Promise.all(
        names.map(async (account, i) => {
          if (goByTheLastRead) {
            void read(backend, account)
            return { account, listed: last[i] }
          }
          return { account, listed: await freshOrLastRead(backend, account) }
        })
      )
    }
  }
}
