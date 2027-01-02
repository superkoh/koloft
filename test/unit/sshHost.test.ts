import { describe, it, expect, beforeEach, afterEach, onTestFinished, vi } from 'vitest'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { execFileSync, spawn, spawnSync, type ChildProcess } from 'child_process'
import { SshHost, type TabsOnMachineDeps } from '../../src/main/host/sshHost'
import {
  killSessionCmd,
  LEFT_TO_ANOTHER_TAB,
  LEFT_WITH_NO_ENDING_ON_THE_MACHINE_EXIT,
  renameSessionCmd
} from '../../src/main/remote/launch'
import { tabPackageDir } from '../../src/main/remote/paths'
import { diffBase as localDiffBase } from '../../src/main/gitStatus'
import { localHost } from '../../src/main/host/localHost'
import type { Host } from '../../src/main/host/host'
import type { RequestCallerState, TabContent } from '../../src/main/host/machine'
import { GithubRepos } from '../../src/main/githubRepos'
import { REMOTE_AGENT_SHIM } from '../../src/main/agentShim'
import { utilTerminalGuard } from '../../src/main/utilTerminalGuard'
import { CLAUDE_UTIL_TERMINAL_REFUSAL } from '../../src/agents/claude/main/claudeShim'
import type { BytesResult } from '../../src/main/remote/ssh'
import { markAttached } from '../../src/main/tabIds'
import {
  dropPass,
  holdsPass,
  passOf,
  TAB_ID_ENV,
  TAB_PASS_ENV,
  tabSpeakingAs
} from '../../src/main/tabPass'
import { dirProbeOn, gitProbes, planResume } from '../../src/main/resumePlan'
import { isAHalfMadeWorktree } from '../../src/main/sessionWorktrees'
import type { ResumePlan } from '../../src/shared/types'
import { shellOnThisMacAsTheMachine } from './helpers/agentTabs'
import { tmuxRunningOneSession } from './helpers/tmuxRunningOneSession'
import { SHARED_CONNECTION_IS_FULL } from './helpers/anotherMachine'
import { agentsWithTheirCatalogs } from './helpers/agentCatalogs'
import { previewProblemOf, stateAfterReadError } from '../../src/shared/preview'
import { barePath } from '../../src/shared/remoteKey'
import { removeTree } from '../../src/plugins/sessions/main/sessionClose'
import { sectionsByPath, splitAggregateDiff } from '../../src/renderer/src/components/changesModel'
import { SENT_NOTES_KEPT_PER_TAB, SENT_NOTES_TRIMMED_ONCE_PAST } from '../../src/main/hookFiles'

const MACHINE = 'devbox'
let home: string
let repo: string

let loginShell = '/bin/sh'

const runOnMachine = shellOnThisMacAsTheMachine(
  () => home,
  () => loginShell
)

const machine = (run = runOnMachine, tabs: Partial<TabsOnMachineDeps> = {}): SshHost =>
  new SshHost(MACHINE, {
    moreSkillFoldersInTheHome: (backend) =>
      agentsWithTheirCatalogs({
        codexConfig: '/no-codex/config.toml',
        ownersGemini: '/no-gemini'
      }).moreSkillFoldersInTheHomeOfAMachine(backend),
    run,
    shell: () => ({ spawnCwd: '/' }),
    watch: () => {},
    unwatch: () => {},
    github: {},
    tabs: {
      userData: home,
      controlDir: home,
      machinePackage: () => ({ dir: home, name: 'm-0000000000000000' }),
      alive: () => new Set(),
      firstHeartbeatDone: async () => {},
      loginPath: async () => '',
      updateSwitches: () => async () => ({}),
      wasATabHere: () => false,
      ...tabs
    }
  })

const tabThatRunsNothing = (): TabContent => ({
  cwd: home,
  program: {
    run: ':\n',
    beforeTmux: '',
    whenItEnds: '',
    envThatWouldSignItInAsAnotherAccount: [],
    files: {}
  }
})

function tabNameFile(tabId: string, name: string): void {
  fs.mkdirSync(path.join(home, '.koloft', 'tabs'), { recursive: true })
  fs.writeFileSync(path.join(home, '.koloft', 'tabs', `${tabId}.tmux`), name)
}

const keyed = (p: string): string => `ssh://${MACHINE}${p}`

const git = (...args: string[]): string =>
  execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8' })

beforeEach(() => {
  home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'koloft-sshhost-')))
  repo = path.join(home, 'proj')
  fs.mkdirSync(path.join(repo, 'sub'), { recursive: true })
  fs.mkdirSync(path.join(repo, 'build'))
  fs.writeFileSync(path.join(repo, 'a.txt'), 'hello\n')
  fs.writeFileSync(path.join(repo, 'sub', 'b.txt'), 'hello again\n')
  fs.writeFileSync(path.join(repo, 'build', 'out.o'), 'x')
  fs.writeFileSync(path.join(repo, '.gitignore'), 'build\n')
  git('init', '-q')
  git('-c', 'user.email=t@t', '-c', 'user.name=t', 'add', '-A')
  git('-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qm', 'init')
  fs.symlinkSync('nowhere', path.join(repo, 'broken'))
})

afterEach(() => {
  fs.rmSync(home, { recursive: true, force: true })
})

