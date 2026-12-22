import { spawn } from 'child_process'
import { describe, expect, it, vi } from 'vitest'
import { commandsRunIn, quitQuestion, type TabAtQuit } from '../../src/main/quitQuestion'
import type { BackgroundItem } from '../../src/shared/types'

const mayKeep = (): boolean => true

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
        mayKeep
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
      canKeepRunning: true
    })
  })

  it('asks nothing when nothing here has work in hand: all at rest, only a session that ends with Koloft either way, or only one on another machine', () => {
    const codexWorks = tab('codex', { agent: 'Codex', status: 'working', outlivesKoloft: false })
    const onAMachine = tab('far', { status: 'working', onAMachine: true, outlivesKoloft: false })
    for (const tabs of [[], [tab('finished')], [codexWorks], [onAMachine]])
      expect(quitQuestion(tabs, [], mayKeep)).toBeUndefined()
  })

  it('says beside the others which agent stops either way, once, that sessions elsewhere go on, and whether macOS lets Koloft keep any', () => {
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
        () => false
      )
    ).toMatchObject({
      sessions: [{ title: 'works', work: 'working' }],
      stopEitherWay: ['Codex'],
      remoteSessionsOpen: true,
      canKeepRunning: false
    })
  })
})

describe('the commands running in Workbench terminals', () => {
  it('are the ones a shell has started, by their command line; a shell at its prompt has none', async () => {
    const busy = spawn('/bin/sh', ['-c', 'sleep 61; true'], { stdio: 'ignore' })
    const atItsPrompt = spawn('/bin/cat', [], { stdio: ['pipe', 'ignore', 'ignore'] })
    try {
      await vi.waitFor(() =>
        expect(commandsRunIn([busy.pid!, atItsPrompt.pid!])).toEqual(['sleep 61'])
      )
    } finally {
      busy.kill('SIGKILL')
      atItsPrompt.kill('SIGKILL')
    }
  })
})
