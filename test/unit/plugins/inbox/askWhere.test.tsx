// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import type { MainIpc, PreloadIpc } from '@core/ipc'
import type { InboxCardInput, InboxPlace } from '@shared/inbox'
import { Inbox } from '@plugins/inbox/main/inbox'
import { registerChannels } from '@plugins/inbox/main/channels'
import { bridge } from '@plugins/inbox/preload/bridge'
import { InboxPage } from '@plugins/inbox/renderer/Inbox'
import type { InboxSourceHandle, StartSessionRequest } from '@plugins/inbox/api'
import { useStore } from '@renderer/store'

const QUESTION = 'Start the session in which workspace?'
const ACME_TICK = 'Always use this account in acme-site'
const BLOG_TICK = 'Always use this account in blog'
const ACME: InboxPlace = {
  workspace: '/ws/acme',
  name: 'acme-site',
  tick: { label: ACME_TICK, detail: 'Next time Koloft will not ask' }
}
const BLOG: InboxPlace = { workspace: '/ws/blog', name: 'blog', tick: { label: BLOG_TICK } }
const DOCS: InboxPlace = { workspace: '/ws/docs', name: 'docs' }

const replyCard = (key: string, title: string, takes: string[] = []): InboxCardInput => ({
  key,
  title,
  level: 'normal',
  blocks: [{ type: 'input', id: 'note', placeholder: 'Optional note' }],
  actions: [
    {
      id: 'reply',
      label: 'Write a reply',
      style: 'main',
      takes,
      run: { type: 'new-session', task: 'Reply. Owner note: {answer:note}' }
    }
  ]
})

const languageCard = (options: string[], title = 'Mail from Ann'): InboxCardInput => ({
  key: 'm1',
  title,
  level: 'normal',
  blocks: [
    {
      type: 'choice',
      id: 'q',
      questions: [
        {
          id: 'how',
          text: 'How to answer?',
          multi: false,
          ownAnswer: false,
          options: options.map((label) => ({ id: label, label }))
        }
      ]
    }
  ],
  actions: [
    {
      id: 'reply',
      label: 'Write a reply',
      takes: ['q'],
      run: { type: 'new-session', task: 'Reply. {answer:q}' }
    },
    { id: 'file', label: 'File it', run: { type: 'new-session', task: 'File it' } }
  ]
})

let places: InboxPlace[]
let placesTheOwnerPicksFrom: InboxPlace[] | null
let startFails: boolean
let started: StartSessionRequest[]
let told: { workspace: string; ticked: boolean }[]
let inbox: Inbox
let source: InboxSourceHandle
let openExternal: ReturnType<typeof vi.fn>

function openKoloft(saved: ReturnType<Inbox['savedState']> | null = null): void {
  const main = new Map<string, (...args: never[]) => unknown>()
  const call = (channel: string, args: unknown[]): unknown =>
    main.get(channel)?.(...(structuredClone(args) as never[]))
  useStore.setState({ inboxAnswers: {} })
  inbox = new Inbox(
    {
      now: () => Date.now(),
      startSession: async (request) => {
        started.push(request)
        if (startFails) return { ok: false, why: 'No usable account' }
        return { ok: true, sessionRef: 'tab-1', title: 'Reply' }
      },
      notifyHighCard: () => {},
      changed: () => useStore.setState({ inbox: structuredClone(inbox.snapshot()) })
    },
    saved
  )
  registerChannels(
    {
      handle: (channel, handler) => void main.set(channel, handler),
      on: (channel, listener) => void main.set(channel, listener)
    } as MainIpc,
    {
      cards: inbox,
      toast: (text) => {
        throw new Error(text)
      }
    }
  )
  Object.defineProperty(window, 'api', {
    configurable: true,
    value: {
      ...bridge({
        send: (channel: string, ...args: unknown[]) => void call(channel, args)
      } as PreloadIpc),
      browser: { openExternal }
    }
  })
  source = inbox.register({
    id: 'mail',
    name: 'Mail',
    placesFor: async (_card, _action, ownerPicks) =>
      (ownerPicks && placesTheOwnerPicksFrom) || places,
    beforeStart: async (_card, _action, picked) => {
      if (picked) told.push({ ...picked })
      return { ok: true }
    }
  })
}

