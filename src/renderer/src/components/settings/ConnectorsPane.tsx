import { Fragment, useCallback, useEffect, useRef, useState, type JSX } from 'react'
import {
  INBOX_EVERY_MIN,
  INBOX_WISH_MAX_CHARS,
  connectorPasteModalTitle,
  type AccountInboxSetting,
  type ConnectorAccountView,
  type ConnectorServiceView,
  type ConnectorSetupMode,
  type ConnectorsSnapshot,
  type InboxEveryMin
} from '@core/connector'
import type { PluginManifest } from '@core/plugin'
import { PLUGINS } from '@plugins/list'
import { basename } from '@shared/preview'
import { IconClose } from '../../icons'
import { isComposing } from '../../keys'
import { useDoes, usePluginStates } from '../../pluginSwitches'
import { useStore } from '../../store'
import { ConnectorSecretModal } from '../ConnectorSecretModal'
import { useEscConsumer } from './escScope'
import { GitAccountsSection } from './GitAccountsSection'
import { NeedsLine, PluginSwitch } from './PluginsPane'
import { Switch } from './Switch'
import '../../accounts.css'

const EMPTY_SNAPSHOT: ConnectorsSnapshot = { services: [], bindings: {} }

function workspacesLabel(n: number): string {
  return `${n} workspace${n === 1 ? '' : 's'}`
}

function accountSummaryLine(account: ConnectorAccountView): string {
  const usage =
    account.usedBy.length > 0
      ? `Used by ${workspacesLabel(account.usedBy.length)}`
      : 'Not assigned to any workspace yet'
  return account.isDefault ? `${usage} · Butler fallback only` : usage
}

function CodeHostingPluginSwitch({ plugin }: { plugin: PluginManifest }): JSX.Element {
  const states = usePluginStates()
  const state = states[plugin.id]
  const does = useDoes(plugin)
  return (
    <div className="set-row">
      <div className="set-lab">
        <b>{plugin.name}</b>
        <small>{does}</small>
        <small>
          Controls agent commands and sidebar/Workbench PR views only. Terminal git push/pull and
          other Git platforms keep working when this is off.
        </small>
        <NeedsLine plugin={plugin} state={state} />
      </div>
      {plugin.mandatory ? (
        <span className="acct-note">Always on</span>
      ) : (
        <PluginSwitch plugin={plugin} state={state} ariaLabel={plugin.name} />
      )}
    </div>
  )
}

function ServiceSwitchRow({ service }: { service: ConnectorServiceView }): JSX.Element {
  const states = usePluginStates()
  const manifest = PLUGINS.find((p) => p.id === service.id)
  const state = manifest ? states[manifest.id] : undefined
  return (
    <div className="set-row">
      <div className="set-lab">
        <b>{service.name}</b>
        {service.does && <small>{service.does}</small>}
        {manifest && state && <NeedsLine plugin={manifest} state={state} />}
      </div>
      {service.mandatory || !manifest || !state ? (
        <span className="acct-note">Always on</span>
      ) : (
        <PluginSwitch plugin={manifest} state={state} ariaLabel={service.name} />
      )}
    </div>
  )
}

function InboxEveryRow({
  service,
  everyMin
}: {
  service: ConnectorServiceView
  everyMin: InboxEveryMin
}): JSX.Element {
  return (
    <div className="set-row">
      <div className="set-lab">
        <b>Check for news every</b>
        <small>Only for accounts that show in the Inbox.</small>
      </div>
      <div className="seg" role="group" aria-label={`Check ${service.name} for news every`}>
        {INBOX_EVERY_MIN.map((min) => (
          <button
            key={min}
            className={min === everyMin ? 'on' : undefined}
            aria-pressed={min === everyMin}
            onClick={() => void window.api.connectors.setInboxEveryMin(service.id, min)}
          >
            {min} min
          </button>
        ))}
      </div>
    </div>
  )
}

