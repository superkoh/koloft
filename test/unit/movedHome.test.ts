import fs from 'fs'
import os from 'os'
import path from 'path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  pathUnderThisHome,
  rowsLeftUnderAnOldHome,
  settingsOfTheMovedRow
} from '../../src/main/movedHome'
import { textInUse } from '@core/ownerInstructions'
import { DEFAULT_SETTINGS } from '@shared/settingsOps'
import type { SessionDefaults, Settings } from '@shared/types'

let homes: string
let alice: string
let bob: string

beforeEach(() => {
  homes = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'koloft-moved-home-')))
  alice = path.join(homes, 'alice')
  bob = path.join(homes, 'bob')
  fs.mkdirSync(path.join(bob, 'work', 'app'), { recursive: true })
})

afterEach(() => {
  vi.restoreAllMocks()
  fs.chmodSync(homes, 0o700)
  fs.rmSync(homes, { recursive: true, force: true })
})

describe('which sidebar rows move after the home folder was renamed', () => {
  const oldRow = (): string => path.join(alice, 'work', 'app')
  const newRow = (): string => path.join(bob, 'work', 'app')

  it('a row under the old home moves to the row of the same project under this home, and a project not added again stays where it is', () => {
    const pinned = [path.join(alice, 'work', 'other'), oldRow(), '/opt/app', newRow()]
    expect(rowsLeftUnderAnOldHome(pinned, bob)).toEqual([{ from: oldRow(), to: newRow() }])
  })

  it('no row moves when the project is listed under this home but its folder is not there', () => {
    fs.rmSync(newRow(), { recursive: true })
    expect(rowsLeftUnderAnOldHome([oldRow(), newRow()], bob)).toEqual([])
  })

  it('a workspace on another machine never moves', () => {
    const remote = `ssh://devbox${oldRow()}`
    expect(rowsLeftUnderAnOldHome([remote, `ssh://devbox${newRow()}`, newRow()], bob)).toEqual([])
  })

  it.each([
    ['is still there, only without the project', () => fs.mkdirSync(alice)],
    [
      'is a link to a disk that is not plugged in',
      () => fs.symlinkSync(path.join(homes, 'Volumes', 'usb', 'alice'), alice)
    ],
    [
      'could be a disk of its own that is off, as this home is one',
      () => {
        const real = fs.statSync
        vi.spyOn(fs, 'statSync').mockImplementation(((p: fs.PathLike, o?: fs.StatSyncOptions) => {
          const stat = real(p, o) as fs.Stats
          return p === bob ? Object.assign(stat, { dev: stat.dev + 1 }) : stat
        }) as typeof fs.statSync)
      }
    ],
    ['cannot be looked for, as its parent may not be read', () => fs.chmodSync(homes, 0)]
  ])('nothing moves while the old home %s', (_how, make) => {
    expect(pathUnderThisHome(oldRow(), bob)).toBe(newRow())
    make()
    expect(pathUnderThisHome(oldRow(), bob)).toBeUndefined()
    expect(rowsLeftUnderAnOldHome([oldRow(), newRow()], bob)).toEqual([])
  })
})