beforeEach(() => {
  placesTheOwnerPicksFrom = null
  startFails = false
  started = []
  told = []
  openExternal = vi.fn()
  vi.stubGlobal('matchMedia', () => ({ matches: true }))
  openKoloft()
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

const button = (name: string): HTMLButtonElement => screen.getByRole('button', { name })
const tick = (label: string): HTMLButtonElement | null =>
  screen.queryByText(label)?.closest('button') ?? null
const isOn = (el: HTMLElement | null): boolean => !!el?.classList.contains('on')
const click = (el: HTMLElement | null): void => void fireEvent.click(el as HTMLElement)

async function pressUntilAsked(): Promise<void> {
  click(button('Write a reply'))
  await screen.findByText(QUESTION)
}

async function doneAfterStart(): Promise<void> {
  click(button('Start'))
  await screen.findByText('All clear.')
}

describe('the question an Inbox card asks when its source offers workspaces', () => {
  it('takes the place of the buttons, lets Start be pressed only once a workspace is picked, and starts there with the words typed before', async () => {
    places = [ACME, DOCS]
    source.post(replyCard('m1', 'Mail from Ann', ['note']))
    render(<InboxPage />)
    fireEvent.change(screen.getByPlaceholderText('Optional note'), {
      target: { value: 'be kind' }
    })
    await pressUntilAsked()

    expect(screen.queryByRole('button', { name: 'Write a reply' })).toBeNull()
    expect(screen.queryByText('Starting session…')).toBeNull()
    expect(button('Cancel').disabled).toBe(false)
    expect(isOn(button('acme-site'))).toBe(false)
    expect(isOn(button('docs'))).toBe(false)
    expect(button('Start').disabled).toBe(true)

    click(button('docs'))
    expect(isOn(button('docs'))).toBe(true)
    expect(isOn(button('acme-site'))).toBe(false)
    expect(button('Start').disabled).toBe(false)
    expect(started).toEqual([])

    await doneAfterStart()
    expect(told).toEqual([{ workspace: '/ws/docs', ticked: false }])
    expect(started).toHaveLength(1)
    expect(started[0].workspace).toBe('/ws/docs')
    expect(started[0].task).toContain('Owner note: «be kind»')
  })

  it('has the only workspace already picked, with its tick shown but not ticked', async () => {
    places = [ACME]
    source.post(replyCard('m1', 'Mail from Ann'))
    render(<InboxPage />)
    await pressUntilAsked()

    expect(isOn(button('acme-site'))).toBe(true)
    expect(button('Start').disabled).toBe(false)
    expect(tick(ACME_TICK)?.textContent).toContain('Next time Koloft will not ask')
    expect(isOn(tick(ACME_TICK))).toBe(false)

    click(tick(ACME_TICK))
    expect(isOn(tick(ACME_TICK))).toBe(true)
    await doneAfterStart()
    expect(told).toEqual([{ workspace: '/ws/acme', ticked: true }])
  })

  it('shows a tick only while its workspace is picked, and picking another workspace unticks it', async () => {
    places = [ACME, BLOG, DOCS]
    source.post(replyCard('m1', 'Mail from Ann'))
    render(<InboxPage />)
    await pressUntilAsked()
    expect(tick(ACME_TICK)).toBeNull()
    expect(tick(BLOG_TICK)).toBeNull()

    click(button('acme-site'))
    click(tick(ACME_TICK))
    expect(isOn(tick(ACME_TICK))).toBe(true)

    click(button('blog'))
    expect(tick(ACME_TICK)).toBeNull()
    expect(isOn(tick(BLOG_TICK))).toBe(false)

    click(button('docs'))
    expect(tick(BLOG_TICK)).toBeNull()

    click(button('acme-site'))
    expect(isOn(tick(ACME_TICK))).toBe(false)
    await doneAfterStart()
    expect(told).toEqual([{ workspace: '/ws/acme', ticked: false }])
  })

  it('keeps number keys away from the buttons behind it, and Cancel brings back the buttons and the typed words', async () => {
    places = [ACME, DOCS]
    source.post(replyCard('m1', 'Mail from Ann', ['note']))
    const { container } = render(<InboxPage />)
    const page = container.querySelector('.inbox-page') as HTMLElement
    fireEvent.change(screen.getByPlaceholderText('Optional note'), {
      target: { value: 'be kind' }
    })
    fireEvent.keyDown(page, { key: '1' })
    await screen.findByText(QUESTION)

    const pressed = vi.spyOn(window.api.inbox, 'press')
    for (const key of ['1', '2', '3']) fireEvent.keyDown(page, { key })
    expect(pressed).not.toHaveBeenCalled()

    click(button('Cancel'))
    expect(screen.queryByText(QUESTION)).toBeNull()
    expect(button('Write a reply').disabled).toBe(false)
    const typed = screen.getByPlaceholderText('Optional note') as HTMLInputElement
    expect(typed.value).toBe('be kind')
    expect(typed.disabled).toBe(false)
    expect(started).toEqual([])
  })

  it('leaves "Open" on the card in place of its button while another card is the open one', async () => {
    places = [ACME, DOCS]
    source.post(replyCard('m1', 'Mail from Ann'))
    source.post(replyCard('m2', 'Mail from Bob'))
    render(<InboxPage />)
    const cardOf = (title: string) =>
      within(screen.getByText(title).closest('[data-cid]') as HTMLElement)
    click(cardOf('Mail from Ann').getByRole('button', { name: 'Write a reply' }))
    await screen.findByText(QUESTION)

    click(screen.getByText('Mail from Bob'))
    expect(screen.queryByText(QUESTION)).toBeNull()
    expect(cardOf('Mail from Ann').queryByRole('button', { name: 'Write a reply' })).toBeNull()

    click(cardOf('Mail from Ann').getByRole('button', { name: 'Open' }))
    expect(cardOf('Mail from Ann').getByText(QUESTION)).toBeTruthy()
    expect(cardOf('Mail from Bob').getByRole('button', { name: 'Write a reply' })).toBeTruthy()
  })

  it('keeps the links of the card on screen, and a click still opens them', async () => {
    places = [ACME, DOCS]
    source.post({
      ...replyCard('m1', 'Mail from Ann'),
      links: [{ label: 'Open the mail', to: { type: 'browser', url: 'https://mail.test/m1' } }]
    })
    render(<InboxPage />)
    await pressUntilAsked()
    click(button('Open the mail ›'))
    expect(openExternal).toHaveBeenCalledWith('https://mail.test/m1')
    expect(screen.getByText(QUESTION)).toBeTruthy()
  })

  it('goes away when an update changes the options of the question already answered, and the old answer cannot be sent', async () => {
    places = [ACME, DOCS]
    source.post(languageCard(['Say yes', 'Say no']))
    render(<InboxPage />)
    click(button('Say yes'))
    await pressUntilAsked()

    act(() => void source.post(languageCard(['Ask for a date', 'Ask for a place'])))
    expect(screen.queryByText(QUESTION)).toBeNull()
    expect(button('File it').disabled).toBe(false)
    expect(button('Write a reply').disabled).toBe(true)

    click(button('Ask for a date'))
    expect(button('Write a reply').disabled).toBe(false)
  })

  it('offers Try again after a failed start until an update changes a question that was answered, which takes the failure line away too', async () => {
    places = [ACME, DOCS]
    startFails = true
    source.post(languageCard(['Say yes', 'Say no']))
    render(<InboxPage />)
    click(button('Say yes'))
    await pressUntilAsked()
    click(button('docs'))
    click(button('Start'))
    await screen.findByText(/No usable account/)
    expect(button('Try again ›')).toBeTruthy()

    act(() => void source.post(languageCard(['Say yes', 'Say no'], 'Mail from Ann (2)')))
    expect(screen.getByText('Mail from Ann (2)')).toBeTruthy()
    expect(button('Try again ›')).toBeTruthy()

    act(() => void source.post(languageCard(['Ask for a date', 'Ask for a place'])))
    expect(button('Ask for a date')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Try again ›' })).toBeNull()
    expect(screen.queryByText(/No usable account/)).toBeNull()
  })

  it('takes no pick and no Start while the source is not ready', async () => {
    places = [ACME]
    source.post(replyCard('m1', 'Mail from Ann'))
    render(<InboxPage />)
    await pressUntilAsked()
    expect(button('Start').disabled).toBe(false)

    const { inbox } = useStore.getState()
    act(() => useStore.setState({ inbox: { ...inbox, ready: [] } }))
    expect(button('Start').disabled).toBe(true)
    expect(button('acme-site').disabled).toBe(true)
  })
})

describe('a card that says which workspace it starts in', () => {
  const STARTS_IN = 'Starts in docs ▾'

  it.each(['open', 'closed up'])(
    'on the %s card a click on it asks the same question with that workspace picked; Cancel brings the card back, and its button starts there without asking',
    async (shape) => {
      places = []
      placesTheOwnerPicksFrom = [{ ...DOCS, picked: true }, ACME, BLOG]
      if (shape === 'closed up') source.post(replyCard('m0', 'Mail from Bob'), { order: 0 })
      source.post(replyCard('m1', 'Mail from Ann'), {
        order: 1,
        startsIn: { workspace: DOCS.workspace, name: DOCS.name }
      })
      render(<InboxPage />)
      expect(!!button(STARTS_IN).closest('.ibx-item.focus')).toBe(shape === 'open')
      click(button(STARTS_IN))
      await screen.findByText(QUESTION)
      expect(started).toEqual([])
      expect(['docs', 'acme-site', 'blog'].map((name) => isOn(button(name)))).toEqual([
        true,
        false,
        false
      ])
      expect(button('Start').disabled).toBe(false)

      click(button('Cancel'))
      expect(screen.queryByText(QUESTION)).toBeNull()
      const card = within(button(STARTS_IN).closest('[data-cid]') as HTMLElement)
      click(card.getByRole('button', { name: 'Write a reply' }))
      await vi.waitFor(() => expect(started).toHaveLength(1))
      expect(screen.queryByText(QUESTION)).toBeNull()
      expect(told).toEqual([])
    }
  )
})

describe('a source knows which of its cards the owner is not done with', () => {
  const notDone = (): string[] =>
    source.list().flatMap(({ key, ownerIsNotDone }) => (ownerIsNotDone ? [key] : []))

  it('one with a word typed or an option picked, also after the page is left, until the word is gone or the card is dismissed or sent', async () => {
    places = []
    source.post(languageCard(['Say yes', 'Say no']))
    source.post(replyCard('m2', 'Mail from Bob', ['note']))
    const page = render(<InboxPage />)
    expect(notDone()).toEqual([])

    click(screen.getByText('Mail from Bob'))
    const type = (value: string): void =>
      void fireEvent.change(screen.getByPlaceholderText('Optional note'), { target: { value } })
    type('be kind')
    expect(notDone()).toEqual(['m2'])
    type('')
    expect(notDone()).toEqual([])
    type('be kind')

    click(screen.getByText('Mail from Ann'))
    click(button('Say yes'))
    expect(notDone().sort()).toEqual(['m1', 'm2'])
    page.unmount()
    expect(notDone().sort()).toEqual(['m1', 'm2'])

    render(<InboxPage />)
    act(() => window.api.inbox.dismiss(source.list().find((c) => c.key === 'm2')!.id))
    expect(notDone()).toEqual(['m1'])
    click(button('Write a reply'))
    await vi.waitFor(() => expect(notDone()).toEqual([]))
    expect(started).toHaveLength(1)
  })

  it('never hears, even for a moment, that none is being answered while the owner starts and clears another one, or leaves the page and comes back', () => {
    source.post(languageCard(['Say yes', 'Say no']))
    source.post(replyCard('m2', 'Mail from Bob', ['note']))
    const page = render(<InboxPage />)
    const told = vi.spyOn(window.api.inbox, 'answering')
    click(screen.getByText('Mail from Ann'))
    click(button('Say yes'))
    click(screen.getByText('Mail from Bob'))
    for (const value of ['be kind', ''])
      fireEvent.change(screen.getByPlaceholderText('Optional note'), { target: { value } })
    expect(told.mock.calls.map(([ids]) => ids.length)).toEqual([1, 2, 1])

    page.unmount()
    render(<InboxPage />)
    expect(told.mock.calls.filter(([ids]) => !ids.length)).toEqual([])
  })

  it('not one that its source closed after the page was left and then brings back', () => {
    const card = replyCard('m1', 'Mail from Ann')
    source.post(card)
    const page = render(<InboxPage />)
    fireEvent.change(screen.getByPlaceholderText('Optional note'), { target: { value: 'be kind' } })
    page.unmount()
    expect(notDone()).toEqual(['m1'])

    source.withdraw('m1')
    source.post(card, { bringBack: true })
    expect(source.list()[0].state).toBe('needs-you')
    expect(notDone()).toEqual([])
  })

  it('one whose session could not be started, also when the page is left, until it is dismissed', async () => {
    startFails = true
    places = []
    source.post(replyCard('m1', 'Mail from Ann'))
    const page = render(<InboxPage />)
    click(button('Write a reply'))
    await screen.findByText(/No usable account/)
    page.unmount()
    expect(notDone()).toEqual(['m1'])

    act(() => window.api.inbox.dismiss(source.list()[0].id))
    expect(notDone()).toEqual([])
  })
})

describe('the box for more words on an open card', () => {
  const ADD = 'Anything to add? (optional)'
  const cardWithOneButton = (key: string, title: string): InboxCardInput => ({
    key,
    title,
    level: 'normal',
    actions: [{ id: 'file', label: 'File it', run: { type: 'new-session', task: 'File it' } }]
  })
  const cardThatStartsOnAPick = (ownAnswer: boolean): InboxCardInput => ({
    key: 'm1',
    title: 'Mail from Ann',
    level: 'normal',
    blocks: [
      {
        type: 'choice',
        id: 'q',
        questions: [
          {
            id: 'how',
            text: 'How to answer?',
            multi: false,
            ownAnswer,
            options: [
              { id: 'yes', label: 'Say yes' },
              { id: 'no', label: 'Say no' }
            ]
          }
        ]
      }
    ],
    actions: [
      {
        id: 'reply',
        label: 'Write a reply',
        takes: ['q'],
        run: { type: 'new-session', task: 'Reply. {answers}' }
      }
    ]
  })
  const addBox = (): HTMLTextAreaElement => screen.getByPlaceholderText(ADD)
  const add = (value: string): void => void fireEvent.change(addBox(), { target: { value } })
  const toldAfterTheHead = (nth: number): string =>
    started[nth].task.split('\n').slice(1).join('\n')
  const startedTimes = (times: number): Promise<void> =>
    vi.waitFor(() => expect(started).toHaveLength(times))

  beforeEach(() => {
    places = []
  })

  it.each<[string, InboxCardInput, string[]]>([
    ['is on a card with a button', cardWithOneButton('m1', 'Mail from Ann'), [ADD]],
    ['is on a card that starts on a pick', cardThatStartsOnAPick(false), [ADD]],
    [
      'is not on a card with a text box of its own',
      replyCard('m1', 'Mail from Ann'),
      ['Optional note']
    ],
    [
      'is not on a card that takes a typed answer of its own',
      cardThatStartsOnAPick(true),
      ['Type your own answer… (Enter sends it)']
    ],
    [
      'is not on a card without a button',
      { ...cardWithOneButton('m1', 'Mail from Ann'), actions: [] },
      []
    ]
  ])('%s', (_, card, boxes) => {
    source.post(card)
    render(<InboxPage />)
    const shown = screen.queryAllByRole<HTMLInputElement>('textbox')
    expect(shown.map((box) => box.placeholder)).toEqual(boxes)
  })

  it('left empty, one press tells the session what the button says and nothing more', async () => {
    source.post(cardWithOneButton('m1', 'Mail from Ann'))
    render(<InboxPage />)
    click(button('File it'))
    await startedTimes(1)
    expect(toldAfterTheHead(0)).toBe('File it')
  })

  it('adds its words, once, to the answer when a pick starts the session', async () => {
    source.post(cardThatStartsOnAPick(false))
    render(<InboxPage />)
    add('be kind')
    click(button('Say yes'))
    await startedTimes(1)
    const [task, ...added] = toldAfterTheHead(0).split('\n')
    expect(task).toBe('Reply. How to answer? «Say yes»')
    expect(added.join('\n').split('be kind')).toHaveLength(2)
  })

  it.each(['File it', 'Starts in docs ▾'])(
    'after a click on "%s" keeps its words while the card asks where and after a failed start, and each press sends what it shows then',
    async (asks) => {
      places = [DOCS]
      placesTheOwnerPicksFrom = [DOCS]
      startFails = true
      source.post(cardWithOneButton('m1', 'Mail from Ann'), {
        startsIn: { workspace: DOCS.workspace, name: DOCS.name }
      })
      render(<InboxPage />)
      add('first words')
      click(button(asks))
      await screen.findByText(QUESTION)
      expect(addBox().value).toBe('first words')

      add('second words')
      click(button('Start'))
      await screen.findByText(/No usable account/)
      expect(addBox().value).toBe('second words')

      add('third words')
      click(button('Try again ›'))
      await startedTimes(2)
      await screen.findByText(/No usable account/)
      add('')
      click(button('Try again ›'))
      await startedTimes(3)
      const sent = started.map(({ task }) => task.match(/(first|second|third) words/g))
      expect(sent).toEqual([['second words'], ['third words'], null])
      expect(toldAfterTheHead(2)).toBe('File it')
    }
  )

  it.each([
    ['typed and not sent yet', 'File it', 'last words'],
    ['changed while the card asks where', 'Start', 'last words'],
    ['emptied after a failed start', 'Try again ›', '']
  ])(
    'shows what was last typed when the owner leaves the page and comes back, and the next press sends that: %s',
    async (_, nextPress, last) => {
      places = nextPress === 'Start' ? [DOCS] : []
      startFails = nextPress === 'Try again ›'
      source.post(cardWithOneButton('m1', 'Mail from Ann'))
      const page = render(<InboxPage />)
      if (nextPress !== 'File it') {
        add('first words')
        click(button('File it'))
        await screen.findByRole('button', { name: nextPress })
      }
      add(last)
      page.unmount()
      render(<InboxPage />)
      expect(addBox().value).toBe(last)

      started = []
      click(button(nextPress))
      await startedTimes(1)
      expect(started[0].task.match(/(first|last) words/g)).toEqual(last ? [last] : null)
    }
  )

  it('keeps the words of a failed start when Koloft was restarted and the owner then picks another workspace', async () => {
    placesTheOwnerPicksFrom = [DOCS]
    startFails = true
    const post = (): unknown =>
      source.post(cardWithOneButton('m1', 'Mail from Ann'), {
        startsIn: { workspace: ACME.workspace, name: ACME.name }
      })
    post()
    const page = render(<InboxPage />)
    add('be kind')
    click(button('File it'))
    await screen.findByText(/No usable account/)

    page.unmount()
    openKoloft(JSON.parse(JSON.stringify(inbox.savedState())))
    post()
    render(<InboxPage />)
    startFails = false
    click(button('Starts in acme-site ▾'))
    await screen.findByText(QUESTION)
    expect(addBox().value).toBe('be kind')
    await doneAfterStart()
    expect(started.at(-1)).toMatchObject({
      workspace: DOCS.workspace,
      task: expect.stringContaining('be kind')
    })
  })

  it('while it holds words, its card offers "Open" and not its button once another card is the open one', () => {
    source.post(cardWithOneButton('m1', 'Mail from Ann'))
    source.post(cardWithOneButton('m2', 'Mail from Bob'))
    render(<InboxPage />)
    const buttonsOfAnn = (): (string | null)[] =>
      within(screen.getByText('Mail from Ann').closest('[data-cid]') as HTMLElement)
        .getAllByRole('button')
        .map((b) => b.textContent)
    click(screen.getByText('Mail from Ann'))
    add('be kind')
    click(screen.getByText('Mail from Bob'))
    expect(buttonsOfAnn()).toEqual(['Dismiss', 'Open'])

    click(button('Open'))
    expect(addBox().value).toBe('be kind')
    add('')
    click(screen.getByText('Mail from Bob'))
    expect(buttonsOfAnn()).toEqual(['Dismiss', 'File it'])
  })

  it('stays in place with the focus in it while the owner types, also when a more important card arrives above', () => {
    source.post(cardWithOneButton('m1', 'Mail from Ann'))
    render(<InboxPage />)
    const box = addBox()
    box.focus()
    add('be kind')
    act(() => void source.post({ ...cardWithOneButton('m2', 'Mail from Bob'), level: 'high' }))

    const titles = screen.getAllByText(/^Mail from/).map((title) => title.textContent)
    expect(titles).toEqual(['Mail from Bob', 'Mail from Ann'])
    expect(document.activeElement).toBe(box)
    expect(box.value).toBe('be kind')
  })

  it.each<[string, Partial<InboxCardInput>]>([
    ['has no button any more', { actions: [] }],
    ['has a text box of its own', { blocks: replyCard('m1', 'Mail from Ann').blocks }]
  ])(
    'when an update takes it away, as the card %s, its words no longer count as the owner not being done; once it is back they are in it and count again',
    (_, change) => {
      const card = cardWithOneButton('m1', 'Mail from Ann')
      const isNotDone = (): boolean => source.list()[0].ownerIsNotDone
      source.post(card)
      render(<InboxPage />)
      add('be kind')
      expect(isNotDone()).toBe(true)

      act(() => void source.post({ ...card, ...change }))
      expect(screen.queryByPlaceholderText(ADD)).toBeNull()
      expect(isNotDone()).toBe(false)

      act(() => void source.post(card))
      expect(addBox().value).toBe('be kind')
      expect(isNotDone()).toBe(true)
    }
  )

  it('keeps the keys that elsewhere on the page press a button or open another card', () => {
    source.post(cardWithOneButton('m1', 'Mail from Ann'))
    source.post(cardWithOneButton('m2', 'Mail from Bob'))
    render(<InboxPage />)
    const pressed = vi.spyOn(window.api.inbox, 'press')
    const box = addBox()
    for (const key of ['1', '2', '3', 'ArrowDown', 'ArrowUp']) {
      const theBoxGetsIt = fireEvent.keyDown(box, { key })
      expect(theBoxGetsIt).toBe(true)
      expect(addBox()).toBe(box)
    }
    expect(pressed).not.toHaveBeenCalled()
  })
})
