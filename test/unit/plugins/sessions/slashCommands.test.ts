import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import type { BackendId, SessionStatus } from '../../../../src/shared/types'
import { typeKeys } from '../../../../src/core/typeKeys'
import {
  A_MESSAGE_THAT_WAITED_FOR_A_TURN_STARTS_ITS_OWN_WITHIN_MS,
  A_REPLY_WRITTEN_AFTER_ITS_TURN_ENDED_LANDS_WITHIN_MS,
  A_TURN_SHOWS_AFTER_WHAT_STARTS_IT_WITHIN_MS,
  AN_ENTER_LANDS_WITHIN_MS,
  MORE_OUTPUT_SETTLES_MS,
  NOTHING_CAME_BACK_MS,
  SCREEN_SHOWS_THE_OUTPUT_MS,
  SlashCommands,
  WAITS_FOR_IDLE_MS,
  commandKeys,
  toCaller,
  type SlashDeps
} from '../../../../src/plugins/sessions/main/slashCommands'

const TAB = 'pty-child-1'
const turnIsOver = (s: SessionStatus): boolean => s === 'waiting' || s === 'idle'
let posts: string[] = []
const CALLER = toCaller((text) => void posts.push(text))
const RULE = '─'.repeat(40)

const SCREEN_BEFORE_TYPING = ['  REPLY(hi)', '', '›']

const recordInto =
  (typed: string[], onKey: (key: string) => void = () => undefined): SlashDeps['typeNow'] =>
  async (_t, keys, stillWanted) => {
    for (const key of keys) {
      if (!stillWanted()) return false
      typed.push(key)
      onKey(key)
    }
    return true
  }

const LOOKS_IF_IT_IS_READY_EVERY_MS = 100
const readyOnceItIs: SlashDeps['ready'] = (_t, isReady, ms) =>
  new Promise((resolve) => {
    const until = Date.now() + ms
    const look = (): void => {
      if (isReady()) resolve(true)
      else if (Date.now() >= until) resolve(false)
      else setTimeout(look, LOOKS_IF_IT_IS_READY_EVERY_MS)
    }
    look()
  })

function setup(over: Partial<SlashDeps> = {}, drawnOnceTyped?: string[]) {
  let status: SessionStatus = 'waiting'
  let key: string | undefined = 'session-1'
  const typed: string[] = []
  posts = []
  const deps: SlashDeps = {
    backendOf: () => 'claude',
    keyOf: () => key,
    turnOver: () => turnIsOver(status),
    asking: () => false,
    takesTyping: () => turnIsOver(status),
    panelOpen: async () => undefined,
    screen: async () => drawnOnceTyped && (typed.length ? drawnOnceTyped : SCREEN_BEFORE_TYPING),
    nextMirrorPull: () => undefined,
    ownerPressedAKeySince: () => false,
    ownerPressedEnterSince: () => false,
    timesKoloftReached: () => 0,
    koloftReachedAt: () => undefined,
    aMessageIsOnItsWay: () => false,
    turnSince: () => 0,
    ownerTypedWordsSince: () => false,
    ownerHasUnsentWords: () => false,
    ready: async (_t, ready) => ready(),
    withPastedPicturesWhereTheTabRuns: async (_t, text) => text,
    exclusive: (_t, typing) => typing(),
    typeNow: recordInto(typed),
    ...over
  }
  const slash = new SlashCommands(deps)
  return {
    slash,
    typed,
    posts,
    setStatus: (s: SessionStatus) => {
      status = s
      slash.turnOver(TAB, turnIsOver(s))
    },
    setKey: (k: string | undefined) => {
      key = k
    }
  }
}

const child = { name: 'fix-login', tabId: TAB, overseer: false }

beforeEach(() => vi.useFakeTimers())
afterEach(() => vi.useRealTimers())