describe('what the settings keep for a row that moves', () => {
  const FROM = '/Users/alice/app'
  const TO = '/Users/bob/app'
  const NEIGHBOUR = '/Users/alice/app-two'
  const row = { from: FROM, to: TO }
  const wrote = (text: string): SessionDefaults['instructions'] => [{ text, at: 1, by: 'owner' }]

  const afterTheMove = (before: Partial<Settings>): Settings => {
    const saved = { ...DEFAULT_SETTINGS, ...before }
    return { ...saved, ...settingsOfTheMovedRow(saved, row) }
  }

  it('git accounts, "do not suggest again", defaults, instructions, project answers and the to-do note all go to the new path, also those of repositories inside it, and a neighbour whose name only begins alike keeps its own', () => {
    const defaults: SessionDefaults = {
      picks: { claude: { model: 'opus' } },
      instructions: wrote('Use pnpm.'),
      leavesOutEveryWorkspace: true
    }
    const answers = { codex: { 'a question': true } }
    const at = (ws: string): Partial<Settings> => ({
      gitPicks: [
        { repo: ws, account: 'github.com/dave', sshKey: 'works' },
        { repo: `${ws}/libs/one`, account: 'github.com/work' },
        { repo: NEIGHBOUR, account: 'github.com/dave' }
      ],
      gitSuggestionsDismissed: [ws, `${ws}/libs/two`, NEIGHBOUR],
      sessionDefaults: { [ws]: defaults, [NEIGHBOUR]: defaults },
      sessionDefaultsRepositories: { [ws]: 'sam/shop', [NEIGHBOUR]: 'sam/tool' },
      projectSettingsAnswers: { [ws]: answers, [NEIGHBOUR]: answers },
      todoNotes: { [ws]: '- [ ] ship it', [NEIGHBOUR]: '- [ ] rest' }
    })

    const moved = afterTheMove(at(FROM))
    const expected = at(TO)
    expect(moved).toMatchObject({
      ...expected,
      gitPicks: expect.arrayContaining(expected.gitPicks!)
    })
    expect(moved.gitPicks).toHaveLength(3)
    for (const key of [
      'sessionDefaults',
      'sessionDefaultsRepositories',
      'projectSettingsAnswers',
      'todoNotes'
    ] as const)
      expect(moved[key]).not.toHaveProperty([FROM])

    expect(settingsOfTheMovedRow(moved, row)).toMatchObject({
      gitPicks: moved.gitPicks,
      gitSuggestionsDismissed: moved.gitSuggestionsDismissed,
      sessionDefaults: moved.sessionDefaults,
      sessionDefaultsRepositories: moved.sessionDefaultsRepositories,
      projectSettingsAnswers: moved.projectSettingsAnswers,
      todoNotes: moved.todoNotes,
      movedWorkspaces: moved.movedWorkspaces
    })
  })

  it('what was picked at the new path wins, and the old path only fills in what was not picked there, with its instructions kept as an earlier version', () => {
    const moved = afterTheMove({
      gitPicks: [
        { repo: FROM, account: 'old' },
        { repo: `${FROM}/lib`, account: 'old' },
        { repo: TO, account: 'new' }
      ],
      sessionDefaults: {
        [FROM]: {
          picks: { claude: { model: 'opus' }, codex: { model: 'sol' } },
          instructions: wrote('Use npm.'),
          leavesOutEveryWorkspace: true
        },
        [TO]: { picks: { claude: { model: 'haiku' } }, instructions: wrote('Use pnpm.') }
      }
    })
    expect(moved.gitPicks).toEqual([
      { repo: TO, account: 'new' },
      { repo: `${TO}/lib`, account: 'old' }
    ])
    expect(moved.sessionDefaults[TO].picks).toEqual({
      claude: { model: 'haiku' },
      codex: { model: 'sol' }
    })
    const { instructions, leavesOutEveryWorkspace } = moved.sessionDefaults[TO]
    expect(leavesOutEveryWorkspace).toBeUndefined()
    expect(textInUse(instructions)).toBe('Use pnpm.')
    expect(instructions?.map(({ text }) => text)).toEqual(['Use npm.', 'Use pnpm.'])
  })

  it('a project’s settings answered at both paths keep the newer answer, and an answer given only at the old path is not asked for again', () => {
    const moved = afterTheMove({
      projectSettingsAnswers: {
        [FROM]: { codex: { 'asked twice': true, 'asked only before': true } },
        [TO]: { codex: { 'asked twice': false } }
      }
    })
    expect(moved.projectSettingsAnswers).toEqual({
      [TO]: { codex: { 'asked twice': false, 'asked only before': true } }
    })
  })

  it('two to-do notes become one with the text of both, and moving again does not double it', () => {
    const moved = afterTheMove({ todoNotes: { [FROM]: '- [ ] old', [TO]: '- [ ] new' } })
    expect(moved.todoNotes[TO].split('\n').filter(Boolean).sort()).toEqual([
      '- [ ] new',
      '- [ ] old'
    ])
    expect(afterTheMove(moved).todoNotes).toEqual(moved.todoNotes)
  })
})
