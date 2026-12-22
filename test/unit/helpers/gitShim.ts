import fs from 'fs'
import path from 'path'
import { execFileSync } from 'child_process'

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