// PLATFORM§37
describe.each(['/bin/sh', '/bin/tcsh'])(
  'a remote session’s Workbench reads and writes the machine’s files over ssh, when the login shell there is %s',
  (shell) => {
    beforeEach(() => (loginShell = shell))
    afterEach(() => (loginShell = '/bin/sh'))

    it('lists a folder with every path keyed by the machine, hiding git-ignored and heavy entries and broken links', async () => {
      const entries = await machine().listDir(keyed(repo))
      expect(entries.map((e) => e.name)).toEqual(['sub', '.gitignore', 'a.txt'])
      expect(entries[0]).toEqual({ name: 'sub', path: keyed(path.join(repo, 'sub')), isDir: true })

      const all = await machine().listDir(keyed(repo), { showIgnored: true })
      expect(all.filter((e) => e.ignored).map((e) => e.name)).toEqual(['.git', 'build'])
    })

    it('gives the real path of each file asked about in one call, ~/ paths included, and leaves out what is not a file there', async () => {
      fs.symlinkSync(repo, path.join(home, 'link'))
      const asked = [
        path.join(home, 'link', 'sub', 'b.txt'),
        '~/proj/a.txt',
        path.join(repo, 'gone.txt'),
        path.join(repo, 'broken'),
        path.join(repo, 'sub')
      ]
      const calls: string[] = []
      const host = machine((cmd, opts) => (calls.push(cmd), runOnMachine(cmd, opts)))
      expect(await host.realFiles(asked)).toEqual(
        new Map([
          [asked[0], path.join(repo, 'sub', 'b.txt')],
          [asked[1], path.join(repo, 'a.txt')]
        ])
      )
      expect(calls).toHaveLength(1)
    })

    it('finds files by name and text on the machine, keyed by the machine', async () => {
      const byName = await machine().search(keyed(repo), 'b.txt')
      expect(byName.hits.map((h) => h.path)).toEqual([keyed(path.join(repo, 'sub', 'b.txt'))])

      const byText = await machine().searchContent(keyed(repo), 'hello')
      const byRel = [...byText.hits].sort((x, y) => x.rel.localeCompare(y.rel))
      expect(byRel.map((h) => [h.rel, h.line])).toEqual([
        ['a.txt', 1],
        ['sub/b.txt', 1]
      ])
      expect(byRel[0].path).toBe(keyed(path.join(repo, 'a.txt')))
    })

    it('reports Changes with the machine’s paths, so the renderer can hand them straight back', async () => {
      fs.writeFileSync(path.join(repo, 'a.txt'), 'hello\nmore\n')
      fs.writeFileSync(path.join(repo, 'new.txt'), 'n\n')
      const changes = await machine().gitChanges(keyed(repo), 'merge-base')
      expect(changes).toEqual({
        base: git('rev-parse', 'HEAD').trim(),
        head: { branch: git('symbolic-ref', '--short', 'HEAD').trim() },
        status: {
          [keyed(path.join(repo, 'a.txt'))]: 'modified',
          [keyed(path.join(repo, 'broken'))]: 'untracked',
          [keyed(path.join(repo, 'new.txt'))]: 'untracked'
        },
        numstat: { [keyed(path.join(repo, 'a.txt'))]: { added: 1, removed: 0 } },
        missing: false
      })
      const diff = await machine().gitFileDiff(keyed(path.join(repo, 'a.txt')))
      expect(diff.text).toContain('+more')
      expect((await machine().gitDiff(keyed(repo))).toplevel).toBe(keyed(repo))
    })

    it('diffs a branch against where it left main, the same base the local Workbench picks', async () => {
      git('branch', '-M', 'main')
      const forkPoint = git('rev-parse', 'HEAD').trim()
      git('checkout', '-qb', 'feature')
      git('-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qm', 'more', '--allow-empty')
      expect((await machine().gitChanges(keyed(repo), 'merge-base')).base).toBe(forkPoint)
      expect(await localDiffBase(repo)).toBe(forkPoint)
    })

    it('names the branch the checkout is on, or a detached HEAD, the same as the local Workbench', async () => {
      const local = localHost(new GithubRepos({}), {} as never)
      git('checkout', '-qb', 'feature/login')
      expect((await machine().gitChanges(keyed(repo), 'head')).head).toEqual({
        branch: 'feature/login'
      })
      expect((await local.gitChanges(repo, 'head')).head).toEqual({ branch: 'feature/login' })
      git('checkout', '-q', '--detach')
      expect((await machine().gitChanges(keyed(repo), 'head')).head).toEqual({ detached: true })
      expect((await local.gitChanges(repo, 'head')).head).toEqual({ detached: true })
    })

    it('lists the same Changes as the local Workbench for one checkout: renamed, deleted, staged, against the fork point or HEAD', async () => {
      git('branch', '-M', 'main')
      git('checkout', '-qb', 'feature')
      fs.writeFileSync(path.join(repo, 'branch.txt'), 'on the branch\n')
      git('add', '-A')
      git('-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qm', 'branch work')
      git('mv', 'a.txt', 'renamed.txt')
      fs.rmSync(path.join(repo, 'sub', 'b.txt'))
      fs.writeFileSync(path.join(repo, 'staged.txt'), 'one\ntwo\n')
      git('add', 'staged.txt')
      fs.writeFileSync(path.join(repo, 'loose.txt'), 'x\n')
      const local = localHost(new GithubRepos({}), {} as never)
      const bareKeys = <V>(m: Record<string, V>): Record<string, V> =>
        Object.fromEntries(Object.entries(m).map(([k, v]) => [barePath(k), v]))
      for (const choice of ['merge-base', 'head'] as const) {
        const remote = await machine().gitChanges(keyed(repo), choice)
        const here = await local.gitChanges(repo, choice)
        expect({
          ...remote,
          status: bareKeys(remote.status),
          numstat: bareKeys(remote.numstat)
        }).toEqual(here)
      }
      expect(Object.keys((await local.gitChanges(repo, 'merge-base')).status).sort()).toEqual(
        ['branch.txt', 'broken', 'loose.txt', 'renamed.txt', 'staged.txt', 'sub/b.txt'].map((r) =>
          path.join(repo, r)
        )
      )
    })

    describe.each(['core.quotePath=true', 'diff.mnemonicPrefix=true', 'diff.noprefix=true'])(
      'with %s in the owner’s git config, here and on the machine alike',
      (setting) => {
        const local = localHost(new GithubRepos({}), {} as never)
        const write = (rel: string, body: string): void => {
          fs.mkdirSync(path.dirname(path.join(repo, rel)), { recursive: true })
          fs.writeFileSync(path.join(repo, rel), body)
        }

        beforeEach(() => {
          write('文档.md', '一\n')
          write('说明/旧名.md', '一\n二\n三\n四\n')
          write('删除.md', '没了\n')
          write('b/plain.txt', 'one\n')
          git('add', '-A')
          git('-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qm', 'names')
          git('config', ...setting.split('='))
          write('文档.md', '一\n改了\n')
          git('mv', '说明/旧名.md', '说明/新名.md')
          write('说明/新名.md', '一\n二\n三\n四\n五\n')
          fs.rmSync(path.join(repo, '删除.md'))
          write('b/plain.txt', 'one\ntwo\n')
        })

        it('Changes shows the own diff of each changed, renamed and deleted file, Chinese names included, and says the plain old name of a renamed one', async () => {
          const diffsInChanges = async (host: Host, root: string): Promise<unknown> => {
            const { status } = await host.gitChanges(root, 'head')
            const { text, toplevel } = await host.gitDiff(root)
            const shown = sectionsByPath(splitAggregateDiff(text), Object.keys(status), toplevel)
            return Object.fromEntries(
              Object.entries(shown).map(([p, s]) => [
                path.relative(repo, barePath(p)),
                { lines: s.text.match(/^[-+](?![-+]).*$/gm), renameFrom: s.renameFrom }
              ])
            )
          }
          const wanted = {
            '文档.md': { lines: ['+改了'], renameFrom: null },
            '说明/新名.md': { lines: ['+五'], renameFrom: '说明/旧名.md' },
            '删除.md': { lines: ['-没了'], renameFrom: null },
            'b/plain.txt': { lines: ['+two'], renameFrom: null }
          }
          expect({
            here: await diffsInChanges(local, repo),
            onTheMachine: await diffsInChanges(machine(), keyed(repo))
          }).toEqual({ here: wanted, onTheMachine: wanted })
        })

        it('the diff of one file, tracked or untracked, with its default or its full context, names it by its plain name', async () => {
          write('新建.md', '新\n')
          const headers = async (host: Host, root: string): Promise<string[]> => {
            const diffs = [
              await host.gitFileDiff(`${root}/文档.md`),
              await host.gitFileDiffFull(`${root}/文档.md`),
              await host.gitFileDiff(`${root}/新建.md`, undefined, true),
              await host.gitFileDiffFull(`${root}/新建.md`, undefined, true)
            ]
            return diffs.flatMap((d) => d.text.match(/^(diff --git|\+\+\+) .*$/gm) ?? [])
          }
          const changed = ['diff --git a/文档.md b/文档.md', '+++ b/文档.md']
          const added = ['diff --git a/新建.md b/新建.md', '+++ b/新建.md']
          const wanted = [...changed, ...changed, ...added, ...added]
          expect({
            here: await headers(local, repo),
            onTheMachine: await headers(machine(), keyed(repo))
          }).toEqual({ here: wanted, onTheMachine: wanted })
        })
      }
    )

    it('says the workspace folder is missing when the machine says it is gone, and empty outside a repo', async () => {
      expect(await machine().gitChanges(keyed(path.join(repo, 'gone')), 'merge-base')).toEqual({
        base: null,
        head: null,
        status: {},
        numstat: {},
        missing: true
      })
      fs.rmSync(path.join(repo, '.git'), { recursive: true })
      expect(await machine().gitChanges(keyed(repo), 'merge-base')).toEqual({
        base: null,
        head: null,
        status: {},
        numstat: {},
        missing: false
      })
    })

    it('refuses a save when the file changed on the machine since it was opened, and saves when it did not', async () => {
      const file = keyed(path.join(repo, 'a.txt'))
      const opened = await machine().openForEdit(file)
      expect(opened.text).toBe('hello\n')
      expect(opened.readOnly).toBeNull()

      const stale = await machine().writeText(file, 'mine\n', { mtimeMs: 1, size: opened.size })
      expect(stale).toMatchObject({ ok: false, code: 'stale', text: 'hello\n' })
      expect(fs.readFileSync(path.join(repo, 'a.txt'), 'utf8')).toBe('hello\n')

      const saved = await machine().writeText(file, 'mine\n', opened)
      expect(saved).toMatchObject({ ok: true, size: 5 })
      expect(fs.readFileSync(path.join(repo, 'a.txt'), 'utf8')).toBe('mine\n')
      expect(fs.readdirSync(repo).filter((n) => n.includes('koloft-tmp'))).toEqual([])
    })

    it('"Keep mine" overwrites a file that changed on the machine since it was opened', async () => {
      const file = keyed(path.join(repo, 'a.txt'))
      const opened = await machine().openForEdit(file)
      fs.writeFileSync(path.join(repo, 'a.txt'), 'theirs, longer\n')

      const kept = await machine().writeText(file, 'mine\n', opened, { force: true })
      expect(kept).toMatchObject({ ok: true, size: 5 })
      expect(fs.readFileSync(path.join(repo, 'a.txt'), 'utf8')).toBe('mine\n')
    })

    it('a change that lands on the machine between the check and the write is refused, not overwritten', async () => {
      const file = keyed(path.join(repo, 'a.txt'))
      const opened = await machine().openForEdit(file)
      const otherWriterJustBeforeTheWrite = (
        cmd: string,
        opts?: { input?: Buffer }
      ): Promise<BytesResult> => {
        if (opts?.input) fs.writeFileSync(path.join(repo, 'a.txt'), 'theirs, longer\n')
        return runOnMachine(cmd, opts)
      }

      const result = await machine(otherWriterJustBeforeTheWrite).writeText(file, 'mine\n', opened)
      expect(result).toMatchObject({ ok: false, code: 'stale', text: 'theirs, longer\n' })
      expect(fs.readFileSync(path.join(repo, 'a.txt'), 'utf8')).toBe('theirs, longer\n')
      expect(fs.readdirSync(repo).filter((n) => n.includes('koloft-tmp'))).toEqual([])
    })

    it('a save says why it failed: no permission in the folder, the file gone, or its folder gone', async () => {
      const file = keyed(path.join(repo, 'sub', 'b.txt'))
      const opened = await machine().openForEdit(file)

      fs.chmodSync(path.join(repo, 'sub'), 0o555)
      try {
        await expect(machine().writeText(file, 'mine\n', opened, { force: true })).rejects.toThrow(
          'KOLOFT_NO_PERM'
        )
      } finally {
        fs.chmodSync(path.join(repo, 'sub'), 0o755)
      }

      fs.rmSync(path.join(repo, 'sub', 'b.txt'))
      await expect(machine().writeText(file, 'mine\n', opened)).rejects.toThrow('KOLOFT_GONE')
      fs.rmSync(path.join(repo, 'sub'), { recursive: true })
      await expect(machine().writeText(file, 'mine\n', opened)).rejects.toThrow('KOLOFT_DIR_GONE')
    })

    it('saves a new file on the machine byte for byte, an empty one too, and never over one that is there', async () => {
      const bytes = Buffer.from(Array.from({ length: 300_000 }, (_, i) => (i * 7) % 256))
      const made = await machine().createFile(keyed(repo), 'pic one.bin', bytes)
      expect(made).toMatchObject({
        path: keyed(path.join(repo, 'pic one.bin')),
        size: bytes.length
      })
      expect(fs.readFileSync(path.join(repo, 'pic one.bin')).equals(bytes)).toBe(true)
      expect(await machine().createFile(keyed(repo), 'none.bin', Buffer.alloc(0))).toMatchObject({
        size: 0
      })
      await expect(machine().createFile(keyed(repo), 'a.txt', bytes)).rejects.toThrow(
        'KOLOFT_EXISTS'
      )
      expect(fs.readFileSync(path.join(repo, 'a.txt'), 'utf8')).toBe('hello\n')
    })

    it('a file of which only half reached the machine is not left there, whether the machine noticed or the link broke, and a machine out of reach says so', async () => {
      const before = fs.readdirSync(repo)
      const halfArrives = async (cmd: string, opts?: { input?: Buffer }): Promise<BytesResult> =>
        runOnMachine(cmd, { ...opts, input: opts?.input?.subarray(0, opts.input.length / 2) })
      const save = (run: typeof halfArrives): Promise<unknown> =>
        machine(run).createFile(keyed(repo), 'half.bin', Buffer.from('the whole file'))

      await expect(save(halfArrives)).rejects.toThrow('KOLOFT_WRITE_FAILED')
      expect(fs.readdirSync(repo)).toEqual(before)
      await expect(
        save(async (cmd, opts) => ({ ...(await halfArrives(cmd, opts)), code: null }))
      ).rejects.toThrow('KOLOFT_UNREACHABLE')
      expect(fs.readdirSync(repo)).toEqual(before)
      await expect(save(unreachable)).rejects.toThrow('KOLOFT_UNREACHABLE')
    })

    it('reading a whole file refuses a folder, a pipe and a file over the limit before any of it is sent, and gives one just at the limit', async () => {
      let sent = 0
      const host = machine(async (cmd, opts) => {
        const r = await runOnMachine(cmd, opts)
        sent += r.stdout.length
        return r
      })
      execFileSync('mkfifo', [path.join(repo, 'pipe')])
      const read = (name: string, max: number): Promise<Buffer> =>
        host.readBytes(keyed(path.join(repo, name)), max)
      await expect(read('sub', 100)).rejects.toThrow('KOLOFT_NOT_FILE')
      await expect(read('pipe', 100)).rejects.toThrow('KOLOFT_NOT_FILE')
      await expect(read('a.txt', 5)).rejects.toThrow('KOLOFT_TOO_LARGE')
      expect(sent).toBe(0)
      expect((await read('a.txt', 6)).toString()).toBe('hello\n')
    })

    it('creates a new file on the machine but never over one that is there', async () => {
      const created = await machine().createFile(keyed(repo), 'fresh.md')
      expect(created.path).toBe(keyed(path.join(repo, 'fresh.md')))
      expect(fs.existsSync(path.join(repo, 'fresh.md'))).toBe(true)
      await expect(machine().createFile(keyed(repo), 'a.txt')).rejects.toThrow('KOLOFT_EXISTS')
      await expect(machine().openForEdit(keyed(path.join(repo, 'gone')))).rejects.toThrow(
        'KOLOFT_GONE'
      )
    })

    it("offers the machine's skills to a scheduled task: the workspace's, then the machine home's (BB-M16)", async () => {
      const put = (file: string, text: string): void => {
        fs.mkdirSync(path.dirname(file), { recursive: true })
        fs.writeFileSync(file, text)
      }
      put(
        path.join(repo, '.claude', 'skills', 'ship', 'SKILL.md'),
        '---\ndescription: Ship it\n---'
      )
      put(path.join(repo, '.claude', 'commands', 'build.md'), '# build')
      put(path.join(home, '.claude', 'skills', 'tidy', 'SKILL.md'), '---\nname: tidy-up\n---')
      put(path.join(home, '.claude', 'skills', 'ship', 'SKILL.md'), '---\nname: ship\n---')

      expect(await machine().listSkills(keyed(repo), 'claude')).toEqual([
        { name: '/ship', description: 'Ship it', source: 'project' },
        { name: '/build', source: 'project' },
        { name: '/tidy-up', source: 'home' }
      ])
    })

    it("offers a task the machine's own folders for its agent, read on the machine: the owner's ~/.codex/skills there for Codex, and for no other agent (#675, #1617)", async () => {
      const put = (file: string, text = '---\ndescription: d\n---'): void => {
        fs.mkdirSync(path.dirname(file), { recursive: true })
        fs.writeFileSync(file, text)
      }
      put(path.join(repo, '_agents', 'skills', 'agy-dir', 'SKILL.md'), '---\nname: agy-only\n---')
      put(path.join(repo, '.agents', 'skills', 'shared', 'SKILL.md'))
      put(path.join(repo, '.codex', 'skills', 'codex-only', 'SKILL.md'))
      put(path.join(repo, '.claude', 'skills', 'claude-only', 'SKILL.md'))
      put(path.join(home, '.agents', 'skills', 'mine', 'SKILL.md'))
      put(path.join(home, '.codex', 'skills', 'owners', 'SKILL.md'), '---\nname: owners\n---')

      const names = async (backend: 'claude' | 'codex' | 'agy'): Promise<string[]> =>
        (await machine().listSkills(keyed(repo), backend)).map((s) => s.name)
      expect(await names('codex')).toEqual(['$codex-only', '$shared', '$mine', '$owners'])
      expect(await names('agy')).toEqual(['/agy-only'])
      expect(await names('claude')).toEqual(['/claude-only'])
    })

    it('answers a koloft request on the machine: the reply lands whole beside it and the request goes, while a request whose command already gave up gets no reply, and one that wants no answer just goes', async () => {
      const hookDir = path.join(home, '.koloft', 'hook-sessions')
      fs.mkdirSync(hookDir, { recursive: true })
      fs.writeFileSync(path.join(hookDir, 'req-r1.json'), '{}')
      fs.writeFileSync(path.join(hookDir, 'req-r3.json'), '{}')
      const reply = '{"exit":0,"text":"it\'s \\"done\\""}'

      await machine().answerRequest('r1', reply)
      await machine().answerRequest('r2', reply)
      await machine().answerRequest('r3', null)

      expect(fs.readdirSync(hookDir)).toEqual(['res-r1.json'])
      expect(fs.readFileSync(path.join(hookDir, 'res-r1.json'), 'utf8')).toBe(reply)
    })

    // PLATFORM§33
    it.each([
      ['before any of the reply', ''],
      ['when half of the reply', '{"exit":0,"text":"do']
    ])(
      'when the ssh that writes a reply is cut off %s went over, leaves no reply for the waiting command to read, nor a half file, and leaves its request',
      async (_when, wentOver) => {
        const hookDir = path.join(home, '.koloft', 'hook-sessions')
        fs.mkdirSync(hookDir, { recursive: true })
        fs.writeFileSync(path.join(hookDir, 'req-r1.json'), '{}')
        const cutOff = machine((cmd, opts) =>
          runOnMachine(cmd, { ...opts, input: Buffer.from(wentOver) })
        )

        await cutOff.answerRequest('r1', '{"exit":0,"text":"done"}')

        expect(fs.readdirSync(hookDir)).toEqual(['req-r1.json'])
      }
    )

    it('a reply still on its way when the command that asked gave up leaves no file on the machine', async () => {
      const hookDir = path.join(home, '.koloft', 'hook-sessions')
      const request = path.join(hookDir, 'req-r1.json')
      fs.mkdirSync(hookDir, { recursive: true })
      fs.writeFileSync(request, '{}')
      const commandGivesUpMeanwhile = machine((cmd, opts) =>
        runOnMachine(`(sleep 1; rm -f '${request}'; cat) | (${cmd})`, opts)
      )

      await commandGivesUpMeanwhile.answerRequest('r1', '{"exit":0,"text":"done"}')

      expect(fs.readdirSync(hookDir)).toEqual([])
    })

    async function koloftCommandWaitingThere(...args: string[]): Promise<{
      ends: (signal: NodeJS.Signals) => Promise<void>
      id: string
      pid: number
    }> {
      const hookDir = path.join(home, '.koloft', 'hook-sessions')
      const koloft = path.join(home, 'bin', 'koloft')
      fs.mkdirSync(path.dirname(koloft), { recursive: true })
      fs.writeFileSync(koloft, REMOTE_AGENT_SHIM, { mode: 0o755 })
      const command: ChildProcess = spawn(koloft, args, {
        env: { HOME: home, PATH: '/usr/bin:/bin', KOLOFT_TAB_ID: 'pty-a' },
        stdio: 'ignore'
      })
      const ended = new Promise<void>((done) => command.on('exit', () => done()))
      onTestFinished(() => void command.kill('SIGKILL'))
      const asked = (): string | undefined =>
        fs.existsSync(hookDir)
          ? fs.readdirSync(hookDir).find((name) => /^req-.*\.json$/.test(name))
          : undefined
      await vi.waitFor(() => expect(asked()).toBeTruthy(), { timeout: 5000 })
      const { pid } = JSON.parse(fs.readFileSync(path.join(hookDir, asked()!), 'utf8'))
      return {
        id: /^req-(.*)\.json$/.exec(asked()!)![1],
        pid,
        ends: (signal) => (command.kill(signal), ended)
      }
    }

    it('says a koloft command on the machine still waits, one with no words after it too; that it is gone once it was killed, which leaves its request there; and that its request is gone once it ended by itself', async () => {
      const killed = await koloftCommandWaitingThere()
      expect(await machine().requestCallerWaits(killed.id, killed.pid)).toBe('runs')
      await killed.ends('SIGKILL')
      expect(await machine().requestCallerWaits(killed.id, killed.pid)).toBe('gone')
      await machine().answerRequest(killed.id, null)

      const stopped = await koloftCommandWaitingThere('session', 'list')
      expect(await machine().requestCallerWaits(stopped.id, stopped.pid)).toBe('runs')
      await stopped.ends('SIGTERM')
      expect(await machine().requestCallerWaits(stopped.id, stopped.pid)).toBe('request-gone')
    }, 20_000)

    async function aTabWhoseScriptAloneFindsTheSession(
      host: SshHost,
      tabId: string,
      agentStartedUnder?: string
    ): Promise<() => void> {
      const opened = await host.tmux.open({ session: 'sess' })
      expect(opened.mode).toBe('start')
      opened.launchCommand(tabId, { ...tabThatRunsNothing(), agentStartedUnder })
      const onTheMachine = path.join(home, '.koloft', 'tabs')
      fs.cpSync(tabPackageDir(home, tabId), onTheMachine, { recursive: true })
      fs.rmSync(tabPackageDir(home, tabId), { recursive: true })
      const itsPackage = path.join(home, '.koloft', opened.packageName)
      fs.mkdirSync(itsPackage, { recursive: true })
      fs.writeFileSync(path.join(itsPackage, 'ensure.sh'), 'exit 0\n')
      return () => runsItsScript(tabId, 'start')
    }

    const runsItsScript = (tabId: string, mode: 'start' | 'attach'): void => {
      const script = path.join(home, '.koloft', 'tabs', `${tabId}.sh`)
      const { status } = spawnSync('/bin/sh', [script, mode], {
        env: { HOME: home, PATH: '/usr/bin:/bin' },
        stdio: 'ignore'
      })
      expect(status).toBe(LEFT_WITH_NO_ENDING_ON_THE_MACHINE_EXIT)
    }

    // ADR-0052
    it('a tab whose script alone finds that the session still runs there, as on a machine that wants a password first, counts as the tab that session ran under, for the pass it held and no other, once Koloft asks after the script got there, though it asked before too; not where another Koloft is attached to that session, but where the client is one a tab of this Koloft left; and the passes are in no file and on no command line there', async () => {
      const tmux = tmuxRunningOneSession(home, 'k-sess')
      for (const clientOf of ['nobody', 'another Koloft', 'this Koloft']) {
        const tag = `${clientOf.replace(' ', '-')}-${shell.length}`
        const [earlier, now] = [`pty-ran-${tag}`, `pty-now-${tag}`]
        const pass = '1'.repeat(64)
        onTestFinished(() => dropPass(now))
        tmux.holds(earlier, pass)
        tmux.aClientIsAttached(clientOf !== 'nobody')
        const host = machine(runOnMachine, {
          wasATabHere: (tabId) => clientOf === 'this Koloft' && tabId === earlier
        })
        const itsScriptGetsThere = await aTabWhoseScriptAloneFindsTheSession(host, now)
        await host.tmux.speakForWhoRanThere(now, 'k-sess')
        expect(tabSpeakingAs(earlier)).toBe(earlier)
        itsScriptGetsThere()
        await host.tmux.speakForWhoRanThere(now, 'k-sess')

        const counts = clientOf !== 'another Koloft'
        expect(tabSpeakingAs(earlier)).toBe(counts ? now : earlier)
        expect(holdsPass(earlier, pass)).toBe(counts)
        expect(holdsPass(earlier, 'f'.repeat(64))).toBe(false)
        expect(tmux.environment()).toContain(`${TAB_ID_ENV}=${now}\n`)
        const filesThere = fs
          .readdirSync(path.join(home, '.koloft'), { recursive: true, encoding: 'utf8' })
          .map((name) => path.join(home, '.koloft', name))
          .filter((file) => fs.statSync(file).isFile())
        for (const secret of [pass, passOf(now)]) {
          expect(filesThere.filter((f) => fs.readFileSync(f, 'utf8').includes(secret))).toEqual([])
          expect(tmux.everyCommandLine()).not.toContain(secret)
        }
      }
    }, 30_000)

    // ADR-0052
    it('at every Koloft restart after which only the script finds the session, also a second and a third one, the new tab counts as the tab the session ran under last, though Koloft asks before the script got there too, and though the new tab, or the one before it, whose pass is used up by then, reconnects before Koloft asks again, which changes nothing the session holds', async () => {
      const tmux = tmuxRunningOneSession(home, 'k-sess')
      let [before, passBefore] = [`pty-first-${shell.length}`, '1'.repeat(64)]
      tmux.holds(before, passBefore)
      const tabsNewestFirst: string[] = []
      for (const nth of ['second', 'third', 'fourth']) {
        const now = `pty-${nth}-${shell.length}`
        tabsNewestFirst.unshift(now)
        onTestFinished(() => dropPass(now))
        const host = machine()
        const itsScriptGetsThere = await aTabWhoseScriptAloneFindsTheSession(host, now)
        await host.tmux.speakForWhoRanThere(now, 'k-sess')
        itsScriptGetsThere()
        const held = tmux.environment()
        for (const tabId of tabsNewestFirst) {
          runsItsScript(tabId, 'attach')
          expect(tmux.environment()).toBe(held)
        }
        await host.tmux.speakForWhoRanThere(now, 'k-sess')
        expect(tabSpeakingAs(before)).toBe(now)
        expect(holdsPass(before, passBefore)).toBe(true)
        ;[before, passBefore] = [now, passOf(now)]
        dropPass(now)
      }
    }, 30_000)

    // ADR-0044 ADR-0052
    it('a tab whose script alone finds that its session still runs there, under another name since a /clear while Koloft was gone, counts as the tab that session ran under', async () => {
      const [earlier, now] = [`pty-ran-${shell.length}`, `pty-now-${shell.length}`]
      const pass = '1'.repeat(64)
      onTestFinished(() => dropPass(now))
      const tmux = tmuxRunningOneSession(home, 'k-cleared')
      tmux.holds(earlier, pass)
      tmux.startedBy(earlier)
      tabNameFile(earlier, 'k-cleared')
      const host = machine()
      const itsScriptGetsThere = await aTabWhoseScriptAloneFindsTheSession(host, now, earlier)
      itsScriptGetsThere()
      await host.tmux.speakForWhoRanThere(now, 'k-cleared')

      expect(tabSpeakingAs(earlier)).toBe(now)
      expect(holdsPass(earlier, pass)).toBe(true)
    }, 20_000)

    // PLATFORM§107
    it('says a koloft command that runs in a process-id namespace of its own, and so gives a number that is another there, still waits only if it started within 10 s before its request was written, or 1 s after, so that a later retry with the same number does not stand in for a killed one', async () => {
      const inTheSandbox = 2_000_000_002
      const { id, pid } = await koloftCommandWaitingThere('session', 'list')
      const linuxStat = path.join(home, '.local', 'bin', 'stat')
      fs.mkdirSync(path.dirname(linuxStat), { recursive: true })
      fs.writeFileSync(
        linuxStat,
        '#!/bin/sh\n[ "$1 $2" = "-c %Y" ] && exec /usr/bin/stat -f %m "$3"\nexec /usr/bin/stat "$@"\n',
        { mode: 0o755 }
      )
      const askedAt = Math.floor(Date.now() / 1000)
      const requestFile = path.join(home, '.koloft', 'hook-sessions', `req-${id}.json`)
      fs.utimesSync(requestFile, askedAt, askedAt)
      const bootedAt = askedAt - 5000
      const ticksPerS = Number(execFileSync('getconf', ['CLK_TCK'], { encoding: 'utf8' }))
      const proc = path.join(home, 'proc')
      const ofTheCommand = path.join(proc, String(pid))
      fs.mkdirSync(ofTheCommand, { recursive: true })
      fs.writeFileSync(path.join(proc, 'stat'), `cpu  1 2 3 4\nbtime ${bootedAt}\nprocesses 9\n`)
      const runsThere = (numbers: string, startedAt: number): void => {
        fs.writeFileSync(
          path.join(ofTheCommand, 'status'),
          `Name:\tkoloft\nNSpid:\t${numbers}\nNSpgid:\t1\n`
        )
        const fields4To21 = Array(18).fill('0').join(' ')
        fs.writeFileSync(
          path.join(ofTheCommand, 'stat'),
          `${pid} (koloft) S ${fields4To21} ${(startedAt - bootedAt) * ticksPerS} 7 8\n`
        )
      }
      const withLinuxProc = machine((cmd, opts) => {
        const [, before, script] = /^(.* )([A-Za-z0-9+/=]+)$/s.exec(cmd)!
        const sent = Buffer.from(script, 'base64').toString('utf8')
        const there = `cd "$HOME"\n${sent.replaceAll('/proc/', 'proc/')}`
        return runOnMachine(before + Buffer.from(there).toString('base64'), opts)
      })
      const seen: Record<string, RequestCallerState | undefined> = {}
      for (const after of [-12, -10, 0, 1, 3]) {
        runsThere(`${pid}\t${inTheSandbox}`, askedAt + after)
        seen[after] = await withLinuxProc.requestCallerWaits(id, inTheSandbox)
      }
      expect(seen).toEqual({
        '-12': 'gone',
        '-10': 'runs-in-a-namespace',
        0: 'runs-in-a-namespace',
        1: 'runs-in-a-namespace',
        3: 'gone'
      })

      runsThere(String(pid), askedAt)
      expect(await withLinuxProc.requestCallerWaits(id, inTheSandbox)).toBe('gone')
    }, 20_000)

    it("leaves Koloft's notice under every tab id the tab ran under, merges a new one in only while no copy has been taken, else writes it fresh to every copy, and drops every copy", async () => {
      const hookDir = path.join(home, '.koloft', 'hook-sessions')
      const copy = (id: string): string => path.join(hookDir, `${id}.notice`)
      const notice = machine().notice(['pty-now', 'pty-started'])

      expect((await notice.leave('first', 'first and second')).kept).toBe('fresh')
      expect((await notice.leave('second', 'first and second')).kept).toBe('merged')
      expect(fs.readFileSync(copy('pty-started'), 'utf8')).toBe('first and second\\n\\n')
      expect(fs.readFileSync(copy('pty-now'), 'utf8')).toBe('first and second\\n\\n')

      fs.rmSync(copy('pty-started'))
      expect((await notice.leave('third', 'first, second and third')).kept).toBe('fresh')
      expect(fs.readFileSync(copy('pty-started'), 'utf8')).toBe('third\\n\\n')
      expect(fs.readFileSync(copy('pty-now'), 'utf8')).toBe('third\\n\\n')

      fs.writeFileSync(`${copy('pty-started')}.turn`, 'third\\n\\n')
      await notice.drop()
      expect(fs.readdirSync(hookDir)).toEqual([])
    })

    describe("Koloft's first notice for a tab after a Koloft restart", () => {
      const hookDir = (): string => path.join(home, '.koloft', 'hook-sessions')
      const copy = (id: string): string => path.join(hookDir(), `${id}.notice`)
      const leftBefore = (id: string, text: string): void => {
        fs.mkdirSync(hookDir(), { recursive: true })
        fs.writeFileSync(copy(id), `${text}\\n\\n`)
      }

      it('keeps what the agent kept running there has not read yet in front of it, and says what it kept', async () => {
        leftBefore('pty-started', 'main moved once')
        const left = await machine()
          .notice(['pty-started'], 'pty-started')
          .leave('main moved again')
        expect(left).toEqual({ kept: 'fresh', unread: 'main moved once\n\n' })
        expect(fs.readFileSync(copy('pty-started'), 'utf8')).toBe(
          'main moved once\\n\\nmain moved again\\n\\n'
        )
      })

      it('never tells again a copy left under an id the agent does not read, after it read its own', async () => {
        leftBefore('pty-not-read-there', 'main moved once')
        const left = await machine()
          .notice(['pty-started'], 'pty-started')
          .leave('main moved again')
        expect(left).toEqual({ kept: 'fresh', unread: '' })
        expect(fs.readFileSync(copy('pty-started'), 'utf8')).toBe('main moved again\\n\\n')
      })

      it('moves what the agent before never read to the id its new agent reads, even when a notice already waits there', async () => {
        leftBefore('pty-before', 'main moved once')
        leftBefore('pty-now', 'main moved again')
        const left = await machine()
          .notice(['pty-now'], 'pty-before')
          .leave('a file changed', 'main moved again, and a file changed')
        expect(left).toEqual({ kept: 'merged', unread: 'main moved once\n\n' })
        expect(fs.readdirSync(hookDir())).toEqual(['pty-now.notice'])
        expect(fs.readFileSync(copy('pty-now'), 'utf8')).toBe(
          'main moved once\\n\\nmain moved again, and a file changed\\n\\n'
        )
      })

      it('puts back what the agent before never read when the new notice cannot be written', async () => {
        leftBefore('pty-before', 'main moved once')
        fs.mkdirSync(`${copy('pty-now')}.part`)
        await expect(
          machine().notice(['pty-now'], 'pty-before').leave('main moved again')
        ).rejects.toThrow()
        expect(fs.readFileSync(copy('pty-before'), 'utf8')).toBe('main moved once\\n\\n')
      })

      it('moves what the agent started there before never read to the id its new agent reads', async () => {
        leftBefore('pty-before', 'main moved once')
        fs.writeFileSync(`${copy('pty-before')}.turn`, 'main moved once\\n\\n')
        const left = await machine().notice(['pty-now'], 'pty-before').leave('main moved again')
        expect(left).toEqual({ kept: 'fresh', unread: 'main moved once\n\n' })
        expect(fs.readdirSync(hookDir())).toEqual(['pty-now.notice'])
        expect(fs.readFileSync(copy('pty-now'), 'utf8')).toBe(
          'main moved once\\n\\nmain moved again\\n\\n'
        )
      })
    })

    it("saves a picked element's picture on the machine and answers with its absolute path there, deleting anything older than a day left in its folder", async () => {
      const picks = path.join(home, '.koloft', 'element-picks')
      fs.mkdirSync(picks, { recursive: true })
      const old = path.join(picks, 'old.png.part')
      fs.writeFileSync(old, 'x')
      const twoDaysAgo = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000)
      fs.utimesSync(old, twoDaysAgo, twoDaysAgo)

      const saved = await machine().savePick('tab-1-5.png', Buffer.from([0x89, 0x50, 0x4e, 0x47]))

      expect(saved).toBe(path.join(fs.realpathSync(picks), 'tab-1-5.png'))
      expect([...fs.readFileSync(saved)]).toEqual([0x89, 0x50, 0x4e, 0x47])
      expect(fs.readdirSync(picks)).toEqual(['tab-1-5.png'])
    })

    it('saves one picture uploaded twice at the same time: both uploads answer with its path, and its folder holds that one whole file and nothing else', async () => {
      const bin = path.join(home, '.local', 'bin')
      const written = path.join(home, 'written')
      fs.mkdirSync(bin, { recursive: true })
      fs.mkdirSync(written)
      fs.writeFileSync(
        path.join(bin, 'mv'),
        `#!/bin/sh\ntouch "${written}/$$"\nwhile [ "$(ls "${written}" | wc -l)" -lt 2 ]; do sleep 0.01; done\nexec /bin/mv "$@"\n`,
        { mode: 0o755 }
      )
      const picture = Buffer.from([0x89, 0x50, 0x4e, 0x47])
      const upload = (): Promise<string> => machine().savePick('shot.png', picture)

      const saved = path.join(home, '.koloft', 'element-picks', 'shot.png')
      expect(await Promise.all([upload(), upload()])).toEqual([saved, saved])
      expect(fs.readFileSync(saved).equals(picture)).toBe(true)
      expect(fs.readdirSync(path.dirname(saved))).toEqual(['shot.png'])
    })

    it('an upload of a picture that breaks off halfway is reported as failed, and the whole copy already on the machine under that name stays as it was', async () => {
      const picture = Buffer.from([0x89, 0x50, 0x4e, 0x47])
      const saved = await machine().savePick('shot.png', picture)
      const breaksOffHalfway = machine((cmd, opts) =>
        runOnMachine(cmd, { ...opts, input: opts?.input?.subarray(0, picture.length / 2) })
      )
      await expect(breaksOffHalfway.savePick('shot.png', picture)).rejects.toThrow()
      expect(fs.readFileSync(saved).equals(picture)).toBe(true)
    })

    it('measures how far the checkout is behind origin, fetching in the same command only when asked, and fast-forwards it in one command that answers with the checkout as it now stands', async () => {
      const publisher = withOrigin()
      publishTwo(publisher)
      const sent: string[] = []
      const host = machine((cmd, opts) => {
        sent.push(cmd)
        return runOnMachine(cmd, opts)
      })

      const before = await host.freshness.measure(keyed(repo), null)
      expect(before.snapshot).toMatchObject({
        branch: 'main',
        defRef: 'origin/main',
        linked: false,
        hasSubmodules: false,
        tracking: { fetched: null, behind: 0, ahead: 0, dirty: false }
      })
      const after = await host.freshness.measure(keyed(repo), 15_000)
      expect(after.snapshot?.tracking).toMatchObject({ fetched: true, behind: 2, ahead: 0 })
      expect(sent).toHaveLength(2)

      const from = git('rev-parse', 'HEAD').trim()
      const pulled = await host.freshness.pull(keyed(repo), 'main', from, 60_000)
      const to = git('rev-parse', 'HEAD').trim()
      expect(to).toBe(execFileSync('git', ['-C', publisher, 'rev-parse', 'HEAD']).toString().trim())
      expect(pulled).toMatchObject({
        ok: true,
        count: 2,
        after: { head: to, tracking: { fetched: null, behind: 0, ahead: 0 } }
      })
      expect(pulled.stdout).not.toContain('KOLOFT_PULLED')
      expect(sent).toHaveLength(3)
    })
  }
)

