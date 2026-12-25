import { describe, it, expect, afterEach } from 'vitest'
import { spawnSync, execFileSync, type SpawnSyncReturns } from 'child_process'
import fs from 'fs'
import os from 'os'
import path from 'path'
import {
  copyWorktreeDepsScripts,
  fakeNode,
  fetchFromNowOn,
  killLeftovers,
  killMidway,
  sessionStart,
  sessionStartWhoseFetchHangs
} from './helpers/vendorFetch'

const script = path.resolve(__dirname, '../../scripts/push-checks.mjs')
const devChecksScript = path.resolve(__dirname, '../../scripts/dev-checks.mjs')
const HOOK_SCRIPTS = [
  'merge-gate.mjs',
  'unquoted-globs.mjs',
  'local-verify/stamp.mjs',
  'local-verify/exec.mjs'
]
const GIT_ENV = {
  ...process.env,
  GIT_AUTHOR_NAME: 'Test',
  GIT_AUTHOR_EMAIL: 'test@example.com',
  GIT_COMMITTER_NAME: 'Test',
  GIT_COMMITTER_EMAIL: 'test@example.com'
}

const createdDirs: string[] = []
afterEach(() => {
  killLeftovers()
  for (const d of createdDirs.splice(0)) fs.rmSync(d, { recursive: true, force: true })
})

function tmp(prefix: string): string {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)))
  createdDirs.push(dir)
  return dir
}

function repo({ nodeModules = true } = {}): string {
  const root = tmp('koloft-pushchecks-')
  execFileSync('git', ['init', '-q', root])
  fs.mkdirSync(path.join(root, 'scripts'))
  fs.copyFileSync(script, path.join(root, 'scripts', 'push-checks.mjs'))
  copyWorktreeDepsScripts(root)
  fs.copyFileSync(devChecksScript, path.join(root, 'scripts', 'dev-checks.mjs'))
  fs.mkdirSync(path.join(root, 'scripts', 'local-verify'))
  for (const rel of HOOK_SCRIPTS)
    fs.copyFileSync(path.resolve(__dirname, '../../scripts', rel), path.join(root, 'scripts', rel))
  execFileSync('git', ['-C', root, 'remote', 'add', 'origin', 'https://github.com/acme/app.git'])
  if (nodeModules) fs.mkdirSync(path.join(root, 'node_modules'))
  return root
}

function worktreeOf(main: string, { nodeModules = true } = {}): { wt: string; gitDir: string } {
  fs.writeFileSync(path.join(main, '.gitignore'), 'node_modules\n')
  execFileSync('git', ['-C', main, 'add', '-A'], { env: GIT_ENV })
  execFileSync('git', ['-C', main, 'commit', '-q', '-m', 'fixture'], { env: GIT_ENV })
  const wt = path.join(main, 'wt')
  execFileSync('git', ['-C', main, 'worktree', 'add', '-q', '-b', 'wt', wt], { env: GIT_ENV })
  if (nodeModules) fs.mkdirSync(path.join(wt, 'node_modules'))
  return { wt, gitDir: path.join(main, '.git', 'worktrees', 'wt') }
}

function deadPid(): number {
  return spawnSync(process.execPath, ['-e', ''], { encoding: 'utf8' }).pid
}

type NpmResult = { exit: number; says?: string }

function fakeNpm(results: Record<string, NpmResult> = {}): { bin: string; calls: string } {
  const bin = tmp('koloft-pushchecks-bin-')
  const calls = path.join(bin, 'calls.txt')
  const cases = Object.entries(results)
    .map(([s, r]) => `  ${s}) echo '${r.says ?? ''}'; exit ${r.exit} ;;`)
    .join('\n')
  fs.writeFileSync(
    path.join(bin, 'npm'),
    `#!/bin/sh\necho "npm $*" >> "${calls}"\npwd -P >> "${calls}.cwd"\ncase "$3" in\n${cases}\nesac\nexit 0\n`,
    { mode: 0o755 }
  )
  return { bin, calls }
}

function runHook(
  root: string,
  command: string,
  bin: string,
  { cwd = root, PATH = `${bin}:/usr/bin:/bin` } = {}
): SpawnSyncReturns<string> {
  return spawnSync(process.execPath, [path.join(root, 'scripts', 'push-checks.mjs')], {
    input: JSON.stringify({ cwd, tool_input: { command } }),
    encoding: 'utf8',
    env: { ...process.env, PATH }
  })
}

const callsIn = (file: string): string[] =>
  fs.existsSync(file) ? fs.readFileSync(file, 'utf8').trim().split('\n').sort() : []