function AccountInbox({
  account,
  inbox: { on, wish }
}: {
  account: ConnectorAccountView
  inbox: AccountInboxSetting
}): JSX.Element {
  const [draft, setDraft] = useState(wish)

  const saveWish = (): void => {
    const next = draft.trim()
    if (next !== wish) void window.api.connectors.setInbox(account.id, { wish: next })
  }
  const saveWishRef = useRef(saveWish)
  saveWishRef.current = saveWish
  useEffect(() => {
    const saveUnfinished = (): void => saveWishRef.current()
    window.addEventListener('pagehide', saveUnfinished)
    return () => {
      window.removeEventListener('pagehide', saveUnfinished)
      saveUnfinished()
    }
  }, [])

  return (
    <div className="acct-inbox">
      <label className="acct-main">
        <Switch
          small
          checked={on}
          ariaLabel={`Show in Inbox: ${account.label}`}
          onChange={(next) => void window.api.connectors.setInbox(account.id, { on: next })}
        />
        <span className="acct-note">Show in Inbox</span>
      </label>
      <input
        className="set-input"
        type="text"
        aria-label={`What you want from ${account.label}`}
        placeholder="What you want, in your own words (optional)"
        maxLength={INBOX_WISH_MAX_CHARS}
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={(e) => {
          const onlyTheWindowLostFocus = document.activeElement === e.currentTarget
          if (!onlyTheWindowLostFocus) saveWish()
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !isComposing(e)) saveWish()
        }}
        spellCheck={false}
      />
      <span className="acct-note">
        {on ? 'With words here' : 'Once this is on, with words here'}, what passes the rules is also
        sent to your signed-in AI tools, which decide what comes in and how high.
      </span>
    </div>
  )
}

interface RemovalState {
  id: string
  busy?: boolean
  problem?: string
}

interface SetupErrorState {
  connectorId: string
  mode: ConnectorSetupMode
  targetAccountId?: string
  targetAccountLabel?: string
  noAiAccount: boolean
  message: string
}

interface PasteModalState {
  service: ConnectorServiceView
  mode: ConnectorSetupMode
  targetAccountId?: string
  targetAccountLabel?: string
}

const unlessBusy = (cur: RemovalState | null): RemovalState | null => (cur?.busy ? cur : null)

function ConnectorAccountRow({
  account,
  canReconnect,
  reconnecting,
  disableReconnect,
  removal,
  onReconnect,
  onAskRemove,
  onCancelRemove,
  onRemove,
  onMakeDefault
}: {
  account: ConnectorAccountView
  canReconnect: boolean
  reconnecting: boolean
  disableReconnect: boolean
  removal: RemovalState | null
  onReconnect(): void
  onAskRemove(): void
  onCancelRemove(): void
  onRemove(): void
  onMakeDefault(): void
}): JSX.Element {
  const confirming = removal !== null
  const workspaceNames = account.usedBy.map((ws) => basename(ws)).join(', ')
  return (
    <div className={'acct-row' + (confirming ? ' confirming' : '')}>
      <div className="acct-main">
        <span className="acct-name">{account.label}</span>
        {account.isDefault && (
          <span
            className="acct-badge good"
            title="Fallback account for the butler when no account is named"
          >
            DEFAULT
          </span>
        )}
        {account.status === 'ok' && !account.offline && <span className="acct-badge good">OK</span>}
        {account.status === 'expired' && <span className="acct-status expired">EXPIRED</span>}
        {account.status === 'unverified' && (
          <span className="acct-status unverified">UNVERIFIED</span>
        )}
        {account.offline && (
          <span
            className="acct-status stale"
            title="Could not reach this service on the last check"
          >
            OFFLINE
          </span>
        )}
        {!account.isDefault && (
          <button
            className="mini"
            title="Use as the default fallback for the butler"
            onClick={onMakeDefault}
          >
            Make default
          </button>
        )}
        {canReconnect && (
          <button
            className="mini"
            disabled={disableReconnect}
            title="Reconnect this account"
            onClick={onReconnect}
          >
            {reconnecting ? 'Starting…' : 'Reconnect'}
          </button>
        )}
        <button
          className="acct-x"
          title="Remove account"
          aria-label={`Remove ${account.label}`}
          onClick={onAskRemove}
        >
          <IconClose size={12} />
        </button>
      </div>
      <span className="acct-note" title={workspaceNames || undefined}>
        {accountSummaryLine(account)}
      </span>
      {account.inbox && <AccountInbox account={account} inbox={account.inbox} />}
      {confirming && (
        <div className="acct-confirm">
          <span>
            {removal.problem ? (
              <span className="acct-login-state bad">{removal.problem}</span>
            ) : account.usedBy.length > 0 ? (
              <>
                Remove <b>{account.label}</b>? {workspacesLabel(account.usedBy.length)} currently{' '}
                {account.usedBy.length === 1 ? 'uses' : 'use'} it ({workspaceNames}) and will be
                unassigned.
              </>
            ) : (
              <>
                Remove <b>{account.label}</b> and delete its Keychain credential?
              </>
            )}
          </span>
          <button className="mini danger" disabled={removal.busy} onClick={onRemove}>
            {removal.busy ? 'Removing…' : removal.problem ? 'Try again' : 'Remove'}
          </button>
          <button className="mini" disabled={removal.busy} onClick={onCancelRemove}>
            Cancel
          </button>
        </div>
      )}
    </div>
  )
}