describe('the notes Koloft keeps on the machine of what it sent a remote tab', () => {
  const hookDir = (): string => path.join(home, '.koloft', 'hook-sessions')
  const idsFile = (tab: string): string => path.join(hookDir(), `${tab}.discord-ids`)
  const wordsFile = (tab: string): string => path.join(hookDir(), `${tab}.discord-said`)
  const linesOf = (file: string): string[] => fs.readFileSync(file, 'utf8').split('\n').slice(0, -1)
  const seeded = (file: string, count: number): string[] => {
    const lines = Array.from({ length: count }, (_, i) => `before-${i}`)
    fs.mkdirSync(hookDir(), { recursive: true })
    fs.writeFileSync(file, lines.map((l) => `${l}\n`).join(''))
    return lines
  }

  it("adds a sent message's id as one line, and its words as one escaped line, to the file of every tab it went to", async () => {
    const words = 'two\nlines, "quoted" and a back\\slash'

    await machine().noteSent(['pty-a', 'pty-b'], { id: 'm-1' })
    await machine().noteSent(['pty-a', 'pty-b'], { id: 'm-2' })
    await machine().noteSent(['pty-a', 'pty-b'], { words })

    for (const tab of ['pty-a', 'pty-b']) {
      expect(linesOf(idsFile(tab))).toEqual(['m-1', 'm-2'])
      const said = linesOf(wordsFile(tab))
      expect(said).toHaveLength(1)
      expect(JSON.parse(`"${said[0]}"`)).toBe(words)
    }
  })

  it.each([
    ['ids', idsFile, (i: number) => ({ id: `new-${i}` })],
    ['words', wordsFile, (i: number) => ({ words: `new-${i}` })]
  ] as const)(
    "leaves a tab's %s file whole up to the limit, and cuts it back to the newest notes once it passes it",
    async (_kind, fileOf, note) => {
      const file = fileOf('pty-a')
      const before = seeded(file, SENT_NOTES_TRIMMED_ONCE_PAST - 1)

      await machine().noteSent(['pty-a'], note(1))
      expect(linesOf(file)).toEqual([...before, 'new-1'])

      await machine().noteSent(['pty-a'], note(2))
      expect(linesOf(file)).toEqual([
        ...before.slice(-(SENT_NOTES_KEPT_PER_TAB - 2)),
        'new-1',
        'new-2'
      ])
      expect(fs.readdirSync(hookDir())).toEqual([path.basename(file)])
    }
  )

  it('loses no note when many are sent at once, to a tab whose file is cut meanwhile and to one whose file is not', async () => {
    const sentAtOnce = Array.from({ length: 20 }, (_, i) => `at-once-${i}`)
    seeded(idsFile('pty-near-the-cut'), SENT_NOTES_TRIMMED_ONCE_PAST - sentAtOnce.length / 2)

    await Promise.all(
      sentAtOnce.map((id) => machine().noteSent(['pty-near-the-cut', 'pty-fresh'], { id }))
    )

    const cut = linesOf(idsFile('pty-near-the-cut'))
    expect(cut.filter((l) => l.startsWith('at-once-')).sort()).toEqual([...sentAtOnce].sort())
    expect(cut.length).toBeLessThanOrEqual(SENT_NOTES_TRIMMED_ONCE_PAST)
    expect(linesOf(idsFile('pty-fresh')).sort()).toEqual([...sentAtOnce].sort())
    expect(fs.readdirSync(hookDir()).sort()).toEqual([
      'pty-fresh.discord-ids',
      'pty-near-the-cut.discord-ids'
    ])
  }, 30_000)

  const lockOf = (file: string): string => `${file}.lock`
  const lockHeldBy = (file: string, pid: number): void => fs.symlinkSync(String(pid), lockOf(file))
  const pidOfARunThatIsOver = (): number => spawnSync('/usr/bin/true').pid!
  const pidOfARunStillGoing = process.pid
  const LONGEST_A_NOTE_MAY_TAKE_PAST_A_DEAD_LOCK_MS = 2_000
  const WHILE_THE_OTHER_RUN_STILL_WRITES_MS = 1_000

  it('still lands a note, without the wait a held lock costs, after a run that was killed left its lock behind', async () => {
    const file = idsFile('pty-a')
    seeded(file, 1)
    lockHeldBy(file, pidOfARunThatIsOver())

    const started = Date.now()
    await machine().noteSent(['pty-a'], { id: 'after-the-kill' })

    expect(Date.now() - started).toBeLessThan(LONGEST_A_NOTE_MAY_TAKE_PAST_A_DEAD_LOCK_MS)
    expect(linesOf(file)).toEqual(['before-0', 'after-the-kill'])
    expect(fs.readdirSync(hookDir())).toEqual(['pty-a.discord-ids'])
  }, 30_000)

  it('waits while another run that is still going holds the lock, and lands its note once that run lets go', async () => {
    const file = idsFile('pty-a')
    seeded(file, 1)
    lockHeldBy(file, pidOfARunStillGoing)

    const noted = machine().noteSent(['pty-a'], { id: 'after-the-wait' })
    await new Promise((r) => setTimeout(r, WHILE_THE_OTHER_RUN_STILL_WRITES_MS))
    expect(linesOf(file)).toEqual(['before-0'])
    expect(fs.readlinkSync(lockOf(file))).toBe(String(pidOfARunStillGoing))
    fs.rmSync(lockOf(file))
    await noted

    expect(linesOf(file)).toEqual(['before-0', 'after-the-wait'])
    expect(fs.readdirSync(hookDir())).toEqual(['pty-a.discord-ids'])
  }, 30_000)

  it('fails a note, rather than break in or hang, when a run that is still going keeps the lock, and still lands it for the other tabs', async () => {
    const held = idsFile('pty-held')
    seeded(held, 1)
    lockHeldBy(held, pidOfARunStillGoing)

    await expect(
      machine().noteSent(['pty-held', 'pty-free'], { id: 'while-held' })
    ).rejects.toThrow()

    expect(fs.readlinkSync(lockOf(held))).toBe(String(pidOfARunStillGoing))
    expect(linesOf(held)).toEqual(['before-0'])
    expect(linesOf(idsFile('pty-free'))).toEqual(['while-held'])
  }, 30_000)

  it('fails a note, rather than hang, when nothing can be written in the folder the notes are kept in', async () => {
    fs.mkdirSync(hookDir(), { recursive: true })
    fs.chmodSync(hookDir(), 0o555)
    try {
      await expect(machine().noteSent(['pty-a'], { id: 'm-1' })).rejects.toThrow()
    } finally {
      fs.chmodSync(hookDir(), 0o755)
    }
    expect(fs.readdirSync(hookDir())).toEqual([])
  }, 30_000)
})

