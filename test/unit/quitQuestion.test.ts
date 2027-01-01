import { spawn } from 'child_process'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { commandsRunIn, quitQuestion, type TabAtQuit } from '../../src/main/quitQuestion'
import type { BackgroundItem } from '../../src/shared/types'
import { A_STARTED_PROCESS_ACTS_ON_A_BUSY_MACHINE_WITHIN } from './helpers/busyMachine'

const tab = (title: string, about: Partial<TabAtQuit> = {}): TabAtQuit => ({
  title,
  agent: 'Claude Code',
  status: 'waiting',
  onAMachine: false,
  outlivesKoloft: true,
  ...about
})

const inTheBackground = (state: BackgroundItem['state']): BackgroundItem[] => [
  { id: '1', kind: 'command', label: 'npm run dev', state }
]

describe('what ⌘Q asks about before it ends what runs on this Mac', () => {
  it('names each session that works, waits for the owner or has something running in the background, and each command in a Workbench terminal, and nothing that rests', () => {
    expect(
      quitQuestion(
        [
          tab('works', { status: 'working' }),
          tab('asks', { status: 'approval' }),
          tab('builds', { background: inTheBackground('working') }),
          tab('runs something it no longer hears from', {
            status: 'idle',
            background: inTheBackground('unknown')
          }),
          tab('finished'),
          tab('long finished', { status: 'idle' }),
          tab('waits for its next wake-up', { background: inTheBackground('waiting') })
        ],
        ['npm test'],
        false
      )
    ).toEqual({
      sessions: [
        { title: 'works', work: 'working' },
        { title: 'asks', work: 'approval' },
        { title: 'builds', work: 'background' },
        { title: 'runs something it no longer hears from', work: 'background' }
      ],
      terminals: ['npm test'],
      stopEitherWay: [],
      remoteSessionsOpen: false,
      someNotBackYet: false
    })
  })

  it('asks nothing when nothing here has work in hand: all at rest, only a session that ends with Koloft either way, or only one on another machine, and that too while some the last quit left running are not back yet', () => {
    const codexWorks = tab('codex', { agent: 'Codex', status: 'working', outlivesKoloft: false })
    const onAMachine = tab('far', { status: 'working', onAMachine: true, outlivesKoloft: false })
    for (const tabs of [[], [tab('finished')], [codexWorks], [onAMachine]])
      for (const someNotBackYet of [false, true])
        expect(quitQuestion(tabs, [], someNotBackYet)).toBeUndefined()
  })

  it('says beside the others which agent stops either way, once, that sessions elsewhere go on, and that some the last quit left running are not back yet', () => {
    const codexWorks = tab('codex', { agent: 'Codex', status: 'working', outlivesKoloft: false })
    expect(
      quitQuestion(
        [
          tab('works', { status: 'working' }),
          codexWorks,
          codexWorks,
          tab('codex at rest', { agent: 'Resting', outlivesKoloft: false }),
          tab('far', { onAMachine: true, outlivesKoloft: false })
        ],
        [],
        true
      )
    ).toMatchObject({
      sessions: [{ title: 'works', work: 'working' }],
      stopEitherWay: ['Codex'],
      remoteSessionsOpen: true,
      someNotBackYet: true
    })
  })
})

describe('what ⌘Q asks about Codex sessions, which run on here and on another machine', () => {
  const codex = (title: string, about: Partial<TabAtQuit> = {}): TabAtQuit =>
    tab(title, { agent: 'Codex', ...about })

  it('counts a Codex session with work in hand, here or on another machine, as work that stays, and says of no agent that it stops either way', () => {
    expect(
      quitQuestion(
        [
          codex('codex here', { status: 'working' }),
          codex('codex far', { status: 'approval', onAMachine: true }),
          codex('codex far builds', {
            onAMachine: true,
            background: inTheBackground('working')
          }),
          codex('codex far at rest', { onAMachine: true })
        ],
        [],
        false
      )
    ).toEqual({
      sessions: [
        { title: 'codex here', work: 'working' },
        { title: 'codex far', work: 'approval' },
        { title: 'codex far builds', work: 'background' }
      ],
      terminals: [],
      stopEitherWay: [],
      remoteSessionsOpen: false,
      someNotBackYet: false
    })
  })

  it('asks when only a Codex session has work, here or on another machine', () => {
    for (const onAMachine of [false, true])
      expect(
        quitQuestion([codex('codex', { status: 'working', onAMachine })], [], false)?.sessions
      ).toEqual([{ title: 'codex', work: 'working' }])
  })

  it('says sessions on other machines go on only while one that is not a Codex session is open there', () => {
    const asksWith = (...far: TabAtQuit[]): boolean | undefined =>
      quitQuestion([codex('codex here', { status: 'working' }), ...far], [], false)
        ?.remoteSessionsOpen
    expect(asksWith(codex('codex far', { onAMachine: true }))).toBe(false)
    expect(
      asksWith(
        codex('codex far', { onAMachine: true }),
        tab('claude far', { onAMachine: true, outlivesKoloft: false })
      )
    ).toBe(true)
  })
})

describe('the commands running in Workbench terminals', () => {
  it('are none, and fail nothing, when the running programs cannot be read', () => {
    vi.stubEnv('PATH', '/nowhere')
    onTestFinished(() => void vi.unstubAllEnvs())
    expect(commandsRunIn([process.ppid])).toEqual([])
  })

  it('are the ones a shell has started, by their command line; a shell at its prompt has none', async () => {
    const busy = spawn('/bin/sh', ['-c', 'sleep 61; true'], { stdio: 'ignore' })
    const atItsPrompt = spawn('/bin/cat', [], { stdio: ['pipe', 'ignore', 'ignore'] })
    try {
      await vi.waitFor(
        () => expect(commandsRunIn([busy.pid!, atItsPrompt.pid!])).toEqual(['sleep 61']),
        A_STARTED_PROCESS_ACTS_ON_A_BUSY_MACHINE_WITHIN
      )
    } finally {
      busy.kill('SIGKILL')
      atItsPrompt.kill('SIGKILL')
    }
  })
})
