import { useEffect, useState, type JSX } from 'react'
import { isGhPlatform } from '@shared/gitAccountOps'
import { serverNamed } from '@shared/githubUrl'
import type { GitAccountView } from '@shared/types'
import { Switch } from '@renderer/components/settings/Switch'
import { updateSettings } from '@renderer/components/settings/useSettingsUpdate'
import { useStore } from '@renderer/store'
import '@renderer/accounts.css'
import { plugin } from '../plugin'
import { accountLabel, GITHUB_HOST } from '../shared/accountLabel'
import {
  serverOfRepository,
  type InboxRepository,
  type RepositoriesOfWorkspaces
} from '../shared/inboxRepositories'
import { LOOKS_EVERY_MIN, MY_PULLS_AFTER_HOURS, type GithubInboxSettings } from '../shared/settings'

type OnOrOff = {
  [K in keyof GithubInboxSettings]: GithubInboxSettings[K] extends boolean ? K : never
}[keyof GithubInboxSettings]

const ISSUES_AND_OTHERS_PULLS: [OnOrOff, string, string?][] = [
  ['issuesAssigned', 'Issues assigned to me'],
  ['issuesOthersOpened', 'Issues others open on my repositories'],
  ['issuesIOpened', 'Issues I opened', 'Ones assigned to me come in anyway.'],
  ['pullsOthersOpened', 'Pull requests others open on my repositories'],
  ['pullsToReview', 'Pull requests that ask for my review', 'By name, not through a team.']
]

const AFTER: [GithubInboxSettings['myPullsAfterHours'], string][] = [
  ...MY_PULLS_AFTER_HOURS.map((hours): [typeof hours, string] => [
    hours,
    hours ? `After ${hours} h` : 'Right away'
  ]),
  ['never', 'Never']
]

const save = (patch: Partial<GithubInboxSettings>): void =>
  updateSettings({ githubInbox: { ...useStore.getState().settings.githubInbox, ...patch } })

function useGithubAccountsOnThisMac(): GitAccountView[] {
  const [accounts, setAccounts] = useState<GitAccountView[]>([])
  useEffect(() => {
    let alive = true
    const apply = (all: GitAccountView[]): void => {
      if (alive) setAccounts(all.filter((a) => !a.machine && isGhPlatform(a.platform)))
    }
    const off = window.api.gitAccounts.onUpdate(apply)
    void window.api.gitAccounts.list().then(apply)
    return () => {
      alive = false
      off()
    }
  }, [])
  return accounts
}

function AccountRow({ account, on }: { account: GitAccountView; on: boolean }): JSX.Element {
  const { id, host } = account
  const name = accountLabel(account)
  const turn = (next: boolean): void => {
    const others = useStore.getState().settings.githubInbox.accounts.filter((a) => a !== id)
    save({ accounts: next ? [...others, id] : others })
  }
  return (
    <div className="acct-row">
      <div className="acct-main">
        <span className="acct-name">{name}</span>
        <Switch small checked={on} onChange={turn} ariaLabel={name} />
      </div>
      <span className="acct-note">{host === GITHUB_HOST ? host : 'Your company server'}</span>
    </div>
  )
}

function Row({
  label,
  hint,
  children
}: {
  label: string
  hint?: string
  children: JSX.Element
}): JSX.Element {
  return (
    <div className="set-row">
      <div className="set-lab">
        <b>{label}</b>
        {hint && <small>{hint}</small>}
      </div>
      {children}
    </div>
  )
}

function OneOf<T extends string | number>({
  label,
  options,
  value,
  onPick
}: {
  label: string
  options: readonly (readonly [T, string])[]
  value: T
  onPick(next: T): void
}): JSX.Element {
  return (
    <div className="seg" role="group" aria-label={label}>
      {options.map(([option, name]) => (
        <button
          key={option}
          className={option === value ? 'on' : undefined}
          aria-pressed={option === value}
          onClick={() => onPick(option)}
        >
          {name}
        </button>
      ))}
    </div>
  )
}

function useInboxRepositories(): RepositoriesOfWorkspaces | undefined {
  const [repositories, setRepositories] = useState<RepositoriesOfWorkspaces>()
  useEffect(() => {
    let alive = true
    const off = window.api.github.onInboxRepositories(setRepositories)
    void window.api.github.inboxRepositories().then((all) => alive && setRepositories(all))
    return () => {
      alive = false
      off()
    }
  }, [])
  return repositories
}

