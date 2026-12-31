import fs from 'fs'
import path from 'path'
import { movedPath, type MovedRow } from '@shared/movedRow'
import type { SessionDefaults, Settings } from '@shared/types'

type AnswersByAgent = Settings['projectSettingsAnswers'][string]

function isSurelyGone(p: string): boolean {
  try {
    fs.lstatSync(p)
    return false
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'ENOENT'
  }
}

function homesMayBeDisksOfTheirOwn(home: string): boolean {
  return fs.statSync(path.dirname(home)).dev !== fs.statSync(home).dev
}

export function isAnOldHome(folder: string, home: string): boolean {
  return (
    path.dirname(folder) === path.dirname(home) &&
    isSurelyGone(folder) &&
    !homesMayBeDisksOfTheirOwn(home)
  )
}

export function pathUnderThisHome(oldPath: string, home: string): string | undefined {
  const homesFolder = path.join(path.dirname(home), '/')
  if (!oldPath.startsWith(homesFolder)) return undefined
  const oldHome = homesFolder + oldPath.slice(homesFolder.length).split('/')[0]
  return isAnOldHome(oldHome, home) ? home + oldPath.slice(oldHome.length) : undefined
}

export function rowsLeftUnderAnOldHome(pinned: readonly string[], home: string): MovedRow[] {
  return pinned.flatMap((from) => {
    const to = pathUnderThisHome(from, home)
    return to && pinned.includes(to) && fs.existsSync(to) ? [{ from, to }] : []
  })
}

function movedKey<T>(
  all: Record<string, T>,
  { from, to }: MovedRow,
  both: (old: T, picked: T) => T
): Record<string, T> {
  if (!(from in all)) return all
  const { [from]: old, ...rest } = all
  return { ...rest, [to]: to in rest ? both(old, rest[to]) : old }
}

const pickedWins = <T extends object>(old: T, picked: T): T => ({ ...old, ...picked })

const pickedDefaultsWin = (old: SessionDefaults, picked: SessionDefaults): SessionDefaults => ({
  ...pickedWins(old, picked),
  picks: pickedWins(old.picks, picked.picks),
  instructions: [...(old.instructions ?? []), ...(picked.instructions ?? [])],
  leavesOutEveryWorkspace: picked.leavesOutEveryWorkspace
})

const pickedAnswersWin = (old: AnswersByAgent, picked: AnswersByAgent): AnswersByAgent => ({
  ...old,
  ...Object.fromEntries(
    Object.entries(picked).map(([agent, answers]) => [agent, { ...old[agent], ...answers }])
  )
})

const bothTexts = (old: string, picked: string): string =>
  old === picked ? picked : `${picked}\n\n${old}`

export function settingsOfTheMovedRow(s: Settings, row: MovedRow): Partial<Settings> {
  const stayed = s.gitPicks.filter((p) => movedPath(p.repo, row) === p.repo)
  const moved = s.gitPicks
    .filter((p) => !stayed.includes(p))
    .map((p) => ({ ...p, repo: movedPath(p.repo, row) }))
    .filter((p) => !stayed.some((picked) => picked.repo === p.repo))
  const { [row.to]: _, ...movedBefore } = s.movedWorkspaces
  return {
    gitPicks: [...stayed, ...moved],
    gitSuggestionsDismissed: [
      ...new Set(s.gitSuggestionsDismissed.map((repo) => movedPath(repo, row)))
    ],
    sessionDefaults: movedKey(s.sessionDefaults, row, pickedDefaultsWin),
    sessionDefaultsRepositories: movedKey(
      s.sessionDefaultsRepositories,
      row,
      (_, picked) => picked
    ),
    projectSettingsAnswers: movedKey(s.projectSettingsAnswers, row, pickedAnswersWin),
    todoNotes: movedKey(s.todoNotes, row, bothTexts),
    movedWorkspaces: { ...movedBefore, [row.from]: row.to }
  }
}
