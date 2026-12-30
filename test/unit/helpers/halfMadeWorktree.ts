import fs from 'fs'
import path from 'path'
import { execFileSync } from 'child_process'
import { expect } from 'vitest'
import { THIS_TEST_RUNS } from './endsWithThisTest'
import { gitOnPath, programOnPath, realGit } from './gitShim'

export const HALF_MADE_SHAPES = [
  'with no .git in it',
  'with a .git file that leads nowhere'
] as const
// PLATFORM§30
export const NO_GIT_FILE_BUT_STILL_LISTED = 'with no .git though git still lists it'
export type HalfMadeShape = (typeof HALF_MADE_SHAPES)[number] | typeof NO_GIT_FILE_BUT_STILL_LISTED

const IGNORE_RULES = '*.env\n*.log\n'
const CHANGED_ON_THE_BRANCH = { '.gitignore': `${IGNORE_RULES}build/\n` }
const COMMITTED = {
  ...CHANGED_ON_THE_BRANCH,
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
  write(repo, { '.gitignore': IGNORE_RULES, '.worktreeinclude': '.env\nown.env\n' })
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

interface CheckedOutAt {
  branch: string
  head?: string
}

export interface HalfMadeWorktree {
  expectItsCommittedFilesBackInPlace(on: CheckedOutAt): void
  expectFinishedInPlace(on: CheckedOutAt): void
  expectMadeAnew(on: CheckedOutAt): void
  expectStillHalfMade(): void
  leaveHalfMadeAgain(): void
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

  const leaveItHalfMade = (): void => {
    const registration = gitIn(tree, 'rev-parse', '--absolute-git-dir')
    if (shape !== NO_GIT_FILE_BUT_STILL_LISTED) fs.rmSync(registration, { recursive: true })
    if (shape !== 'with a .git file that leads nowhere') fs.rmSync(path.join(tree, '.git'))
    for (const rel of ['missing.txt', 'folder', '.env', ...Object.keys(CHANGED_ON_THE_BRANCH)])
      fs.rmSync(path.join(tree, rel), { recursive: true, force: true })
    write(tree, LEFT_IN_THE_FOLDER)
  }
  leaveItHalfMade()
  const left = filesIn(tree)
  delete left['.git']

  const expectNothingLostNorLeftBeside = (): void => {
    expect(fs.statSync(tree).ino).toBe(inode)
    expect(filesIn(tree)).toMatchObject(left)
    expect(fs.readdirSync(tree)).not.toContain('.claude')
    expect(fs.readdirSync(path.dirname(tree)).sort()).toEqual(beside)
    expect(gitIn(repo, 'rev-parse', 'HEAD')).toBe(mainHead)
  }

  const expectCheckedOut = ({ branch, head = tip }: CheckedOutAt): void => {
    expect(worktreesListed(repo)).toEqual(listedWhenWhole)
    expect(gitIn(tree, 'rev-parse', '--show-toplevel')).toBe(fs.realpathSync(tree))
    expect(gitIn(tree, 'branch', '--show-current')).toBe(branch)
    expect(gitIn(tree, 'rev-parse', 'HEAD')).toBe(head)
  }

  const expectItsCommittedFilesBackInPlace = ({ branch, head = tip }: CheckedOutAt): void => {
    expectNothingLostNorLeftBeside()
    expectCheckedOut({ branch, head })
    const changes = gitIn(tree, 'status', '--porcelain').split('\n')
    if (head === tip) {
      expect(filesIn(tree)).toMatchObject({ ...COMMITTED, ...left })
      expect(changes).toEqual([' M edited.txt', '?? new.txt'])
    } else {
      expect(changes).toEqual(['?? edited.txt', '?? new.txt'])
    }
  }

  const expectTheIncludesInIt = (): void =>
    expect(fs.readFileSync(path.join(tree, '.env'), 'utf8')).toBe(ENV_OF_THE_MAIN_CHECKOUT)

  return {
    leaveHalfMadeAgain: leaveItHalfMade,
    expectItsCommittedFilesBackInPlace,
    expectFinishedInPlace: (on) => {
      expectItsCommittedFilesBackInPlace(on)
      expectTheIncludesInIt()
    },
    expectMadeAnew: (on) => {
      expectCheckedOut(on)
      expect(gitIn(tree, 'status', '--porcelain')).toBe('')
      expectTheIncludesInIt()
    },
    expectStillHalfMade: () => {
      expectNothingLostNorLeftBeside()
      const besideIt = path.dirname(fs.realpathSync(tree))
      expect(worktreesListed(repo).filter((listed) => listed.startsWith(besideIt))).toEqual([])
    }
  }
}

const IT_IS_REGISTERED = '[ -n "$(ls "$repo/.git/worktrees" 2>/dev/null)" ]'
const KILL_THE_SCRIPT_TOO = `shells= up=$PPID
  while case "$(ps -o comm= -p $up)" in *sh) ;; *) false ;; esac; do
    shells="$shells $up" up=$(($(ps -o ppid= -p $up)))
  done
  [ -z "$shells" ] || kill -9 $shells`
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

function killedInsteadOfTheNextRunOf(
  tmp: string,
  program: { name: string; real: string },
  when: string
): string {
  const killed = path.join(tmp, 'the-refill-was-killed')
  programOnPath(
    tmp,
    program.name,
    `#!/bin/sh
for last do :; done
if [ ! -e "${killed}" ] && ${when}; then
  : > "${killed}"
  ${KILL_THE_SCRIPT_TOO}
  exit 137
fi
exec "${program.real}" "$@"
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
  {
    killed: 'as its .git file was put back',
    kill: (tmp: string, _repo: string, tree: string): string =>
      killedInsteadOfTheNextRunOf(
        tmp,
        { name: 'mv', real: '/bin/mv' },
        `[ "$last" = "${fs.realpathSync(tree)}/.git" ]`
      )
  },
  {
    killed: 'before the .worktreeinclude files were in it',
    onlyOnAnotherMachine: true,
    kill: (tmp: string): string =>
      killedInsteadOfTheNextRunOf(
        tmp,
        { name: 'git', real: realGit() },
        'case "$*" in *.worktreeinclude*) ;; *) false ;; esac'
      )
  }
]

export function gitHeldAsItWritesAFile(
  tmp: string,
  repo: string
): { gitsHeld: () => number[]; letGo: () => void } {
  const held = path.join(tmp, 'gits-held')
  const goOn = path.join(tmp, 'git-may-go-on')
  const filter = path.join(tmp, 'filter-that-holds-git')
  fs.writeFileSync(held, '')
  fs.writeFileSync(
    filter,
    `#!/bin/sh
[ -e "${goOn}" ] || echo $PPID >> "${held}"
while [ -e "${held}" ] && [ ! -e "${goOn}" ] && ${THIS_TEST_RUNS}; do sleep 0.02; done
exec cat
`,
    { mode: 0o755 }
  )
  fs.writeFileSync(path.join(repo, '.git', 'info', 'attributes'), '* filter=holds\n')
  gitIn(repo, 'config', 'filter.holds.smudge', filter)
  const stillRuns = (pid: number): boolean => {
    try {
      return process.kill(pid, 0)
    } catch {
      return false
    }
  }
  return {
    gitsHeld: () =>
      fs.readFileSync(held, 'utf8').split('\n').map(Number).filter(Boolean).filter(stillRuns),
    letGo: () => fs.writeFileSync(goOn, '')
  }
}