const ALL_CHECKS = [
  'npm run --silent check:agent-imports',
  'npm run --silent check:agent-removal',
  'npm run --silent check:agent-words',
  'npm run --silent check:comments',
  'npm run --silent check:plugin-imports',
  'npm run --silent format:check',
  'npm run --silent typecheck'
]

type GitHubAnswers = {
  pr?: { number: number; baseRefName: string; url?: string }
  stamp?: string
  behind?: number
  runs?: { status: string; conclusion: string; url: string }[] | string
  broken?: 'refuses' | 'hangs'
}

function fakeGh(bin: string, answers: GitHubAnswers = {}): string {
  const calls = path.join(bin, 'gh-calls.txt')
  const pr = {
    url: `https://github.com/acme/app/pull/${answers.pr?.number ?? 12}`,
    number: 12,
    baseRefName: 'main',
    headRefOid: 'abcdef0123456789',
    ...answers.pr
  }
  const answer = (name: string, text: string): string => {
    fs.writeFileSync(path.join(bin, name), text)
    return `cat "${path.join(bin, name)}"`
  }
  const broken = {
    refuses: 'echo "error connecting to api.github.com" >&2; exit 1',
    hangs: 'exec sleep 30'
  }
  fs.writeFileSync(
    path.join(bin, 'gh'),
    [
      '#!/bin/sh',
      `echo "gh $*" >> "${calls}"`,
      answers.broken ? broken[answers.broken] : '',
      'case "$*" in',
      `  "pr view"*) ${answer('pr.json', JSON.stringify(pr))} ;;`,
      `  "run list"*) ${answer('runs.json', typeof answers.runs === 'string' ? answers.runs : JSON.stringify(answers.runs ?? []))} ;;`,
      `  *"/compare/main...${pr.headRefOid}"*) echo ${answers.behind ?? 0} ;;`,
      `  *"/commits/${pr.headRefOid}/status"*) echo ${answers.stamp ?? 'null'} ;;`,
      '  *) echo "this test never lets gh reach GitHub: $*" >&2; exit 64 ;;',
      'esac',
      ''
    ].join('\n'),
    { mode: 0o755 }
  )
  return calls
}

