import type { GitAccount } from '@shared/types'

export const GITHUB_HOST = 'github.com'

export const accountLabel = ({ login, host }: Pick<GitAccount, 'login' | 'host'>): string =>
  host === GITHUB_HOST ? login : `${login} (${host})`
