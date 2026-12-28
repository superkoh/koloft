// @vitest-environment jsdom
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest'
import { render, cleanup, act, fireEvent, within } from '@testing-library/react'
import type { AccountAddResult, AccountKind, AccountView } from '@shared/types'
import { ACCOUNT_KINDS, SIGN_IN_FOLDER_KINDS } from '@shared/types'
import { AGENT_IDS, accountKindFacts, agentManifest, type AgentId } from '@core/agent/registry'

vi.mock('../../src/renderer/src/components/settings/GitAccountsSection', () => ({
  GitAccountsSection: () => null
}))

const PINNED = './accounts-pane-text'

type SignInReply = 'ok' | 'invalid-name' | 'duplicate' | 'keychain' | 'unknown'
interface HeldFailure {
  kind: AccountKind
  name: string
  again: boolean
  tail: string
}

const fake = {
  log: [] as string[],
  installed: [] as AgentId[],
  rows: [] as AccountView[],
  addReply: Promise.resolve<AccountAddResult>({ ok: true }),
  signInReply: Promise.resolve<SignInReply>('ok'),
  removeWorks: true,
  held: null as HeldFailure | null,
  toolsChanged: new Set<() => void>()
}

const SIGN_IN_TAB = { tabId: 'sign-in-tab', cwd: '/sign-in-home' }

const askedToSignIn = (kind: AccountKind, name: string, again?: boolean): void => {
  fake.log.push(`sign-in asked: ${kind} "${name}"${again ? ' again' : ''}`)
}

const accounts = {
  list: () => Promise.resolve(fake.rows),
  onUpdate: () => () => {},
  probe: () => Promise.resolve([]),
  add: (name: string, kind: AccountKind, secret: string, endpoint?: object) => {
    fake.log.push(
      `added: ${kind} "${name}" with a secret of ${secret.length} characters` +
        (endpoint ? ` at ${JSON.stringify(endpoint)}` : '')
    )
    return fake.addReply
  },
  replaceKey: (name: string, kind: AccountKind, key: string) => {
    fake.log.push(`key replaced: ${kind} "${name}" with a key of ${key.length} characters`)
    return fake.addReply
  },
  remove: async () => fake.removeWorks,
  beginSignIn: async (kind: AccountKind, name: string, again?: boolean) => {
    askedToSignIn(kind, name, again)
    const reply = await fake.signInReply
    if (reply !== 'ok') return { ok: false, error: reply }
    const inATab = accountKindFacts(kind).isASignInFolder
    return {
      ok: true,
      progress: inATab
        ? { kind, name, again: !!again, phase: 'inATab', tab: SIGN_IN_TAB }
        : { kind, name, again: !!again, phase: 'starting' }
    }
  },
  endSignIn: (kind: AccountKind, name: string) =>
    fake.log.push(
      fake.held?.kind === kind && fake.held.name === name
        ? 'held failure dismissed'
        : `sign-in ended: ${kind}`
    ),
  heldSignInFailure: async () => fake.held && { ...fake.held, phase: 'failed' },
  onSignInProgress: () => () => {}
}

Element.prototype.scrollIntoView = () => {}

;(window as unknown as { api: unknown }).api = {
  accounts,
  sessions: {
    backends: () =>
      Promise.resolve(AGENT_IDS.map((id) => ({ id, available: fake.installed.includes(id) }))),
    onToolsChanged: (listener: () => void) => {
      fake.toolsChanged.add(listener)
      return () => fake.toolsChanged.delete(listener)
    },
    installTool: (id: AgentId) => {
      fake.log.push(`install asked: ${id}`)
      return Promise.resolve({ tabId: 'install-tab', cwd: '/install-home' })
    }
  },
  os: { open: (url: string) => fake.log.push(`opened in the browser: ${url}`) }
}

const { AccountsPane, AddAccountDialog, SignInFailedDialog } =
  await import('../../src/renderer/src/components/settings/AccountsPane')
const { useStore } = await import('../../src/renderer/src/store')

let shots: string[] = []

const markup = (el: Element): string => el.outerHTML.replace(/></g, '>\n<')

function shoot(title: string, el: Element | null = document.querySelector('.acct-add')): void {
  const tabs = useStore.getState().tabs.map((t) => `tab opened: "${t.title}" ${t.id} in ${t.cwd}`)
  shots.push([`=== ${title} ===`, el ? markup(el) : '(no form)', ...fake.log, ...tabs].join('\n'))
  fake.log = []
  useStore.setState({ tabs: [], signIn: null })
}

const pinned = (name: string): Promise<void> =>
  expect(shots.join('\n\n') + '\n').toMatchFileSnapshot(`${PINNED}/${name}.txt`)

const settle = (): Promise<void> => act(async () => {})

