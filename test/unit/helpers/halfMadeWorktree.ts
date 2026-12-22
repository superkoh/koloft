import fs from 'fs'
import path from 'path'
import { execFileSync } from 'child_process'
import { expect } from 'vitest'
import { gitOnPath, programOnPath, realGit } from './gitShim'

export const HALF_MADE_SHAPES = [
  'with no .git in it',
  'with a .git file that leads nowhere'
] as const
// PLATFORM§30
export const NO_GIT_FILE_BUT_STILL_LISTED = 'with no .git though git still lists it'
export type HalfMadeShape = (typeof HALF_MADE_SHAPES)[number] | typeof NO_GIT_FILE_BUT_STILL_LISTED

const COMMITTED = {
  'edited.txt': 'as committed\n',
  'missing.txt': 'committed on the branch\n',
  'folder/deep.txt': 'deep, committed on the branch\n'
}
const LEFT_IN_THE_FOLDER = {
  'edited.txt': 'edited by the session\n',
  'new.txt': 'written by the session\n',
  'ignored.log': 'ignored by git\n',
  'own.env': 'PORT=4000\n'
}
const ENV_OF_THE_MAIN_CHECKOUT = 'PORT=3000\n'

export function gitIn(dir: string, ...args: string[]): string {
  return execFileSync(
    'git',
    ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...args],
    { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }
  ).trimEnd()
}

function write(dir: string, files: Record<string, string>): void {
  for (const [rel, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true })
    fs.writeFileSync(path.join(dir, rel), text)
  }
}

export function commitIncludeRules(repo: string): void {
  write(repo, { '.gitignore': '*.env\n*.log\n', '.worktreeinclude': '.env\nown.env\n' })
  gitIn(repo, 'add', '.gitignore', '.worktreeinclude')
  gitIn(repo, 'commit', '-q', '-m', 'Ignore rules')
  write(repo, { '.env': ENV_OF_THE_MAIN_CHECKOUT, 'own.env': ENV_OF_THE_MAIN_CHECKOUT })
}

export function filesIn(tree: string): Record<string, string> {
  return Object.fromEntries(
    fs
      .readdirSync(tree, { recursive: true, encoding: 'utf8' })
      .filter((rel) => fs.statSync(path.join(tree, rel)).isFile())
      .sort()
      .map((rel) => [rel, fs.readFileSync(path.join(tree, rel), 'utf8')])
  )
}

const worktreesListed = (repo: string): string[] =>
  gitIn(repo, 'worktree', 'list', '--porcelain')
    .split('\n')
    .filter((line) => line.startsWith('worktree '))
    .map((line) => line.slice('worktree '.length))

export interface HalfMadeWorktree {
  expectFinishedInPlace(on: { branch: string; head?: string }): void
  expectStillHalfMade(): void
}

export function leaveHalfMade(repo: string, tree: string, shape: HalfMadeShape): HalfMadeWorktree {
  write(tree, COMMITTED)
  gitIn(tree, 'add', ...Object.keys(COMMITTED))
  gitIn(tree, 'commit', '-q', '-m', 'Work of the session')
  const tip = gitIn(tree, 'rev-parse', 'HEAD')
  const mainHead = gitIn(repo, 'rev-parse', 'HEAD')
  const inode = fs.statSync(tree).ino
  const beside = fs.readdirSync(path.dirname(tree)).sort()
  const listedWhenWhole = worktreesListed(repo)

  const registration = gitIn(tree, 'rev-parse', '--absolute-git-dir')
  if (shape !== NO_GIT_FILE_BUT_STILL_LISTED) fs.rmSync(registration, { recursive: true })
  if (shape !== 'with a .git file that leads nowhere') fs.rmSync(path.join(tree, '.git'))
  for (const rel of ['missing.txt', 'folder', '.env'])
    fs.rmSync(path.join(tree, rel), { recursive: true, force: true })
  write(tree, LEFT_IN_THE_FOLDER)
  const left = filesIn(tree)
  delete left['.git']

  const expectNothingLostNorLeftBeside = (): void => {
    expect(fs.statSync(tree).ino).toBe(inode)
    expect(filesIn(tree)).toMatchObject(left)
    expect(fs.readdirSync(path.dirname(tree)).sort()).toEqual(beside)
    expect(gitIn(repo, 'rev-parse', 'HEAD')).toBe(mainHead)
  }

  return {
    expectFinishedInPlace: ({ branch, head = tip }) => {
      expectNothingLostNorLeftBeside()
      expect(worktreesListed(repo)).toEqual(listedWhenWhole)
      expect(gitIn(tree, 'rev-parse', '--show-toplevel')).toBe(fs.realpathSync(tree))
      expect(gitIn(tree, 'branch', '--show-current')).toBe(branch)
      expect(gitIn(tree, 'rev-parse', 'HEAD')).toBe(head)
      expect(fs.readFileSync(path.join(tree, '.env'), 'utf8')).toBe(ENV_OF_THE_MAIN_CHECKOUT)
      const changes = gitIn(tree, 'status', '--porcelain').split('\n')
      if (head === tip) {
        expect(filesIn(tree)).toMatchObject({ ...COMMITTED, ...left })
        expect(changes).toEqual([' M edited.txt', '?? new.txt'])
      } else {
        expect(changes).toEqual(['?? edited.txt', '?? new.txt'])
      }
    },
    expectStillHalfMade: () => {
      expectNothingLostNorLeftBeside()
      const besideIt = path.dirname(fs.realpathSync(tree))
      expect(worktreesListed(repo).filter((listed) => listed.startsWith(besideIt))).toEqual([])
    }
  }
}