describe('push-checks PreToolUse hook', () => {
  it.each([
    'git push',
    'git push -u origin HEAD',
    'git add -A && git commit -m "x" && git push',
    'GIT_TRACE=1 git push',
    'gh pr create --fill-first',
    'gh -R owner/repo pr create',
    'gh pr new --fill',
    'koloft gh pr create --title t'
  ])('runs the seven CI checks the merge verification runs before `%s`', (command) => {
    const root = repo()
    const { bin, calls } = fakeNpm()
    const r = runHook(root, command, bin)
    expect(r.status).toBe(0)
    expect(r.stdout).toBe('')
    expect(callsIn(calls)).toEqual(ALL_CHECKS)
  })

  it.each([
    'git status',
    'grep -n "git push" AGENTS.md',
    'git commit -m "then git push; done"',
    'gh pr view 12',
    'echo git push',
    "grep -rn foo --include='*.ts' src",
    'grep -rn foo --include="*.ts" src',
    'grep -rn foo --include=\\*.ts src',
    "grep -rn foo '--include=*.ts' src",
    'git commit -m "say --include=*.ts next time"',
    'cat <<EOF > notes.txt\ngrep -rn foo --include=*.ts src\nEOF',
    'ls --color=auto',
    'echo a=*.ts',
    'case $1 in --repo=*) echo r;; esac',
    '[[ $a == --x=* ]] && echo y',
    'cat <<\\EOF > notes.txt\ngrep -rn foo --foo=* src\nEOF',
    "printf $'it\\'s --x=*.ts\\n'",
    'if [[ $a == --x=* ]]; then echo y; fi',
    "grep -rn foo --include='src/*.ts' .",
    'true; echo --code=$?',
    'f=a.ts; echo --out=${f%.*}.js',
    'echo --name=${PWD##*/}'
  ])('lets `%s` through without running anything', (command) => {
    const root = repo()
    const { bin, calls } = fakeNpm()
    expect(runHook(root, command, bin).status).toBe(0)
    expect(callsIn(calls)).toEqual([])
  })

  it.each([
    ['grep -rn foo --include=*.ts src', "--include='*.ts'"],
    ['find . -name x | xargs grep --exclude=?.md foo', "--exclude='?.md'"],
    ['git status && grep -rn foo --include=*.tsx src | head', "--include='*.tsx'"],
    ['echo $((1<<2))\ngrep -rn foo --include=*.ts src', "--include='*.ts'"],
    ['grep -rn case --include=*.ts src', "--include='*.ts'"],
    ['[[ -d src ]] && grep -rn foo --include=*.ts src', "--include='*.ts'"],
    ['case $1 in --repo=*) echo r;; esac; grep --include=*.ts x', "--include='*.ts'"],
    ['grep -rn foo --include=*.[ch] src', "--include='*.[ch]'"]
  ])(
    'stops `%s` before zsh finds no file for its unquoted pattern, giving the quoted %s',
    (command, fix) => {
      const root = repo()
      const { bin } = fakeNpm()
      const r = runHook(root, command, bin)
      expect(r.status).toBe(2)
      expect(r.stderr).toContain(fix)
    }
  )

  it.each([
    ['grep -rn foo --include=*.{ts,tsx} src', '--include=\\*.{ts,tsx}', "'*.{ts,tsx}'"],
    ['grep -rn foo --include=*$EXT src', '--include=\\*$EXT', "'*$EXT'"]
  ])(
    'stops `%s` with the fix %s, which keeps its braces and variables working, never %s',
    (command, fix, fixThatChangesTheMeaning) => {
      const root = repo()
      const { bin } = fakeNpm()
      const r = runHook(root, command, bin)
      expect(r.status).toBe(2)
      expect(r.stderr).toContain(fix)
      expect(r.stderr).not.toContain(fixThatChangesTheMeaning)
    }
  )

  it('stops the push when format:check finds unformatted files, naming the check and `npm run format`', () => {
    const root = repo()
    const { bin } = fakeNpm({ 'format:check': { exit: 1, says: '[warn] src/a.ts' } })
    const r = runHook(root, 'git push', bin)
    expect(r.status).toBe(2)
    expect(r.stderr).toContain('`npm run format:check` failed')
    expect(r.stderr).toContain('npm run format`')
    expect(r.stderr).toContain('[warn] src/a.ts')
  })

  it('stops the push when check:comments, check:agent-words, check:agent-imports, check:agent-removal or typecheck finds problems, a missing import included', () => {
    const root = repo()
    const { bin } = fakeNpm({
      'check:comments': { exit: 1 },
      'check:agent-words': { exit: 1, says: 'check-agent-words: 1 lines name an agent.' },
      'check:agent-imports': {
        exit: 1,
        says: 'check-agent-imports: 1 imports cross a boundary around src/agents.'
      },
      'check:agent-removal': {
        exit: 1,
        says: 'check-agent-removal: deleting alpha leaves 1 errors on lines not allowed by name:'
      },
      typecheck: {
        exit: 2,
        says: "src/a.ts(1,1): error TS2307: Cannot find module './gone' or its corresponding type declarations."
      }
    })
    const r = runHook(root, 'git push', bin)
    expect(r.status).toBe(2)
    expect(r.stderr).toContain('`npm run check:comments` failed')
    expect(r.stderr).toContain('`npm run check:agent-words` failed')
    expect(r.stderr).toContain('1 lines name an agent')
    expect(r.stderr).toContain('`npm run check:agent-imports` failed')
    expect(r.stderr).toContain('1 imports cross a boundary')
    expect(r.stderr).toContain('`npm run check:agent-removal` failed')
    expect(r.stderr).toContain('deleting alpha leaves 1 errors')
    expect(r.stderr).toContain('`npm run typecheck` failed')
  })

  it('stops the push when Prettier cannot parse a file, as CI would', () => {
    const root = repo()
    const { bin } = fakeNpm({
      'format:check': { exit: 2, says: '[error] a.json: SyntaxError: Unexpected token (1:9)' }
    })
    expect(runHook(root, 'git push', bin).status).toBe(2)
  })

  it('lets the push through with one line when the checkout has no node_modules yet', () => {
    const root = repo({ nodeModules: false })
    const { bin, calls } = fakeNpm()
    const r = runHook(root, 'git push', bin)
    expect(r.status).toBe(0)
    expect(JSON.parse(r.stdout).systemMessage).toMatch(/no node_modules/)
    expect(callsIn(calls)).toEqual([])
  })

  it('lets the push through when npm cannot be started', () => {
    const root = repo()
    const noNpm = tmp('koloft-pushchecks-nonpm-')
    fs.symlinkSync('/usr/bin/git', path.join(noNpm, 'git'))
    const r = runHook(root, 'git push', noNpm, { PATH: noNpm })
    expect(r.status).toBe(0)
    expect(JSON.parse(r.stdout).systemMessage).toMatch(/could not start/)
  })

  it.each([
    [
      'a check whose tool is not installed yet',
      { exit: 127, says: 'sh: prettier: command not found' }
    ],
    ['a half-installed node_modules', { exit: 1, says: "Error: Cannot find module 'prettier'" }]
  ])('lets the push through on %s', (_, result) => {
    const root = repo()
    const { bin } = fakeNpm({ 'format:check': result })
    const r = runHook(root, 'git push', bin)
    expect(r.status).toBe(0)
    expect(JSON.parse(r.stdout).systemMessage).toMatch(/format:check/)
  })

  it('stops a push while the worktree is still installing its node_modules', () => {
    const { wt, gitDir } = worktreeOf(repo())
    fs.writeFileSync(path.join(gitDir, 'worktree-deps.lock'), String(process.pid))
    const { bin, calls } = fakeNpm()
    const r = runHook(wt, 'git push', bin)
    expect(r.status).toBe(2)
    expect(r.stderr).toMatch(/still being installed/)
    expect(callsIn(calls)).toEqual([])
  })

  it.each([
    [
      'a failed install',
      (gitDir: string) =>
        fs.writeFileSync(path.join(gitDir, 'worktree-deps.failed'), 'It failed at `npm ci`.')
    ],
    [
      'an install whose process died',
      (gitDir: string) =>
        fs.writeFileSync(path.join(gitDir, 'worktree-deps.lock'), String(deadPid()))
    ],
    [
      'a lock its install stopped refreshing long ago, its pid now another process',
      (gitDir: string) => {
        const lock = path.join(gitDir, 'worktree-deps.lock')
        fs.writeFileSync(lock, String(process.pid))
        const longAgo = new Date(Date.now() - 31 * 60_000)
        fs.utimesSync(lock, longAgo, longAgo)
      }
    ]
  ])(
    'stops every push after %s, node_modules there or not, until the worktree is reinstalled',
    (_, leave) => {
      for (const nodeModules of [false, true]) {
        const { wt, gitDir } = worktreeOf(repo(), { nodeModules })
        leave(gitDir)
        const { bin, calls } = fakeNpm()
        const r = runHook(wt, 'git push', bin)
        expect(r.status).toBe(2)
        expect(r.stderr).toContain('node scripts/worktree-deps.mjs --here')
        expect(r.stderr).not.toContain('these checks fail')
        expect(callsIn(calls)).toEqual([])
      }
    }
  )

  it.each(['was killed midway', 'failed'])(
    'runs the checks for a push in a worktree whose vendor/ fetch %s, as that is no failed install',
    async (how) => {
      const { wt } = worktreeOf(repo())
      const { bin, calls } = fakeNpm()
      fakeNode(bin, `${calls}.node`)
      if (how === 'failed') {
        fetchFromNowOn(bin, 'fails')
        sessionStart(wt, bin)
      } else await killMidway(await sessionStartWhoseFetchHangs(wt, bin))
      expect(callsIn(`${calls}.node`)).toEqual(['node scripts/fetch-vendor.cjs'])
      const r = runHook(wt, 'git push', bin)
      expect(r.status).toBe(0)
      expect(callsIn(calls)).toEqual(ALL_CHECKS)
    }
  )

  it('runs the checks in the checkout the push runs in, even when the hook came from another one', () => {
    const root = repo()
    const other = repo()
    fs.mkdirSync(path.join(other, 'src'))
    const { bin, calls } = fakeNpm()
    runHook(root, 'git push', bin, { cwd: path.join(other, 'src') })
    expect(new Set(fs.readFileSync(`${calls}.cwd`, 'utf8').trim().split('\n'))).toEqual(
      new Set([other])
    )
  })

  describe('before an agent merges a pull request itself', () => {
    const merge = (answers: GitHubAnswers, command = 'gh pr merge 12 --squash --admin') => {
      const root = repo()
      const { bin, calls } = fakeNpm()
      const ghCalls = fakeGh(bin, answers)
      const r = runHook(root, command, bin)
      return { r, ghCalls: callsIn(ghCalls), npmCalls: callsIn(calls) }
    }
    const said = (r: SpawnSyncReturns<string>): string =>
      r.stdout ? JSON.parse(r.stdout).hookSpecificOutput.additionalContext : ''

    it('stops a merge whose head has no passing local-verify stamp, naming the PR, the commit and the command that hands it in', () => {
      const { r, npmCalls } = merge({})
      expect(r.status).toBe(2)
      expect(r.stderr).toContain('#12 cannot merge yet')
      expect(r.stderr).toContain('abcdef0 has no passing local-verify stamp')
      expect(r.stderr).toContain('node scripts/local-verify.mjs --merge 12')
      expect(npmCalls).toEqual([])
    })

    it.each([
      'gh pr merge "12" --squash',
      "GH_REPO=acme/app gh pr merge '12'",
      'git push && gh pr merge 12 --body "a b"',
      '/opt/homebrew/bin/gh pr merge 12',
      'command gh pr merge 12',
      'gh pr merge 12 --squash 2>&1 | tail -3',
      'gh pr merge \\\n  12 --squash > /dev/null'
    ])('stops `%s` too', (command) => {
      const { r } = merge({}, command)
      expect(r.status).toBe(2)
      expect(r.stderr).toContain('#12 cannot merge yet')
    })

    it('lets a merge through with a note when origin is not a github.com address', () => {
      const root = repo()
      execFileSync('git', ['-C', root, 'remote', 'set-url', 'origin', 'git@github-work:acme/app'])
      const { bin } = fakeNpm()
      fakeGh(bin, {})
      const r = runHook(root, 'gh pr merge 12', bin)
      expect(r.status).toBe(0)
      expect(said(r)).toContain('is not a github.com address')
    })

    it('still stops an unstamped merge when the CI runs on main cannot be read', () => {
      const { r } = merge({ runs: 'not json' })
      expect(r.status).toBe(2)
      expect(r.stderr).toContain('#12 cannot merge yet')
    })

    it('stops a stamped merge whose head is behind main, since the stamp no longer counts', () => {
      const { r } = merge({ stamp: 'success', behind: 3 })
      expect(r.status).toBe(2)
      expect(r.stderr).toContain('3 commits behind main')
      expect(r.stderr).not.toContain('no passing local-verify stamp')
    })

    it.each(['gh pr merge 12 --squash --admin', 'koloft gh pr merge 12 --squash', 'gh pr merge'])(
      'lets `%s` through, saying nothing, when the head is stamped and holds the head of main',
      (command) => {
        const runs = [{ status: 'completed', conclusion: 'success', url: 'u' }]
        const { r } = merge({ stamp: 'success', runs }, command)
        expect(r.status).toBe(0)
        expect(r.stdout).toBe('')
      }
    )

    it('lets a verified merge through but says so when the last finished CI run on main failed, cancelled runs skipped', () => {
      const runs = [
        { status: 'in_progress', conclusion: '', url: 'running' },
        { status: 'completed', conclusion: 'cancelled', url: 'cancelled' },
        { status: 'completed', conclusion: 'failure', url: 'https://ci/run/9' }
      ]
      const { r } = merge({ stamp: 'success', runs })
      expect(r.status).toBe(0)
      expect(said(r)).toContain('did not pass (failure): https://ci/run/9')
    })

    it.each([
      ['another base branch', { number: 12, baseRefName: 'release' }],
      [
        'another repository',
        { number: 12, baseRefName: 'main', url: 'https://github.com/other/app/pull/12' }
      ]
    ])('lets a merge into %s through without looking for a stamp', (_, pr) => {
      const { r, ghCalls } = merge({ pr })
      expect(r.status).toBe(0)
      expect(ghCalls.some((c) => c.includes('/status'))).toBe(false)
    })

    it.each([
      'node scripts/local-verify.mjs --merge 12',
      'node scripts/local-verify.mjs --merge 12 14 --no-e2e "docs only"',
      'echo "gh pr merge 12"',
      'gh pr view 12',
      'gh pr merge --help',
      'gh pr merge 12 --disable-auto'
    ])(
      'asks GitHub nothing for `%s`, so the merger script hands its PRs in unhindered',
      (command) => {
        const { r, ghCalls } = merge({}, command)
        expect(r.status).toBe(0)
        expect(ghCalls).toEqual([])
      }
    )

    it.each(['refuses', 'hangs'] as const)(
      'lets the merge through with a note when GitHub %s, as GitHub itself still stops an unverified one',
      (broken) => {
        const started = Date.now()
        const { r } = merge({ broken })
        expect(r.status).toBe(0)
        expect(said(r)).toContain('Merge check skipped')
        expect(Date.now() - started).toBeLessThan(15_000)
      },
      20_000
    )
  })

  it('does nothing when the push runs in a repository without these checks', () => {
    const root = repo()
    const elsewhere = tmp('koloft-pushchecks-elsewhere-')
    execFileSync('git', ['init', '-q', elsewhere])
    const { bin, calls } = fakeNpm()
    const r = runHook(root, 'git push', bin, { cwd: elsewhere })
    expect(r.status).toBe(0)
    expect(callsIn(calls)).toEqual([])
  })
})
