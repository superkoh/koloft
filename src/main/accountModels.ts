import type { AccountMeta, BackendId } from '@shared/types'
import { ACCOUNT_KINDS_OF, usableAccounts } from '@shared/accountUsage'
import { modelsOfEveryAccount, type ListedModel, type ModelChoices } from '@shared/modelNames'

const PICKERS_OPENED_WITHIN_IT_SHARE_ONE_READ_MS = 60_000

export interface AccountModelsDeps {
  accounts(): readonly Pick<AccountMeta, 'name' | 'kind' | 'enabled' | 'status'>[]
  read(backend: BackendId, account: string): Promise<ListedModel[] | undefined>
  now(): number
}

export interface AccountModels {
  choices(backend: BackendId, waitForTheAccounts: boolean): Promise<ModelChoices>
}

export function accountModels(deps: AccountModelsDeps): AccountModels {
  const reads = new Map<string, { at: number; listed: Promise<ListedModel[] | undefined> }>()
  const lastRead = new Map<string, ListedModel[]>()
  const keyOf = (backend: BackendId, account: string): string => `${backend}\n${account}`

  function read(backend: BackendId, account: string): Promise<ListedModel[] | undefined> {
    const key = keyOf(backend, account)
    const kept = reads.get(key)
    if (kept && deps.now() - kept.at < PICKERS_OPENED_WITHIN_IT_SHARE_ONE_READ_MS)
      return kept.listed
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
      const names = usableAccounts(deps.accounts(), ACCOUNT_KINDS_OF[backend]).map((a) => a.name)
      if (!names.length) return { notListed: 'no account' }
      if (waitForTheAccounts)
        return modelsOfEveryAccount(
          backend,
          await Promise.all(names.map((name) => read(backend, name)))
        )
      const seen = names.map((name) => lastRead.get(keyOf(backend, name)))
      return seen.some(Boolean) ? modelsOfEveryAccount(backend, seen) : { notListed: 'reading' }
    }
  }
}