const IT_IS_REGISTERED = '[ -n "$(ls "$repo/.git/worktrees" 2>/dev/null)" ]'
const KILL_THE_SCRIPT_TOO = 'case "$(ps -o comm= -p $PPID)" in *sh) kill -9 $PPID ;; esac'
const SOME_FILES_ARE_BACK = '[ -e "$tree/missing.txt" ]'
const THE_OTHERS_ARE_NOT = 'rm -rf "$tree/folder"'

interface StopOfARefill {
  why: string
  eachTime: boolean
  when: string
  then: string
}

export const STOPS_OF_A_REFILL: StopOfARefill[] = [
  {
    why: 'git stops once it registered it',
    eachTime: true,
    when: IT_IS_REGISTERED,
    then: ':'
  },
  {
    why: 'git stops with some files back',
    eachTime: true,
    when: SOME_FILES_ARE_BACK,
    then: THE_OTHERS_ARE_NOT
  },
  {
    why: 'git and its script are killed',
    eachTime: false,
    when: SOME_FILES_ARE_BACK,
    then: `${THE_OTHERS_ARE_NOT}
  ${KILL_THE_SCRIPT_TOO}`
  }
]

export function gitStoppedDuringARefill(
  tmp: string,
  repo: string,
  tree: string,
  moment: StopOfARefill
): string {
  const stopped = path.join(tmp, 'the-refill-was-stopped')
  gitOnPath(
    tmp,
    `#!/bin/sh
repo="${repo}" tree="${tree}" stopped="${stopped}"
"${realGit()}" "$@"
code=$?
if ${moment.eachTime ? '' : '[ ! -e "$stopped" ] && '}${moment.when}; then
  : > "$stopped"
  ${moment.then}
  exit 137
fi
exit $code
`
  )
  return stopped
}

function killedAsTheGitFileIsPutBack(tmp: string, _repo: string, tree: string): string {
  const killed = path.join(tmp, 'the-refill-was-killed')
  programOnPath(
    tmp,
    'mv',
    `#!/bin/sh
for target do :; done
if [ ! -e "${killed}" ] && [ "$target" = "${fs.realpathSync(tree)}/.git" ]; then
  : > "${killed}"
  ${KILL_THE_SCRIPT_TOO}
  exit 137
fi
exec /bin/mv "$@"
`
  )
  return killed
}

export const KILLS_BEFORE_IT_COULD_TIDY_UP = [
  {
    killed: 'once git registered it',
    kill: (tmp: string, repo: string, tree: string): string =>
      gitStoppedDuringARefill(tmp, repo, tree, {
        why: 'git and its script are killed once it is registered',
        eachTime: false,
        when: IT_IS_REGISTERED,
        then: KILL_THE_SCRIPT_TOO
      })
  },
  { killed: 'as its .git file was put back', kill: killedAsTheGitFileIsPutBack }
]
