import { Fragment, useCallback, useEffect, useState, type JSX } from 'react'
import type {
  ConnectorAccountView,
  ConnectorServiceView,
  ConnectorsSnapshot
} from '@core/connector'
import type { PluginManifest } from '@core/plugin'
import { PLUGINS } from '@plugins/list'
import { basename } from '@shared/preview'
import { IconClose } from '../../icons'
import { useDoes, usePluginStates } from '../../pluginSwitches'
import { useEscConsumer } from './escScope'
import { GitAccountsSection } from './GitAccountsSection'
import { NeedsLine, PluginSwitch } from './PluginsPane'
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

interface RemovalState {
  id: string
  busy?: boolean
  problem?: string
}

const unlessBusy = (cur: RemovalState | null): RemovalState | null => (cur?.busy ? cur : null)

function ConnectorAccountRow({
  account,
  removal,
  onAskRemove,
  onCancelRemove,
  onRemove,
  onMakeDefault
}: {
  account: ConnectorAccountView
  removal: RemovalState | null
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

      {snapshot.services.map((service) => (
        <Fragment key={service.id}>
          <div className="set-grp">{service.name}</div>
          <ServiceSwitchRow service={service} />
          <div className="acct-section">
            {service.accounts.length === 0 ? (
              <div className="acct-empty">No {service.name} accounts connected yet.</div>
            ) : (
              <div className="acct-list">
                {service.accounts.map((account) => (
                  <ConnectorAccountRow
                    key={account.id}
                    account={account}
                    removal={activeRemoval?.id === account.id ? activeRemoval : null}
                    onAskRemove={() => setRemoval((cur) => unlessBusy(cur) ?? { id: account.id })}
                    onCancelRemove={() => setRemoval(null)}
                    onRemove={() => void remove(account.id)}
                    onMakeDefault={() =>
                      void window.api.connectors.makeDefault(service.id, account.id)
                    }
                  />
                ))}
              </div>
            )}
          </div>
        </Fragment>
      ))}
    </>
  )
}