function withOrigin(): string {
  const origin = path.join(home, 'origin.git')
  const publisher = path.join(home, 'publisher')
  git('branch', '-M', 'main')
  execFileSync('git', ['clone', '-q', '--bare', repo, origin])
  git('remote', 'add', 'origin', origin)
  git('fetch', '-q', 'origin')
  execFileSync('git', ['clone', '-q', origin, publisher])
  return publisher
}

function publishTwo(publisher: string): void {
  for (const n of ['1', '2']) {
    fs.writeFileSync(path.join(publisher, `up${n}.txt`), n)
    execFileSync('git', ['-C', publisher, 'add', '-A'])
    execFileSync('git', [
      '-C',
      publisher,
      '-c',
      'user.email=t@t',
      '-c',
      'user.name=t',
      'commit',
      '-qm',
      n
    ])
  }
  execFileSync('git', ['-C', publisher, 'push', '-q', 'origin', 'main'])
}

// PLATFORM§30
describe('a whole file read from the machine: what a web page there pulls in, a picture or a PDF the Workbench shows', () => {
  it('reads every file byte for byte, at most four at once over one connection, so the machine sshd default of ten sessions is never filled', async () => {
    let now = 0
    let most = 0
    const host = machine(async (cmd, opts) => {
      most = Math.max(most, ++now)
      try {
        return await runOnMachine(cmd, opts)
      } finally {
        now--
      }
    })
    const files = Array.from({ length: 12 }, (_, i) => path.join(repo, `pic-${i}.bin`))
    files.forEach((f, i) => fs.writeFileSync(f, Buffer.from([0, 255, i, 10])))
    const read = await Promise.all(files.map((f) => host.readBytes(keyed(f))))
    expect(read).toEqual(files.map((_, i) => Buffer.from([0, 255, i, 10])))
    expect(most).toBe(4)
  })
})

