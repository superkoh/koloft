import type { JSX } from 'react'
import {
  IconAccounts,
  IconFolder,
  IconNewWorktree,
  IconNotes,
  IconNotifications,
  IconScheduled,
  IconSidebarRight,
  IconWebPage,
  type Icon
} from '../../icons'
import { BROWSER_CONTROL_PAGE_NAME } from '@plugins/browser-control/api'
import { SESSION_BACKENDS, shortProductList } from '@shared/sessionBackend'
import { useStore } from '../../store'
import { useSettingsUpdate } from './useSettingsUpdate'

const CARDS: { Icon: Icon; title: string; body: string; where: string }[] = [
  {
    Icon: IconFolder,
    title: `${shortProductList(SESSION_BACKENDS, 'and')} sessions`,
    body: 'Pin a folder, start with your default agent or choose another, or restore a session from history. On this Mac or on a machine over SSH.',
    where: '⇧⌘O · sidebar'
  },
  {
    Icon: IconNewWorktree,
    title: 'Worktree sessions',
    body: 'Run sessions in separate worktrees so they do not share working files.',
    where: '⇧⌘N'
  },
  {
    Icon: IconSidebarRight,
    title: 'Workbench per session',
    body: 'Changed files with diffs, a file browser, a real browser, a shell.',
    where: '⇧⌘B · ⌃`'
  },
  {
    Icon: IconWebPage,
    title: 'Your agent drives your browser',
    body: "Playwright tools use Koloft's tabs, with your logins. One switch turns it off.",
    where: BROWSER_CONTROL_PAGE_NAME
  },
  {
    Icon: IconAccounts,
    title: 'Several accounts, one pool',
    body: 'Each session starts on the account with the most room left.',
    where: 'Settings ▸ Accounts'
  },
  {
    Icon: IconNotifications,
    title: 'Lights and notifications',
    body: "A light per running session: working, needs your OK, turn done. A red dot: it is asking you. A hollow ring: new since you last looked. Pings when you're away.",
    where: 'Settings ▸ Notifications'
  },
  {
    Icon: IconScheduled,
    title: 'Scheduled jobs',
    body: 'Run an agent’s task on a timer, in its own worktree when the folder is a git repo, with a run history.',
    where: 'workspace menu ▸ Scheduled jobs…'
  },
  {
    Icon: IconNotes,
    title: 'A note per workspace',
    body: 'Plain text that stays with the folder, under its sessions.',
    where: '⌥⌘N'
  }
]

const DIFFS: [string, string, string][] = [
  [`Real ${shortProductList(SESSION_BACKENDS, 'and')} terminals`, 'yes', 'yes'],
  ['Session list and history per folder', 'no', 'yes'],
  ['Working / needs your OK / done, at a glance', 'no', 'for sessions Koloft started'],
  ['Files changed, with diff, beside the chat', 'git diff by hand', 'yes'],
  ['Several accounts, auto-balanced', 'no', 'yes'],
  ["Your agent drives a browser you're logged into", 'no', 'yes, Playwright tools'],
  ['Keep using a plain terminal any time', 'yes', 'yes']
]

export function WelcomePane(): JSX.Element {
  const update = useSettingsUpdate()
  const setSettingsOpen = useStore((s) => s.setSettingsOpen)
  const setWelcomeReplay = useStore((s) => s.setWelcomeReplay)

  return (
    <>
      <div className="set-ph">
        <h3>Welcome</h3>
        <p>What Koloft can do, and how it differs from a plain terminal.</p>
      </div>

      <h4 className="set-grp">What Koloft does</h4>
      <div className="wp-cards">
        {CARDS.map((c) => (
          <div className="wp-card" key={c.title}>
            <c.Icon size={15} className="wp-ico" />
            <div className="wp-body">
              <b>{c.title}</b>
              <small>{c.body}</small>
              <span className="wp-where">{c.where}</span>
            </div>
          </div>
        ))}
      </div>

      <h4 className="set-grp">How it differs</h4>
      <table className="wp-diff">
        <thead>
          <tr>
            <th />
            <th>Plain terminal</th>
            <th>Koloft</th>
          </tr>
        </thead>
        <tbody>
          {DIFFS.map(([what, terminal, koloft]) => (
            <tr key={what}>
              <th scope="row">{what}</th>
              <td>{terminal}</td>
              <td>{koloft}</td>
            </tr>
          ))}
        </tbody>
      </table>

      <div className="set-row">
        <div>
          <button
            className="mini"
            onClick={() => {
              setSettingsOpen(false)
              setWelcomeReplay(true)
            }}
          >
            Show welcome again
          </button>
          <div className="field-hint">Your folders, sessions and accounts stay as they are.</div>
        </div>
        <button className="mini" onClick={() => update({ hintsSeen: [], hintsOff: false })}>
          Reset tips
        </button>
      </div>
    </>
  )
}
