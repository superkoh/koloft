import { useEffect, useState, type JSX } from 'react'
import type { ConnectorAccountView, ConnectorsSnapshot } from '@core/connector/types'
import { Switch } from '@renderer/components/settings/Switch'
import { updateSettings } from '@renderer/components/settings/useSettingsUpdate'
import { useStore } from '@renderer/store'
import '@renderer/accounts.css'
import { plugin } from '../plugin'
import { LOOKS_BACK_MS } from '../shared/settings'

function useNowAndLater<T>(
  ask: () => Promise<T>,
  listen: (cb: (now: T) => void) => () => void
): T | undefined {
  const [now, setNow] = useState<T>()
  useEffect(() => {
    let isTheNewest = true
    const off = listen((next) => {
      isTheNewest = false
      setNow(next)
    })
    void ask().then((first) => isTheNewest && setNow(first))
    return () => {
      isTheNewest = false
      off()
    }
  }, [ask, listen])
  return now
}

const askConnectors = (): Promise<ConnectorsSnapshot> => window.api.connectors.list()
const hearConnectors = (cb: (now: ConnectorsSnapshot) => void): (() => void) =>
  window.api.connectors.onUpdate(cb)
const askHidden = (): Promise<string[]> => window.api.gmail.allMailHidden()
const hearHidden = (cb: (now: string[]) => void): (() => void) =>
  window.api.gmail.onAllMailHidden(cb)

function MailboxRow({
  mailbox: { id, label },
  hidesAllMail
}: {
  mailbox: ConnectorAccountView
  hidesAllMail: boolean
}): JSX.Element {
  const isOn = useStore((s) => s.settings.gmailInbox.accounts.some((a) => a.id === id))
  const turn = (on: boolean): void => {
    const others = useStore.getState().settings.gmailInbox.accounts.filter((a) => a.id !== id)
    const accounts = on ? [...others, { id, since: Date.now() - LOOKS_BACK_MS }] : others
    updateSettings({ gmailInbox: { accounts } })
  }
  return (
    <div className="acct-row">
      <div className="acct-main">
        <span className="acct-name">{label}</span>
        <Switch small checked={isOn} onChange={turn} ariaLabel={label} />
      </div>
      {isOn && hidesAllMail && (
        <span className="acct-note">
          Koloft cannot look into this mailbox, because Gmail hides All Mail from mail programs. In
          Gmail, open Settings ▸ See all settings ▸ Labels and tick “Show in IMAP” next to All Mail.
        </span>
      )}
    </div>
  )
}

export function GmailInboxSettingsBlock(): JSX.Element {
  const connectors = useNowAndLater(askConnectors, hearConnectors)
  const hidden = useNowAndLater(askHidden, hearHidden) ?? []
  const openSettingsPane = useStore((s) => s.openSettingsPane)
  const mailboxes = connectors?.services.find((s) => s.id === plugin.id)?.accounts
  return (
    <>
      <div className="set-grp">{plugin.name}</div>
      <div className="acct-section">
        {mailboxes?.length === 0 && (
          <>
            <div className="acct-empty">No mailbox connected yet.</div>
            <div className="acct-foot">
              <button type="button" className="mini" onClick={() => openSettingsPane('connectors')}>
                Connect one in Connectors
              </button>
            </div>
          </>
        )}
        {!!mailboxes?.length && (
          <div className="acct-list">
            {mailboxes.map((mailbox) => (
              <MailboxRow
                key={mailbox.id}
                mailbox={mailbox}
                hidesAllMail={hidden.includes(mailbox.id)}
              />
            ))}
          </div>
        )}
        <span className="acct-note">
          Koloft reads the mails in the inbox of each one that is on, and sends them to your
          signed-in AI tools to find what needs you. It changes nothing in Gmail.
        </span>
      </div>
    </>
  )
}