describe('freshness of a checkout on the machine', () => {
  it('a fetch the machine cannot do says so, and keeps the time of the last fetch from before it', async () => {
    withOrigin()
    const fetchHead = path.join(repo, '.git', 'FETCH_HEAD')
    const lastFetchS = 1_700_000_000
    fs.utimesSync(fetchHead, lastFetchS, lastFetchS)
    git('remote', 'set-url', 'origin', path.join(home, 'gone.git'))

    const got = await machine().freshness.measure(keyed(repo), 15_000)

    expect(got.snapshot?.tracking).toMatchObject({ fetched: false, fetchHeadAt: lastFetchS * 1000 })
    expect(fs.statSync(fetchHead).mtimeMs).toBeGreaterThan(lastFetchS * 1000)
  })

  it('answers nothing, and pulls nothing, when the machine cannot be reached', async () => {
    withOrigin()
    const host = machine(unreachable)
    expect((await host.freshness.measure(keyed(repo), 15_000)).snapshot).toBeNull()
    const from = git('rev-parse', 'HEAD').trim()
    expect(await host.freshness.pull(keyed(repo), 'main', from, 60_000)).toMatchObject({
      ok: false,
      count: 0,
      after: null
    })
  })
})

const sshFails = (code: number | null, stderr: string) => async (): Promise<BytesResult> => ({
  code,
  stdout: Buffer.alloc(0),
  stderr
})
const unreachable = sshFails(255, 'ssh: connect to host devbox port 22: Operation timed out')