describe('a slash command typed into a session', () => {
  it('is typed, then Esc closes the command menu, so Enter runs exactly what was typed and not the menu’s first entry', async () => {
    const { slash, typed } = setup()
    await slash.typeWhenIdle(child, '/co', CALLER)
    expect(typed).toEqual(['/co', '\x1b', '\r'])
  })

  it('in Codex, the box is emptied first, since an earlier unknown command stays in it', async () => {
    const { slash, typed } = setup({ backendOf: () => 'codex' })
    await slash.typeWhenIdle(child, '/compact', CALLER)
    expect(typed).toEqual(['\x05\x15', '/compact', '\x1b', '\r'])
  })

  it.each([
    ['claude', [RULE, '❯ /context', RULE, '  ⏵⏵ bypass permissions on']],
    ['codex', ['› /context', '', '  GPT-6.1-Sol default']]
  ] as const)(
    'in %s, an Enter read together with the Esc before it is lost and leaves the command in the box, so Koloft presses Enter once more',
    async (backend, screen) => {
      const { slash, typed, posts } = setup({ backendOf: () => backend }, [...screen])
      await slash.typeWhenIdle(child, '/context', CALLER)
      const keys = [...commandKeys('/context', backend), '\r']
      await vi.advanceTimersByTimeAsync(AN_ENTER_LANDS_WITHIN_MS)
      expect(typed).toEqual(keys)
      slash.output(TAB, { kind: 'details', text: '## Context Usage' })
      await vi.advanceTimersByTimeAsync(NOTHING_CAME_BACK_MS)
      expect(typed).toEqual(keys)
      expect(posts).toEqual(['⌨️ **fix-login** ran /context:\n## Context Usage'])
    }
  )

  describe('in Antigravity, which keeps a command’s output only on screen', () => {
    const DRAFT_SCREEN = [
      '      ▄▀▀▄        Antigravity CLI 1.4.12',
      '─'.repeat(60),
      '> hello there',
      '',
      '  REPLY(hi)',
      '',
      RULE,
      '> /usage',
      RULE,
      '> /usage  View model quota usage',
      '',
      '  ↑/↓ Navigate · enter Select · tab Complete'
    ]
    const OUTPUT_SCREEN = [
      '      ▄▀▀▄        Antigravity CLI 1.4.12',
      RULE,
      '>',
      RULE,
      '└ Models & Quota',
      '',
      '  ⢿  Loading quota summary...'
    ]
    const OUTPUT_IN_A_BLOCK = '```\n' + OUTPUT_SCREEN.join('\n') + '\n```'
    const EMPTY_BOX_SCREEN = ['      ▄▀▀▄        Antigravity CLI 1.4.12', RULE, '>', RULE]

    function agyWhoseEnterLandsOnThe(enterThatLands: number) {
      let shown = DRAFT_SCREEN
      let screenReads = 0
      const typed: string[] = []
      const { slash, posts } = setup({
        backendOf: () => 'agy',
        screen: async () => {
          screenReads++
          return typed.length ? shown : EMPTY_BOX_SCREEN
        },
        typeNow: recordInto(typed, () => {
          if (typed.filter((k) => k === '\r').length === enterThatLands) shown = OUTPUT_SCREEN
        })
      })
      return {
        slash,
        posts,
        typed,
        screenReads: () => screenReads,
        land: () => {
          shown = OUTPUT_SCREEN
        }
      }
    }

    it('a lost Enter leaves the command in the box under the completion menu, so Koloft presses Enter once more instead of posting that screen, and posts what the command then shows', async () => {
      const { slash, posts, typed } = agyWhoseEnterLandsOnThe(2)
      await slash.typeWhenIdle(child, '/usage', CALLER)
      await vi.advanceTimersByTimeAsync(SCREEN_SHOWS_THE_OUTPUT_MS)
      expect(typed).toEqual(['/usage', '\x1b', '\r'])
      expect(posts).toEqual([])
      await vi.advanceTimersByTimeAsync(AN_ENTER_LANDS_WITHIN_MS - SCREEN_SHOWS_THE_OUTPUT_MS)
      expect(typed).toEqual(['/usage', '\x1b', '\r', '\r'])
      await vi.advanceTimersByTimeAsync(SCREEN_SHOWS_THE_OUTPUT_MS + MORE_OUTPUT_SETTLES_MS)
      expect(typed).toEqual(['/usage', '\x1b', '\r', '\r', '\x1b', 'i\x05\x15'])
      expect(posts).toEqual([`⌨️ **fix-login** ran /usage:\n${OUTPUT_IN_A_BLOCK}`])
    })

    it('an Enter that lands only after the first look at the screen gets no second Enter, and its output is posted from the next look', async () => {
      const { slash, posts, typed, land } = agyWhoseEnterLandsOnThe(Infinity)
      await slash.typeWhenIdle(child, '/usage', CALLER)
      await vi.advanceTimersByTimeAsync(SCREEN_SHOWS_THE_OUTPUT_MS)
      land()
      await vi.advanceTimersByTimeAsync(
        AN_ENTER_LANDS_WITHIN_MS + SCREEN_SHOWS_THE_OUTPUT_MS + MORE_OUTPUT_SETTLES_MS
      )
      expect(typed).toEqual(['/usage', '\x1b', '\r', '\x1b', 'i\x05\x15'])
      expect(posts).toEqual([`⌨️ **fix-login** ran /usage:\n${OUTPUT_IN_A_BLOCK}`])
    })

    it('when the second Enter is lost too, Koloft stops looking at the screen, then closes the menu and empties the box, since Esc alone leaves the command typed', async () => {
      const { slash, posts, typed, screenReads } = agyWhoseEnterLandsOnThe(3)
      await slash.typeWhenIdle(child, '/usage', CALLER)
      await vi.advanceTimersByTimeAsync(NOTHING_CAME_BACK_MS - 1)
      expect(screenReads()).toBe(4)
      await vi.advanceTimersByTimeAsync(1 + MORE_OUTPUT_SETTLES_MS)
      expect(typed).toEqual(['/usage', '\x1b', '\r', '\r', '\x1b', 'i\x05\x15'])
      expect(posts).toHaveLength(1)
      expect(posts[0]).toContain('here is its screen')
    })
  })

  it('presses no second Enter into a panel the command opened, though the command’s echo still shows above it', async () => {
    const { slash, typed } = setup({
      screen: async () => ['❯ /config', RULE, '  Settings', '  Theme  dark']
    })
    await slash.typeWhenIdle(child, '/config', CALLER)
    await vi.advanceTimersByTimeAsync(AN_ENTER_LANDS_WITHIN_MS)
    expect(typed).toEqual(['/config', '\x1b', '\r'])
  })

  it.each([
    ['agy', ['\x1b', 'i\x05\x15']],
    ['codex', ['\x1b', 'q', '\x05\x15']]
  ] as const)(
    'in %s, which keeps a command’s output only on its screen, posts the screen in a code block soon after the Enter and presses its keys back to an empty box',
    async (backend, closing) => {
      const { slash, typed, posts } = setup({ backendOf: () => backend }, [
        '',
        'Models & Quota',
        'Gemini 3.1 Pro  42% left',
        ''
      ])
      await slash.typeWhenIdle(child, '/usage', CALLER)
      const keys = commandKeys('/usage', backend)
      expect(typed).toEqual(keys)
      await vi.advanceTimersByTimeAsync(SCREEN_SHOWS_THE_OUTPUT_MS + MORE_OUTPUT_SETTLES_MS)
      expect(typed).toEqual([...keys, ...closing])
      expect(posts).toEqual([
        '⌨️ **fix-login** ran /usage:\n```\nModels & Quota\nGemini 3.1 Pro  42% left\n```'
      ])
    }
  )

  it('in Antigravity before its first prompt, when it has no turn yet but takes typing, posts the screen a command drew and closes it', async () => {
    const { slash, typed, posts } = setup(
      { backendOf: () => 'agy', turnOver: () => false, takesTyping: () => true },
      ['└ Models & Quota', '  Gemini 3.1 Pro  42% left']
    )
    await slash.typeWhenIdle(child, '/usage', CALLER)
    await vi.advanceTimersByTimeAsync(SCREEN_SHOWS_THE_OUTPUT_MS + MORE_OUTPUT_SETTLES_MS)
    expect(typed).toEqual([...commandKeys('/usage', 'agy'), '\x1b', 'i\x05\x15'])
    expect(posts).toEqual([
      '⌨️ **fix-login** ran /usage:\n```\n└ Models & Quota\n  Gemini 3.1 Pro  42% left\n```'
    ])
  })

  it('in Antigravity, whose first command gives a tab its first conversation, the panel that command drew is still posted and closed', async () => {
    const { slash, typed, posts, setKey } = setup({ backendOf: () => 'agy' }, [
      'Select model',
      '› Gemini 3.1 Pro'
    ])
    setKey(undefined)
    await slash.typeWhenIdle(child, '/model', CALLER)
    setKey('conversation-1')
    slash.bound(TAB, 'conversation-1')
    await vi.advanceTimersByTimeAsync(SCREEN_SHOWS_THE_OUTPUT_MS + MORE_OUTPUT_SETTLES_MS)
    expect(typed).toEqual([...commandKeys('/model', 'agy'), '\x1b', 'i\x05\x15'])
    expect(posts).toEqual([
      '⌨️ **fix-login** ran /model:\nIt is a new conversation now, with the id conversation-1.\n\n```\nSelect model\n› Gemini 3.1 Pro\n```'
    ])
  })

  describe('in an Antigravity tab with no conversation yet, on a Mac so busy that the first command is handled only after the first look at the screen', () => {
    const NOT_YET_HANDLED_AT_THE_FIRST_LOOK_MS = SCREEN_SHOWS_THE_OUTPUT_MS + 200
    const JUST_AFTER_THE_CONVERSATION_MS = 100

    async function firstCommandHandledLate(
      text: string,
      drawnOnceHandled: string[],
      ownerTypesOnceHandled = false
    ) {
      let ownerTyped = false
      let screen = SCREEN_BEFORE_TYPING
      const { slash, typed, posts, setKey } = setup({
        backendOf: () => 'agy',
        turnOver: () => false,
        takesTyping: () => true,
        ownerPressedAKeySince: () => ownerTyped,
        screen: async () => screen
      })
      setKey(undefined)
      await slash.typeWhenIdle(child, text, CALLER)
      await vi.advanceTimersByTimeAsync(NOT_YET_HANDLED_AT_THE_FIRST_LOOK_MS)
      setKey('conversation-1')
      slash.bound(TAB, 'conversation-1')
      await vi.advanceTimersByTimeAsync(JUST_AFTER_THE_CONVERSATION_MS)
      screen = drawnOnceHandled
      ownerTyped = ownerTypesOnceHandled
      return { typed, posts }
    }

    it('the panel it draws just after its new conversation is known is in the one post, with the new id, and is closed', async () => {
      const { typed, posts } = await firstCommandHandledLate('/model', [
        'Select model',
        '› Gemini 3.1 Pro'
      ])
      await vi.advanceTimersByTimeAsync(NOTHING_CAME_BACK_MS * 2)
      expect(posts).toEqual([
        '⌨️ **fix-login** ran /model:\nIt is a new conversation now, with the id conversation-1.\n\n```\nSelect model\n› Gemini 3.1 Pro\n```'
      ])
      expect(typed).toEqual([...commandKeys('/model', 'agy'), '\x1b', 'i\x05\x15'])
    })

    it('one that draws nothing, like /new, is answered with the new id alone before the wait for nothing coming back is over, and no key is pressed after it', async () => {
      const { typed, posts } = await firstCommandHandledLate('/new', SCREEN_BEFORE_TYPING)
      const answer =
        '⌨️ **fix-login** ran /new:\nIt is a new conversation now, with the id conversation-1.'
      await vi.advanceTimersByTimeAsync(NOTHING_CAME_BACK_MS / 2)
      expect(posts).toEqual([answer])
      await vi.advanceTimersByTimeAsync(NOTHING_CAME_BACK_MS)
      expect(posts).toEqual([answer])
      expect(typed).toEqual(commandKeys('/new', 'agy'))
    })

    it('words the owner starts typing at the Mac just after /new gave the tab its conversation, and has not sent, are never posted: only the new id is, and no key is pressed', async () => {
      const { typed, posts } = await firstCommandHandledLate(
        '/new',
        [RULE, '> my unsent draft', RULE],
        true
      )
      await vi.advanceTimersByTimeAsync(NOTHING_CAME_BACK_MS * 2)
      expect(posts).toEqual([
        '⌨️ **fix-login** ran /new:\nIt is a new conversation now, with the id conversation-1.'
      ])
      expect(typed).toEqual(commandKeys('/new', 'agy'))
    })
  })

  it('in a tab whose agent keeps output only on screen, a screen still as it was before typing is not taken as the answer, so an answer drawn late is left to the last look', async () => {
    const { slash, typed, posts } = setup({ backendOf: () => 'codex' }, SCREEN_BEFORE_TYPING)
    await slash.typeWhenIdle(child, '/diff', CALLER)
    await vi.advanceTimersByTimeAsync(NOTHING_CAME_BACK_MS - 1)
    expect(typed).toEqual(commandKeys('/diff', 'codex'))
    expect(posts).toEqual([])
  })

  it('in a tab whose agent keeps output only on screen, nothing is read or pressed while a turn the command started runs', async () => {
    let working = false
    const { slash, typed, posts } = setup({
      backendOf: () => 'codex',
      turnOver: () => !working,
      takesTyping: () => !working,
      screen: async () => ['• Compacting', '›']
    })
    await slash.typeWhenIdle(child, '/compact', CALLER)
    working = true
    await vi.advanceTimersByTimeAsync(NOTHING_CAME_BACK_MS + MORE_OUTPUT_SETTLES_MS)
    expect(typed).toEqual(commandKeys('/compact', 'codex'))
    expect(posts).toEqual([])
  })

  it('in a tab whose agent keeps output only on screen, a new conversation id that comes before the first look is posted, and the screen is neither read nor closed', async () => {
    const { slash, typed, posts, setKey } = setup({
      backendOf: () => 'codex',
      screen: async () => ['  >_ OpenAI Codex', '›']
    })
    await slash.typeWhenIdle(child, '/new', CALLER)
    setKey('session-2')
    slash.bound(TAB, 'session-2')
    await vi.advanceTimersByTimeAsync(NOTHING_CAME_BACK_MS)
    expect(typed).toEqual(commandKeys('/new', 'codex'))
    expect(posts).toEqual([
      '⌨️ **fix-login** ran /new:\nIt is a new conversation now, with the id session-2.'
    ])
  })

  it('posts what the command printed once no more output follows, and counts as running until then', async () => {
    const { slash, posts } = setup()
    await slash.typeWhenIdle(child, '/cost', CALLER)
    slash.output(TAB, { kind: 'printed', text: 'Total cost: $0.01' })
    expect(posts).toEqual([])
    expect(slash.running(TAB)).toBe(true)
    await vi.advanceTimersByTimeAsync(MORE_OUTPUT_SETTLES_MS)
    expect(posts).toEqual(['⌨️ **fix-login** ran /cost:\nTotal cost: $0.01'])
    expect(slash.running(TAB)).toBe(false)
  })

  it('prefers the clean details a command adds over what it printed on screen', async () => {
    const { slash, posts } = setup()
    await slash.typeWhenIdle(child, '/context', CALLER)
    slash.output(TAB, { kind: 'printed', text: 'Context Usage ⛁ ⛁ ⛀' })
    slash.output(TAB, { kind: 'details', text: '## Context Usage\n**Tokens:** 28.5k / 200k' })
    await vi.advanceTimersByTimeAsync(MORE_OUTPUT_SETTLES_MS)
    expect(posts[0]).toBe(
      '⌨️ **fix-login** ran /context:\n## Context Usage\n**Tokens:** 28.5k / 200k'
    )
  })

  it('waits for a turn the command started and posts its reply', async () => {
    const { slash, posts, setStatus } = setup()
    await slash.typeWhenIdle(child, '/review', CALLER)
    setStatus('working')
    await vi.advanceTimersByTimeAsync(NOTHING_CAME_BACK_MS + MORE_OUTPUT_SETTLES_MS)
    expect(posts).toEqual([])
    slash.turnEnded(TAB, { said: [], reply: 'All good.', at: Date.now() })
    setStatus('waiting')
    await vi.advanceTimersByTimeAsync(MORE_OUTPUT_SETTLES_MS)
    expect(posts).toEqual(['⌨️ **fix-login** ran /review:\nAll good.'])
  })

  it('a turn the owner starts after the command, before it printed anything, is not taken as its result, and no screen of the owner’s turn is posted', async () => {
    let ownerSent = false
    const { slash, posts, setStatus } = setup({ ownerPressedEnterSince: () => ownerSent }, [
      RULE,
      '❯ what the owner asked',
      RULE
    ])
    await slash.typeWhenIdle(child, '/status', CALLER)
    ownerSent = true
    setStatus('working')
    expect(slash.running(TAB)).toBe(false)
    slash.turnEnded(TAB, { said: [], reply: 'OWNER REPLY', at: Date.now() })
    setStatus('waiting')
    await vi.advanceTimersByTimeAsync(A_REPLY_WRITTEN_AFTER_ITS_TURN_ENDED_LANDS_WITHIN_MS)
    expect(posts).toHaveLength(1)
    expect(posts[0]).not.toMatch(/OWNER REPLY|what the owner asked/)
  })

  it('a turn the owner starts after the command whose end reaches Koloft before its start, as a remote tab’s can, is not taken as its result either', async () => {
    let ownerSent = false
    const { slash, posts, setStatus } = setup({ ownerPressedEnterSince: () => ownerSent })
    await slash.typeWhenIdle(child, '/status', CALLER)
    ownerSent = true
    slash.turnEnded(TAB, { said: [], reply: 'OWNER REPLY', at: Date.now() })
    setStatus('working')
    setStatus('waiting')
    await vi.advanceTimersByTimeAsync(A_REPLY_WRITTEN_AFTER_ITS_TURN_ENDED_LANDS_WITHIN_MS)
    expect(posts).toHaveLength(1)
    expect(posts[0]).not.toContain('OWNER REPLY')
  })

  it('a turn the owner starts after the command printed hands back what it printed, not the owner’s reply', async () => {
    let ownerSent = false
    const { slash, posts, setStatus } = setup({ ownerPressedEnterSince: () => ownerSent })
    await slash.typeWhenIdle(child, '/cost', CALLER)
    slash.output(TAB, { kind: 'printed', text: 'Total cost: $0.01' })
    ownerSent = true
    setStatus('working')
    slash.turnEnded(TAB, { said: [], reply: 'OWNER REPLY', at: Date.now() })
    setStatus('waiting')
    await vi.advanceTimersByTimeAsync(MORE_OUTPUT_SETTLES_MS)
    expect(posts).toEqual(['⌨️ **fix-login** ran /cost:\nTotal cost: $0.01'])
  })

  it('a turn the command started still hands back its reply when the owner types while it runs', async () => {
    let ownerSent = false
    const { slash, posts, setStatus } = setup({ ownerPressedEnterSince: () => ownerSent })
    await slash.typeWhenIdle(child, '/review', CALLER)
    setStatus('working')
    ownerSent = true
    slash.turnEnded(TAB, { said: [], reply: 'All good.', at: Date.now() })
    setStatus('waiting')
    await vi.advanceTimersByTimeAsync(MORE_OUTPUT_SETTLES_MS)
    expect(posts).toEqual(['⌨️ **fix-login** ran /review:\nAll good.'])
  })

  it('a key the owner presses that sends nothing, before the command’s own turn reaches Koloft, does not cut that turn short', async () => {
    const { slash, posts, setStatus } = setup({ ownerPressedAKeySince: () => true })
    await slash.typeWhenIdle(child, '/review', CALLER)
    slash.turnEnded(TAB, { said: [], reply: 'All good.', at: Date.now() })
    setStatus('working')
    setStatus('waiting')
    await vi.advanceTimersByTimeAsync(MORE_OUTPUT_SETTLES_MS)
    expect(posts).toEqual(['⌨️ **fix-login** ran /review:\nAll good.'])
  })

  it('does not take the reply of the turn before it, whose end Koloft learns only after the command was typed', async () => {
    const { slash, posts, setStatus } = setup()
    const before = Date.now()
    await vi.advanceTimersByTimeAsync(1000)
    await slash.typeWhenIdle(child, '/compact', CALLER)
    slash.output(TAB, { kind: 'printed', text: 'Compacted' })
    slash.turnEnded(TAB, { said: [], reply: 'MANGO', at: before })
    setStatus('working')
    setStatus('waiting')
    await vi.advanceTimersByTimeAsync(MORE_OUTPUT_SETTLES_MS)
    expect(posts).toEqual(['⌨️ **fix-login** ran /compact:\nCompacted'])
  })

  it('a turn with nothing said, like a Codex compaction, is reported as done', async () => {
    const { slash, posts, setStatus } = setup({ backendOf: () => 'codex' })
    await slash.typeWhenIdle(child, '/compact', CALLER)
    setStatus('working')
    setStatus('waiting')
    await vi.advanceTimersByTimeAsync(MORE_OUTPUT_SETTLES_MS)
    expect(posts).toEqual(['⌨️ **fix-login** ran /compact:\nDone.'])
  })

  // CC§2
  it('in Claude, a turn the command started that has printed nothing settles when that turn ends, whose reply can land after the Stop, and posts the reply, not Done.; with no turn end it says Done. at last', async () => {
    const { slash, posts, setStatus } = setup()
    await slash.typeWhenIdle(child, '/koloft session list', CALLER)
    setStatus('working')
    setStatus('waiting')
    await vi.advanceTimersByTimeAsync(MORE_OUTPUT_SETTLES_MS)
    expect(posts).toEqual([])
    slash.turnEnded(TAB, { said: [], reply: 'No sessions.', at: Date.now() })
    await vi.advanceTimersByTimeAsync(MORE_OUTPUT_SETTLES_MS)
    expect(posts).toEqual(['⌨️ **fix-login** ran /koloft session list:\nNo sessions.'])

    await slash.typeWhenIdle(child, '/review', CALLER)
    setStatus('working')
    setStatus('waiting')
    await vi.advanceTimersByTimeAsync(A_REPLY_WRITTEN_AFTER_ITS_TURN_ENDED_LANDS_WITHIN_MS)
    expect(posts.at(-1)).toBe('⌨️ **fix-login** ran /review:\nDone.')
  })

  it('in a remote tab, waits after the turn ends for one more mirror pull, so output the transcript brings late, like "Compacted", is in the card', async () => {
    let pulled: () => void = () => undefined
    const { slash, posts, setStatus } = setup({
      nextMirrorPull: () => new Promise((done) => (pulled = done))
    })
    await slash.typeWhenIdle(child, '/compact', CALLER)
    setStatus('working')
    setStatus('waiting')
    await vi.advanceTimersByTimeAsync(NOTHING_CAME_BACK_MS + MORE_OUTPUT_SETTLES_MS)
    expect(posts).toEqual([])
    slash.output(TAB, { kind: 'printed', text: 'Compacted (ctrl+o to see full summary)' })
    await vi.advanceTimersByTimeAsync(MORE_OUTPUT_SETTLES_MS)
    expect(posts).toEqual([])
    pulled()
    await vi.advanceTimersByTimeAsync(MORE_OUTPUT_SETTLES_MS)
    expect(posts).toEqual([
      '⌨️ **fix-login** ran /compact:\nCompacted (ctrl+o to see full summary)'
    ])
  })

  it('/clear reports the new conversation id', async () => {
    const { slash, posts, setKey } = setup()
    await slash.typeWhenIdle(child, '/clear', CALLER)
    setKey('session-2')
    slash.bound(TAB, 'session-2')
    await vi.advanceTimersByTimeAsync(MORE_OUTPUT_SETTLES_MS)
    expect(posts).toEqual([
      '⌨️ **fix-login** ran /clear:\nIt is a new conversation now, with the id session-2.'
    ])
  })

  it('when nothing comes back, presses Esc once in Claude and then posts what closing printed', async () => {
    const { slash, typed, posts } = setup()
    await slash.typeWhenIdle(child, '/model', CALLER)
    await vi.advanceTimersByTimeAsync(NOTHING_CAME_BACK_MS)
    expect(typed.slice(3)).toEqual(['\x1b'])
    slash.output(TAB, { kind: 'printed', text: 'Kept model as Haiku 4.5' })
    await vi.advanceTimersByTimeAsync(MORE_OUTPUT_SETTLES_MS)
    expect(posts[0]).toBe(
      '⌨️ **fix-login** ran /model:\nKept model as Haiku 4.5\n\nNothing came back within 8 seconds, so Koloft pressed Esc to close any menu it had opened. A command that asks you to pick something needs its choice written after it, like /model haiku.'
    )
  })

  it('in a tab whose agent Koloft cannot tell, Esc goes before Enter, one Esc when nothing comes back, and no second Enter whatever the screen shows', async () => {
    expect(commandKeys('/context', undefined)).toEqual(['/context', '\x1b', '\r'])
    const { slash, typed } = setup({
      backendOf: () => undefined,
      screen: async () => [RULE, '❯ /context', RULE]
    })
    await slash.typeWhenIdle(child, '/context', CALLER)
    await vi.advanceTimersByTimeAsync(NOTHING_CAME_BACK_MS)
    expect(typed).toEqual(['/context', '\x1b', '\r', '\x1b'])
  })

  const CODEX_REFUSED_STAUTS =
    '• Unrecognized command \'/stauts\'. Type "/" for a list of supported commands.'

  it('in Codex, an unknown command it refused and left in the box gets no second Enter; the refusal is posted from the first look at the screen, with no word of Esc, and the box is emptied, though Koloft sent the tab a message meanwhile', async () => {
    const typed: string[] = []
    const { slash, posts } = setup({
      backendOf: () => 'codex',
      typeNow: recordInto(typed),
      timesKoloftReached: () => (typed.length ? 1 : 0),
      screen: async () =>
        !typed.length
          ? SCREEN_BEFORE_TYPING
          : typed.length > 4
            ? ['›']
            : ['', CODEX_REFUSED_STAUTS, '› /stauts', '']
    })
    await slash.typeWhenIdle(child, '/stauts', CALLER)
    await vi.advanceTimersByTimeAsync(SCREEN_SHOWS_THE_OUTPUT_MS + MORE_OUTPUT_SETTLES_MS)
    expect(typed.slice(4)).toEqual(['\x05\x15'])
    expect(posts).toEqual([
      `⌨️ **fix-login** ran /stauts:\n\`\`\`\n${CODEX_REFUSED_STAUTS}\n› /stauts\n\`\`\``
    ])
    await vi.advanceTimersByTimeAsync(NOTHING_CAME_BACK_MS)
    expect(typed.slice(4)).toEqual(['\x05\x15'])
    expect(posts).toHaveLength(1)
  })

  it('in Codex, a refusal first seen when nothing came back in 8 seconds is still posted as its answer, with no word of Esc', async () => {
    const typed: string[] = []
    let readable = false
    const { slash, posts } = setup({
      backendOf: () => 'codex',
      typeNow: recordInto(typed),
      screen: async () => {
        if (!typed.length) return SCREEN_BEFORE_TYPING
        if (!readable) throw new Error('no screen')
        return typed.length > 4 ? ['›'] : ['', CODEX_REFUSED_STAUTS, '› /stauts', '']
      }
    })
    await slash.typeWhenIdle(child, '/stauts', CALLER)
    await vi.advanceTimersByTimeAsync(NOTHING_CAME_BACK_MS - 1)
    readable = true
    await vi.advanceTimersByTimeAsync(1 + MORE_OUTPUT_SETTLES_MS)
    expect(typed.slice(4)).toEqual(['\x05\x15'])
    expect(posts).toEqual([
      `⌨️ **fix-login** ran /stauts:\n\`\`\`\n${CODEX_REFUSED_STAUTS}\n› /stauts\n\`\`\``
    ])
  })

  it('in Codex, a command still in the box when nothing came back in 8 seconds gets the keys that close a pager and empty the box, and the screen as it was before those keys is posted with the word of Esc', async () => {
    const typed: string[] = []
    const { slash, posts } = setup({
      backendOf: () => 'codex',
      typeNow: recordInto(typed),
      screen: async () =>
        !typed.length ? SCREEN_BEFORE_TYPING : typed.includes('q') ? ['›'] : ['', '› /status', '']
    })
    await slash.typeWhenIdle(child, '/status', CALLER)
    await vi.advanceTimersByTimeAsync(NOTHING_CAME_BACK_MS + MORE_OUTPUT_SETTLES_MS)
    expect(typed.slice(4)).toEqual(['\r', '\x1b', 'q', '\x05\x15'])
    expect(posts[0]).toContain(
      'here is its screen:\n```\n› /status\n```\n\nNothing came back within 8 seconds'
    )
  })

  it('in Antigravity, whose box row shows the refusal of an unknown command, the refusal is posted from the first look at the screen, with no word of Esc, and the box is emptied with the keys that close what it drew', async () => {
    const { slash, typed, posts } = setup({ backendOf: () => 'agy' }, [
      RULE,
      '> Unknown command: /stauts',
      RULE
    ])
    await slash.typeWhenIdle(child, '/stauts', CALLER)
    await vi.advanceTimersByTimeAsync(SCREEN_SHOWS_THE_OUTPUT_MS + MORE_OUTPUT_SETTLES_MS)
    expect(typed).toEqual([...commandKeys('/stauts', 'agy'), '\x1b', 'i\x05\x15'])
    expect(posts).toEqual([
      `⌨️ **fix-login** ran /stauts:\n\`\`\`\n${RULE}\n> Unknown command: /stauts\n${RULE}\n\`\`\``
    ])
  })

  it.each([
    ['codex', '/status', ['', 'Model: gpt-5', '› hello', '']],
    ['codex', '/stauts', ['', CODEX_REFUSED_STAUTS, '› /stauts', '']],
    ['codex', '/status', ['', '› /status', '']],
    ['agy', '/usage', [RULE, '> hello', RULE, '└ Models & Quota']],
    ['claude', '/status', [RULE, '❯ hello', RULE]]
  ] as const)(
    'in %s, once the owner has typed into the tab after %s, Koloft still posts the screen but presses no more keys, which would wipe what the owner typed',
    async (backend, command, screen) => {
      let ownerTyped = false
      const { slash, typed, posts } = setup(
        { backendOf: () => backend, ownerPressedAKeySince: () => ownerTyped },
        [...screen]
      )
      await slash.typeWhenIdle(child, command, CALLER)
      ownerTyped = true
      await vi.advanceTimersByTimeAsync(NOTHING_CAME_BACK_MS + MORE_OUTPUT_SETTLES_MS)
      expect(typed).toEqual(commandKeys(command, backend))
      expect(posts).toHaveLength(1)
      expect(posts[0]).toContain(screen.filter((line) => line).join('\n'))
      expect(posts[0]).not.toContain('Koloft pressed Esc')
    }
  )

  it('in Codex, when the owner starts typing between the keys Koloft presses to close what a command drew, the keys after that are not pressed', async () => {
    let ownerTyped = false
    const typed: string[] = []
    const { slash, posts } = setup({
      backendOf: () => 'codex',
      ownerPressedAKeySince: () => ownerTyped,
      typeNow: recordInto(typed, (key) => {
        if (key === '\x1b' && typed.filter((k) => k === '\r').length === 2) ownerTyped = true
      }),
      screen: async () => (typed.length ? ['', '› /status', ''] : SCREEN_BEFORE_TYPING)
    })
    await slash.typeWhenIdle(child, '/status', CALLER)
    await vi.advanceTimersByTimeAsync(NOTHING_CAME_BACK_MS + MORE_OUTPUT_SETTLES_MS)
    expect(typed).toEqual([...commandKeys('/status', 'codex'), '\r', '\x1b'])
    expect(posts[0]).toContain('Koloft pressed Esc')
  })

  it('in Codex, a command whose answer is only on its screen gets the keys that close a menu and empty the box once, and one post, however long it then waits', async () => {
    const { slash, typed, posts } = setup({
      backendOf: () => 'codex',
      screen: async () => ['', 'Model: gpt-5', '›', '']
    })
    await slash.typeWhenIdle(child, '/status', CALLER)
    await vi.advanceTimersByTimeAsync(NOTHING_CAME_BACK_MS * 2)
    expect(typed).toEqual(['\x05\x15', '/status', '\x1b', '\r', '\x1b', 'q', '\x05\x15'])
    expect(posts).toHaveLength(1)
  })

  // CODEX§21
  describe('in Codex from 0.174, whose /status opens a report of several pages over its box', () => {
    const NEXT_PAGE = '\x1b[C'
    const CHAT = ['› hello', '• PONG', '  Worked for 6s • 15:32']
    const TITLE = '  >_ Session status                                                   v0.180.0'
    const PAGE_NAMES = '   Overview   Configuration   Session'
    const KEYS = '  ←/→ tabs · ↑/↓/j/k select · c copy all · u usage settings · esc close'
    const KEYS_IN_A_NARROW_TAB = '  ←→  ↑/↓/j/k  c all  esc'
    const ON_TWO_PAGES = [
      '  Server:              unix:///home/someone/.koloft/codex/',
      '                       app-server/s (v0.180.0)',
      '  Model:               GPT-6 Luna (reasoning medium)'
    ]
    const OVERVIEW = [
      ...ON_TWO_PAGES,
      '  Token usage:         1.23K total  (1.2K input + 34 output)',
      '  Context window:      [████████████████████] 100% left (1.23K used / 258K)',
      '  5h limit:            [████████████████░░░░] 80% left (resets 16:32)',
      '  Weekly limit:        [████████████░░░░░░░░] 59% left (resets 16:32)'
    ]
    const CONFIGURATION = [
      ...ON_TWO_PAGES,
      '  Model provider:      openai',
      '  Directory:           /home/someone/projects/a-folder-with-a-long-name/',
      '                       work',
      '  Permissions:         Workspace (Ask for approval)',
      '  Agents.md:           AGENTS.md'
    ]
    const SESSION = [
      '  Account:             someone@example.com (Pro 200)',
      '  ChatGPT workspace:   Mine (acc)',
      '  Thread name:         hello',
      '  Collaboration mode:  Default',
      '  Session:             01a2a53f-fb7f-7692-bef4-9f3f2fbb8960'
    ]
    const A_PAGE_OF_A_LATER_CODEX = ['  Plugins:             3 on']
    const NARROW_PAGES = [
      [
        '  Server:           unix:///home/someone/',
        '                    app-server/s (v0.180.0)',
        '  Limits:           not available for this',
        '                    account'
      ],
      [
        '  Server:           unix:///home/someone/',
        '                    app-server/s (v0.180.0)',
        '  Permissions:      Workspace (Ask for approval)'
      ],
      [
        '  Collaboration mode:  Default',
        '  Session:',
        '                    01a2a53d-403c-7422-9508-c3d5',
        '                    8066a3ea'
      ]
    ]
    const reportScreen = (fields: string[], keys = KEYS): string[] => [
      ...CHAT,
      '',
      TITLE,
      '',
      PAGE_NAMES,
      '',
      ...fields,
      '',
      keys
    ]
    const HALF_DRAWN_FOR_MS = 50
    const LONG_AFTER_THE_REPORT_IS_READ_MS = NOTHING_CAME_BACK_MS * 3
    const MAYBE_NOT_ALL = /not .*every page/

    interface Report {
      pages?: string[][]
      keys?: string
      aPageIsDrawnAfterMs?: number
      onKey?: (key: string) => void
      drawnInItsPlace?: () => string[] | undefined
      over?: Partial<SlashDeps>
    }

    function codexWithAReport({
      pages = [OVERVIEW, CONFIGURATION, SESSION],
      keys = KEYS,
      aPageIsDrawnAfterMs = 0,
      onKey = () => undefined,
      drawnInItsPlace = () => undefined,
      over = {}
    }: Report = {}) {
      let open = false
      let at = 0
      let before: string[] = []
      let drawnAt = 0
      const typed: string[] = []
      const fieldsShown = (): string[] => {
        const drawnForMs = Date.now() - drawnAt
        if (drawnForMs < 0) return before
        const halfDrawn = aPageIsDrawnAfterMs > 0 && at > 0 && drawnForMs < HALF_DRAWN_FOR_MS
        return halfDrawn ? pages[at].slice(0, -1) : pages[at]
      }
      const press = (key: string): void => {
        if (!open) open = key === '\r'
        else if (key === '\x1b') open = false
        else if (key === NEXT_PAGE) {
          before = fieldsShown()
          at = (at + 1) % pages.length
          drawnAt = Date.now() + aPageIsDrawnAfterMs
        }
      }
      const session = setup({
        backendOf: () => 'codex',
        screen: async () =>
          drawnInItsPlace() ??
          (open ? reportScreen(fieldsShown(), keys) : [...CHAT, '', '› Ask Codex to do anything']),
        typeNow: recordInto(typed, (key) => {
          press(key)
          onKey(key)
        }),
        ...over
      })
      return {
        ...session,
        isOpen: () => open,
        keysAfterTheCommand: () => typed.slice(commandKeys('/status', 'codex').length)
      }
    }

    const holdsEachRowOnce = (post: string, rows: string[]): void => {
      const lines = post.split('\n').map((line) => line.trim())
      const missingOrRepeated = [...new Set(rows.map((row) => row.trim()))].filter(
        (row) => lines.filter((line) => line === row).length !== 1
      )
      expect(missingOrRepeated).toEqual([])
    }

    it.each<[string, Report & { pages: string[][] }]>([
      ['the three pages of 0.180', { pages: [OVERVIEW, CONFIGURATION, SESSION] }],
      [
        'the pages in another order, with one more',
        { pages: [SESSION, A_PAGE_OF_A_LATER_CODEX, OVERVIEW, CONFIGURATION] }
      ],
      [
        'pages that are slow to draw',
        { pages: [OVERVIEW, CONFIGURATION, SESSION], aPageIsDrawnAfterMs: 1000 }
      ],
      ['the pages of a narrow tab', { pages: NARROW_PAGES, keys: KEYS_IN_A_NARROW_TAB }]
    ])(
      '%s: one answer holds every row of every page once and none of the chat above, and one Esc alone closes the report',
      async (_case, report) => {
        const codex = codexWithAReport(report)
        await codex.slash.typeWhenIdle(child, '/status', CALLER)
        await vi.advanceTimersByTimeAsync(LONG_AFTER_THE_REPORT_IS_READ_MS)
        expect(posts).toHaveLength(1)
        holdsEachRowOnce(posts[0], report.pages.flat())
        for (const line of CHAT) expect(posts[0]).not.toContain(line.trim())
        expect(posts[0]).not.toMatch(MAYBE_NOT_ALL)
        expect(codex.isOpen()).toBe(false)
        expect(codex.keysAfterTheCommand().filter((key) => key !== NEXT_PAGE)).toEqual(['\x1b'])
      }
    )

    it('a page that never comes does not hang it: the page it read is handed back, saying maybe not every page was read, and one Esc closes the report', async () => {
      const codex = codexWithAReport({ aPageIsDrawnAfterMs: Infinity })
      await codex.slash.typeWhenIdle(child, '/status', CALLER)
      await vi.advanceTimersByTimeAsync(LONG_AFTER_THE_REPORT_IS_READ_MS)
      expect(posts).toHaveLength(1)
      holdsEachRowOnce(posts[0], OVERVIEW)
      expect(posts[0]).toMatch(MAYBE_NOT_ALL)
      expect(codex.isOpen()).toBe(false)
      expect(codex.keysAfterTheCommand().filter((key) => key !== NEXT_PAGE)).toEqual(['\x1b'])
    })

    it('in a window too short for a page, whose last visible row ends in ↓, the rows that show are handed back without that ↓, saying maybe not every page was read in full, and one Esc closes the report', async () => {
      const [overview, configuration, session] = NARROW_PAGES
      const cutOff = (rows: string[]): string[] => [
        ...rows.slice(0, -1),
        `${rows[rows.length - 1].padEnd(50)}↓`
      ]
      const codex = codexWithAReport({
        pages: [cutOff(overview), configuration, session],
        keys: KEYS_IN_A_NARROW_TAB
      })
      await codex.slash.typeWhenIdle(child, '/status', CALLER)
      await vi.advanceTimersByTimeAsync(LONG_AFTER_THE_REPORT_IS_READ_MS)
      expect(posts).toHaveLength(1)
      holdsEachRowOnce(posts[0], NARROW_PAGES.flat())
      expect(posts[0]).not.toContain('↓')
      expect(posts[0]).toMatch(MAYBE_NOT_ALL)
      expect(codex.isOpen()).toBe(false)
      expect(codex.keysAfterTheCommand().filter((key) => key !== NEXT_PAGE)).toEqual(['\x1b'])
    })

    it('once the owner presses a key in the tab, no key is pressed there any more, the Esc that closes the report included, and the pages read so far are handed back', async () => {
      let ownerPressed = false
      let turned = 0
      const codex = codexWithAReport({
        onKey: (key) => {
          if (key === NEXT_PAGE) ownerPressed = ++turned === 2
        },
        over: { ownerPressedAKeySince: () => ownerPressed }
      })
      await codex.slash.typeWhenIdle(child, '/status', CALLER)
      await vi.advanceTimersByTimeAsync(LONG_AFTER_THE_REPORT_IS_READ_MS)
      expect(codex.keysAfterTheCommand()).toEqual([NEXT_PAGE, NEXT_PAGE])
      expect(posts).toHaveLength(1)
      holdsEachRowOnce(posts[0], [...OVERVIEW, ...CONFIGURATION])
    })

    it.each([
      ['while its pages are read', NEXT_PAGE],
      ['before its first page is read', '\r']
    ])(
      'a message from Koloft that starts a turn %s does not leave the report open: one Esc alone closes it',
      async (_case, messageComesAfter) => {
        let timesKoloftReached = 0
        const codex = codexWithAReport({
          onKey: (key) => {
            if (key !== messageComesAfter || timesKoloftReached) return
            timesKoloftReached++
            codex.setStatus('working')
          },
          over: { timesKoloftReached: () => timesKoloftReached }
        })
        await codex.slash.typeWhenIdle(child, '/status', CALLER)
        await vi.advanceTimersByTimeAsync(LONG_AFTER_THE_REPORT_IS_READ_MS)
        codex.setStatus('waiting')
        await vi.advanceTimersByTimeAsync(LONG_AFTER_THE_REPORT_IS_READ_MS)
        expect(timesKoloftReached).toBe(1)
        expect(codex.isOpen()).toBe(false)
        expect(codex.keysAfterTheCommand().filter((key) => key !== NEXT_PAGE)).toEqual(['\x1b'])
      }
    )

    it('the reply to a message from Koloft that came while the pages were read does not take the place of what was read', async () => {
      let timesKoloftReached = 0
      const codex = codexWithAReport({
        onKey: (key) => {
          if (key !== NEXT_PAGE || timesKoloftReached) return
          timesKoloftReached++
          codex.setStatus('working')
        },
        over: { timesKoloftReached: () => timesKoloftReached }
      })
      await codex.slash.typeWhenIdle(child, '/status', CALLER)
      await vi.advanceTimersByTimeAsync(LONG_AFTER_THE_REPORT_IS_READ_MS)
      codex.slash.turnEnded(TAB, { said: [], reply: 'REPLY TO THE MESSAGE', at: Date.now() })
      codex.setStatus('waiting')
      await vi.advanceTimersByTimeAsync(LONG_AFTER_THE_REPORT_IS_READ_MS)
      expect(posts).toHaveLength(1)
      holdsEachRowOnce(posts[0], OVERVIEW)
    })

    it('when the owner presses a key before the first look at the report, only the fields of the page that shows are handed back, saying maybe not every page was read, and no key is pressed', async () => {
      let ownerPressed = false
      const codex = codexWithAReport({ over: { ownerPressedAKeySince: () => ownerPressed } })
      await codex.slash.typeWhenIdle(child, '/status', CALLER)
      ownerPressed = true
      await vi.advanceTimersByTimeAsync(LONG_AFTER_THE_REPORT_IS_READ_MS)
      expect(codex.keysAfterTheCommand()).toEqual([])
      expect(posts).toHaveLength(1)
      holdsEachRowOnce(posts[0], OVERVIEW)
      for (const line of [...CHAT, KEYS]) expect(posts[0]).not.toContain(line.trim())
      expect(posts[0]).toMatch(MAYBE_NOT_ALL)
    })

    it('a page that shows a label twice, as the limits of a second model do, comes back with every row, in the order it is drawn', async () => {
      const withASecondLimit = [
        ...ON_TWO_PAGES,
        '  5h limit:            [████████████████░░░░] 80% left (resets 16:47)',
        '  Weekly limit:        [████████████░░░░░░░░] 59% left (resets 16:47)',
        '  Credits:             12 credits',
        '  Luna Reserve limit:',
        '  5h limit:            [████████████████████] 100% left (resets 16:47)',
        '  Weekly limit:        [███████████████████░] 97% left (resets 16:47)'
      ]
      const codex = codexWithAReport({ pages: [withASecondLimit, CONFIGURATION, SESSION] })
      await codex.slash.typeWhenIdle(child, '/status', CALLER)
      await vi.advanceTimersByTimeAsync(LONG_AFTER_THE_REPORT_IS_READ_MS)
      expect(posts).toHaveLength(1)
      expect(posts[0]).toContain(withASecondLimit.join('\n'))
    })

    describe('when an approval question takes the place of the report until it is answered', () => {
      const QUESTION = [
        ...CHAT,
        '',
        '  Would you like to run the following command?',
        '› 1. Yes, proceed',
        '  2. No',
        '  enter select · esc cancel'
      ]

      function codexThatAsks(asksOnKey?: (key: string) => boolean, koloftIsTold = true) {
        let questionIsUp = false
        let ownerPressed = false
        const codex = codexWithAReport({
          onKey: (key) => {
            questionIsUp ||= !!asksOnKey?.(key)
          },
          drawnInItsPlace: () => (questionIsUp ? QUESTION : undefined),
          over: {
            asking: () => questionIsUp && koloftIsTold,
            ownerPressedAKeySince: () => ownerPressed,
            ready: readyOnceItIs
          }
        })
        return {
          ...codex,
          ask: () => (questionIsUp = true),
          answer: (withTheOwnersKey: boolean) => {
            ownerPressed = withTheOwnersKey
            questionIsUp = false
          }
        }
      }

      it.each([
        ['from elsewhere, one Esc closes the report that is back', false, ['\x1b']],
        ['with the owner’s key in the tab, no key is pressed after it either', true, []]
      ])(
        'no key is pressed while it is up, and the pages read so far are handed back, saying maybe not every page was read; once it is answered %s',
        async (_case, withTheOwnersKey, keysAfterTheAnswer) => {
          let turned = 0
          const codex = codexThatAsks((key) => key === NEXT_PAGE && ++turned === 2)
          await codex.slash.typeWhenIdle(child, '/status', CALLER)
          await vi.advanceTimersByTimeAsync(LONG_AFTER_THE_REPORT_IS_READ_MS)
          expect(codex.keysAfterTheCommand()).toEqual([NEXT_PAGE, NEXT_PAGE])
          expect(posts).toHaveLength(1)
          holdsEachRowOnce(posts[0], [...OVERVIEW, ...CONFIGURATION])
          expect(posts[0]).toMatch(MAYBE_NOT_ALL)
          codex.answer(withTheOwnersKey)
          await vi.advanceTimersByTimeAsync(LONG_AFTER_THE_REPORT_IS_READ_MS)
          expect(codex.keysAfterTheCommand().slice(2)).toEqual(keysAfterTheAnswer)
        }
      )

      it('one Koloft has not been told of gets no Esc either', async () => {
        const codex = codexThatAsks((key) => key === NEXT_PAGE, false)
        await codex.slash.typeWhenIdle(child, '/status', CALLER)
        await vi.advanceTimersByTimeAsync(LONG_AFTER_THE_REPORT_IS_READ_MS)
        expect(codex.keysAfterTheCommand()).toEqual([NEXT_PAGE])
      })

      it('one that comes before the first look at the report gets no key either, and the report that is back once it is answered from elsewhere is closed', async () => {
        const codex = codexThatAsks()
        await codex.slash.typeWhenIdle(child, '/status', CALLER)
        await vi.advanceTimersByTimeAsync(SCREEN_SHOWS_THE_OUTPUT_MS / 2)
        codex.ask()
        await vi.advanceTimersByTimeAsync(LONG_AFTER_THE_REPORT_IS_READ_MS)
        expect(codex.keysAfterTheCommand()).toEqual([])
        codex.answer(false)
        await vi.advanceTimersByTimeAsync(LONG_AFTER_THE_REPORT_IS_READ_MS)
        expect(codex.isOpen()).toBe(false)
      })
    })

    it.each([
      ['the owner opens by hand', true],
      ['another session opens with koloft session keys', false]
    ])(
      'a report %s while the turn of a command Koloft typed runs is not that command’s answer, and no key is pressed in it',
      async (_case, withTheOwnersKeys) => {
        let opened = false
        const typed: string[] = []
        const { slash, posts, setStatus } = setup({
          backendOf: () => 'codex',
          typeNow: recordInto(typed),
          ownerPressedAKeySince: () => opened && withTheOwnersKeys,
          ownerPressedEnterSince: () => opened && withTheOwnersKeys,
          screen: async () => (opened ? reportScreen(OVERVIEW) : SCREEN_BEFORE_TYPING)
        })
        await slash.typeWhenIdle(child, '/compact', CALLER)
        setStatus('working')
        opened = true
        await vi.advanceTimersByTimeAsync(LONG_AFTER_THE_REPORT_IS_READ_MS)
        setStatus('waiting')
        await vi.advanceTimersByTimeAsync(LONG_AFTER_THE_REPORT_IS_READ_MS)
        expect(typed).toEqual(commandKeys('/compact', 'codex'))
        expect(posts).toEqual(['⌨️ **fix-login** ran /compact:\nDone.'])
      }
    )

    it('a page that shows every label while the second rows of its values still come in is not taken as finished: the answer holds the whole values', async () => {
      const secondRowsToCome = CONFIGURATION.filter((row) => row.startsWith('   '))
      expect(secondRowsToCome).toHaveLength(2)
      let turned = 0
      const codex = codexWithAReport({
        onKey: (key) => {
          if (key === NEXT_PAGE) turned++
        },
        drawnInItsPlace: () => {
          if (turned !== 1 || !secondRowsToCome.length) return undefined
          const drawn = CONFIGURATION.filter((row) => !secondRowsToCome.includes(row))
          secondRowsToCome.shift()
          return reportScreen(drawn)
        }
      })
      await codex.slash.typeWhenIdle(child, '/status', CALLER)
      await vi.advanceTimersByTimeAsync(LONG_AFTER_THE_REPORT_IS_READ_MS)
      expect(posts).toHaveLength(1)
      holdsEachRowOnce(posts[0], [...OVERVIEW, ...CONFIGURATION, ...SESSION])
    })

    it('a turn that ends while a slow page is still waited for does not send a half-read answer: the one answer holds every page', async () => {
      const A_PAGE_SLOWER_THAN_AN_ANSWER_SETTLES_MS = MORE_OUTPUT_SETTLES_MS + 1000
      const codex = codexWithAReport({
        aPageIsDrawnAfterMs: A_PAGE_SLOWER_THAN_AN_ANSWER_SETTLES_MS,
        onKey: (key) => {
          if (key === NEXT_PAGE && codex.keysAfterTheCommand().length === 1)
            codex.setStatus('working')
        }
      })
      await codex.slash.typeWhenIdle(child, '/status', CALLER)
      await vi.advanceTimersByTimeAsync(SCREEN_SHOWS_THE_OUTPUT_MS)
      expect(codex.keysAfterTheCommand()).toEqual([NEXT_PAGE])
      codex.setStatus('waiting')
      await vi.advanceTimersByTimeAsync(LONG_AFTER_THE_REPORT_IS_READ_MS)
      expect(posts).toHaveLength(1)
      holdsEachRowOnce(posts[0], [...OVERVIEW, ...CONFIGURATION, ...SESSION])
      expect(posts[0]).not.toMatch(MAYBE_NOT_ALL)
    })
  })

  describe('when the agent asks a question that leaves its turn over, before the command is answered', () => {
    const QUESTION = ['Allow this?', '› 1. Yes, proceed', '  2. No']
    const ANSWER = ['Models & Quota', '42% left']
    const LONG_AFTER_EVERY_LOOK_MS = NOTHING_CAME_BACK_MS * 3

    interface Asks {
      drawn?: string[]
      onKey?: () => void
      afterALook?: () => void
      panelOpen?: SlashDeps['panelOpen']
    }

    function sessionThatAsks(
      backend: 'claude' | 'codex',
      {
        drawn = ANSWER,
        onKey = () => undefined,
        afterALook = () => undefined,
        panelOpen = async () => undefined
      }: Asks = {}
    ) {
      let questionIsDrawn = false
      let koloftIsTold = false
      let ownerPressed = false
      const typed: string[] = []
      const session = setup({
        backendOf: () => backend,
        asking: () => koloftIsTold,
        ownerPressedAKeySince: () => ownerPressed,
        ready: readyOnceItIs,
        panelOpen,
        screen: async () => {
          if (!typed.length) return SCREEN_BEFORE_TYPING
          const shown = questionIsDrawn ? QUESTION : drawn
          afterALook()
          return shown
        },
        typeNow: recordInto(typed, onKey)
      })
      return {
        ...session,
        keysAfterTheCommand: () => typed.slice(commandKeys('/usage', backend).length),
        draw: () => (questionIsDrawn = true),
        ask: () => (questionIsDrawn = koloftIsTold = true),
        ownerAnswersInTheTab: () => {
          ownerPressed = true
          questionIsDrawn = koloftIsTold = false
        }
      }
    }

    const expectOneResultShowing = (screen: string[]): void => {
      expect(posts).toHaveLength(1)
      expect(posts[0]).toContain(screen.join('\n').trim())
      expect(posts[0]).not.toContain(QUESTION[0])
    }

    it.each(['codex', 'claude'] as const)(
      'in %s, one that comes before the first look at the screen gets no key and is not posted; once the owner answers it in the tab, the command’s own screen is the one result and still no key is pressed',
      async (backend) => {
        const session = sessionThatAsks(backend)
        await session.slash.typeWhenIdle(child, '/usage', CALLER)
        await vi.advanceTimersByTimeAsync(SCREEN_SHOWS_THE_OUTPUT_MS / 2)
        session.ask()
        await vi.advanceTimersByTimeAsync(LONG_AFTER_EVERY_LOOK_MS)
        expect(session.keysAfterTheCommand()).toEqual([])
        expect(posts).toEqual([])
        session.ownerAnswersInTheTab()
        await vi.advanceTimersByTimeAsync(LONG_AFTER_EVERY_LOOK_MS)
        expect(session.keysAfterTheCommand()).toEqual([])
        expectOneResultShowing(ANSWER)
      }
    )

    it('one already on the screen Koloft reads, but told to Koloft only after that, gets no key and is not posted as the answer', async () => {
      const session = sessionThatAsks('codex', {
        panelOpen: async (_t, screen) => {
          if (screen?.includes(QUESTION[0])) session.ask()
          return undefined
        }
      })
      await session.slash.typeWhenIdle(child, '/usage', CALLER)
      session.draw()
      await vi.advanceTimersByTimeAsync(LONG_AFTER_EVERY_LOOK_MS)
      expect(session.keysAfterTheCommand()).toEqual([])
      expect(posts).toEqual([])
      session.ownerAnswersInTheTab()
      await vi.advanceTimersByTimeAsync(LONG_AFTER_EVERY_LOOK_MS)
      expectOneResultShowing(ANSWER)
    })

    it.each([
      ['codex', 'the q and the keys that empty the box'],
      ['claude', 'another Esc for a panel still open']
    ] as const)(
      'in %s, one that comes right after the first Esc that closes what the command drew does not get %s',
      async (backend, _keys) => {
        const session = sessionThatAsks(backend, {
          panelOpen: async (_t, screen) => !!screen || session.keysAfterTheCommand().length > 0,
          onKey: () => {
            if (session.keysAfterTheCommand().length) session.ask()
          }
        })
        await session.slash.typeWhenIdle(child, '/usage', CALLER)
        await vi.advanceTimersByTimeAsync(LONG_AFTER_EVERY_LOOK_MS)
        expect(session.keysAfterTheCommand()).toEqual(['\x1b'])
        expectOneResultShowing(ANSWER)
      }
    )

    it('one that comes just as Koloft sees the first Enter was lost does not get the second Enter, which would say yes, and the command still gets one result once the owner answers', async () => {
      const commandStillInTheBox = ['› /usage', '']
      let nextLookIsForTheEnter = false
      const session = sessionThatAsks('codex', {
        drawn: commandStillInTheBox,
        afterALook: () => {
          if (nextLookIsForTheEnter) session.ask()
          nextLookIsForTheEnter = false
        }
      })
      await session.slash.typeWhenIdle(child, '/usage', CALLER)
      await vi.advanceTimersByTimeAsync(AN_ENTER_LANDS_WITHIN_MS - 1)
      nextLookIsForTheEnter = true
      await vi.advanceTimersByTimeAsync(LONG_AFTER_EVERY_LOOK_MS)
      expect(session.keysAfterTheCommand()).toEqual([])
      expect(posts).toEqual([])
      session.ownerAnswersInTheTab()
      await vi.advanceTimersByTimeAsync(LONG_AFTER_EVERY_LOOK_MS)
      expectOneResultShowing(commandStillInTheBox)
    })
  })

  it('in Claude, whose command output lands in its transcript, nothing is read off its screen or pressed before 8 seconds, though the screen already shows an answer', async () => {
    const { slash, typed, posts } = setup({
      screen: async () => [RULE, '❯ ', RULE, '  Total cost: $0.01']
    })
    await slash.typeWhenIdle(child, '/cost', CALLER)
    await vi.advanceTimersByTimeAsync(NOTHING_CAME_BACK_MS - 1)
    expect(typed).toEqual(commandKeys('/cost', 'claude'))
    expect(posts).toEqual([])
  })

  it('posts the screen of a session that printed nothing readable and opened no panel', async () => {
    const { slash, posts } = setup({
      backendOf: () => 'codex',
      panelOpen: async () => false,
      screen: async () => ['Usage', '  5h  12%', '›']
    })
    await slash.typeWhenIdle(child, '/usage', CALLER)
    await vi.advanceTimersByTimeAsync(NOTHING_CAME_BACK_MS + MORE_OUTPUT_SETTLES_MS)
    expect(posts[0]).toContain('  5h  12%')
    expect(posts[0]).not.toContain('Nothing came back')
  })

  it('a local Claude panel that one Esc does not close gets another, but Esc stops once Claude says nothing is open', async () => {
    const open = [false, true, true, false]
    const { slash, typed } = setup({ panelOpen: async () => open.shift() ?? false })
    await slash.typeWhenIdle(child, '/config', CALLER)
    await vi.advanceTimersByTimeAsync(NOTHING_CAME_BACK_MS + 2000)
    expect(typed.slice(3)).toEqual(['\x1b', '\x1b'])
  })

  it.each([
    ['still waits for its output', false],
    ['has already been posted', true]
  ])(
    'the Esc that closes one command’s panel is not pressed on what shows after a command typed after it, which %s',
    async (_case, laterIsPosted) => {
      let panel = false
      let slowRead = false
      const { slash, typed } = setup({
        panelOpen: async () => {
          if (slowRead) await new Promise((r) => setTimeout(r, NOTHING_CAME_BACK_MS / 2))
          return panel
        }
      })
      await slash.typeWhenIdle(child, '/config', CALLER)
      panel = true
      await vi.advanceTimersByTimeAsync(NOTHING_CAME_BACK_MS)
      expect(typed).toEqual([...commandKeys('/config', 'claude'), '\x1b'])
      slash.output(TAB, { kind: 'printed', text: 'Config dialog dismissed' })
      slowRead = true
      await vi.advanceTimersByTimeAsync(AN_ENTER_LANDS_WITHIN_MS / 2)
      slowRead = false
      panel = false
      const later = slash.typeWhenIdle(child, '/model', CALLER)
      await vi.advanceTimersByTimeAsync(MORE_OUTPUT_SETTLES_MS / 2)
      await later
      panel = true
      if (laterIsPosted) slash.output(TAB, { kind: 'printed', text: 'Model: opus' })
      await vi.advanceTimersByTimeAsync(MORE_OUTPUT_SETTLES_MS)
      expect(slash.running(TAB)).toBe(!laterIsPosted)
      await vi.advanceTimersByTimeAsync(NOTHING_CAME_BACK_MS / 4)
      expect(typed.slice(4)).toEqual(commandKeys('/model', 'claude'))
    }
  )

  it('the Esc that closes a command’s panel is not pressed on what shows after Koloft typed or sent something else into the tab, like a message from Discord', async () => {
    let timesKoloftReached = 3
    let panel = false
    const { slash, typed } = setup({
      panelOpen: async () => panel,
      timesKoloftReached: () => timesKoloftReached
    })
    await slash.typeWhenIdle(child, '/config', CALLER)
    panel = true
    await vi.advanceTimersByTimeAsync(NOTHING_CAME_BACK_MS)
    expect(typed).toEqual([...commandKeys('/config', 'claude'), '\x1b'])
    timesKoloftReached++
    await vi.advanceTimersByTimeAsync(NOTHING_CAME_BACK_MS)
    expect(typed).toEqual([...commandKeys('/config', 'claude'), '\x1b'])
  })

  it('no Esc at all when Claude says nothing is open, since a second Esc at an empty prompt opens the rewind menu', async () => {
    const { slash, typed, posts } = setup({ panelOpen: async () => false })
    await slash.typeWhenIdle(child, '/unknown-thing', CALLER)
    await vi.advanceTimersByTimeAsync(NOTHING_CAME_BACK_MS + MORE_OUTPUT_SETTLES_MS)
    expect(typed).toEqual(['/unknown-thing', '\x1b', '\r'])
    expect(posts[0]).not.toMatch(/Esc/)
  })

  it.each([
    ['claude', [RULE, '❯ hello', RULE, '  ⏵⏵ auto mode on (shift+tab to cycle)']],
    ['codex', [RULE, '› hello', RULE, '  GPT-6-Sol medium · /work']],
    [
      'agy',
      [
        RULE,
        '> this is a long draft the owner left in the box and it keeps going past the width of the terminal so that it wraps',
        '  onto a second row',
        RULE,
        '? for shortcuts'
      ]
    ]
  ] as const)(
    'in %s, is not typed while the box holds words the owner typed after their last Enter, and nothing is pressed',
    async (backend, screen) => {
      const { slash, typed } = setup({
        backendOf: () => backend,
        ownerHasUnsentWords: () => true,
        screen: async () => [...screen]
      })
      await expect(slash.typeWhenIdle(child, '/status', CALLER)).rejects.toThrow(
        /has words in its box that the owner has not sent/
      )
      expect(typed).toEqual([])
    }
  )

  it('in Codex, the words an empty composer shows are not taken as the owner’s', async () => {
    const { slash, typed } = setup({
      backendOf: () => 'codex',
      ownerHasUnsentWords: () => true,
      screen: async () => [RULE, '› Ask Codex to do anything', RULE, '  GPT-6-Sol medium · /work']
    })
    await slash.typeWhenIdle(child, '/status', CALLER)
    expect(typed).toEqual(commandKeys('/status', 'codex'))
  })

  it('in Codex, words the owner typed after a command Koloft typed was refused are not taken for that command, though its refusal still shows', async () => {
    let ownerTyped = false
    const { slash, typed } = setup({
      backendOf: () => 'codex',
      ownerHasUnsentWords: () => ownerTyped,
      ownerTypedWordsSince: () => ownerTyped,
      screen: async () =>
        ownerTyped
          ? ["• Unrecognized command '/stauts'", RULE, '› hello', RULE]
          : ["• Unrecognized command '/stauts'", RULE, '› Ask Codex to do anything', RULE]
    })
    await slash.typeWhenIdle(child, '/stauts', CALLER)
    await vi.advanceTimersByTimeAsync(NOTHING_CAME_BACK_MS + MORE_OUTPUT_SETTLES_MS)
    ownerTyped = true
    typed.length = 0
    await expect(slash.typeWhenIdle(child, '/status', CALLER)).rejects.toThrow(
      /has words in its box that the owner has not sent/
    )
    expect(typed).toEqual([])
  })

  it('text in the box the owner did not type since their last Enter, like a suggested next prompt, is not taken as their words', async () => {
    const { slash, typed } = setup({
      screen: async () => [RULE, '❯ Try "fix the failing test"', RULE]
    })
    await slash.typeWhenIdle(child, '/status', CALLER)
    expect(typed).toEqual(commandKeys('/status', 'claude'))
  })

  it.each([
    ['codex', [RULE, '› /stauts', RULE]],
    ['agy', [RULE, '> Unknown command: /stauts', RULE]]
  ] as const)(
    'in %s, a command Koloft typed that is still in the box is not taken as the owner’s words, though the owner pressed keys that type nothing since',
    async (backend, screen) => {
      const { slash, typed } = setup(
        {
          backendOf: () => backend,
          ownerHasUnsentWords: () => true,
          ownerPressedAKeySince: () => true
        },
        [...screen]
      )
      await slash.typeWhenIdle(child, '/stauts', CALLER)
      await vi.advanceTimersByTimeAsync(NOTHING_CAME_BACK_MS + MORE_OUTPUT_SETTLES_MS)
      typed.length = 0
      await slash.typeWhenIdle(child, '/status', CALLER)
      expect(typed).toEqual(commandKeys('/status', backend))
    }
  )

  it('is not typed into a panel left open at the Mac', async () => {
    const { slash, typed } = setup({ panelOpen: async () => true })
    await expect(slash.typeWhenIdle(child, '/compact', CALLER)).rejects.toThrow(
      /shows a menu or a panel/
    )
    expect(typed).toEqual([])
  })

  it('does not press Esc while the session is busy with the command', async () => {
    const { slash, typed, setStatus } = setup()
    await slash.typeWhenIdle(child, '/compact', CALLER)
    setStatus('working')
    await vi.advanceTimersByTimeAsync(NOTHING_CAME_BACK_MS)
    expect(typed).toEqual(['/compact', '\x1b', '\r'])
  })

  it('in the butler itself, a reply is not posted again (its replies already reach the channel), nor the text of the command it ran', async () => {
    const { slash, posts, setStatus } = setup()
    await slash.typeWhenIdle({ ...child, overseer: true }, '/review', CALLER)
    slash.output(TAB, { kind: 'details', text: 'Review the changes on this branch.' })
    setStatus('working')
    slash.turnEnded(TAB, { said: [], reply: 'All good.', at: Date.now() })
    setStatus('waiting')
    await vi.advanceTimersByTimeAsync(MORE_OUTPUT_SETTLES_MS)
    expect(posts).toEqual([])
  })

  it('waits until the session takes typing, then types', async () => {
    let wake: () => void = () => undefined
    let ok = false
    const { slash, typed } = setup({
      takesTyping: () => ok,
      ready: (_t, ready) =>
        new Promise((resolve) => {
          wake = () => resolve(ready())
        })
    })
    const done = slash.typeWhenIdle(child, '/compact', CALLER)
    await vi.advanceTimersByTimeAsync(0)
    expect(typed).toEqual([])
    ok = true
    wake()
    await done
    expect(typed).toEqual(['/compact', '\x1b', '\r'])
  })

  it('a command that names a picture pasted on this Mac is answered at once and typed, once the picture is copied to the machine of its tab, with the name of the copy there; a command sent meanwhile is typed after it', async () => {
    const onThisMac = '/review Picture: /mac/palette-pictures/shot.png'
    const onTheMachine = '/review Picture: /box/.koloft/element-picks/shot.png'
    let copied!: () => void
    const copying = new Promise<void>((done) => (copied = done))
    const { slash, typed, setStatus } = setup({
      withPastedPicturesWhereTheTabRuns: async (_t, text) => {
        if (text !== onThisMac) return text
        await copying
        return onTheMachine
      }
    })
    expect(slash.run(child, onThisMac, CALLER)).toBe(
      `Typing ${onThisMac} into fix-login; Koloft will hand you what it prints.`
    )
    slash.run(child, '/compact', CALLER)
    await vi.advanceTimersByTimeAsync(MORE_OUTPUT_SETTLES_MS)
    expect(typed).toEqual([])
    copied()
    await vi.advanceTimersByTimeAsync(MORE_OUTPUT_SETTLES_MS)
    const first = commandKeys(onTheMachine, 'claude')
    expect(typed).toEqual(first)
    setStatus('working')
    slash.turnEnded(TAB, { said: [], reply: 'Looks right.', at: Date.now() })
    setStatus('waiting')
    await vi.advanceTimersByTimeAsync(
      A_MESSAGE_THAT_WAITED_FOR_A_TURN_STARTS_ITS_OWN_WITHIN_MS + MORE_OUTPUT_SETTLES_MS * 2
    )
    expect(typed).toEqual([...first, ...commandKeys('/compact', 'claude')])
  })

  it('a command behind one that waited long and then ran long is still typed, though more than 10 minutes have passed since it was sent', async () => {
    const A_LONG_TURN_MS = WAITS_FOR_IDLE_MS * 0.9
    const { slash, typed, setStatus } = setup({ ready: readyOnceItIs })
    setStatus('working')
    slash.run(child, '/review', CALLER)
    slash.run(child, '/compact', CALLER)
    await vi.advanceTimersByTimeAsync(A_LONG_TURN_MS)
    setStatus('waiting')
    await vi.advanceTimersByTimeAsync(MORE_OUTPUT_SETTLES_MS)
    expect(typed).toEqual(commandKeys('/review', 'claude'))
    setStatus('working')
    await vi.advanceTimersByTimeAsync(A_LONG_TURN_MS)
    slash.turnEnded(TAB, { said: [], reply: 'All good.', at: Date.now() })
    setStatus('waiting')
    await vi.advanceTimersByTimeAsync(MORE_OUTPUT_SETTLES_MS * 2)
    expect(typed.slice(3)).toEqual(commandKeys('/compact', 'claude'))
  })

  describe('when a turn is about to start that Koloft hears of only later, as over SSH', () => {
    const A_RESTING_SESSION_IS_READ_EVERY_MS = 5000
    const A_RING_IS_HEARD_AFTER_MS = 700
    const A_TURN_TAKES_MS = 8000
    const A_WAITING_MESSAGE_STARTS_ITS_TURN_AFTER_MS = 20
    const LONG_AFTER_EVERY_TURN_MS = 60_000
    const WHILE_KOLOFT_LOOKS = 'while Koloft looks for an open panel'

    function sessionHeardLate(
      backend: BackendId,
      over: Partial<SlashDeps> = {},
      { heardAfterMs = A_RESTING_SESSION_IS_READ_EVERY_MS, turnTakesMs = A_TURN_TAKES_MS } = {}
    ) {
      let turnRuns = false
      let aMessageWaits = false
      let heardOfATurnAt = 0
      let messageAt: number | undefined
      let ownersEnterAt = -Infinity
      let turnsStopped = 0
      let lastInExclusive: Promise<unknown> = Promise.resolve()
      const typed: string[] = []
      const hear = (status: SessionStatus): void => {
        heardOfATurnAt = Date.now()
        session.setStatus(status)
      }
      const startATurn = (): void => {
        turnRuns = true
        setTimeout(() => hear('working'), heardAfterMs)
        setTimeout(() => {
          turnRuns = false
          session.slash.turnEnded(TAB, { said: [], reply: 'All good.', at: Date.now() })
          hear('waiting')
          if (aMessageWaits) setTimeout(startATurn, A_WAITING_MESSAGE_STARTS_ITS_TURN_AFTER_MS)
          aMessageWaits = false
        }, turnTakesMs)
      }
      const press = (key: string): void => {
        typed.push(key)
        if (key === '\x1b' && turnRuns) turnsStopped++
        if (key === '\r' && !turnRuns) startATurn()
      }
      const session = setup({
        backendOf: () => backend,
        koloftReachedAt: () => messageAt,
        turnSince: () => heardOfATurnAt,
        ownerPressedEnterSince: (_t, at) => ownersEnterAt >= at,
        ready: readyOnceItIs,
        exclusive: (_t, typing) => {
          const turn = lastInExclusive.then(typing)
          lastInExclusive = turn
          return turn
        },
        typeNow: (_t, ...keys) => typeKeys(press, ...keys),
        ...over
      })
      return {
        ...session,
        typed,
        turnsStopped: () => turnsStopped,
        koloftHandsItAMessage: () => {
          messageAt = Date.now()
          if (turnRuns) aMessageWaits = true
          else startATurn()
        },
        theOwnerPressesEnter: () => {
          ownersEnterAt = Date.now()
          startATurn()
        }
      }
    }

    it.each(['claude', 'codex', 'agy'] as const)(
      'in %s, slash commands sent right after each other all run, in the order they were sent, and none stops the turn of the one before it',
      async (backend) => {
        const sent = ['/review one', '/review two', '/review three', '/review four']
        const session = sessionHeardLate(backend)
        for (const command of sent) {
          void session.slash.typeWhenIdle(child, command, CALLER)
          await vi.advanceTimersByTimeAsync(30)
        }
        await vi.advanceTimersByTimeAsync(LONG_AFTER_EVERY_TURN_MS)
        expect(session.turnsStopped()).toBe(0)
        expect(session.typed).toEqual(sent.flatMap((command) => commandKeys(command, backend)))
        expect(posts).toEqual(sent.map((command) => `⌨️ **fix-login** ran ${command}:\nAll good.`))
      }
    )

    it.each([
      [
        'a message Koloft hands the session',
        'just before the command is sent',
        'koloftHandsItAMessage'
      ],
      ['an Enter the owner presses', 'just before the command is sent', 'theOwnerPressesEnter'],
      ['a message Koloft hands the session', WHILE_KOLOFT_LOOKS, 'koloftHandsItAMessage'],
      ['an Enter the owner presses', WHILE_KOLOFT_LOOKS, 'theOwnerPressesEnter']
    ] as const)(
      'a turn started by %s %s is not stopped by the slash command, which is typed once that turn is over',
      async (_what, when, startsATurn) => {
        let looked = false
        const session = sessionHeardLate('claude', {
          panelOpen: async () => {
            if (when === WHILE_KOLOFT_LOOKS && !looked) session[startsATurn]()
            looked = true
            return false
          }
        })
        if (when !== WHILE_KOLOFT_LOOKS) session[startsATurn]()
        void session.slash.typeWhenIdle(child, '/compact', CALLER)
        await vi.advanceTimersByTimeAsync(A_TURN_TAKES_MS - 1)
        expect(session.typed).toEqual([])
        await vi.advanceTimersByTimeAsync(LONG_AFTER_EVERY_TURN_MS)
        expect(session.typed).toEqual(commandKeys('/compact', 'claude'))
      }
    )

    it('a message given while a turn runs starts its own just after that turn ends, and a slash command that waited for the same turn end does not stop it', async () => {
      const session = sessionHeardLate('claude', {}, { heardAfterMs: A_RING_IS_HEARD_AFTER_MS })
      session.theOwnerPressesEnter()
      await vi.advanceTimersByTimeAsync(A_TURN_TAKES_MS / 2)
      session.koloftHandsItAMessage()
      void session.slash.typeWhenIdle(child, '/compact', CALLER)
      await vi.advanceTimersByTimeAsync(A_TURN_TAKES_MS * 1.5)
      expect(session.typed).toEqual([])
      await vi.advanceTimersByTimeAsync(LONG_AFTER_EVERY_TURN_MS)
      expect(session.typed).toEqual(commandKeys('/compact', 'claude'))
    })

    it('a slash command waits for a message still on its way to the session, however long that takes, and for the turn it starts', async () => {
      let onItsWay = true
      const session = sessionHeardLate('claude', { aMessageIsOnItsWay: () => onItsWay })
      void session.slash.typeWhenIdle(child, '/compact', CALLER)
      await vi.advanceTimersByTimeAsync(LONG_AFTER_EVERY_TURN_MS)
      session.koloftHandsItAMessage()
      onItsWay = false
      await vi.advanceTimersByTimeAsync(A_TURN_TAKES_MS - 1)
      expect(session.typed).toEqual([])
      await vi.advanceTimersByTimeAsync(LONG_AFTER_EVERY_TURN_MS)
      expect(session.typed).toEqual(commandKeys('/compact', 'claude'))
    })

    it('after a message whose short turn Koloft heard start and end, a slash command is typed without the full wait for news of a turn', async () => {
      const turnTakesMs = 1000
      const session = sessionHeardLate(
        'claude',
        {},
        { heardAfterMs: A_RING_IS_HEARD_AFTER_MS, turnTakesMs }
      )
      session.koloftHandsItAMessage()
      void session.slash.typeWhenIdle(child, '/compact', CALLER)
      await vi.advanceTimersByTimeAsync(
        turnTakesMs + A_MESSAGE_THAT_WAITED_FOR_A_TURN_STARTS_ITS_OWN_WITHIN_MS + 100
      )
      expect(session.typed[0]).toBe('/compact')
    })

    it('after a message that starts no turn, a slash command is still typed once the wait for news of one is over', async () => {
      const messageAt = Date.now()
      const { slash, typed } = setup({ koloftReachedAt: () => messageAt })
      void slash.typeWhenIdle(child, '/compact', CALLER)
      await vi.advanceTimersByTimeAsync(A_TURN_SHOWS_AFTER_WHAT_STARTS_IT_WITHIN_MS + 100)
      expect(typed).toEqual(commandKeys('/compact', 'claude'))
    })
  })

  it('a session showing a question is refused at once, by every way in, without waiting for its turn', async () => {
    const ready = vi.fn(async () => true)
    const { slash, typed } = setup({ takesTyping: () => false, asking: () => true, ready })
    await expect(slash.typeWhenIdle(child, '/compact', CALLER)).rejects.toThrow(
      /waiting for an answer/
    )
    expect(slash.run(child, '/compact', CALLER)).toMatch(/waiting for an answer/)
    expect(ready).not.toHaveBeenCalled()
    expect(typed).toEqual([])
  })

  it('answers a calling session, word for word, whether it types now or once the turn ends, its own or that of a command sent just before, and where the output goes', async () => {
    const atOnce = 'Typing /compact into fix-login; Koloft will hand you what it prints.'
    expect(setup().slash.run(child, '/compact', CALLER)).toBe(atOnce)
    const itsTurnJustEnded = setup({ turnSince: () => Date.now() })
    expect(itsTurnJustEnded.slash.run(child, '/compact', CALLER)).toBe(atOnce)
    const once =
      'fix-login is busy; Koloft will type /compact once its turn ends, and hand you what it prints.'
    const busy = setup({ takesTyping: () => false, ready: () => new Promise(() => undefined) })
    expect(busy.slash.run(child, '/compact', CALLER)).toBe(once)
    const justGotACommand = setup()
    await justGotACommand.slash.typeWhenIdle(child, '/review', CALLER)
    await vi.advanceTimersByTimeAsync(AN_ENTER_LANDS_WITHIN_MS)
    expect(justGotACommand.slash.run(child, '/compact', CALLER)).toBe(once)
    const gotTwoAtOnce = setup()
    gotTwoAtOnce.slash.run(child, '/review', CALLER)
    expect(gotTwoAtOnce.slash.run(child, '/compact', CALLER)).toBe(once)
  })

  it('a session closed before the result says so and no longer counts as running a command', async () => {
    const { slash, posts } = setup()
    await slash.typeWhenIdle(child, '/compact', CALLER)
    slash.closed(TAB)
    expect(posts).toEqual(['⌨️ fix-login closed before /compact printed anything.'])
    expect(slash.running(TAB)).toBe(false)
  })
})
