import fs from 'fs'
import path from 'path'
import { execFileSync } from 'child_process'
import { THIS_TEST_RUNS } from './endsWithThisTest'

const ORIGINAL_PATH = process.env.PATH ?? ''

export const realGit = (): string =>
  execFileSync('which', ['git'], {
    encoding: 'utf8',
    env: { ...process.env, PATH: ORIGINAL_PATH }
  }).trim()

export function programOnPath(tmp: string, name: string, body: string): void {
  const dir = path.join(tmp, 'bin')
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, name), body, { mode: 0o755 })
  process.env.PATH = `${dir}:${ORIGINAL_PATH}`
}

export const gitOnPath = (tmp: string, body: string): void => programOnPath(tmp, 'git', body)

export function restorePath(): void {
  process.env.PATH = ORIGINAL_PATH
}

export const gitThatDoesNotSpeakEnglish = (tmp: string): void =>
  gitOnPath(
    tmp,
    `#!/bin/sh
case " $* " in *" worktree "*) ;; *) exec "${realGit()}" "$@" ;; esac
said=$(mktemp)
"${realGit()}" "$@" 2>"$said"
code=$?
sed 's/^fatal: .*/致命错误:git 说的不是英语/' "$said" >&2
rm -f "$said"
exit $code
`
  )

const WRITES_OF_A_STOPPED_CHECKOUT = 40

// PLATFORM§30
export function gitWhoseNextWorktreeAddIsStoppedMidCheckout(
  tmp: string,
  tree: string,
  dotGitFile: 'left' | 'deleted' = 'left'
): string {
  const stopped = path.join(tmp, 'worktree-add-was-stopped')
  gitOnPath(
    tmp,
    `#!/bin/sh
real="${realGit()}"
tree="${tree}"
stopped="${stopped}"
case " $* " in *" worktree add "*)
  if [ ! -e "$stopped" ]; then
    : > "$stopped"
    "$real" "$@" >/dev/null 2>&1 || exit $?
    rm -rf "$("$real" -C "$tree" rev-parse --absolute-git-dir)"
    ${dotGitFile === 'deleted' ? 'rm -f "$tree/.git"' : ':'}
    cd "$tree" || exit
    (
      i=0
      while [ $i -lt ${WRITES_OF_A_STOPPED_CHECKOUT} ]; do
        : > "written-after-the-stop-$i" || exit
        i=$((i + 1))
        sleep 0.01
      done
    ) >/dev/null 2>&1 &
    echo "fatal: the checkout was stopped" >&2
    exit 128
  fi ;;
esac
exec "$real" "$@"
`
  )
  return stopped
}

export function gitThatWaitsAfterItsNextWorktreeAdd(
  tmp: string,
  thenEndsWith: { code: number; saying: string } = { code: 0, saying: '' }
): { added: string; finish: () => void } {
  const added = path.join(tmp, 'worktree-was-added')
  const goOn = path.join(tmp, 'worktree-add-may-end')
  gitOnPath(
    tmp,
    `#!/bin/sh
case " $* " in *" worktree add "*)
  if [ ! -e "${added}" ]; then
    "${realGit()}" "$@" || exit $?
    : > "${added}"
    while [ -e "${added}" ] && [ ! -e "${goOn}" ] && ${THIS_TEST_RUNS}; do sleep 0.02; done
    echo "${thenEndsWith.saying}" >&2
    exit ${thenEndsWith.code}
  fi ;;
esac
exec "${realGit()}" "$@"
`
  )
  return { added, finish: () => fs.writeFileSync(goOn, '') }
}

export function someoneElseMakesTheFolderJustBeforeGitCall(
  tmp: string,
  tree: string,
  nth: number,
  theirFile: { name: string; text: string }
): () => boolean {
  const calls = path.join(tmp, 'git-calls-so-far')
  const made = path.join(tmp, 'someone-else-made-the-folder')
  fs.rmSync(made, { force: true })
  fs.writeFileSync(calls, '')
  gitOnPath(
    tmp,
    `#!/bin/sh
echo >> "${calls}"
if [ $(($(wc -l < "${calls}"))) = ${nth} ] &&
  mkdir -p "${path.dirname(tree)}" && mkdir "${tree}" 2>/dev/null; then
  printf %s "${theirFile.text}" > "${path.join(tree, theirFile.name)}"
  : > "${made}"
fi
exec "${realGit()}" "$@"
`
  )
  return () => fs.existsSync(made)
}

export const recordArgv = (log: string): string =>
  `__ifs=$IFS; IFS=$'\\t'; __line="$*"; IFS=$__ifs\n` + `printf '%s\\n' "$__line" >> "${log}"\n`

export function seedRepo(dir: string): void {
  execFileSync('git', ['init', '-q', '-b', 'main', dir], { stdio: 'ignore' })
  const git = (...args: string[]): void => {
    execFileSync('git', ['-C', dir, ...args])
  }
  git('config', 'user.email', 't@t.com')
  git('config', 'user.name', 't')
  fs.writeFileSync(path.join(dir, 'tracked.txt'), 'tracked\n')
  git('add', '-A')
  git('commit', '-q', '-m', 'base')
}
