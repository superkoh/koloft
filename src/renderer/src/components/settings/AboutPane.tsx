import { useCallback, useEffect, useState, type JSX } from 'react'
import { IconLinkOut } from '../../icons'
import { buildResetPatch } from '@shared/settingsOps'
import { useStore } from '../../store'
import { useEscConsumer } from './escScope'
import { useSettingsUpdate } from './useSettingsUpdate'

export function AboutPane(): JSX.Element {
  const openUpdateCheck = useStore((s) => s.openUpdateCheck)
  const butler = useStore((s) => s.settings.butler.name)
  const update = useSettingsUpdate()
  const [version, setVersion] = useState('')
  const [confirming, setConfirming] = useState(false)

  useEffect(() => {
    let alive = true
    void window.api.update.version().then((v) => {
      if (alive) setVersion(v)
    })
    return () => {
      alive = false
    }
  }, [])

  useEscConsumer(
    confirming,
    useCallback(() => setConfirming(false), [])
  )

  const reset = (): void => {
    setConfirming(false)
    update(buildResetPatch())
  }

  return (
    <>
      <div className="set-ph">
        <h3>About</h3>
        <p>Version, updates and reset.</p>
      </div>

      <div className="set-about">
        <div className="set-mark">K</div>
        <div>
          <b>Koloft</b>
          <small>{version ? `Version ${version}` : '…'}</small>
        </div>
      </div>

      <div className="set-row">
        <div className="set-lab">
          <b>Updates</b>
          <small>Checks GitHub Releases; download and relaunch stay one click away.</small>
        </div>
        <button className="mini" onClick={openUpdateCheck}>
          Check for updates
        </button>
      </div>
      <div className="set-row">
        <div className="set-lab">
          <b>Release notes</b>
          <small>What changed, version by version.</small>
        </div>
        <button className="mini" onClick={() => window.api.update.openRelease()}>
          Open releases page <IconLinkOut size={13} />
        </button>
      </div>

      <div className={'set-danger' + (confirming ? ' confirming' : '')}>
        <div className="set-dh">Danger zone</div>
        <div className="set-row">
          <div className="set-lab">
            <b>Reset to defaults</b>
            <small>
              Fonts, notifications, pane sizes, every plugin and connector switch and the rest go
              back to factory values.{' '}
              <b className="set-keep">{`Kept: everything on the Accounts, Sessions and Assist pages, your Git accounts, each workspace's Session defaults, your answers about a project's own settings, ${butler} and your Discord setup.`}</b>
            </small>
          </div>
          <button className="mini danger" disabled={confirming} onClick={() => setConfirming(true)}>
            Reset…
          </button>
        </div>
        {confirming && (
          <div className="set-confirm">
            <span>{`Reset settings to factory values? Accounts, the Sessions and Assist pages, workspace defaults, ${butler} and your Discord setup are kept; plugin and connector switches go back to how they first were.`}</span>
            <button className="mini danger" onClick={reset}>
              Reset
            </button>
            <button className="mini" onClick={() => setConfirming(false)}>
              Cancel
            </button>
          </div>
        )}
      </div>
    </>
  )
}
