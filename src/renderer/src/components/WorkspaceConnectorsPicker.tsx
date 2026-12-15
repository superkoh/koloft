import { Fragment, useEffect, useLayoutEffect, useState, type JSX } from 'react'
import type { ConnectorServiceView, ConnectorsSnapshot } from '@core/connector'
import { basename } from '@shared/preview'
import { IconClose } from '../icons'
import { useStore } from '../store'

export function useHasConnectorAccounts(): boolean {
  const [hasAccounts, setHasAccounts] = useState(false)

  useEffect(() => {
    const api = window.api?.connectors
    if (!api) return
    let alive = true
    const apply = (snapshot: ConnectorsSnapshot): void => {
      if (alive) setHasAccounts(snapshot.services.some((s) => s.accounts.length > 0))
    }
    const off = api.onUpdate(apply)
    void api.list().then(apply)
    return () => {
      alive = false
      off()
    }
  }, [])

  return hasAccounts
}

export function WorkspaceConnectorsRows({ wsPath }: { wsPath: string }): JSX.Element | null {
  const [services, setServices] = useState<ConnectorServiceView[]>([])
  const [bindings, setBindings] = useState<Record<string, string>>({})

  useEffect(() => {
    const api = window.api?.connectors
    if (!api) return
    let alive = true
    const refresh = (snapshot?: ConnectorsSnapshot): void => {
      if (snapshot && alive) {
        setServices(snapshot.services.filter((s) => s.accounts.length > 0))
      }
      void api.workspaceBindings(wsPath).then((next) => {
        if (alive) setBindings(next)
      })
    }
    const off = api.onUpdate((snapshot) => refresh(snapshot))
    void api.list().then((snapshot) => refresh(snapshot))
    return () => {
      alive = false
      off()
    }
  }, [wsPath])

  if (services.length === 0) return null

  const pick = (connectorId: string, accountId: string | null): void => {
    setBindings((cur) => {
      const next = { ...cur }
      if (accountId === null) delete next[connectorId]
      else next[connectorId] = accountId
      return next
    })
    void window.api.connectors.setBinding(wsPath, connectorId, accountId)
  }

  return (
    <>
      {services.map((service) => {
        const picked = bindings[service.id] ?? null
        return (
          <Fragment key={service.id}>
            <span className="flabel">{service.name}</span>
            <div className="fcol">
              <div className="chips" role="group" aria-label={`${service.name} account`}>
                <button
                  type="button"
                  className={'chip' + (picked === null ? ' on' : '')}
                  aria-pressed={picked === null}
                  onClick={() => pick(service.id, null)}
                >
                  None
                </button>
                {service.accounts.map((account) => (
                  <button
                    key={account.id}
                    type="button"
                    className={'chip' + (picked === account.id ? ' on' : '')}
                    aria-pressed={picked === account.id}
                    onClick={() => pick(service.id, account.id)}
                  >
                    {account.label}
                    {account.status === 'expired' ? ' (expired)' : ''}
                  </button>
                ))}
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
            <WorkspaceConnectorsRows wsPath={wsPath} />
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
