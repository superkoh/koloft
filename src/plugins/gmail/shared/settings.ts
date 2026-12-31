import { setting, type SettingKeys } from '@core/settings'
import { isRecord } from '@shared/workbenchState'

const DAY_MS = 24 * 60 * 60_000
export const LOOKS_BACK_MS = 30 * DAY_MS

export interface MailboxInTheInbox {
  id: string
  since: number
}

export interface GmailInboxSettings {
  accounts: MailboxInTheInbox[]
}

function cleanGmailInbox(raw: unknown): GmailInboxSettings {
  const saved = isRecord(raw) && Array.isArray(raw.accounts) ? raw.accounts : []
  const accounts = new Map<string, MailboxInTheInbox>()
  for (const one of saved)
    if (isRecord(one) && typeof one.id === 'string' && Number.isFinite(one.since))
      accounts.set(one.id, { id: one.id, since: Number(one.since) })
  return { accounts: [...accounts.values()] }
}

export const SETTINGS = {
  gmailInbox: setting<GmailInboxSettings>({
    default: { accounts: [] },
    clean: cleanGmailInbox,
    keptOnReset: true
  })
} satisfies SettingKeys
