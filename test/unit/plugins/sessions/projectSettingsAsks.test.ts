import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ProjectSetting, ProjectSettingsAnswers } from '@core/projectSettings'
import { InstructionAsks } from '../../../../src/plugins/sessions/main/instructionAsks'
import { ProjectSettingsAsks } from '../../../../src/plugins/sessions/main/projectSettingsAsks'

const setting = (text: string): ProjectSetting => ({ kind: 'k', from: '.codex/config.toml', text })
const SERVER = setting('server')
const FOLDER = setting('folder')

let saved: ProjectSettingsAnswers
let waiting: Set<string>
let asks: InstructionAsks
let projects: ProjectSettingsAsks
let brought: ProjectSetting[]

const question = (settings: ProjectSetting[]) => ({
  settings,
  offWithoutThem: '',
  startsAgainAfterANoToo: false
})
const ask = (tab: string, workspace: string, ...settings: ProjectSetting[]): void =>
  projects.ask(tab, workspace, 'codex', question(settings))
const open = (): { tab: string; asks: string[] }[] =>
  asks.views().map((view) => ({
    tab: view.tabId,
    asks: 'settings' in view ? view.settings.map(({ text }) => text) : []
  }))
const answerOn = (tab: string, agreed: boolean): void =>
  asks.answer(asks.views().find((view) => view.tabId === tab)!.id, agreed)
const agreedTo = (workspace: string, ...settings: ProjectSetting[]): string =>
  projects.agreedTo(workspace, 'codex', settings)

beforeEach(() => {
  saved = {}
  waiting = new Set()
  brought = [SERVER]
  asks = new InstructionAsks({
    show: () => {},
    owner: {
      waitsOnTheOwner: (tab: string) => void waiting.add(tab),
      ownerAnswered: (tab: string) => void waiting.delete(tab)
    } as unknown as ConstructorParameters<typeof InstructionAsks>[0]['owner'],
    told: () => {}
  })
  projects = new ProjectSettingsAsks({
    asks,
    saved: () => saved,
    save: (all) => {
      saved = JSON.parse(JSON.stringify(all))
    },
    projectOf: (workspace) => {
      const key = workspace.replace(/\/tree-.*/, '')
      return { key, name: key.split('/').at(-1)! }
    },
    broughtBy: async () => [{ agent: 'codex', question: question(brought) }]
  })
})

// ADR-0069
describe('the question about a project’s own settings', () => {
  it('waits on the tab until the person answers, with no time limit, and the answer holds in every folder of the project from then on, on that machine only', () => {
    vi.useFakeTimers()
    try {
      ask('t1', '/app', SERVER)
      vi.advanceTimersByTime(7 * 24 * 60 * 60_000)
    } finally {
      vi.useRealTimers()
    }
    expect(open()).toEqual([{ tab: 't1', asks: ['server'] }])
    expect(waiting).toEqual(new Set(['t1']))
    expect(agreedTo('/app', SERVER)).toBe('not answered')
    answerOn('t1', true)
    expect(open()).toEqual([])
    expect(waiting).toEqual(new Set())
    expect(agreedTo('/app/tree-1', SERVER)).toBe('yes')
    expect(agreedTo('box:/app', SERVER)).toBe('not answered')
  })

  it.each([
    [true, 'yes'],
    [false, 'no']
  ])('answered %s is not asked again in any tab of the project', (agreed, said) => {
    ask('t1', '/app', SERVER)
    answerOn('t1', agreed)
    ask('t2', '/app/tree-1', SERVER)
    expect(open()).toEqual([])
    expect(agreedTo('/app', SERVER)).toBe(said)
  })

  it('asks again for what is new only, and one no among the items keeps them all out', () => {
    ask('t1', '/app', SERVER)
    answerOn('t1', true)
    ask('t2', '/app', SERVER, FOLDER)
    expect(open()).toEqual([{ tab: 't2', asks: ['folder'] }])
    expect(agreedTo('/app', SERVER, FOLDER)).toBe('not answered')
    answerOn('t2', false)
    expect(agreedTo('/app', SERVER, FOLDER)).toBe('no')
    expect(agreedTo('/app', SERVER)).toBe('yes')
  })

  it('one answer closes the question in every tab of that project it settles, and leaves another project’s and one with more in it', () => {
    ask('t1', '/app', SERVER)
    ask('t2', '/app/tree-1', SERVER)
    ask('t3', '/other', SERVER)
    ask('t4', '/app', SERVER, FOLDER)
    answerOn('t1', true)
    expect(open()).toEqual([
      { tab: 't3', asks: ['server'] },
      { tab: 't4', asks: ['server', 'folder'] }
    ])
  })

  it('never opens for what was answered meanwhile, or with nothing in it', () => {
    ask('t1', '/app', SERVER)
    answerOn('t1', false)
    ask('t1', '/app', SERVER)
    ask('t1', '/app')
    expect(open()).toEqual([])
  })

  it('stands once on a tab: the same one again changes nothing, one with other items takes its place', () => {
    ask('t1', '/app', SERVER)
    const [first] = asks.views()
    ask('t1', '/app', SERVER)
    expect(asks.views()).toEqual([first])
    ask('t1', '/app', SERVER, FOLDER)
    expect(open()).toEqual([{ tab: 't1', asks: ['server', 'folder'] }])
  })

  it('is gone unanswered with its tab, so the next session asks', () => {
    ask('t1', '/app', SERVER)
    asks.forget('t1')
    expect(open()).toEqual([])
    ask('t2', '/app', SERVER)
    expect(open()).toEqual([{ tab: 't2', asks: ['server'] }])
  })

  it('opened from the workspace’s menu shows all items with the answer that holds, and the other answer given there takes its place', async () => {
    expect(projects.hasAnswersFor('/app')).toBe(false)
    ask('t1', '/app', SERVER)
    answerOn('t1', true)
    expect(projects.hasAnswersFor('/app/tree-1')).toBe(true)
    expect(projects.hasAnswersFor('/other')).toBe(false)
    const [view] = await projects.ofWorkspace('/app')
    expect(view).toMatchObject({ usesThem: true, settings: [SERVER] })
    projects.answerFromTheMenu(view.id, false)
    expect(agreedTo('/app', SERVER)).toBe('no')
    expect((await projects.ofWorkspace('/app'))[0].usesThem).toBe(false)
  })
})