function RepositoryRow({ repository }: { repository: InboxRepository }): JSX.Element {
  const { name, names } = repository
  const off = useStore((s) => s.settings.githubInbox.repositoriesOff)
  const shown = serverOfRepository(name) === GITHUB_HOST ? name.slice(GITHUB_HOST.length + 1) : name
  const turn = (on: boolean): void => {
    const others = off.filter((one) => !names.includes(one))
    save({ repositoriesOff: on ? others : [...others, ...names] })
  }
  return (
    <div className="acct-row">
      <div className="acct-main">
        <span className="acct-name">{shown}</span>
        <Switch
          small
          checked={!names.some((one) => off.includes(one))}
          onChange={turn}
          ariaLabel={shown}
        />
      </div>
    </div>
  )
}

function Repositories({ servers }: { servers: string[] }): JSX.Element {
  const all = useInboxRepositories()
  const isTheirs = (name: string): boolean => servers.includes(serverOfRepository(name))
  const theirs = all?.listed.filter(({ name }) => isTheirs(name))
  const cannotBeTold = all?.cannotBeTold
    .filter(({ mayBeOneOf }) => mayBeOneOf.some(isTheirs))
    .map(({ place }) => place)
  return (
    <div className="set-row stack">
      <div className="set-lab">
        <b>Repositories</b>
        <small>The ones of your workspaces. Turn off those you do not want in the Inbox.</small>
      </div>
      {theirs?.length === 0 && (
        <div className="acct-empty">
          None of your workspaces has a GitHub repository for an account that is on, so nothing
          comes in.
        </div>
      )}
      {!!theirs?.length && (
        <div className="acct-scroll">
          <div className="acct-list" role="group" aria-label="Repositories">
            {theirs.map((its) => (
              <RepositoryRow key={its.name} repository={its} />
            ))}
          </div>
        </div>
      )}
      {!!cannotBeTold?.length && (
        <span className="acct-note">
          Not in the list: <b>{cannotBeTold.join(', ')}</b>.{' '}
          {cannotBeTold.length > 1 ? 'Each' : 'It'} has several remotes, and Koloft cannot tell
          which one is yours. Name that one origin: git remote rename &lt;its name&gt; origin
        </span>
      )}
    </div>
  )
}

export function GithubInboxSettingsBlock(): JSX.Element {
  const inbox = useStore((s) => s.settings.githubInbox)
  const accounts = useGithubAccountsOnThisMac()
  const servers = accounts
    .filter(({ id }) => inbox.accounts.includes(id))
    .map(({ host }) => serverNamed(host))
  const turnOnOrOff = ([key, label, hint]: [OnOrOff, string, string?]): JSX.Element => (
    <Row key={key} label={label} hint={hint}>
      <Switch checked={inbox[key]} onChange={(on) => save({ [key]: on })} ariaLabel={label} />
    </Row>
  )
  return (
    <>
      <div className="set-grp">{plugin.name}</div>
      <div className="acct-section">
        {accounts.length > 0 && (
          <div className="acct-list">
            {accounts.map((a) => (
              <AccountRow key={a.id} account={a} on={inbox.accounts.includes(a.id)} />
            ))}
          </div>
        )}
        <span className="acct-note">
          An account that is signed in only on a remote machine does not show here. Sign in to it on
          this Mac to add it.
        </span>
        <span className="acct-note">
          Once an account is on, its items are sent to your signed-in AI tools to rank them.
        </span>
      </div>
      <Row label="Check for news every">
        <OneOf
          label="Check for news every"
          options={LOOKS_EVERY_MIN.map((min) => [min, `${min} min`] as const)}
          value={inbox.everyMin}
          onPick={(everyMin) => save({ everyMin })}
        />
      </Row>
      {servers.length > 0 && <Repositories servers={servers} />}
      {ISSUES_AND_OTHERS_PULLS.map(turnOnOrOff)}
      <Row label="My own pull requests" hint="When no session is on them.">
        <OneOf
          label="My own pull requests"
          options={AFTER}
          value={inbox.myPullsAfterHours}
          onPick={(myPullsAfterHours) => save({ myPullsAfterHours })}
        />
      </Row>
      {turnOnOrOff([
        'openedByBots',
        'Things opened by bots',
        'Such as package updates. Off also leaves out ones assigned to me.'
      ])}
    </>
  )
}
