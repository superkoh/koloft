import {
  Fragment,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type JSX
} from 'react'
import type {
  AccountIdsByConnector,
  ConnectorServiceView,
  ConnectorsSnapshot
} from '@core/connector'
import { basename } from '@shared/preview'
import { IconClose } from '../icons'
import { useStore } from '../store'
import '../cronJobs.css'

export function useHasConnectorAccounts(): boolean {
  const [hasAccounts, setHasAccounts] = useState(false)

  useEffect(() => {
    const api = window.api?.connectors
    if (!api) return
    let alive = true
    let gotUpdate = false
    const apply = (snapshot: ConnectorsSnapshot): void => {
      if (alive) setHasAccounts(snapshot.services.some((s) => s.accounts.length > 0))
    }
    const off = api.onUpdate((snapshot) => {
      gotUpdate = true
      apply(snapshot)
    })
    void api.list().then((snapshot) => {
      if (!gotUpdate) apply(snapshot)
    })
    return () => {
      alive = false
      off()
    }
  }, [])

  return hasAccounts
}

export function WorkspaceConnectorsRows({
  wsPath,
  showEmpty
}: {
  wsPath: string
  showEmpty?: boolean
}): JSX.Element | null {
  const [services, setServices] = useState<ConnectorServiceView[]>([])
  const [bindings, setBindings] = useState<AccountIdsByConnector>({})
  const [loaded, setLoaded] = useState(false)
  const reqSeq = useRef(0)

  const refreshBindings = useCallback((): void => {
    const api = window.api?.connectors
    if (!api) return
    const seq = ++reqSeq.current
    void api.workspaceBindings(wsPath).then((next) => {
      if (seq === reqSeq.current) setBindings(next)
    })
  }, [wsPath])

  useEffect(() => {
    const api = window.api?.connectors
    if (!api) return
    let alive = true
    let gotUpdate = false
    const applySnapshot = (snapshot: ConnectorsSnapshot): void => {
      if (!alive) return
      setServices(snapshot.services.filter((s) => s.accounts.length > 0))
      setLoaded(true)
      refreshBindings()
    }
    const off = api.onUpdate((snapshot) => {
      gotUpdate = true
      applySnapshot(snapshot)
    })
    void api.list().then((snapshot) => {
      if (!gotUpdate) applySnapshot(snapshot)
    })
    return () => {
      alive = false
      reqSeq.current += 1
      off()
    }
  }, [wsPath, refreshBindings])

  if (services.length === 0) {
    return showEmpty && loaded ? (
      <p className="field-hint">No connector accounts are connected yet.</p>
    ) : null
  }

  const lightNone = (connectorId: string): void => {
    setBindings((cur) => ({ ...cur, [connectorId]: [] }))
    void window.api.connectors.assignNoAccount(wsPath, connectorId).catch(refreshBindings)
  }

  const light = (connectorId: string, accountId: string, on: boolean): void => {
    setBindings((cur) => {
      const others = (cur[connectorId] ?? []).filter((id) => id !== accountId)
      return { ...cur, [connectorId]: on ? [...others, accountId] : others }
    })
    void window.api.connectors.assignAccount(wsPath, connectorId, accountId, on).then(
      (ok) => {
        if (!ok) refreshBindings()
      },
      () => refreshBindings()
    )
  }

  return (
    <>
      {services.map((service) => {
        const lit = bindings[service.id] ?? []
        return (
          <Fragment key={service.id}>
            <span className="flabel">{service.name}</span>
            <div className="fcol">
              <div className="chips" role="group" aria-label={`${service.name} account`}>
                <button
                  type="button"
                  className={'chip' + (lit.length === 0 ? ' on' : '')}
                  aria-pressed={lit.length === 0}
                  onClick={() => lightNone(service.id)}
                >
                  None
                </button>
                {service.accounts.map((account) => {
                  const on = lit.includes(account.id)
                  return (
                    <button
                      key={account.id}
                      type="button"
                      className={'chip' + (on ? ' on' : '')}
                      aria-pressed={on}
                      onClick={() => light(service.id, account.id, !on)}
                    >
                      {account.label}
                      {account.status === 'expired' ? ' (expired)' : ''}
                    </button>
                  )
                })}
              </div>
              <p className="field-hint">
                Applies immediately to open sessions and worktrees of this workspace.
              </p>
            </div>
          </Fragment>
        )
      })}
    </>
  )
}

export function WorkspaceConnectorsDialog({
  wsPath,
  onClose
}: {
  wsPath: string
  onClose: () => void
}): JSX.Element {
  const openSettingsPane = useStore((s) => s.openSettingsPane)

  // PLATFORM§25
  useLayoutEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent): void => {
      if (e.key !== 'Escape') return
      e.stopPropagation()
      onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        className="modal cronjobs"
        role="dialog"
        aria-label="Workspace connectors"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="modal-header">
          <span>{`Connectors · ${basename(wsPath)}`}</span>
          <span className="modal-close" onClick={onClose} aria-label="Close">
            <IconClose size={16} />
          </span>
        </div>
        <div className="modal-body">
          <div className="fgrid">
            <WorkspaceConnectorsRows wsPath={wsPath} showEmpty />
          </div>
        </div>
        <div className="modal-foot">
          <button
            className="mini"
            onClick={() => {
              onClose()
              openSettingsPane('connectors')
            }}
          >
            Open Connectors settings
          </button>
          <span style={{ flex: 1 }} />
          <button className="btn-primary" onClick={onClose}>
            Done
          </button>
        </div>
      </div>
    </div>
  )
}