function held<T>(): { promise: Promise<T>; answer(v: T): Promise<void> } {
  let answer!: (v: T) => void
  const promise = new Promise<T>((resolve) => (answer = resolve))
  return { promise, answer: (v) => act(async () => answer(v)) }
}

const typeInto = (input: Element | null, value: string): void => {
  fireEvent.change(input as Element, { target: { value } })
}

const formButton = (label: RegExp): HTMLElement =>
  within(document.querySelector('.acct-add') as HTMLElement).getByRole('button', { name: label })

function sectionOf(id: AgentId): HTMLElement {
  const group = Array.from(document.querySelectorAll('.set-grp')).find(
    (g) => g.textContent === agentManifest(id).name
  )
  let el = group?.nextElementSibling
  while (el && !el.classList.contains('acct-section')) el = el.nextElementSibling
  return el as HTMLElement
}

beforeEach(() => {
  shots = []
  fake.log = []
  fake.held = null
  fake.rows = []
  fake.installed = [...AGENT_IDS]
  useStore.setState({ tabs: [], signIn: null, accountLogin: null })
})

afterEach(() => cleanup())

const agentOfFolder = (kind: AccountKind): AgentId =>
  AGENT_IDS.find((id) => agentManifest(id).accountKinds.some((own) => own.id === kind))!

const accountOf = (kind: AccountKind, name: string): AccountView => ({
  name,
  kind,
  enabled: true,
  fable: 'unknown',
  status: 'expired',
  addedAt: 0
})