export function ConnectorsPane(): JSX.Element {
  const [snapshot, setSnapshot] = useState<ConnectorsSnapshot>(EMPTY_SNAPSHOT)
  const [loaded, setLoaded] = useState(false)
  const [removal, setRemoval] = useState<RemovalState | null>(null)
  const [startingKey, setStartingKey] = useState<string | null>(null)
  const [setupError, setSetupError] = useState<SetupErrorState | null>(null)
  const [pasteModal, setPasteModal] = useState<PasteModalState | null>(null)
  const openSettingsPane = useStore((s) => s.openSettingsPane)
  const setSettingsOpen = useStore((s) => s.setSettingsOpen)

  useEffect(() => {
    let alive = true
    let gotUpdate = false
    const apply = (next: ConnectorsSnapshot): void => {
      if (!alive) return
      setSnapshot(next)
      setLoaded(true)
      setRemoval((cur) => {
        if (!cur || cur.busy) return cur
        const stillPresent = next.services.some((s) => s.accounts.some((a) => a.id === cur.id))
        return stillPresent ? cur : null
      })
    }
    const off = window.api.connectors.onUpdate((next) => {
      gotUpdate = true
      apply(next)
    })
    void window.api.connectors.list().then((next) => {
      if (!gotUpdate) apply(next)
    })
    void window.api.connectors.check()
    return () => {
      alive = false
      off()
    }
  }, [])

  const activeRemoval =
    removal && snapshot.services.some((s) => s.accounts.some((a) => a.id === removal.id))
      ? removal
      : null
  const removing = activeRemoval !== null
  useEscConsumer(
    removing,
    useCallback(() => setRemoval(unlessBusy), [])
  )
  useEffect(() => {
    if (!removing) return
    const onDown = (e: MouseEvent): void => {
      if (!(e.target as HTMLElement).closest('.acct-row.confirming')) setRemoval(unlessBusy)
    }
    document.addEventListener('mousedown', onDown)
    return () => document.removeEventListener('mousedown', onDown)
  }, [removing])

  const remove = async (accountId: string): Promise<void> => {
    setRemoval({ id: accountId, busy: true })
    const r = await window.api.connectors.remove(accountId).catch(() => null)
    if (r === null) {
      setRemoval({ id: accountId, problem: 'Could not remove this account. Try again.' })
    } else if (!r.ok) {
      setRemoval({ id: accountId, problem: r.problem ?? 'Could not remove this account.' })
    } else {
      setRemoval(null)
    }
  }

  const startGuidedSetup = async (
    service: ConnectorServiceView,
    mode: ConnectorSetupMode,
    account?: ConnectorAccountView
  ): Promise<void> => {
    const key = `${service.id}:${mode}:${account?.id ?? ''}`
    setStartingKey(key)
    setSetupError(null)
    try {
      const result = await window.api.connectors.startSetup({
        connectorId: service.id,
        mode,
        ...(account && { targetAccountId: account.id })
      })
      if (result.ok) {
        setSettingsOpen(false)
      } else {
        setSetupError({
          connectorId: service.id,
          mode,
          ...(account && {
            targetAccountId: account.id,
            targetAccountLabel: account.label
          }),
          noAiAccount: result.code === 'no-ai-account',
          message: result.error
        })
      }
    } catch {
      setSetupError({
        connectorId: service.id,
        mode,
        ...(account && {
          targetAccountId: account.id,
          targetAccountLabel: account.label
        }),
        noAiAccount: false,
        message: 'Could not start guided setup. Try again.'
      })
    } finally {
      setStartingKey((cur) => (cur === key ? null : cur))
    }
  }

  const openPasteModal = (
    service: ConnectorServiceView,
    mode: ConnectorSetupMode,
    targetAccountId?: string,
    targetAccountLabel?: string
  ): void => {
    setSetupError(null)
    setPasteModal({
      service,
      mode,
      ...(targetAccountId && { targetAccountId }),
      ...(targetAccountLabel && { targetAccountLabel })
    })
  }

  const registeredIds = new Set(snapshot.services.map((s) => s.id))
  const unbridgedConnectorPlugins = loaded
    ? PLUGINS.filter((p) => p.kind === 'connector' && !registeredIds.has(p.id))
    : []

  return (
    <>
      <div className="set-ph">
        <h3>Connectors</h3>
        <p>
          Connect external services to Koloft. Turning a connector off stops its agent commands and
          UI features while keeping your accounts and workspace assignments.
        </p>
      </div>

      <div className="set-grp">Code hosting (Git &amp; GitHub)</div>
      {unbridgedConnectorPlugins.map((plugin) => (
        <CodeHostingPluginSwitch key={plugin.id} plugin={plugin} />
      ))}
      <GitAccountsSection />

      {snapshot.services.map((service) => {
        const addingKey = `${service.id}:add:`
        const serviceError = setupError?.connectorId === service.id ? setupError : null
        return (
          <Fragment key={service.id}>
            <div className="set-grp">{service.name}</div>
            <ServiceSwitchRow service={service} />
            {service.inboxEveryMin && (
              <InboxEveryRow service={service} everyMin={service.inboxEveryMin} />
            )}
            <div className="acct-section">
              {service.accounts.length === 0 ? (
                <div className="acct-empty">No {service.name} accounts connected yet.</div>
              ) : (
                <div className="acct-list">
                  {service.accounts.map((account) => {
                    const reconnectKey = `${service.id}:reconnect:${account.id}`
                    return (
                      <ConnectorAccountRow
                        key={account.id}
                        account={account}
                        canReconnect={service.supportsGuidedSetup}
                        reconnecting={startingKey === reconnectKey}
                        disableReconnect={startingKey !== null}
                        removal={activeRemoval?.id === account.id ? activeRemoval : null}
                        onReconnect={() => void startGuidedSetup(service, 'reconnect', account)}
                        onAskRemove={() =>
                          setRemoval((cur) => unlessBusy(cur) ?? { id: account.id })
                        }
                        onCancelRemove={() => setRemoval(null)}
                        onRemove={() => void remove(account.id)}
                        onMakeDefault={() =>
                          void window.api.connectors.makeDefault(service.id, account.id)
                        }
                      />
                    )
                  })}
                </div>
              )}
              {service.supportsGuidedSetup && (
                <div className="acct-foot">
                  <button
                    type="button"
                    className="mini"
                    disabled={startingKey !== null}
                    onClick={() => void startGuidedSetup(service, 'add')}
                  >
                    {startingKey === addingKey ? 'Starting…' : 'Connect account'}
                  </button>
                  <button
                    type="button"
                    className="mini"
                    onClick={() => openPasteModal(service, 'add')}
                  >
                    I already have a key
                  </button>
                </div>
              )}
              {serviceError && (
                <div className="acct-add" role="alert">
                  <span className="acct-login-state bad">{serviceError.message}</span>
                  <div className="acct-foot">
                    {serviceError.noAiAccount && (
                      <button
                        type="button"
                        className="mini"
                        onClick={() => openSettingsPane('accounts')}
                      >
                        Open Accounts
                      </button>
                    )}
                    <button
                      type="button"
                      className="mini"
                      onClick={() =>
                        openPasteModal(
                          service,
                          serviceError.mode,
                          serviceError.targetAccountId,
                          serviceError.targetAccountLabel
                        )
                      }
                    >
                      Paste or import key
                    </button>
                    <button type="button" className="mini" onClick={() => setSetupError(null)}>
                      Dismiss
                    </button>
                  </div>
                </div>
              )}
            </div>
          </Fragment>
        )
      })}
      {pasteModal && (
        <ConnectorSecretModal
          title={connectorPasteModalTitle(
            pasteModal.service.name,
            pasteModal.mode,
            pasteModal.targetAccountLabel,
            pasteModal.service.paste?.title
          )}
          hint={
            pasteModal.service.paste?.hint ??
            `Paste your ${pasteModal.service.name} credential or choose a .json file. Koloft stores it straight in your Keychain.`
          }
          placeholder={pasteModal.service.paste?.placeholder ?? 'Paste key or token…'}
          acceptJsonFile={pasteModal.service.paste?.acceptJsonFile ?? true}
          submitLabel={pasteModal.service.paste?.submitLabel ?? 'Save credential'}
          onSubmit={async (rawSecret) => {
            const result = await window.api.connectors.submitSecret({
              connectorId: pasteModal.service.id,
              mode: pasteModal.mode,
              ...(pasteModal.targetAccountId && { targetAccountId: pasteModal.targetAccountId }),
              rawSecret
            })
            if (result.ok) setPasteModal(null)
            return result
          }}
          onCancel={() => setPasteModal(null)}
        />
      )}
    </>
  )
}