describe('a remote Workbench while the ssh link is down', () => {
  it('Changes and diff fail when ssh cannot connect, instead of answering "empty, not a repo" or "folder gone"', async () => {
    let linkDown = false
    const host = machine((cmd, opts) => (linkDown ? unreachable() : runOnMachine(cmd, opts)))
    fs.writeFileSync(path.join(repo, 'a.txt'), 'hello\nmore\n')
    expect((await host.gitChanges(keyed(repo), 'merge-base')).status).toEqual({
      [keyed(path.join(repo, 'a.txt'))]: 'modified',
      [keyed(path.join(repo, 'broken'))]: 'untracked'
    })

    linkDown = true

    await expect(host.gitChanges(keyed(repo), 'merge-base')).rejects.toThrow('Operation timed out')
    await expect(host.gitDiff(keyed(repo))).rejects.toThrow()
  })

  it('a folder listing is empty for the file browser when ssh cannot connect or does not answer in time, and fails with the reason for a caller that must not take that for an empty folder', async () => {
    const names = (await machine().listDirOrThrow(keyed(repo))).map((e) => e.name)
    expect(names).toContain('a.txt')

    for (const [noAnswer, reason] of [
      [unreachable, 'Operation timed out'],
      [sshFails(null, ''), 'ssh timed out']
    ] as const) {
      const host = machine(noAnswer)
      expect(await host.listDir(keyed(repo))).toEqual([])
      await expect(host.listDirOrThrow(keyed(repo))).rejects.toThrow(reason)
    }
  })

  it('a caller that only wants the GitHub repository gets none, and asks a silent machine once, when ssh cannot connect or does not answer in time; one that must not take that for "no GitHub remote" gets the reason, and its first look once the machine is back is right, for the others too', async () => {
    git('remote', 'add', 'origin', 'git@github.com:acme/widgets.git')
    const noRemote = path.join(home, 'no-remote')
    execFileSync('git', ['init', '-q', noRemote])
    for (const [noAnswer, reason] of [
      [unreachable, 'Operation timed out'],
      [sshFails(null, ''), 'ssh timed out']
    ] as const) {
      let linkDown = true
      let asked = 0
      const { github } = machine((cmd, opts) => {
        asked++
        return linkDown ? noAnswer() : runOnMachine(cmd, opts)
      })
      expect(await github.ownerSlashName(keyed(repo))).toBeNull()
      expect(await github.repoOf(keyed(repo), false)).toBeNull()
      expect(asked).toBe(1)
      expect(await github.git(keyed(repo), ['status'])).toBeNull()
      expect(await github.mergedHeads(keyed(repo), 'x')).toBeNull()
      for (const root of [repo, noRemote])
        await expect(github.ownerSlashNameOrThrow(keyed(root))).rejects.toThrow(reason)

      linkDown = false
      expect(await github.ownerSlashNameOrThrow(keyed(repo))).toBe('acme/widgets')
      expect(await github.ownerSlashName(keyed(repo))).toBe('acme/widgets')
      expect(await github.ownerSlashNameOrThrow(keyed(noRemote))).toBeNull()
    }
  })

  it('never calls the workspace folder missing when ssh cannot connect, only when the machine says it is gone', async () => {
    let linkDown = false
    const host = machine((cmd, opts) => (linkDown ? unreachable() : runOnMachine(cmd, opts)))
    expect(await host.dirExistsOrThrow(keyed(repo))).toBe(true)
    expect(await host.dirExistsOrThrow(keyed(path.join(repo, 'gone')))).toBe(false)

    linkDown = true

    await expect(host.dirExistsOrThrow(keyed(repo))).rejects.toThrow('Operation timed out')
  })

  it('a text file is shown as gone only when the machine says it is not there or is no file; out of reach, or no answer from ssh in time, says so on the first read, as for a picture or a PDF; a sign-in, a full connection or a command that fails there is a failed first read; and each of these leaves text already read on screen', async () => {
    const shownAfterReading = (host: SshHost, file: string): Promise<unknown> =>
      host.readText(keyed(file)).then(
        (text) => ({ text }),
        ({ message }: Error) => ({
          first: stateAfterReadError(message, true),
          again: stateAfterReadError(message, false)
        })
      )
    const file = path.join(repo, 'a.txt')
    const gone = { first: 'missing', again: 'missing' }
    expect(await shownAfterReading(machine(), path.join(repo, 'gone.txt'))).toEqual(gone)
    expect(await shownAfterReading(machine(), path.join(repo, 'sub'))).toEqual(gone)
    for (const noAnswer of [unreachable, sshFails(null, '')]) {
      const host = machine(noAnswer)
      expect(await shownAfterReading(host, file)).toEqual({ first: 'unreachable', again: null })
      const pictureRead = host
        .readBytes(keyed(file))
        .catch((e: Error) => previewProblemOf(e.message))
      expect(await pictureRead).toBe('unreachable')
    }
    const { code, stderr } = SHARED_CONNECTION_IS_FULL
    for (const fails of [
      sshFails(255, 'puser@devbox: Permission denied (publickey,password).'),
      sshFails(code, stderr),
      sshFails(1, `cat: ${file}: Permission denied`)
    ])
      expect(await shownAfterReading(machine(fails), file)).toEqual({ first: 'error', again: null })
  })

  it('opening an ended session on a machine that wants a password, or whose key this Mac has not met, says to sign in first; one that is out of reach says so, one somebody is signed in to whose shared connection is full says that too many tabs share it, and one that answers opens it', async () => {
    const planOn = (host: SshHost): Promise<ResumePlan> =>
      planResume(
        {
          id: 's1',
          title: 'ended',
          worktree: 'main',
          cwd: keyed(repo),
          running: false,
          invalidCwd: false,
          mtime: 1
        },
        {
          dirExists: dirProbeOn(host),
          halfMade: async () => false,
          occupantOf: () => null,
          branchExists: async () => true,
          headAt: async () => null
        }
      )
    const signInFirst = { action: 'unavailable', reason: 'sign-in-first' }
    const wantsAPassword = sshFails(255, 'puser@devbox: Permission denied (publickey,password).')
    const neverMet = sshFails(255, 'Host key verification failed.')
    expect(await planOn(machine(wantsAPassword))).toEqual(signInFirst)
    expect(await planOn(machine(neverMet))).toEqual(signInFirst)
    const noAnswer = { action: 'unavailable', reason: 'unreachable' }
    expect(await planOn(machine(unreachable))).toEqual(noAnswer)
    const { code, stderr } = SHARED_CONNECTION_IS_FULL
    expect(await planOn(machine(sshFails(code, stderr)))).toEqual({
      action: 'unavailable',
      reason: 'connection-full'
    })
    expect(await planOn(machine())).toEqual({ action: 'direct', cwd: keyed(repo) })
  })

  // PLATFORM§33
  it.each([
    { left: 'neither its folder nor its branch is left', halfMade: false, baseRef: 'HEAD' },
    { left: 'its folder is half made', halfMade: true, baseRef: 'worktree-w1' }
  ])(
    'opening an ended session in a worktree of which $left makes it again, also when the full shared connection refuses each question and ssh answers it over a login of its own; when no login of its own works, it says that too many tabs share one connection, and when that login works but its link then breaks or stalls, that the machine cannot be reached, whichever question that starts at (the plan Claude Code, Codex and Antigravity share)',
    async ({ halfMade, baseRef }) => {
      const tree = path.join(repo, '.claude', 'worktrees', 'w1')
      if (halfMade) {
        fs.mkdirSync(tree, { recursive: true })
        git('branch', 'worktree-w1')
      }
      const planOn = (host: SshHost): Promise<ResumePlan> =>
        planResume(
          {
            id: 's1',
            title: 'ended',
            worktree: 'w1',
            cwd: keyed(tree),
            running: false,
            invalidCwd: false,
            mtime: 1
          },
          {
            dirExists: dirProbeOn(host),
            halfMade: (dir) => isAHalfMadeWorktree(dir, host),
            occupantOf: () => null,
            ...gitProbes(host.gitOut)
          }
        )
      const { code, stderr } = SHARED_CONNECTION_IS_FULL
      const [refusedLine] = stderr.split('\n')
      const overItsOwnLogin: typeof runOnMachine = async (cmd, opts) => {
        const r = await runOnMachine(cmd, opts)
        return { ...r, stderr: `${refusedLine}\n${r.stderr}` }
      }
      const madeAgain = {
        action: 'rebuild',
        worktreePath: keyed(tree),
        baseRef: baseRef === 'HEAD' ? git('rev-parse', 'HEAD').trim() : baseRef
      }
      expect(await planOn(machine(overItsOwnLogin))).toMatchObject(madeAgain)

      let asked = 0
      let failsFrom = Infinity
      let fails = sshFails(code, stderr)
      const failing = machine((cmd, opts) =>
        ++asked < failsFrom ? runOnMachine(cmd, opts) : fails()
      )
      expect(await planOn(failing)).toMatchObject(madeAgain)
      const questions = asked
      expect(questions).toBeGreaterThan(2)
      for (const { ends, reason } of [
        { ends: sshFails(code, stderr), reason: 'connection-full' },
        { ends: sshFails(255, `${refusedLine}\nConnection reset by peer`), reason: 'unreachable' },
        { ends: sshFails(null, refusedLine), reason: 'unreachable' }
      ]) {
        fails = ends
        for (failsFrom = 1; failsFrom <= questions; failsFrom++) {
          asked = 0
          expect(await planOn(failing), `${reason} from question ${failsFrom} on`).toEqual({
            action: 'unavailable',
            reason
          })
        }
      }
    }
  )

  it('refuses a session start with ssh’s reason when the machine is out of reach, but not when it only needs someone to sign in, which the session tab is for, nor when ssh is merely slow', async () => {
    const needsPassword = sshFails(255, 'puser@devbox: Permission denied (publickey,password).')
    for (const starts of [
      (on: SshHost) => on.reachOrThrow(),
      (on: SshHost) => on.reachAndAskForUpdateSwitches([])
    ]) {
      await expect(starts(machine(unreachable))).rejects.toThrow('Operation timed out')
      await starts(machine(needsPassword))
      await starts(machine(sshFails(null, '')))
      await starts(machine())
    }
  })

  it('the folder check before a Codex or Antigravity start lets through what a Claude start lets through — a machine that only needs someone to sign in, which the session tab asks for, or ssh merely slow — but still refuses one out of reach and a folder the machine says is gone', async () => {
    const needsPassword = sshFails(255, 'puser@devbox: Permission denied (publickey,password).')
    const newHostKey = sshFails(255, 'Host key verification failed.')
    expect(await machine(needsPassword).sessionDirThere(keyed(repo))).toBe(true)
    expect(await machine(newHostKey).sessionDirThere(keyed(repo))).toBe(true)
    expect(await machine(sshFails(null, '')).sessionDirThere(keyed(repo))).toBe(true)
    await expect(machine(unreachable).sessionDirThere(keyed(repo))).rejects.toThrow(
      'Operation timed out'
    )
    expect(await machine().sessionDirThere(keyed(repo))).toBe(true)
    expect(await machine().sessionDirThere(keyed(path.join(repo, 'gone')))).toBe(false)
  })
})