describe('Settings ▸ Accounts forms the screenshots cannot reach keep every word, attribute and effect', () => {
  for (const kind of ACCOUNT_KINDS) {
    it(`the paste form of ${kind}: empty, busy, each refusal, and what happens once a saved account does not read signed in`, async () => {
      render(<AddAccountDialog kind={kind} onClose={() => fake.log.push('form closed')} />)
      await settle()
      shoot('empty')
      const [name, ...more] = Array.from(document.querySelectorAll('.acct-add input'))
      typeInto(name, 'acct')
      const secret = more.pop()
      for (const [i, extra] of more.entries())
        typeInto(extra, i === 0 ? 'https://gw.example.invalid/v1' : 'house-model')
      typeInto(secret as Element, 'sekret-1234')
      shoot('filled')

      const busy = held<AccountAddResult>()
      fake.addReply = busy.promise
      fireEvent.click(formButton(/save/i))
      shoot('busy')
      await busy.answer({ ok: false, error: 'invalid-name' })
      shoot('refused: invalid-name')

      for (const error of ['duplicate', 'invalid-endpoint', 'network'] as const) {
        typeInto(secret as Element, 'sekret-1234')
        fake.addReply = Promise.resolve({ ok: false, error })
        fireEvent.click(formButton(/save/i))
        await settle()
        shoot(`refused: ${error}`)
      }

      typeInto(secret as Element, 'sekret-1234')
      fake.addReply = Promise.resolve({ ok: false, account: accountOf(kind, 'acct') })
      fake.signInReply = Promise.resolve('keychain')
      fireEvent.click(formButton(/save/i))
      await settle()
      shoot('saved but not signed in, and its sign-in could not start')

      typeInto(secret as Element, 'sekret-1234')
      fake.addReply = Promise.resolve({ ok: false, account: accountOf(kind, 'acct') })
      fake.signInReply = Promise.resolve('ok')
      fireEvent.click(formButton(/save/i))
      await settle()
      shoot('saved but not signed in, and its sign-in started')

      await pinned(`paste-form-${kind}`)
    })
  }

  for (const kind of SIGN_IN_FOLDER_KINDS) {
    it(`Replace key is on every ${kind} row that runs on a pasted key, switched off or not set up yet too, and on no row signed in through a browser; its form names the account and takes only a key, no other form can be opened while that key is being saved, a save that fails says so, and one that worked closes it`, async () => {
      const onAKey = { apiKey: true, status: 'ok' } as const
      fake.rows = [
        { ...accountOf(kind, 'browser'), status: 'ok' },
        accountOf(kind, 'browser-expired'),
        { ...accountOf(kind, 'keyed'), ...onAKey },
        { ...accountOf(kind, 'keyed-off'), ...onAKey, enabled: false },
        { ...accountOf(kind, 'keyed-unverified'), apiKey: true, status: 'unverified' }
      ]
      render(<AccountsPane />)
      await settle()
      const rowOf = (name: string): HTMLElement =>
        Array.from(document.querySelectorAll<HTMLElement>('.acct-row')).find(
          (row) => row.querySelector('.acct-name')?.textContent === name
        )!
      const buttonsOf = (name: string): string[] =>
        Array.from(rowOf(name).querySelectorAll('.acct-relogin')).map((b) => b.textContent!)
      expect(fake.rows.map((row) => [row.name, ...buttonsOf(row.name)])).toEqual([
        ['browser'],
        ['browser-expired', 'Sign in again'],
        ['keyed', 'Replace key'],
        ['keyed-off', 'Replace key'],
        ['keyed-unverified', 'Sign in again', 'Replace key']
      ])

      const opensAnotherForm = (): string[] =>
        Array.from(
          document.querySelectorAll<HTMLButtonElement>('.acct-relogin, .acct-foot button')
        ).map((b) => `${b.textContent}: ${b.disabled ? 'waits' : 'can be clicked'}`)
      const replaceKeyOf = async (name: string): Promise<void> => {
        fireEvent.click(within(rowOf(name)).getByRole('button', { name: 'Replace key' }))
        await settle()
        expect(document.querySelectorAll('.acct-add')).toHaveLength(1)
      }
      const saveANewKey = async (reply: AccountAddResult): Promise<void> => {
        typeInto(document.querySelector('.acct-add input[type="password"]'), 'sekret-1234')
        const saving = held<AccountAddResult>()
        fake.addReply = saving.promise
        const before = opensAnotherForm()
        expect(before.every((button) => button.endsWith(': can be clicked'))).toBe(true)
        fireEvent.click(formButton(/^Save$/))
        expect(opensAnotherForm()).toEqual(
          before.map((button) => button.replace('can be clicked', 'waits'))
        )
        await saving.answer(reply)
        await settle()
        expect(opensAnotherForm()).toEqual(before)
      }
      await replaceKeyOf('keyed-off')
      expect(sectionOf(agentOfFolder(kind)).querySelector('.acct-add')).not.toBeNull()
      shoot('opened')
      await saveANewKey({ ok: false, error: 'unknown' })
      shoot('not saved')
      await saveANewKey({ ok: true, account: fake.rows[3] })
      shoot('saved')

      fake.signInReply = Promise.resolve('ok')
      await replaceKeyOf('keyed-unverified')
      shoot('opened on a row not set up yet')
      await saveANewKey({ ok: false, account: fake.rows[4] })
      shoot('saved on a row not set up yet')
      await pinned(`replace-key-${kind}`)
    })
  }

  it('a Replace key form closes once its own account is deleted, and stays open when that delete fails or another account goes, one of another agent with the same name too', async () => {
    const [kind, otherKind] = SIGN_IN_FOLDER_KINDS
    fake.rows = [
      { ...accountOf(kind, 'work'), apiKey: true },
      { ...accountOf(kind, 'home'), apiKey: true },
      { ...accountOf(otherKind, 'work'), apiKey: true }
    ]
    render(<AccountsPane />)
    await settle()
    const rowOf = (of: AccountKind, name: string): HTMLElement =>
      Array.from(sectionOf(agentOfFolder(of)).querySelectorAll<HTMLElement>('.acct-row')).find(
        (row) => row.querySelector('.acct-name')?.textContent === name
      )!
    const remove = async (of: AccountKind, name: string, works: boolean): Promise<void> => {
      fake.removeWorks = works
      fireEvent.click(within(rowOf(of, name)).getByTitle('Delete account'))
      fireEvent.click(within(rowOf(of, name)).getByRole('button', { name: 'Delete' }))
      await settle()
    }
    const formsOpen = (): (string | null)[] =>
      Array.from(document.querySelectorAll('.acct-add-title')).map((title) => title.textContent)

    fireEvent.click(within(rowOf(kind, 'work')).getByRole('button', { name: 'Replace key' }))
    await remove(kind, 'work', false)
    expect(formsOpen()).toEqual(['Replace key work'])
    await remove(kind, 'home', true)
    await remove(otherKind, 'work', true)
    expect(formsOpen()).toEqual(['Replace key work'])
    await remove(kind, 'work', true)
    expect(formsOpen()).toEqual([])
  })

  for (const id of AGENT_IDS) {
    it(`the sign-in of ${id} opened from its section: the form, not installed yet, each refusal, a start, and a cancel`, async () => {
      fake.installed = AGENT_IDS.filter((other) => other !== id)
      render(<AccountsPane />)
      await settle()
      const signInButton = (): Element =>
        sectionOf(id).querySelector('.acct-foot button') as Element
      shoot('foot', sectionOf(id).querySelector('.acct-foot'))
      fireEvent.click(signInButton())
      await settle()
      shoot('form, the agent not installed')

      typeInto(document.querySelector('.acct-add input[type="text"]'), 'fresh')
      for (const reply of ['invalid-name', 'duplicate', 'keychain', 'unknown'] as const) {
        const start = held<SignInReply>()
        fake.signInReply = start.promise
        fireEvent.click(formButton(/^Sign in$/))
        shoot(`starting, then refused: ${reply}`)
        await start.answer(reply)
        shoot(`refused: ${reply}`)
      }

      fake.signInReply = Promise.resolve('ok')
      fireEvent.click(formButton(/^Sign in$/))
      await settle()
      shoot('started')
      const cancel = document.querySelector('.acct-add')
        ? within(document.querySelector('.acct-add') as HTMLElement).queryByRole('button', {
            name: /^Cancel( sign-in)?$/
          })
        : null
      if (cancel) fireEvent.click(cancel)
      await settle()
      shoot('cancelled')
      await pinned(`sign-in-${id}`)
    })
  }

  it('an agent whose command is not on this Mac offers, in its own section only, the install card of the Assist setup; the offer goes once it is installed, and a pane opened after the install never flashes it from the last answer', async () => {
    const [missing] = AGENT_IDS
    const allBut = AGENT_IDS.filter((other) => other !== missing)
    const toolsChanged = (): Promise<void> =>
      act(async () => fake.toolsChanged.forEach((listener) => listener()))
    const offers = (): Element[] => Array.from(document.querySelectorAll('.acct-section .choice'))
    fake.installed = allBut
    render(<AccountsPane />)
    await settle()
    expect(offers().map((o) => o.closest('.acct-section') === sectionOf(missing))).toEqual([true])

    fireEvent.click(offers()[0])
    await settle()
    expect(fake.log).toEqual([`install asked: ${missing}`])
    expect(useStore.getState().tabs.map((t) => t.id)).toEqual(['install-tab'])

    fake.installed = [...AGENT_IDS]
    await toolsChanged()
    expect(offers()).toEqual([])

    fake.installed = allBut
    await toolsChanged()
    expect(offers()).toHaveLength(1)
    cleanup()
    fake.installed = [...AGENT_IDS]
    render(<AccountsPane />)
    expect(offers()).toEqual([])
    await settle()
    expect(offers()).toEqual([])
  })

  it('the background sign-in box: the browser step with no link, a failure with no terminal and no output, a failure with a terminal shown, and trying again', async () => {
    render(<AccountsPane />)
    await settle()
    useStore.getState().beginLogin('oauth')
    await settle()
    const { setLoginProgress } = useStore.getState()
    for (const [title, progress] of [
      ['browser step, no link yet', { phase: 'browser', name: 'night' }],
      ['failed, no terminal, no output', { phase: 'failed', name: 'night' }],
      [
        'failed, with a terminal',
        { phase: 'failed', name: 'night', tail: 'last line', tabId: 'login-tab', cwd: '/home' }
      ]
    ] as const) {
      await act(async () => setLoginProgress(progress))
      shoot(title)
    }
    fireEvent.click(formButton(/^Show terminal$/))
    await settle()
    shoot('terminal shown')
    useStore.getState().beginLogin('oauth', 'night')
    await act(async () =>
      setLoginProgress({ phase: 'failed', name: 'night', tail: 'again failed' })
    )
    fireEvent.click(formButton(/^Try again$/))
    await settle()
    shoot('try again after a failed sign-in again')
    await pinned('sign-in-box-states')
  })

  it('Cancel sign-in in a box opened again while its background sign-in runs ends that sign-in by the name it started with', async () => {
    const ended: string[] = []
    const endSignIn = accounts.endSignIn
    accounts.endSignIn = (kind, name) => ended.push(`${kind} "${name}"`)
    try {
      useStore.getState().beginLogin('oauth')
      useStore.getState().setLoginProgress({ phase: 'browser', name: 'night' })
      render(<AccountsPane />)
      await settle()
      fireEvent.click(formButton(/^Cancel sign-in$/))
      expect(ended).toEqual(['oauth "night"'])
    } finally {
      accounts.endSignIn = endSignIn
    }
  })

  for (const kind of ACCOUNT_KINDS.filter((k) =>
    AGENT_IDS.some((id) =>
      agentManifest(id).accountKinds.some((own) => own.id === k && own.isASignInFolder)
    )
  )) {
    it(`a held failure of a ${kind} sign-in: new and again, with and without output, dismissed and tried again`, async () => {
      for (const again of [false, true]) {
        for (const tail of ['', 'the last lines']) {
          fake.held = { kind, name: 'kept', again, tail }
          render(<SignInFailedDialog />)
          await settle()
          shoot(`held failure, ${again ? 'again' : 'new'}, ${tail ? 'with' : 'no'} output`)
          cleanup()
        }
      }
      fake.held = { kind, name: 'kept', again: false, tail: 'x' }
      render(<SignInFailedDialog />)
      await settle()
      fireEvent.click(formButton(/^Cancel$/))
      await settle()
      shoot('dismissed', null)
      fake.signInReply = Promise.resolve('ok')
      fireEvent.click(formButton(/^Try again$/))
      await settle()
      shoot('tried again', null)
      await pinned(`held-failure-${kind}`)
    })
  }
})