describe('each remote Workbench step is one ssh round trip', () => {
  const counted = (): { host: SshHost; trips: () => number } => {
    let n = 0
    const host = machine((cmd, opts) => {
      n++
      return runOnMachine(cmd, opts)
    })
    return { host, trips: () => n }
  }

  it('a Changes refresh asks the machine once', async () => {
    fs.writeFileSync(path.join(repo, 'a.txt'), 'hello\nmore\n')
    const { host, trips } = counted()
    await host.gitChanges(keyed(repo), 'merge-base')
    expect(trips()).toBe(1)
  })

  it('a save asks the machine once, whether it lands or finds the file changed', async () => {
    const file = keyed(path.join(repo, 'a.txt'))
    const opened = await machine().openForEdit(file)
    const { host, trips } = counted()
    expect(await host.writeText(file, 'mine\n', opened)).toMatchObject({ ok: true })
    expect(trips()).toBe(1)
    expect(await host.writeText(file, 'again\n', opened)).toMatchObject({
      ok: false,
      code: 'stale'
    })
    expect(fs.readFileSync(path.join(repo, 'a.txt'), 'utf8')).toBe('mine\n')
  })

  it('searches typed one after another reuse one file list for 30 s, then list the files again', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout'] })
    try {
      const { host, trips } = counted()
      await host.search(keyed(repo), 'a')
      fs.writeFileSync(path.join(repo, 'abc.txt'), 'x')
      expect((await host.search(keyed(repo), 'ab')).hits).toEqual([])
      expect(trips()).toBe(1)

      await vi.advanceTimersByTimeAsync(30_000)

      expect((await host.search(keyed(repo), 'ab')).hits.map((h) => h.rel)).toEqual(['abc.txt'])
      expect(trips()).toBe(2)
    } finally {
      vi.useRealTimers()
    }
  })

  it('a file created from the Workbench shows in the very next search', async () => {
    const host = machine()
    expect((await host.search(keyed(repo), 'fresh')).hits).toEqual([])
    await host.createFile(keyed(repo), 'fresh.md')
    expect((await host.search(keyed(repo), 'fresh')).hits.map((h) => h.rel)).toEqual(['fresh.md'])
  })

  it('a file list the machine could not send is asked for again on the next search', async () => {
    let linkDown = true
    const host = machine((cmd, opts) => (linkDown ? unreachable() : runOnMachine(cmd, opts)))
    expect((await host.search(keyed(repo), 'b.txt')).hits).toEqual([])
    linkDown = false
    expect((await host.search(keyed(repo), 'b.txt')).hits).toHaveLength(1)
  })
})

describe('the basic actions an agent builds its own launch from', () => {
  it("the line that sends a tab's files copies the tab's own folder on this Mac to the machine, names the machine package to push first when it is missing there, and removes the folder on this Mac afterwards", () => {
    const { dir, pushedLine } = machine().tabFiles('pty-9')
    expect(dir).toBe(tabPackageDir(home, 'pty-9'))
    const line = pushedLine()
    expect(line).toContain(`-C '${dir}' .`)
    expect(line).toContain('test -d m-0000000000000000 || mv m.tmp.pty-9 m-0000000000000000')
    expect(line.endsWith(`rm -rf '${dir}'; `)).toBe(true)
  })

  it('ssh arguments for work in the background never stop to ask for a password, the ones for a tab the owner watches may, and asking for either makes the folder the shared connection lives in', () => {
    const controlDir = path.join(home, 'control')
    const host = machine(runOnMachine, { controlDir })
    expect(host.sshArgs(true)).toContain('BatchMode=yes')
    expect(fs.statSync(controlDir).isDirectory()).toBe(true)
    expect(host.sshArgs(false)).not.toContain('BatchMode=yes')
    expect(host.sshArgs(false)).toContain(`ControlPath=${controlDir}/%C`)
  })
})

// ADR-0052
it('for a tab started without knowing whether its session runs there, the machine is asked which tab that session ran under at most once at a time, again after an ssh call that failed or came before the script got there, and no more once it said so; for a tab that attached knowingly it is never asked', async () => {
  const live = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
  const [earlier, now] = ['pty-ran-under', 'pty-started-unasked']
  onTestFinished(() => dropPass(now))
  let asked: ((said: BytesResult) => void)[] = []
  const alive = new Set<string>()
  const host = machine(
    (cmd, opts) =>
      alive.size ? runOnMachine(cmd, opts) : new Promise((answer) => asked.push(answer)),
    { alive: () => alive }
  )
  const threeCommandsWait = (tabId: string): Promise<unknown> =>
    Promise.all([1, 2, 3].map(() => host.tmux.speakForWhoRanThere(tabId, `k-${live}`)))
  ;(await host.tmux.open({ session: live })).launchCommand(now, tabThatRunsNothing())
  const itSays = `${TAB_ID_ENV}=${earlier}\n${TAB_PASS_ENV}=${'1'.repeat(64)}\n`
  for (const [code, stdout] of [
    [255, ''],
    [1, ''],
    [0, itSays]
  ] as const) {
    expect(tabSpeakingAs(earlier)).toBe(earlier)
    const looks = threeCommandsWait(now)
    expect(asked).toHaveLength(1)
    asked[0]({ code, stdout: Buffer.from(stdout), stderr: '' })
    await looks
    asked = []
  }
  expect(tabSpeakingAs(earlier)).toBe(now)
  await threeCommandsWait(now)
  expect(asked).toEqual([])

  alive.add(live)
  const attached = await host.tmux.open({ session: live })
  expect(attached.mode).toBe('attach')
  attached.launchCommand('pty-attached', tabThatRunsNothing())
  onTestFinished(() => markAttached('pty-attached', false))
  alive.clear()
  await threeCommandsWait('pty-attached')
  expect(asked).toEqual([])
})

describe('ending a session that runs on the machine', () => {
  const live = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
  const tmux = `k-${live}`
  const killAnswering = (code: number | null, stderr = ''): { host: SshHost } => ({
    host: machine(
      (cmd, opts) =>
        cmd === killSessionCmd(tmux)
          ? Promise.resolve({ code, stdout: Buffer.alloc(0), stderr })
          : runOnMachine(cmd, opts),
      { alive: () => new Set([live]) }
    )
  })
  const openedNext = async (host: SshHost, sessionId: string): Promise<'start' | 'attach'> =>
    (await host.tmux.open({ session: sessionId })).mode

  it('a kill ssh could not deliver says why, and the session, opened next, is attached to: it is still running there', async () => {
    const { host } = killAnswering(255, 'ssh: connect to host devbox: Connection refused\n')
    expect(await host.tmux.end(tmux)).toBe('ssh: connect to host devbox: Connection refused')
    expect(await openedNext(host, live)).toBe('attach')
  })

  it('a kill that timed out says so, and the session opened next is attached to', async () => {
    const { host } = killAnswering(null)
    expect(await host.tmux.end(tmux)).toBe('ssh timed out')
    expect(await openedNext(host, live)).toBe('attach')
  })

  it('a kill of a session already gone (tmux exits 1) is no failure, and the session opened next starts afresh', async () => {
    const { host } = killAnswering(1, "can't find session: " + tmux + '\n')
    expect(await host.tmux.end(tmux)).toBeUndefined()
    expect(await openedNext(host, live)).toBe('start')
  })

  const tmuxWhoseOnlySessionIs = (name: string): string => {
    const bin = path.join(home, '.local', 'bin')
    fs.mkdirSync(bin, { recursive: true })
    const killed = path.join(home, 'killed-sessions')
    fs.writeFileSync(
      path.join(bin, 'tmux'),
      `#!/bin/sh
[ "$3" = kill-session ] || exit 0
[ "$5" = ${name} ] || [ -z "$5" ] || { echo "can't find session: $5" >&2; exit 1; }
printf '%s\\n' "\${5:-the session tmux picked}" >> ${JSON.stringify(killed)}
`,
      { mode: 0o755 }
    )
    return killed
  }

  // ADR-0044
  describe("while a /clear's rename by the hook on the machine has not yet come back to Koloft", () => {
    const cleared = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd'

    it("a kill under the name before the /clear ends the session under the name in the tab's name file, and the cleared conversation, opened right after, starts afresh", async () => {
      const killed = tmuxWhoseOnlySessionIs(`k-${cleared}`)
      tabNameFile('pty-1', `k-${cleared}`)
      const host = machine(runOnMachine, { alive: () => new Set([cleared]) })

      const kill = host.tmux.end(tmux, 'pty-1')
      expect(await openedNext(host, cleared)).toBe('start')
      expect(await kill).toBeUndefined()
      expect(fs.readFileSync(killed, 'utf8')).toBe(`k-${cleared}\n`)
    })

    it.each([
      ['ended the cleared one', 0, `${LEFT_TO_ANOTHER_TAB}${tmux}\nk-${cleared}`],
      ['found nothing else to end', 1, `${LEFT_TO_ANOTHER_TAB}${tmux}`]
    ])(
      "a kill that left the name before the /clear to another tab's session, and %s, leaves that tab's conversation to be attached to",
      async (_what, code, stdout) => {
        const host = machine(
          (cmd, opts) =>
            cmd === killSessionCmd(tmux, undefined, 'pty-1')
              ? Promise.resolve({ code, stdout: Buffer.from(stdout), stderr: '' })
              : runOnMachine(cmd, opts),
          { alive: () => new Set([live, cleared]) }
        )

        expect(await host.tmux.end(tmux, 'pty-1')).toBeUndefined()
        expect(await openedNext(host, live)).toBe('attach')
      }
    )

    it("an empty name file, caught mid-write, never sends tmux a kill with no name, which would end a session tmux picks: another tab's", async () => {
      const killed = tmuxWhoseOnlySessionIs(`k-${cleared}`)
      tabNameFile('pty-1', '')

      expect(await machine().tmux.end(tmux, 'pty-1')).toBeUndefined()
      expect(fs.existsSync(killed)).toBe(false)
    })
  })

  // ADR-0044
  describe('while the rename that follows a moved conversation is still on its way to the machine', () => {
    const moved = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc'
    const renamed = `k-${moved}`

    it.each([
      ['has not reached the machine yet', tmux],
      ['has already renamed the session there', renamed]
    ])(
      'a kill under the old name, sent when the rename %s, ends the session, and the moved conversation opened next starts afresh',
      async (_when, nameOnTheMachine) => {
        const killed = tmuxWhoseOnlySessionIs(nameOnTheMachine)
        const neverBack = new Promise<BytesResult>(() => {})
        const host = machine(
          (cmd, opts) =>
            cmd === renameSessionCmd('pty-1', tmux, renamed) ? neverBack : runOnMachine(cmd, opts),
          { alive: () => new Set([moved]) }
        )
        void host.tmux.rename('pty-1', tmux, renamed)

        expect(await host.tmux.end(tmux)).toBeUndefined()
        expect(fs.readFileSync(killed, 'utf8')).toBe(`${nameOnTheMachine}\n`)
        expect(await openedNext(host, moved)).toBe('start')
      }
    )
  })
})

describe("resizing a remote tab's stand-in terminal", () => {
  it('sends the last size once the resizing settles, and only for a tab that has a stand-in terminal', async () => {
    const bin = path.join(home, '.local', 'bin')
    fs.mkdirSync(bin, { recursive: true })
    const log = path.join(home, 'stty.log')
    fs.writeFileSync(
      path.join(bin, 'stty'),
      `#!/bin/sh\nprintf '%s\\n' "$*" >> ${JSON.stringify(log)}\n`,
      {
        mode: 0o755
      }
    )
    const tabs = path.join(home, '.koloft', 'tabs')
    fs.mkdirSync(tabs, { recursive: true })
    fs.writeFileSync(path.join(tabs, 'pty-1.pts'), '/dev/pts/9\n')
    const resized = machine().shell(keyed(repo)).resized!

    resized('pty-1', 100, 30)
    resized('pty-1', 110, 35)
    resized('pty-1', 120, 40)
    resized('pty-2', 80, 24)
    await new Promise((r) => setTimeout(r, 1500))

    expect(fs.readFileSync(log, 'utf8')).toBe('-F /dev/pts/9 cols 120 rows 40\n')
  })
})

describe('the utility terminal on the machine', () => {
  function guardOnPath(): { bin: string; realLog: string } {
    const guardDir = path.join(home, 'util-bin')
    const realDir = path.join(home, 'real-bin')
    fs.mkdirSync(guardDir)
    fs.mkdirSync(realDir)
    fs.writeFileSync(
      path.join(guardDir, 'claude'),
      utilTerminalGuard('claude', CLAUDE_UTIL_TERMINAL_REFUSAL),
      { mode: 0o755 }
    )
    const realLog = path.join(home, 'real.log')
    fs.writeFileSync(
      path.join(realDir, 'claude'),
      `#!/bin/sh\nprintf '%s\\n' "$*" >> ${JSON.stringify(realLog)}\n`,
      { mode: 0o755 }
    )
    return { bin: `${guardDir}:${realDir}:/usr/bin:/bin`, realLog }
  }

  it('refuses an interactive claude, and hands -p through to the real claude', () => {
    const { bin, realLog } = guardOnPath()
    const env = { HOME: home, PATH: bin, KOLOFT_UTIL: '1' }
    const interactive = spawnSync('claude', [], { env, encoding: 'utf8' })
    expect(interactive.status).toBe(1)
    expect(interactive.stderr).toContain('not an agent surface')
    expect(fs.existsSync(realLog)).toBe(false)

    const printed = spawnSync('claude', ['-p', 'hi there'], { env, encoding: 'utf8' })
    expect(printed.status).toBe(0)
    expect(fs.readFileSync(realLog, 'utf8')).toBe('-p hi there\n')
  })
})

it('a worktree git cannot delete on the machine is reported in git’s words, with the commands to run on that machine', async () => {
  const tree = path.join(repo, '.claude', 'worktrees', 'w')
  git('worktree', 'add', '-q', '-b', 'worktree-w', tree)
  const readOnly = path.join(tree, 'build', 'ro')
  fs.mkdirSync(readOnly, { recursive: true })
  fs.writeFileSync(path.join(readOnly, 'out.o'), 'x')
  fs.chmodSync(readOnly, 0o555)
  const problem = await removeTree(machine().gitOut, {
    root: keyed(repo),
    treeRoot: keyed(tree),
    worktreeName: 'w',
    branches: ['worktree-w']
  })
  fs.chmodSync(readOnly, 0o755)
  expect(problem).toContain(`failed to delete '${tree}': Permission denied`)
  expect(problem).toContain(`run on ${MACHINE}: chmod -R u+w '${tree}' && rm -rf '${tree}'`)
})

describe('the skills a scheduled task is offered, read where its workspace is (BB-M16)', () => {
  const put = (file: string, text = '---\ndescription: d\n---'): void => {
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, text)
  }

  it.each(['claude', 'codex', 'agy'] as const)(
    'on a machine, the script that gathers the skill files of %s names its own folders, the same byte for byte',
    async (backend) => {
      const onMachine = machine()
      const scripts: string[] = []
      onMachine.sh = async (script) => {
        scripts.push(script)
        return { code: 1, stdout: Buffer.alloc(0), stderr: '' }
      }
      expect(await onMachine.listSkills(keyed(repo), backend)).toEqual([])
      expect(scripts).toHaveLength(1)
      await expect(scripts[0]).toMatchFileSnapshot(`remote-skill-script/${backend}.sh`)
    }
  )

  it("on this Mac, each agent's folders in the workspace and in this Mac's home, Codex's own home among them", async () => {
    const codexHome = path.join(home, 'codex-home')
    put(path.join(repo, '.claude', 'skills', 'cc-project', 'SKILL.md'))
    put(path.join(repo, '.claude', 'commands', 'cc-command.md'), '# cc')
    put(path.join(home, '.claude', 'skills', 'cc-home', 'SKILL.md'))
    put(path.join(home, '.claude', 'commands', 'cc-home-command.md'), '# cc')
    put(path.join(repo, '.agents', 'skills', 'agents-project', 'SKILL.md'))
    put(path.join(repo, '.codex', 'skills', 'codex-project', 'SKILL.md'))
    put(
      path.join(repo, '.agent', 'skills', 'agent-project', 'SKILL.md'),
      '---\nname: agent-named\n---'
    )
    put(path.join(repo, '_agents', 'skills', 'underscore', 'SKILL.md'), '---\nname: under\n---')
    put(path.join(codexHome, 'skills', 'codex-home', 'SKILL.md'))
    put(path.join(home, '.agents', 'skills', 'agents-home', 'SKILL.md'))
    put(path.join(home, '.gemini', 'config', 'skills', 'gemini', 'SKILL.md'), '---\nname: g\n---')
    const agents = agentsWithTheirCatalogs({
      codexConfig: path.join(codexHome, 'config.toml'),
      ownersGemini: path.join(home, '.gemini')
    })
    const here = localHost(new GithubRepos({}), {
      moreSkillFoldersEveryAccountReads: (backend) =>
        agents.moreSkillFoldersEveryAccountReadsOnThisMac(backend)
    })
    const homeBefore = process.env.HOME
    process.env.HOME = home
    try {
      const names = async (backend: 'claude' | 'codex' | 'agy'): Promise<string[]> =>
        (await here.listSkills(repo, backend)).map((s) => `${s.name} ${s.source}`)
      expect(await names('claude')).toEqual([
        '/cc-project project',
        '/cc-command project',
        '/cc-home home',
        '/cc-home-command home'
      ])
      expect(await names('codex')).toEqual([
        '$agents-project project',
        '$codex-project project',
        '$agents-home home',
        '$codex-home home'
      ])
      expect(await names('agy')).toEqual(['/agent-named project', '/under project', '/g home'])
    } finally {
      process.env.HOME = homeBefore
    }
  })
})
