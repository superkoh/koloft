import { beforeEach, describe, it, expect, onTestFinished, vi } from 'vitest'
import fs from 'fs'
import type { AddressInfo } from 'net'
import os from 'os'
import path from 'path'
import { pathToFileURL } from 'url'
import { agyBackend } from '../../../../src/agents/agy/main/backend'
import {
  interactionBody,
  pendingOf,
  WAITING,
  type InteractionReply,
  type AgyBackgroundTask,
  type PendingInteraction,
  type ReadScreen
} from '../../../../src/agents/agy/main/agyApi'
import type { AnswerOutcome, PendingAsk } from '../../../../src/core/agent/ask'
import { dirExistsSync, gitProbes, type ResumeProbes } from '../../../../src/main/resumePlan'
import { isAHalfMadeWorktree } from '../../../../src/main/sessionWorktrees'
import { localGitOut } from '../../../../src/main/host/localHost'
import { seedRepo } from '../../helpers/gitShim'
import { commitIncludeRules, HALF_MADE_SHAPES, leaveHalfMade } from '../../helpers/halfMadeWorktree'
import { agySessionKey } from '../../../../src/agents/agy/main/agySessionKey'
import { leaveOutScriptedRuns, type SummaryRow } from '../../../../src/agents/agy/main/agyStore'
import type { AgyMachineLaunch, AgyMachinePlan } from '../../../../src/agents/agy/main/agyTab'
import { AGY_DROP_COST_SH, AGY_KEEP_COST_SH } from '../../../../src/agents/agy/main/agyTab'
import type { Machine } from '../../../../src/main/host/machine'
import { PROGRAM_STATUS_REPLY } from '../../../../src/main/programStatus'
import type { SessionEvent } from '../../../../src/shared/sessionEvent'
import type { CronEffort } from '../../../../src/shared/efforts'
import type { ListedModel } from '../../../../src/shared/modelNames'
import {
  appendConversation,
  ownerTyped,
  writeSettings,
  writeSummaries,
  type StepFixture
} from '../../helpers/agyStore'
import { SHARED_CONNECTION_IS_FULL, WANTS_A_SIGN_IN } from '../../helpers/anotherMachine'
import { runWithATimeLimit } from '../../helpers/childWithATimeLimit'
import { standInMachine } from '../../helpers/standInMachine'
import { mocks } from '../../helpers/cliRuntimeStandIn'
import { MIN_AGY_VERSION } from '../../../../src/agents/agy/main/agyMinimum'

const overSsh = vi.hoisted(() => ({
  send: vi.fn(async (..._args: unknown[]): Promise<void> => undefined),
  call: vi.fn(async (..._args: unknown[]): Promise<void> => undefined),
  listingRefused: undefined as { code: number; stderr: string } | undefined,
  trajectories: {} as Record<string, { trajectoryId: string; steps: Record<string, unknown>[] }>,
  unreachable: false,
  answersTaken: [] as unknown[],
  runningInTheBackground: undefined as AgyBackgroundTask[] | undefined,
  whileAnAskIsRead: undefined as (() => void | Promise<void>) | undefined
}))

beforeEach(() => {
  overSsh.trajectories = {}
  overSsh.unreachable = false
  overSsh.answersTaken = []
  overSsh.runningInTheBackground = undefined
  overSsh.whileAnAskIsRead = undefined
})

vi.mock('../../../../src/main/cliRuntime', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../../src/main/cliRuntime')>()),
  resolveCliRuntime: (await import('../../helpers/cliRuntimeStandIn')).mocks.runtime
}))

vi.mock('../../../../src/agents/agy/main/agyMachine', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../../src/agents/agy/main/agyMachine')>()),
  launchAgy: async (_on: Machine, spec: AgyMachineLaunch): Promise<AgyMachinePlan> => {
    machine.launches.push(spec)
    return {
      attach: machine.attach,
      tmuxName: spec.resumeId ? `k-${spec.resumeId}` : `m-${spec.tabId}-t`,
      spawnCwd: home,
      shell: '/bin/zsh',
      launchCommand: () => 'ssh devbox',
      resized: () => undefined
    }
  },
  readAgyConfig: async () => machine.config,
  agyHeldElsewhere: async () => machine.held,
  agyConversationTitle: async (_on: Machine, id: string) => {
    machine.titleReads++
    return (
      machine.titles[id] ??
      (machine.rows as { conversation_id?: string; title?: string }[]).find(
        (r) => r.conversation_id === id && r.title
      )?.title
    )
  },
  agyConversations: async () => {
    const { listingRefused } = overSsh
    if (!listingRefused) return machine.rows as SummaryRow[]
    const { agyConversations } = await vi.importActual<
      typeof import('../../../../src/agents/agy/main/agyMachine')
    >('../../../../src/agents/agy/main/agyMachine')
    return agyConversations(standInMachine('devbox', { run: () => listingRefused }), [])
  },
  agySend: (...args: unknown[]) => overSsh.send(...args),
  callAgyApi: (...args: unknown[]) => overSsh.call(...args),
  agyPendingAsk: async (
    _on: Machine,
    _tmux: string,
    id: string,
    subagents: string[],
    readScreen: ReadScreen
  ) => {
    if (overSsh.unreachable) throw new Error('ssh: connect to host devbox: timed out')
    const readThere = { ...overSsh.trajectories }
    await new Promise((theLinkCarriesIt) => setImmediate(theLinkCarriesIt))
    await overSsh.whileAnAskIsRead?.()
    for (const conversation of [id, ...subagents]) {
      const trajectory = readThere[conversation]
      const pending = trajectory && (await pendingOf(conversation, trajectory, readScreen))
      if (pending) return pending
    }
    return undefined
  },
  agyReply: async (
    _on: Machine,
    _tmux: string,
    pending: PendingInteraction,
    reply: InteractionReply
  ) => {
    if (overSsh.unreachable) throw new Error('ssh: connect to host devbox: timed out')
    const step = overSsh.trajectories[pending.conversationId]?.steps[pending.stepIndex]
    if (step?.status !== WAITING)
      throw new Error(`input not registered for step ${pending.stepIndex}`)
    overSsh.answersTaken.push(interactionBody(pending, reply))
  },
  agyBackgroundTasks: async () => {
    if (overSsh.runningInTheBackground) return overSsh.runningInTheBackground
    throw new Error('agy API not found')
  }
}))

import {
  A,
  B,
  CHILD,
  ESC,
  osc,
  b64,
  state,
  REMOTE_WS,
  STANDING_CRON,
  LOTS_OF_CRON_FIRINGS,
  TIMER,
  killTask,
  daemon,
  command,
  home,
  repo,
  gemini,
  sessions,
  pty,
  runtime,
  ownPicks,
  created,
  fake,
  machine,
  mirror,
  apiCalls,
  events,
  tabEnv,
  say,
  sent,
  hook,
  snapshotsHere,
  title,
  hooksTaken,
  launch,
  boundTab,
  FLASH_HIGH_AS_AGY_REPORTS_IT,
  callsAroundTheFlashPriceRise,
  namedWithNoVersion,
  MADE_AT_STEP,
  writesBeforeTheResume,
  storedMember,
  server,
  koloftQuitWithTheMirrorAsItIsNow,
  koloftRelaunchedWithWhatItRemembered,
  koloftUpdatedWhileTheTabRanOn,
  useAgySessions
} from '../../helpers/agySessions'
import {
  boxToRun,
  isNotAskedYet,
  momentOf,
  neverAsked,
  toolCall,
  toPickAColour,
  toRun,
  trajectoryOf,
  waitedAndRan,
  waitedAndWasRefused,
  waits
} from '../../helpers/agySteps'
import { filesToldToASessionThatWroteThemAll } from '../../helpers/toldToAnotherSession'
import {
  leaveUnread,
  startsWhatWaits,
  STILL_STOPPING,
  STOPPED_BY_ESC
} from '../../helpers/agyUnread'

useAgySessions()

function koloftLogLinesAbout(): (tabId: string) => string[] {
  const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
  onTestFinished(() => spy.mockRestore())
  return (tabId) =>
    spy.mock.calls.map((args) => args.map(String).join(' ')).filter((l) => l.includes(tabId))
}

const tokenOf = (tabId: string): string =>
  created
    .find((c) => c.id === tabId)!
    .argv.find((a) => a.startsWith('--csrf_token='))!
    .slice('--csrf_token='.length)

describe('AgySessions launch', () => {
  it("starts agy on the account's own folder with a token for its API, the model and effort it was given, and the first prompt typed in", async () => {
    await launch({ model: 'gemini-3.1-pro-high', effort: 'high', firstPrompt: 'hello' })
    expect(created[0].argv).toEqual([
      `--gemini_dir=${fake.picked!.home}`,
      expect.stringMatching(/^--csrf_token=[0-9a-f]{48}$/),
      '--model',
      'gemini-3.1-pro-high',
      '--effort',
      'high',
      '-i',
      'hello'
    ])
  })

  // AGY§16
  it.each([
    { version: '1.5.10', inEnv: true },
    { version: '1.5.9', inEnv: false }
  ])(
    "hands agy $version its API token in its environment, out of the Mac's process list, only once it is new enough to take it there, and on the command line before",
    async ({ version, inEnv }) => {
      mocks.runtime.mockResolvedValue({
        binary: '/fixture/agy',
        env: { HOME: home, PATH: '/usr/bin:/bin' },
        version,
        verified: true
      })
      await launch()
      const flag = created[0].argv.find((a) => a.startsWith('--csrf_token='))
      const env = created[0].setForTab.ANTIGRAVITY_SERVER_CSRF_TOKEN
      expect(flag === undefined).toBe(inEnv)
      expect(env === undefined).toBe(!inEnv)
      expect(env ?? flag?.slice('--csrf_token='.length)).toMatch(/^[0-9a-f]{48}$/)
    }
  )

  it('a first prompt that starts with / is typed into the tab once agy shows its prompt, not given with -i, so agy sends the skill it names; until then nobody else is told the tab takes typing', async () => {
    const { id } = await launch({ firstPrompt: '/review do X' })
    expect(created[0].argv).not.toContain('-i')
    title(id, { conversation_id: '', agent_state: 'initializing' })
    say(id, state('idle'))
    expect(pty.write).not.toHaveBeenCalled()
    expect(sessions.showsPromptBeforeBind(id)).toBe(false)
    title(id, { conversation_id: '', agent_state: 'idle' })
    title(id, { conversation_id: '', agent_state: 'idle' })
    await hooksTaken(id)
    expect(pty.write.mock.calls).toEqual([[id, `${ESC}[200~/review do X${ESC}[201~\r`]])
    expect(sessions.showsPromptBeforeBind(id)).toBe(true)
  })

  it('names a tab as one of its workspace while it starts and once its session is bound, until it is being stopped', async () => {
    const { id } = await launch()
    expect(sessions.tabsIn(repo)).toEqual([id])
    const bound = await boundTab()
    expect(sessions.list().find((s) => s.nativeSessionId)?.tabId).toBe(bound)
    expect(sessions.tabsIn(repo)).toEqual([id, bound])
    const stopping = sessions.stop(bound)
    expect(sessions.tabsIn(repo)).toEqual([id])
    await stopping
  })

  it('asks before every action by default, "edit without asking" starts accept-edits mode, and a resume opens the stored conversation with the permission it had', async () => {
    await launch()
    await launch({ permission: 'acceptEdits' })
    storedMember(A, 'bypass')
    await sessions.resume({ sessionId: agySessionKey(A), cwd: repo })
    expect(created.map((c) => c.argv.slice(2))).toEqual([
      [],
      ['--mode', 'accept-edits'],
      ['--dangerously-skip-permissions', `--conversation=${A}`]
    ])
  })

  it('skips every ask when "Skip permission prompts" is on in Accounts, here and on a remote machine, but never over a permission picked for this launch, and a session started that way asks again on resume once the setting is off', async () => {
    fake.skipPermissions = true
    const id = await boundTab()
    await launch({ permission: 'acceptEdits' })
    await sessions.launch({ kind: 'agy', cwd: REMOTE_WS })
    expect(created[0].argv.slice(2)).toEqual(['--dangerously-skip-permissions'])
    expect(created[1].argv.slice(2)).toEqual(['--mode', 'accept-edits'])
    expect(machine.launches[0].program.run).toContain("'--dangerously-skip-permissions'")
    expect(sessions.launchedBypassingChecks(id)).toBe(true)
    await sessions.stop(id)
    fake.skipPermissions = false
    await sessions.resume({ sessionId: agySessionKey(A), cwd: repo })
    expect(created[3].argv.slice(2)).toEqual([`--conversation=${A}`])
  })

  it("puts the tab's own open, gh and playwright-cli commands first on agy's PATH", async () => {
    await launch()
    const first = created[0].env.PATH!.split(':')[0]
    for (const tool of ['open', 'gh', 'playwright-cli'])
      expect(fs.existsSync(path.join(first, tool))).toBe(true)
  })

  it("keeps playwright-cli's snapshots and screenshots in a folder of the tab under the temp folder, out of the workspace", async () => {
    await launch()
    expect(created[0].setForTab.PLAYWRIGHT_MCP_OUTPUT_DIR).toBe(
      path.join(os.tmpdir(), 'koloft-playwright', created[0].id)
    )
  })

  it("keeps the account's sign-in in its own folder instead of the shared macOS Keychain, and routes to its API key when it has one", async () => {
    await launch()
    expect(created[0].env.WSL_INTEROP).toBe('koloft')
    expect(created[0].env.GEMINI_API_KEY).toBeUndefined()
    fake.apiKey = 'key-1'
    await launch()
    expect(created[1].env.GEMINI_API_KEY).toBe('key-1')
    const settings = path.join(fake.picked!.home, 'antigravity-cli', 'settings.json')
    expect(JSON.parse(fs.readFileSync(settings, 'utf8')).modelProvider).toBe('gemini')
  })

  // AGY§6 AGY§9 AGY§25
  it("strips an ancestor Antigravity tab's log, start file, owner title, notice, API key and ANTIGRAVITY_* variables, and agy's switch to Application Default Credentials that would replace the account, from the environment before launching a new tab", async () => {
    const ancestor = {
      KOLOFT_AGY_LOG: '/ancestor/agy.jsonl',
      KOLOFT_AGY_START: '/ancestor/agy-session-start.json',
      KOLOFT_AGY_COST: '/ancestor/agy-cost',
      KOLOFT_AGY_OWNER_TITLE: '/ancestor/title.sh',
      KOLOFT_NOTICE: '/ancestor/tab.notice',
      ANTIGRAVITY_AGENT: '1',
      ANTIGRAVITY_CONVERSATION_ID: B,
      GEMINI_API_KEY: 'ancestor-key',
      AGY_ADC_AUTH: '1'
    }
    mocks.runtime.mockResolvedValueOnce({
      binary: '/fixture/agy',
      env: { HOME: home, PATH: '/usr/bin:/bin', ...ancestor },
      version: '1.4.0',
      verified: true
    })
    sessions.forgetAvailability()
    await sessions.availability({ force: true })
    const { id } = await launch()
    const env = tabEnv(id)
    expect(env.KOLOFT_AGY_LOG).not.toBe(ancestor.KOLOFT_AGY_LOG)
    expect(env.KOLOFT_AGY_COST).not.toBe(ancestor.KOLOFT_AGY_COST)
    expect(env.KOLOFT_AGY_START).toBeUndefined()
    expect(env.KOLOFT_AGY_OWNER_TITLE).toBeUndefined()
    expect(env.KOLOFT_NOTICE).toBeUndefined()
    expect(env.ANTIGRAVITY_AGENT).toBeUndefined()
    expect(env.ANTIGRAVITY_CONVERSATION_ID).toBeUndefined()
    expect(env.GEMINI_API_KEY).toBeUndefined()
    expect(env.AGY_ADC_AUTH).toBeUndefined()
  })

  // AGY§3
  it.each([
    { after: 'lifted it to', version: MIN_AGY_VERSION },
    { after: 'left it at', version: '0.0.1' }
  ])(
    'an agy older than Koloft supports is updated by "agy update", once per app run and told to the owner; once the update $after $version, a tab starts or is refused with what to do',
    async ({ version }) => {
      const binary = path.join(home, 'old-agy')
      const calls = path.join(home, 'old-agy-calls')
      fs.writeFileSync(binary, `#!/bin/sh\necho "$*" >> "${calls}"\n`, { mode: 0o755 })
      const at = (v: string): object => ({
        binary,
        env: { HOME: home, PATH: '/usr/bin:/bin' },
        version: v,
        verified: true
      })
      mocks.runtime.mockResolvedValueOnce(at('0.0.1')).mockResolvedValue(at(version))
      const lifted = version === MIN_AGY_VERSION
      const error = vi.mocked(sessions['deps'].error)
      const refused = `Koloft needs Antigravity CLI ${MIN_AGY_VERSION} or newer, and this Mac has ${version}. Run "agy update", then try again.`
      if (lifted) await launch()
      else await expect(launch()).rejects.toThrow(refused)
      expect(error.mock.calls[0][0]).toBe(
        `Antigravity CLI 0.0.1 is older than ${MIN_AGY_VERSION}, the oldest this Koloft supports. Updating it now…`
      )
      expect(await sessions.availability({ force: true })).toMatchObject(
        lifted ? { available: true, version } : { available: false, reason: refused }
      )
      expect(fs.readFileSync(calls, 'utf8')).toBe('update\n')
      expect(error).toHaveBeenCalledTimes(lifted ? 1 : 2)
      expect(created).toHaveLength(lifted ? 1 : 0)
    }
  )

  it('does not start without a usable account', async () => {
    fake.picked = undefined
    await expect(launch()).rejects.toThrow(/No Antigravity account/)
    expect(created).toEqual([])
  })

  it('counts each tab on the account it runs on, from the moment it starts opening, and says so when every account is at its limit', async () => {
    const seen: (string | undefined)[][] = []
    sessions['deps'].pickHome = () => {
      seen.push(sessions.launchedSessions().map((s) => s.account))
      return { ...fake.picked!, notice: 'Every Antigravity account is at its limit' }
    }
    await Promise.all([launch(), launch()])
    expect(seen).toEqual([[], ['work']])
    expect(sessions.launchedSessions().map((s) => s.account)).toEqual(['work', 'work'])
    expect(sessions['deps'].error).toHaveBeenCalledWith('Every Antigravity account is at its limit')
  })

  // AGY§23
  it('picks the account for the model the tab will run, the one a resumed conversation comes back on included, so the quota of that model’s group decides', async () => {
    const asked: (string | undefined)[] = []
    sessions['deps'].pickHome = (_resumeSessionId, _onlyAsking, model) => {
      asked.push(model)
      return fake.picked
    }
    await launch({ model: 'claude-opus-5-5' })
    await launch()
    storedMember(A)
    ownPicks.note([
      {
        backendId: 'agy',
        sessionId: agySessionKey(A),
        ownPick: { model: 'gemini-4-neon' },
        alive: true
      }
    ])
    await sessions.resume({ sessionId: agySessionKey(A), cwd: repo })
    expect(asked).toEqual(['claude-opus-5-5', undefined, 'gemini-4-neon'])
  })

  it("writes the folder into agy's own trust list only when Koloft was told to trust it", async () => {
    await launch()
    expect(sessions.trustsFolder(repo)).toBe(false)
    await launch({ trustFolder: true })
    expect(sessions.trustsFolder(repo)).toBe(true)
  })

  // AGY§5
  it("a resume on another account trusts the folder there when one of the owner's accounts already trusts it, here and on a remote machine, since agy would stop on its trust question with nobody at the tab; a fresh launch, or a resume in a folder no account trusts, still asks", async () => {
    storedMember(A)
    await sessions.resume({ sessionId: agySessionKey(A), cwd: repo })
    expect(sessions.trustsFolder(repo)).toBe(false)
    const spent = path.join(home, 'agy-homes', 'spent', 'antigravity-cli')
    fs.mkdirSync(spent, { recursive: true })
    fs.writeFileSync(
      path.join(spent, 'settings.json'),
      JSON.stringify({ trustedWorkspaces: [repo] })
    )
    await launch()
    expect(sessions.trustsFolder(repo)).toBe(false)
    storedMember(CHILD)
    await sessions.resume({ sessionId: agySessionKey(CHILD), cwd: repo })
    expect(sessions.trustsFolder(repo)).toBe(true)

    machine.config.accountsSettings = [{ trustedWorkspaces: ['/home/me/proj'] }, {}]
    await sessions.launch({ kind: 'agy', cwd: REMOTE_WS })
    sessions.store.upsertMember({
      id: B,
      key: agySessionKey(B, 'devbox'),
      workspacePath: REMOTE_WS,
      cwd: REMOTE_WS,
      title: 'Remote',
      createdAt: 1,
      updatedAt: 1
    })
    await sessions.resume({ sessionId: agySessionKey(B, 'devbox'), cwd: REMOTE_WS })
    const trusted = machine.launches.map(
      (spec) => JSON.parse(spec.program.files[`${spec.tabId}.settings.json`]).trustedWorkspaces
    )
    expect(trusted).toEqual([[], ['/home/me/proj']])
  })

  // AGY§5
  it('counts a folder the owner’s own agy settings trust as trusted before any launch, as a launch does', () => {
    fs.mkdirSync(path.join(gemini, 'antigravity-cli'), { recursive: true })
    fs.writeFileSync(
      path.join(gemini, 'antigravity-cli', 'settings.json'),
      JSON.stringify({ trustedWorkspaces: [repo] })
    )
    expect(sessions.trustsFolder(repo)).toBe(true)
  })

  // AGY§32
  it("the butler's folder gets an AGENTS.md that tells agy to keep what the owner teaches it there, since agy has no memory of its own; one already there is kept, and a plain tab's folder gets none", async () => {
    const memory = path.join(repo, 'AGENTS.md')
    await launch()
    expect(fs.existsSync(memory)).toBe(false)
    await launch({ conductor: true, trustFolder: true })
    expect(fs.readFileSync(memory, 'utf8')).toMatch(/memory/)
    fs.writeFileSync(memory, 'Favourite fruit: lychee.\n')
    await launch({ conductor: true, trustFolder: true })
    expect(fs.readFileSync(memory, 'utf8')).toBe('Favourite fruit: lychee.\n')
  })

  // AGY§5
  it('trusts a worktree Koloft made in agy whenever agy trusts its workspace, here and on a remote machine, since agy does not carry trust down to subfolders, but never a git worktree the person made', async () => {
    const recover = async (workspace: string, name: string, managed = true): Promise<string> => {
      const resource = {
        id: crypto.randomUUID(),
        originalCwd: workspace,
        worktreePath: `${workspace}/.claude/worktrees/${name}`,
        worktreeName: name,
        worktreeBranch: `worktree-${name}`,
        originalHeadCommit: '0'.repeat(40),
        state: 'ready' as const,
        managed
      }
      sessions.store.putResource(resource)
      vi.spyOn(sessions.worktrees, 'rebuild').mockResolvedValueOnce(resource)
      await sessions.launch({ kind: 'agy', cwd: workspace, worktreeResourceId: resource.id })
      return resource.worktreePath
    }
    expect(sessions.trustsFolder(await recover(repo, 'before'))).toBe(false)
    fs.mkdirSync(path.join(gemini, 'antigravity-cli'), { recursive: true })
    fs.writeFileSync(
      path.join(gemini, 'antigravity-cli', 'settings.json'),
      JSON.stringify({ trustedWorkspaces: [repo] })
    )
    expect(sessions.trustsFolder(await recover(repo, 'own', false))).toBe(false)
    expect(sessions.trustsFolder(await recover(repo, 'koloft'))).toBe(true)

    const trustedThere = async (): Promise<string[]> => {
      const at = (await recover(REMOTE_WS, `remote-${machine.launches.length}`)).slice(
        'ssh://devbox'.length
      )
      const spec = machine.launches.at(-1)!
      const settings = JSON.parse(spec.program.files[`${spec.tabId}.settings.json`])
      return [at, ...settings.trustedWorkspaces]
    }
    const [notTrusted, ...before] = await trustedThere()
    expect(before).not.toContain(notTrusted)
    machine.config = {
      ...machine.config,
      ownersSettings: { trustedWorkspaces: ['/home/me/proj'] }
    }
    const [trusted, ...after] = await trustedThere()
    expect(after).toContain(trusted)
  })

  it('a session whose worktree folder an interrupted rebuild left half made starts again there on a click only once that folder is whole, with the work left in it kept', async () => {
    seedRepo(repo)
    commitIncludeRules(repo)
    const { id, worktreePath } = await sessions.worktrees.create(repo, 'half')
    const key = agySessionKey(A)
    storedMember(A)
    sessions.store.updateMember(key, { cwd: worktreePath, worktreeResourceId: id })
    const half = leaveHalfMade(repo, worktreePath, HALF_MADE_SHAPES[1])
    const probes = {
      dirExists: dirExistsSync,
      halfMade: (tree: string) => isAHalfMadeWorktree(tree),
      occupantOf: () => null,
      ...gitProbes(localGitOut)
    }
    const backend = agyBackend(
      sessions,
      probes,
      () => probes,
      () => false
    )

    expect(await backend.resumePlan(key)).toMatchObject({ action: 'rebuild' })
    expect(created).toEqual([])
    expect(
      await backend.resume({ sessionId: key, cwd: worktreePath, mode: 'rebuild' })
    ).toMatchObject({ ok: true, cwd: worktreePath })
    expect(created.map((c) => c.argv)).toEqual([expect.arrayContaining([`--conversation=${A}`])])
    half.expectFinishedInPlace({ branch: 'worktree-half' })
  })

  it('a killed session with its own worktree starts again there on a click while Koloft still cleans up after it, not asked about as if another session were in its worktree', async () => {
    seedRepo(repo)
    const { id, worktreePath } = await sessions.worktrees.create(repo, 'own')
    const key = agySessionKey(A)
    storedMember(A)
    sessions.store.updateMember(key, {
      cwd: worktreePath,
      worktreeResourceId: id,
      updatedAt: Date.now()
    })
    const probes = {
      dirExists: dirExistsSync,
      halfMade: (tree: string) => isAHalfMadeWorktree(tree),
      occupantOf: (dir: string) => sessions.occupantOf(dir),
      ...gitProbes(localGitOut)
    }
    const backend = agyBackend(
      sessions,
      probes,
      () => probes,
      () => false
    )
    const first = await sessions.resume({ sessionId: key, cwd: worktreePath })
    Object.assign(sessions['deps'].pty, { get: (tab: string) => ({ alive: tab !== first.id }) })
    const cleanUp = sessions.stop(first.id, -1)
    expect(sessions.hasTab(first.id)).toBe(true)
    expect(await backend.resumePlan(key)).toMatchObject({ action: 'direct', cwd: worktreePath })
    expect(
      await backend.resume({ sessionId: key, cwd: worktreePath, mode: 'direct' })
    ).toMatchObject({ ok: true, cwd: worktreePath })
    await cleanUp
  })

  it('a launch in a new worktree on a remote machine whose terminal fails to start says why it failed, even when taking the worktree back fails because the machine is out of reach', async () => {
    const tree = `${REMOTE_WS}/.claude/worktrees/foo`
    const made = {
      id: crypto.randomUUID(),
      originalCwd: REMOTE_WS,
      worktreePath: tree,
      worktreeName: 'foo',
      worktreeBranch: 'worktree-foo',
      originalHeadCommit: '0'.repeat(40),
      state: 'ready' as const,
      managed: true
    }
    vi.spyOn(sessions.worktrees, 'create').mockResolvedValueOnce(made)
    const leftWorktree = vi.fn(async () => {})
    sessions['deps'].leftWorktree = leftWorktree
    sessions['deps'].remoteDirExists = async (dir) => {
      if (dir === tree) throw new Error('devbox is out of reach')
      return true
    }
    vi.mocked(sessions['deps'].pty.create).mockImplementationOnce(() => {
      throw new Error('posix_spawnp failed.')
    })

    await expect(sessions.launch({ kind: 'agy', cwd: REMOTE_WS, worktree: 'foo' })).rejects.toThrow(
      'posix_spawnp failed.'
    )
    expect(leftWorktree).toHaveBeenCalledWith(made)
  })

  it("hands agy Koloft's instructions when a conversation starts only when agent tools are on", async () => {
    fake.agentTools = true
    const on = await launch()
    fake.agentTools = false
    const off = await launch()
    const told = JSON.parse(hook(on.id, 'SessionStart'))
    expect(told.injectSteps[0].systemMessage.systemMessage).toContain('koloft help')
    expect(hook(off.id, 'SessionStart')).toBe('')
  })

  // AGY§26
  it('lets agy run koloft commands without an ask only when agent tools are on, here and on a remote machine', async () => {
    const allowHere = (): unknown =>
      JSON.parse(
        fs.readFileSync(path.join(fake.picked!.home, 'antigravity-cli', 'settings.json'), 'utf8')
      ).permissions
    fake.agentTools = true
    await launch()
    expect(allowHere()).toEqual({ allow: ['command(koloft)', snapshotsHere()] })
    await sessions.launch({ kind: 'agy', cwd: REMOTE_WS, tabId: 'pty-r' })
    const there = JSON.parse(machine.launches[0].program.files['pty-r.settings.json'])
    expect(there.permissions.allow).toContain('command(koloft)')
    fake.agentTools = false
    await launch()
    expect(allowHere()).toEqual({ allow: [snapshotsHere()] })
    machine.config = { ...machine.config, ownSettings: there }
    await sessions.launch({ kind: 'agy', cwd: REMOTE_WS, tabId: 'pty-r2' })
    const after = JSON.parse(machine.launches[1].program.files['pty-r2.settings.json'])
    expect(after.permissions.allow).not.toContain('command(koloft)')
  })

  // AGY§26
  it("lets agy read the page snapshots playwright-cli writes outside the project with no ask, here naming the temp folder by its real path since agy matches the real path of what it reads, and on a remote machine by that machine's home since agy takes no ~ there", async () => {
    fake.agentTools = false
    const realTemp = path.join(home, 'real-temp')
    const linkedTemp = path.join(home, 'linked-temp')
    fs.mkdirSync(realTemp)
    fs.symlinkSync(realTemp, linkedTemp)
    const tmpdirBefore = process.env.TMPDIR
    process.env.TMPDIR = linkedTemp
    try {
      await launch()
    } finally {
      if (tmpdirBefore === undefined) delete process.env.TMPDIR
      else process.env.TMPDIR = tmpdirBefore
    }
    expect(
      JSON.parse(
        fs.readFileSync(path.join(fake.picked!.home, 'antigravity-cli', 'settings.json'), 'utf8')
      ).permissions
    ).toEqual({ allow: [`read_file(${realTemp}/koloft-playwright)`] })
    machine.config = { ...machine.config, home: '/home/someone' }
    await sessions.launch({ kind: 'agy', cwd: REMOTE_WS, tabId: 'pty-r' })
    const there = JSON.parse(machine.launches[0].program.files['pty-r.settings.json'])
    expect(there.permissions).toEqual({
      allow: ['read_file(/home/someone/.koloft/playwright-output)']
    })
  })

  // ADR-0048 AGY§26 AGY§30
  it("lets the owner's Playwright MCP run every tool without an ask only in a tab that has the Workbench browser", async () => {
    const allowHere = (): unknown =>
      JSON.parse(
        fs.readFileSync(path.join(fake.picked!.home, 'antigravity-cli', 'settings.json'), 'utf8')
      ).permissions
    fs.mkdirSync(path.join(gemini, 'config'), { recursive: true })
    fs.writeFileSync(
      path.join(gemini, 'config', 'mcp_config.json'),
      JSON.stringify({ mcpServers: { pw: { command: 'npx', args: ['@playwright/mcp'] } } })
    )
    fake.browserEndpoint = 'ws://127.0.0.1:9/cdp/x'
    await launch()
    expect(allowHere()).toEqual({ allow: ['mcp(pw/*)', snapshotsHere()] })
    expect(created.at(-1)!.setForTab.PLAYWRIGHT_MCP_CDP_ENDPOINT).toBe(fake.browserEndpoint)
    fake.browserEndpoint = ''
    await launch()
    expect(allowHere()).toEqual({ allow: [snapshotsHere()] })
  })

  // AGY§31
  it("puts the koloft skill as real files in the account's own agy folder, here and from the machine package on a remote machine, only when agent tools are on, and the koloft-docs skill always", async () => {
    const skillsHere = (): string => path.join(fake.picked!.home, 'antigravity-cli', 'skills')
    const skillHere = (): string => path.join(skillsHere(), 'koloft', 'SKILL.md')
    const docsHere = (): string => path.join(skillsHere(), 'koloft-docs', 'references', 'core.md')
    const fromPackage = '"$M/agent-plugin/skills/koloft"'
    const docsFromPackage = '"$M/docs-plugin/skills/koloft-docs"'
    fake.agentTools = true
    await launch()
    expect(fs.lstatSync(skillHere()).isFile()).toBe(true)
    expect(fs.readFileSync(skillHere(), 'utf8')).toMatch(/^---\nname: koloft\n/)
    await sessions.launch({ kind: 'agy', cwd: REMOTE_WS, tabId: 'pty-r' })
    expect(machine.launches[0].program.run).toContain(fromPackage)
    fake.agentTools = false
    await launch()
    expect(fs.existsSync(skillHere())).toBe(false)
    expect(fs.lstatSync(docsHere()).isFile()).toBe(true)
    await sessions.launch({ kind: 'agy', cwd: REMOTE_WS, tabId: 'pty-r2' })
    expect(machine.launches[1].program.run).not.toContain(fromPackage)
    expect(machine.launches[1].program.run).toContain(docsFromPackage)
    expect(machine.launches[1].program.run).toContain('"$A/antigravity-cli/skills/koloft"')
  })

  // AGY§26 AGY§31
  it("hands agy the owner's own skills in ~/.gemini/config/skills, which it skips when run on the account's folder: the account's skills.json names that folder by its real path, and agy reads it, each skill folder in it linked from elsewhere and each SKILL.md linked from elsewhere (that file alone) with no ask, here and on a remote machine; with no such folder, or once it is gone, there is neither", async () => {
    fake.agentTools = false
    const skillsList = (): string => path.join(fake.picked!.home, 'config', 'skills.json')
    const allowHere = (): string[] =>
      JSON.parse(
        fs.readFileSync(path.join(fake.picked!.home, 'antigravity-cli', 'settings.json'), 'utf8')
      ).permissions.allow
    await launch()
    expect(fs.existsSync(skillsList())).toBe(false)
    expect(allowHere()).toEqual([snapshotsHere()])

    const real = fs.realpathSync(home)
    const dotfiles = path.join(real, 'dotfiles', 'skills')
    const elsewhere = path.join(real, 'elsewhere', 'linked')
    const stowed = path.join(real, 'stow', 'stowed')
    const bigFolder = path.join(real, 'big')
    for (const dir of [path.join(dotfiles, 'plain'), path.join(dotfiles, 'stowed'), elsewhere])
      fs.mkdirSync(dir, { recursive: true })
    for (const dir of [stowed, bigFolder]) fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(path.join(dotfiles, 'plain', 'SKILL.md'), '---\nname: plain\n---\n')
    fs.writeFileSync(path.join(elsewhere, 'SKILL.md'), '---\nname: linked\n---\n')
    fs.writeFileSync(path.join(stowed, 'SKILL.md'), '---\nname: stowed\n---\n')
    fs.symlinkSync(path.join(stowed, 'SKILL.md'), path.join(dotfiles, 'stowed', 'SKILL.md'))
    fs.symlinkSync(elsewhere, path.join(dotfiles, 'linked'))
    fs.symlinkSync(bigFolder, path.join(dotfiles, 'big'))
    fs.mkdirSync(path.join(gemini, 'config'), { recursive: true })
    fs.symlinkSync(dotfiles, path.join(gemini, 'config', 'skills'))
    await launch()
    expect(JSON.parse(fs.readFileSync(skillsList(), 'utf8'))).toEqual({
      entries: [{ path: dotfiles }]
    })
    expect(allowHere().sort()).toEqual(
      [
        snapshotsHere(),
        `read_file(${dotfiles})`,
        `read_file(${elsewhere})`,
        `read_file(${stowed}/SKILL.md)`
      ].sort()
    )
    fs.unlinkSync(path.join(gemini, 'config', 'skills'))
    await launch()
    expect(fs.existsSync(skillsList())).toBe(false)
    expect(allowHere()).toEqual([snapshotsHere()])

    await sessions.launch({ kind: 'agy', cwd: REMOTE_WS, tabId: 'pty-r' })
    expect(machine.launches[0].program.files['pty-r.skills.json']).toBeUndefined()
    expect(machine.launches[0].program.run).toContain('rm -f "$A/config/skills.json"')
    machine.config = {
      ...machine.config,
      home: '/home/someone',
      ownersSkills: {
        folder: '/home/someone/.gemini/config/skills',
        elsewhere: ['/home/someone/shared/s']
      }
    }
    await sessions.launch({ kind: 'agy', cwd: REMOTE_WS, tabId: 'pty-r2' })
    const { files, run } = machine.launches[1].program
    expect(JSON.parse(files['pty-r2.skills.json'])).toEqual({
      entries: [{ path: '/home/someone/.gemini/config/skills' }]
    })
    expect(run).toContain('mv -f "$T.skills.json" "$A/config/skills.json"')
    expect(JSON.parse(files['pty-r2.settings.json']).permissions.allow).toEqual([
      'read_file(/home/someone/.koloft/playwright-output)',
      'read_file(/home/someone/.gemini/config/skills)',
      'read_file(/home/someone/shared/s)'
    ])
  })

  // AGY§9 AGY§24
  it('refuses to resume a conversation another agy process holds open, and resumes one whose lock nobody holds', async () => {
    storedMember(A)
    const presence = path.join(gemini, 'antigravity-cli', 'presence')
    fs.mkdirSync(presence, { recursive: true })
    fs.writeFileSync(path.join(presence, `${A}.lock`), '')
    fs.writeFileSync(path.join(home, 'lock-holders'), '99998\n')
    await expect(sessions.resume({ sessionId: agySessionKey(A), cwd: repo })).rejects.toThrow(
      /open in another agy window/
    )
    expect(created).toEqual([])
    fs.writeFileSync(path.join(home, 'lock-holders'), '')
    await sessions.resume({ sessionId: agySessionKey(A), cwd: repo })
    expect(created[0].argv).toContain(`--conversation=${A}`)
  })
})

// AGY§21
describe.each([
  { where: 'on this Mac', cwd: () => repo, host: undefined },
  { where: 'on another machine', cwd: () => REMOTE_WS, host: 'devbox' }
])('an Antigravity conversation opened again $where', ({ cwd, host }) => {
  const LISTED: ListedModel[] = [
    { id: 'gemini-4-neon', efforts: ['low', 'medium', 'high', 'xhigh'] },
    { id: 'gemini-4.2-neon', efforts: ['low', 'medium', 'high'] },
    { id: 'gemini-3.8-flash', efforts: ['low', 'medium', 'high'] }
  ]
  type Shown = { id: string; display_name?: string; effort?: string }
  const NEON_HIGH: Shown = { id: 'Gemini 4 Neon (High)', effort: 'high' }
  const NEON_LOW: Shown = { id: 'Gemini 4 Neon (Low)', effort: 'low' }
  const FLASH_LOW: Shown = { id: 'Gemini 3.8 Flash (Low)', effort: 'low' }
  // AGY§43
  const asAgy164Shows = (id: string, { id: label, effort }: Shown): Shown => ({
    id,
    display_name: label,
    effort
  })

  const agyShows = async (tabId: string, conversation: string, models: (Shown | null)[]) => {
    const lines = models.map((model) => ({
      conversation_id: conversation,
      agent_state: 'idle',
      model: model && { display_name: model.id, ...model }
    }))
    if (host) {
      const log = path.join(mirror, `${tabId}.agy.jsonl`)
      fs.appendFileSync(log, lines.map((l) => JSON.stringify(l) + '\n').join(''))
      sessions.mirrorPulled(host)
    } else {
      for (const line of lines) title(tabId, line)
      await hooksTaken(tabId)
    }
    await vi.waitFor(
      () => {
        const shown = sessions.list().find((s) => s.tabId === tabId)
        expect(shown?.nativeSessionId).toBe(conversation)
        expect(sessions['emitTimer']).toBeUndefined()
      },
      { timeout: 3000 }
    )
  }

  const openedAgainOn = async (
    conversation: string,
    asked: { effort?: CronEffort } = {}
  ): Promise<string[]> => {
    await koloftRelaunchedWithWhatItRemembered()
    const { id } = await sessions.resume({
      sessionId: agySessionKey(conversation, host),
      cwd: cwd(),
      ...asked
    })
    const line = host
      ? machine.launches.at(-1)!.program.run.replaceAll("'", '')
      : created.at(-1)!.argv.join(' ')
    expect(line).toContain(`--conversation=${conversation}`)
    await agyShows(id, conversation, [null])
    await sessions.stop(id)
    return [...line.matchAll(/--(?:model|effort) \S+/g)].map(([flag]) => flag)
  }

  const ranOnce = async (
    asked: { model?: string; effort?: CronEffort },
    shown: (Shown | null)[]
  ): Promise<void> => {
    const { id } = await sessions.launch({ kind: 'agy', cwd: cwd(), ...asked })
    await agyShows(id, A, shown)
    await sessions.stop(id)
  }

  it.each<{
    was: string
    asked: { model?: string; effort?: CronEffort }
    shown: (Shown | null)[]
    listed?: () => Promise<ListedModel[] | undefined>
    named: string[]
  }>([
    {
      was: 'opened on Neon at high names the newest Neon its account lists, at high',
      asked: { model: 'gemini-4-neon', effort: 'high' },
      shown: [null, NEON_HIGH],
      named: ['--model gemini-4.2-neon', '--effort high']
    },
    {
      was: 'moved with /model to Flash at low names Flash at low, with no message sent since',
      asked: { model: 'gemini-4-neon', effort: 'high' },
      shown: [NEON_HIGH, FLASH_LOW],
      named: ['--model gemini-3.8-flash', '--effort low']
    },
    {
      was: 'on agy 1.6.4, which shows an id where older ones show the label, moved with /model to Flash at low names Flash at low',
      asked: { model: 'gemini-4-neon', effort: 'high' },
      shown: [
        asAgy164Shows('gemini-4-neon-high', NEON_HIGH),
        asAgy164Shows('gemini-3.8-flash-low', FLASH_LOW)
      ],
      named: ['--model gemini-3.8-flash', '--effort low']
    },
    {
      was: 'moved with /model to another level of the same model names that level',
      asked: { model: 'gemini-4-neon', effort: 'high' },
      shown: [NEON_HIGH, NEON_LOW],
      named: ['--model gemini-4.2-neon', '--effort low']
    },
    {
      was: 'opened with nothing named, then moved with /model to Flash at low, names Flash at low',
      asked: {},
      shown: [NEON_HIGH, FLASH_LOW],
      named: ['--model gemini-3.8-flash', '--effort low']
    },
    {
      was: 'opened with nothing named names nothing, though agy itself renamed the model it runs once its list was in',
      asked: {},
      shown: [null, { id: 'Gemini 4 Neon (Low)' }, { id: 'Gemini Neon (Low)', effort: 'low' }],
      named: []
    },
    {
      was: 'opened at a level the newest of its family does not take names that newest and no level',
      asked: { model: 'gemini-4-neon', effort: 'xhigh' },
      shown: [{ id: 'Gemini 4 Neon (Xhigh)', effort: 'xhigh' }],
      named: ['--model gemini-4.2-neon']
    },
    {
      was: 'whose family its account no longer lists names no model',
      asked: { model: 'gemini-3-carbon' },
      shown: [{ id: 'Gemini 3 Carbon (Medium)', effort: 'medium' }],
      named: []
    },
    {
      was: 'whose account’s model list cannot be read names no model',
      asked: { model: 'gemini-4-neon' },
      shown: [{ id: 'Gemini 4 Neon (Medium)', effort: 'medium' }],
      listed: async () => undefined,
      named: []
    }
  ])('one $was', async ({ asked, shown, listed, named }) => {
    fake.listedModels = listed ?? (async () => LISTED)
    await ranOnce(asked, shown)
    expect(await openedAgainOn(A)).toEqual(named)
  })

  // ADR-0062 AGY§43
  it.runIf(!host).each<{
    was: string
    asSaved: (facts: Record<string, unknown>) => Record<string, unknown>
    shownAfter: Shown
    named: string[]
  }>([
    {
      was: 'whose model nobody picked names nothing, though the Koloft before saved the id agy 1.6.4 shows as what it ran on',
      asSaved: ({ runsOnModel: _notSavedThen, ...facts }) => ({
        ...facts,
        runsOn: 'neon-high high'
      }),
      shownAfter: asAgy164Shows('gemini-4-neon-high', NEON_HIGH),
      named: []
    },
    {
      was: 'moved with /model to Flash at low names Flash at low, though the move is the first thing the new Koloft sees of it',
      asSaved: (facts) => facts,
      shownAfter: asAgy164Shows('gemini-3.8-flash-low', FLASH_LOW),
      named: ['--model gemini-3.8-flash', '--effort low']
    }
  ])('one that ran on while Koloft was updated, $was', async ({ asSaved, shownAfter, named }) => {
    fake.listedModels = async () => LISTED
    const { id } = await sessions.launch({ kind: 'agy', cwd: cwd() })
    await agyShows(id, A, [asAgy164Shows('gemini-4-neon-high', NEON_HIGH)])
    await koloftUpdatedWhileTheTabRanOn(id, asSaved)
    await agyShows(id, A, [shownAfter])
    await sessions.stop(id)
    expect(await openedAgainOn(A)).toEqual(named)
  })

  it('keeps its model and level from one opening to the next, and /clear carries them to the new conversation', async () => {
    fake.listedModels = async () => LISTED
    const { id } = await sessions.launch({
      kind: 'agy',
      cwd: cwd(),
      model: 'gemini-4-neon',
      effort: 'high'
    })
    await agyShows(id, A, [NEON_HIGH])
    await agyShows(id, B, [NEON_HIGH])
    await sessions.stop(id)
    const named = ['--model gemini-4.2-neon', '--effort high']
    expect(await openedAgainOn(B)).toEqual(named)
    expect(await openedAgainOn(B)).toEqual(named)
  })

  it('one opened again with a level named that the newest of its family does not take gets that level and no model', async () => {
    fake.listedModels = async () => LISTED
    await ranOnce({ model: 'gemini-4-neon', effort: 'high' }, [NEON_HIGH])
    expect(await openedAgainOn(A, { effort: 'xhigh' })).toEqual(['--effort xhigh'])
  })

  it.runIf(host)(
    'one still running there, attached to again, leaves what is remembered of it as it was, though the newest of its family does not take its level',
    async () => {
      fake.listedModels = async () => LISTED
      await ranOnce({ model: 'gemini-4-neon', effort: 'xhigh' }, [
        { id: 'Gemini 4 Neon (Xhigh)', effort: 'xhigh' }
      ])
      machine.attach = true
      await openedAgainOn(A)
      expect(ownPicks.of('agy', agySessionKey(A, host))).toEqual({
        model: 'gemini-4-neon',
        effort: 'xhigh'
      })
    }
  )
})

describe('The butler on Antigravity', () => {
  // ADR-0029
  it('asks as the owner’s permission setting says, like any tab, trusts its folder, and is told its role instead of the session guide', async () => {
    fake.agentTools = true
    fake.assist = { role: 'You are the butler.' }
    const { id } = await launch()
    expect(created[0].argv).not.toContain('--dangerously-skip-permissions')
    expect(sessions.trustsFolder(repo)).toBe(true)
    const told = JSON.parse(hook(id, 'SessionStart'))
    expect(told.injectSteps[0].systemMessage.systemMessage).toBe('You are the butler.')
    fake.skipPermissions = true
    await launch()
    expect(created[1].argv).toContain('--dangerously-skip-permissions')
  })

  // ADR-0029
  it('no session runs a tool gate, the butler included', async () => {
    const plain = await launch()
    fake.assist = { role: 'r' }
    const butler = await launch()
    for (const { id } of [plain, butler])
      expect(hook(id, 'PreToolUse', { toolCall: { name: 'invoke_subagent', args: {} } })).toBe('')
  })
})

describe('AgySessions binding (AGY§9 AGY§10 AGY§11)', () => {
  it('answers the status question agy asks at start', async () => {
    const { id } = await launch()
    say(id, osc('?'))
    expect(pty.write).toHaveBeenCalledWith(id, PROGRAM_STATUS_REPLY)
  })

  it('binds the tab to the conversation agy names to its title script, and not to the empty id before the first prompt', async () => {
    const { id } = await launch()
    title(id, { conversation_id: '', agent_state: 'authenticating', model: null })
    say(id, state('idle'))
    expect(sessions.list()).toEqual([])
    title(id, { conversation_id: A })
    title(id, { conversation_id: A, agent_state: 'working' })
    say(id, state('working'))
    expect(sessions.list()[0]).toMatchObject({ sessionId: agySessionKey(A), nativeSessionId: A })
    expect(events('bound')).toHaveLength(1)
  })

  // AGY§5 AGY§8
  it('before its first prompt it tells whether it shows the prompt or a setup screen, and once bound it no longer says so', async () => {
    const { id } = await launch()
    expect(sessions.showsPromptBeforeBind(id)).toBe(false)
    say(id, state('blocked', ':kind=question'))
    expect(sessions.showsPromptBeforeBind(id)).toBe(false)
    say(id, state('idle'))
    expect(sessions.showsPromptBeforeBind(id)).toBe(true)
    title(id, { conversation_id: A })
    say(id, state('working'))
    expect(sessions.showsPromptBeforeBind(id)).toBe(false)
  })

  it('the status frames since the prompt from before the bind count once bound, so a turn that started or ended before it is not lost', async () => {
    const started = (await launch()).id
    say(started, state('idle'))
    say(started, state('working'))
    say(started, state('working'))
    expect(events('prompt')).toHaveLength(0)
    title(started, { conversation_id: A })
    await vi.waitFor(() => expect(sessions.list()[0]?.nativeSessionId).toBe(A), { timeout: 3000 })
    expect(events('prompt')).toHaveLength(1)
    expect(events('stop')).toHaveLength(0)

    const ended = (await launch()).id
    say(ended, state('idle'))
    say(ended, state('working'))
    say(ended, state('done'))
    title(ended, { conversation_id: B })
    await vi.waitFor(() => expect(sessions.list()).toHaveLength(2), { timeout: 3000 })
    expect(events('prompt')).toHaveLength(2)
    expect(events('stop')).toHaveLength(1)
  })

  it('a prompt from before the bind with nothing after it counts as a finished turn once bound, as after a slash command typed first', async () => {
    const { id } = await launch()
    say(id, state('idle'))
    title(id, { conversation_id: A })
    await vi.waitFor(() => expect(sessions.list()[0]?.nativeSessionId).toBe(A), { timeout: 3000 })
    expect(events('stop')).toHaveLength(1)
    expect(events('prompt')).toHaveLength(0)
  })

  it('binds on its own from the title log, without waiting for a status frame', async () => {
    const { id } = await launch()
    title(id, { conversation_id: A })
    await vi.waitFor(() => expect(sessions.list()[0]?.nativeSessionId).toBe(A), { timeout: 3000 })
  })

  it('moves the tab to the new conversation after /clear and drops the old one', async () => {
    const id = await boundTab()
    title(id, { conversation_id: B })
    say(id, state('idle'))
    expect(sessions.list()[0].nativeSessionId).toBe(B)
    expect(sessions.store.getMember(agySessionKey(A))).toBeUndefined()
  })

  // AGY§9
  it('says a /clear started the tab over, so a room follows it even once its first turn is in; a conversation picked with /resume that Koloft has not listed yet is a switch that keeps the one it left', async () => {
    const cleared = await boundTab()
    title(cleared, { conversation_id: B })
    say(cleared, state('idle'))
    expect(events('bound').map((e) => e.type === 'bound' && e.startedOver)).toEqual([
      undefined,
      true
    ])

    const unlisted = '0b9e8d7c-6a5f-4e3d-9c2b-1a0f9e8d7c6b'
    vi.mocked(sessions['deps'].events).mockClear()
    title(cleared, { conversation_id: '' })
    title(cleared, { conversation_id: unlisted })
    say(cleared, state('idle'))
    expect(events('bound')).toEqual([{ type: 'bound', key: agySessionKey(unlisted) }])
    expect(sessions.store.getMember(agySessionKey(B))).toBeDefined()

    const afterAClosedPicker = '5d4c3b2a-1f0e-4d9c-8b7a-6f5e4d3c2b1a'
    vi.mocked(sessions['deps'].events).mockClear()
    title(cleared, { conversation_id: '' })
    title(cleared, { conversation_id: unlisted })
    title(cleared, { conversation_id: afterAClosedPicker })
    say(cleared, state('idle'))
    expect(events('bound')).toEqual([
      { type: 'bound', key: agySessionKey(afterAClosedPicker), startedOver: true }
    ])
  })

  it("skips a line that names an id agy never makes, written into the tab's log by a program that inherited the tab's env, and still takes the lines after it", async () => {
    const id = await boundTab()
    title(id, { conversation_id: 'abc-123' })
    hook(id, 'Stop', { conversationId: 'abc-123' })
    title(id, { conversation_id: B })
    say(id, state('idle'))
    expect(sessions.list()[0].nativeSessionId).toBe(B)
    expect(sessions.store.getMember(agySessionKey(A))).toBeUndefined()
  })

  // AGY§8 AGY§19
  it("the tab's Scratchpad is agy's own folder for the conversation it holds, under the account folder agy runs with, so it is the very path agy writes its plans to, and follows the tab to the next conversation after /clear", async () => {
    const id = await boundTab()
    const brain = path.join(fake.picked!.home, 'antigravity-cli', 'brain')
    expect(sessions.list()[0].scratchpadDir).toBe(path.join(brain, A))
    title(id, { conversation_id: B })
    say(id, state('idle'))
    expect(sessions.list()[0].scratchpadDir).toBe(path.join(brain, B))
  })

  it('moves the tab to a stored conversation picked with /resume inside agy, and keeps the one it left', async () => {
    writeSummaries(gemini, [
      {
        conversation_id: B,
        title: 'Old work',
        workspace_uris: JSON.stringify([pathToFileURL(repo).href]),
        last_modified_time: '2026-10-15 08:00:00+00:00'
      }
    ])
    const id = await boundTab()
    await sessions.refreshHistory()
    title(id, { conversation_id: B })
    say(id, state('idle'))
    expect(sessions.list()[0]).toMatchObject({ nativeSessionId: B, title: 'Old work' })
    expect(sessions.store.getMember(agySessionKey(A))).toBeDefined()
  })

  it('keeps foreign unparented conversation hooks isolated while attributing child subagent hooks to background without polluting main files or lastTool', async () => {
    const id = await boundTab()
    const foreign = path.join(repo, 'foreign.md')
    fs.writeFileSync(foreign, 'x\n')
    hook(id, 'PostToolUse', {
      conversationId: CHILD,
      toolCall: { name: 'write_to_file', args: { TargetFile: foreign } }
    })
    hook(id, 'Stop', { conversationId: CHILD, fullyIdle: false })
    await hooksTaken(id)
    const mine = path.join(repo, 'mine.md')
    fs.writeFileSync(mine, 'x\n')
    hook(id, 'PostToolUse', { toolCall: { name: 'write_to_file', args: { TargetFile: mine } } })
    await vi.waitFor(() => expect(sessions.list()[0].files).toHaveLength(1))
    expect(sessions.list()[0]).toMatchObject({ nativeSessionId: A, files: [{ src: mine }] })
    expect(sessions.list()[0].background).toBeUndefined()

    const childFile = path.join(repo, 'sub.md')
    fs.writeFileSync(childFile, 'y\n')
    hook(id, 'PreToolUse', { toolCall: { name: 'edit_file', args: { Path: mine } } })
    hook(id, 'PreToolUse', {
      stepIdx: 3,
      toolCall: {
        name: 'invoke_subagent',
        args: { Subagents: [{ TypeName: 'research', Role: 'Explore auth', Prompt: 'Inspect' }] }
      }
    })
    hook(id, 'SessionStart', { conversationId: CHILD, parentConversationId: A })
    hook(id, 'PreInvocation', { conversationId: CHILD, parentConversationId: A, invocationNum: 0 })
    hook(id, 'PreToolUse', {
      conversationId: CHILD,
      parentConversationId: A,
      toolCall: { name: 'run_command', args: { CommandLine: 'echo child' } }
    })
    hook(id, 'PostToolUse', {
      conversationId: CHILD,
      parentConversationId: A,
      toolCall: { name: 'write_file', args: { Path: childFile, Content: 'y\n' } }
    })
    await vi.waitFor(() =>
      expect(sessions.list()[0].background).toEqual([
        { id: CHILD, kind: 'agent', label: 'research: Explore auth', state: 'working' }
      ])
    )
    expect(sessions.list()[0].files).toHaveLength(1)
    expect(sessions.list()[0].files).toMatchObject([{ src: mine, access: 'wrote' }])
    expect(sessions.list()[0].lastAction).toBe('Wrote mine.md')
    hook(id, 'Stop', { conversationId: CHILD, parentConversationId: A, fullyIdle: true })
    await vi.waitFor(() => expect(sessions.list()[0].background).toBeUndefined())
  })
})

const NO_PROBES = {} as ResumeProbes

const backendHere = (): ReturnType<typeof agyBackend> =>
  agyBackend(
    sessions,
    NO_PROBES,
    () => NO_PROBES,
    () => false
  )

function asksToldToWhoeverShowsThem(id: string): string[] {
  const told: string[] = []
  const stopListening = backendHere().listenToAsks({
    gone: () => {},
    changed: () => {},
    asked: (tabId, { what }) =>
      void (tabId === id && told.push('command' in what ? what.command! : what.kind))
  })
  onTestFinished(() => stopListening())
  return told
}

function answerFromOutside(
  id: string,
  reply: string,
  askId?: string,
  ownerPressedAKeyAt = 0
): Promise<AnswerOutcome> {
  return backendHere().answer(id, askId, reply, {
    status: () => runtime.statusOf(id),
    awaitsInput: () => runtime.awaitsInput(id),
    turnOver: () => runtime.turnOver(id),
    type: async (keys) => expect.unreachable(`keys were pressed: ${JSON.stringify(keys)}`),
    ownerTouchedSince: (at) => ownerPressedAKeyAt >= at,
    answered: () => {},
    goingIn: () => {}
  })
}

const askSeenByAnotherSession = (id: string): Promise<PendingAsk | undefined> =>
  backendHere().pendingAsk(id, {
    status: () => runtime.statusOf(id),
    awaitsInput: () => runtime.awaitsInput(id)
  })

const LOOKED_AND_SAW_NO_ASK = ''

function noKeyWasPressed(): void {
  expect(pty.write).not.toHaveBeenCalled()
}

const allows = (stepIndex: number, cascadeId = A, trajectoryId = 't9'): unknown => ({
  cascadeId,
  interaction: { trajectoryId, stepIndex, permission: { allow: true } }
})
const picksGreen = (question: string, stepIndex: number): unknown => ({
  cascadeId: A,
  interaction: {
    trajectoryId: 't9',
    stepIndex,
    askQuestion: { responses: [{ question, selectedOptionIds: ['g'] }] }
  }
})

const KEYS_AROUND_A_QUESTION_THAT_WAITS_SINCE_13 = [
  {
    pressed: 'before the question began to wait, as the yes to the command before it was',
    keyAt: '12',
    outcome: { taken: 'now' }
  },
  {
    pressed: 'once the question waited',
    keyAt: '14',
    outcome: { refused: 'started-in-the-terminal' }
  }
]

describe('answering what agy asks (AGY§14 AGY§16 AGY§19)', () => {
  const waitingStep = (requestedInteraction: unknown, doneBefore = 1): unknown => ({
    trajectoryId: 't9',
    steps: [
      { userInput: { userConfig: { plannerConfig: { planModel: 'M36' } } } },
      ...Array<unknown>(doneBefore).fill({ status: 'CORTEX_STEP_STATUS_DONE' }),
      { status: 'CORTEX_STEP_STATUS_WAITING', requestedInteraction }
    ]
  })
  const blockedOn = (command: string): string =>
    state('blocked', `:kind=permission:msg=${b64(`Approve RunCommand: ${command}`)}`)
  const callsToRun = async (id: string, ...commands: string[]): Promise<void> => {
    for (const c of commands) hook(id, 'PreToolUse', { toolCall: command(c) })
    await hooksTaken(id)
  }
  const askNamed = async (id: string, command: string, notThisAsk?: string): Promise<string> => {
    await vi.waitFor(
      () => {
        expect(sessions.openApproval(id)).toMatchObject({ command })
        expect(sessions.openApproval(id)!.id).not.toBe(notThisAsk)
      },
      { timeout: 5000 }
    )
    return String(sessions.openApproval(id)!.id)
  }

  // AGY§10 AGY§16
  it('of two commands waiting at once, the one named is the one in the box on the screen, though the other one’s hook came last; a yes reaches exactly that one, and the other is then named and answered in its turn', async () => {
    fake.apiAnswers = true
    fake.trajectory = trajectoryOf(
      't9',
      waits('10.1', toRun('touch a')),
      waits('10.2', toRun('touch b'))
    )
    const id = await boundTab()
    await callsToRun(id, 'touch a')
    say(id, blockedOn('touch a'))
    await callsToRun(id, 'touch b')
    const first = await askNamed(id, 'touch a')
    expect(await answerFromOutside(id, 'yes', first)).toEqual({ taken: 'now' })
    expect(sent('HandleCascadeUserInteraction')).toEqual([allows(1)])

    fake.trajectory = trajectoryOf(
      't9',
      waitedAndRan('10.1', '20', toRun('touch a')),
      waits('10.2', toRun('touch b'))
    )
    say(id, state('working'))
    say(id, blockedOn('touch b'))
    const second = await askNamed(id, 'touch b')
    expect(await answerFromOutside(id, 'no', second)).toEqual({ taken: 'now' })
    expect(sent('HandleCascadeUserInteraction')).toEqual([
      allows(1),
      {
        cascadeId: A,
        interaction: { trajectoryId: 't9', stepIndex: 2, permission: { allow: false } }
      }
    ])
    noKeyWasPressed()
  })

  // AGY§10
  it('of two commands that began to wait at almost the same moment, the one named and answered is the one in the box on that tab’s screen, though the other began to wait a hair before it', async () => {
    fake.apiAnswers = true
    fake.trajectory = trajectoryOf(
      't9',
      waits('10.0002', toRun('touch a')),
      waits('10.0001', toRun('touch b'))
    )
    const id = await boundTab()
    fake.screenOf[id] = boxToRun('touch a')
    say(id, state('blocked', ':kind=permission'))
    const ask = await askNamed(id, 'touch a')
    expect(await answerFromOutside(id, 'yes', ask)).toEqual({ taken: 'now' })
    expect(sent('HandleCascadeUserInteraction')).toEqual([allows(1)])
  })

  // AGY§10
  it.each(['in the terminal', 'from outside'])(
    'the same command asked twice at once is two asks: once the first is answered %s, the second is named and can be answered, though agy sends no new status frame for it, and after an answer from outside no line of any kind',
    async (answered) => {
      fake.apiAnswers = true
      const again = toRun('npm test')
      fake.trajectory = trajectoryOf('t9', waits('10.1', again), waits('10.2', again))
      const id = await boundTab()
      const told = asksToldToWhoeverShowsThem(id)
      await callsToRun(id, 'npm test', 'npm test')
      say(id, blockedOn('npm test'))
      const first = await askNamed(id, 'npm test')
      if (answered === 'from outside')
        expect(await answerFromOutside(id, 'yes', first)).toEqual({ taken: 'now' })
      const sentForTheFirst = sent('HandleCascadeUserInteraction').length
      fake.trajectory = trajectoryOf('t9', waitedAndRan('10.1', '20', again), waits('10.2', again))
      if (answered === 'in the terminal') hook(id, 'PostToolUse', { toolCall: command('npm test') })

      const second = await askNamed(id, 'npm test', first)
      expect(told).toEqual(['npm test', 'npm test'])
      expect(await answerFromOutside(id, 'yes', second)).toEqual({ taken: 'now' })
      expect(sent('HandleCascadeUserInteraction').slice(sentForTheFirst)).toEqual([allows(2)])
      noKeyWasPressed()
    }
  )

  // AGY§10 AGY§16
  it('a yes from a session that looked before the box of an ask was told of by the status, and that comes once the owner answered it and the next one is up, runs nothing; the next stays named and takes its own yes', async () => {
    fake.apiAnswers = true
    fake.trajectory = trajectoryOf('t9', waits('10', toRun('touch b')))
    const id = await boundTab()
    say(id, state('working'))
    const seen = (await askSeenByAnotherSession(id))?.id ?? LOOKED_AND_SAW_NO_ASK
    fake.trajectory = trajectoryOf(
      't9',
      waitedAndRan('10', '20', toRun('touch b')),
      waits('21', toRun('touch c'))
    )
    say(id, blockedOn('touch c'))
    const next = await askNamed(id, 'touch c')
    for (const late of [seen, LOOKED_AND_SAW_NO_ASK])
      expect(await answerFromOutside(id, 'yes', late)).toEqual({ refused: 'not-this-ask' })
    expect(sent('HandleCascadeUserInteraction')).toEqual([])
    expect(await answerFromOutside(id, 'yes', next)).toEqual({ taken: 'now' })
    expect(sent('HandleCascadeUserInteraction')).toEqual([allows(2)])
    noKeyWasPressed()
  })

  // AGY§16
  it.each(['never answered', 'answered from outside'])(
    'a step number agy uses again after the owner cut the conversation back is a new ask, the old one %s: a late yes for the old command runs nothing, and the new one is named and takes its own yes',
    async (theOldOne) => {
      fake.apiAnswers = true
      fake.trajectory = trajectoryOf('t9', waits('10', toRun('ls')))
      const id = await boundTab()
      say(id, blockedOn('ls'))
      const old = await askNamed(id, 'ls')
      if (theOldOne === 'answered from outside')
        expect(await answerFromOutside(id, 'yes', old)).toEqual({ taken: 'now' })
      const sentForTheOldOne = sent('HandleCascadeUserInteraction').length

      say(id, state('idle'))
      fake.trajectory = trajectoryOf('t9', waits('40', toRun('rm -rf dist')))
      say(id, state('working'))
      say(id, blockedOn('rm -rf dist'))
      const renewed = await askNamed(id, 'rm -rf dist')
      expect(await answerFromOutside(id, 'yes', old)).toEqual({ refused: 'not-this-ask' })
      expect(sent('HandleCascadeUserInteraction')).toHaveLength(sentForTheOldOne)
      expect(await answerFromOutside(id, 'yes', renewed)).toEqual({ taken: 'now' })
      expect(sent('HandleCascadeUserInteraction').at(-1)).toEqual(allows(1))
      noKeyWasPressed()
    }
  )

  // AGY§10
  it("while agy waits for a sign-in, the tab's log lines make Koloft read no ask", async () => {
    fake.apiAnswers = true
    fake.trajectory = trajectoryOf('t9', waits('10', toRun('ls')))
    const id = await boundTab()
    title(id, { conversation_id: B })
    say(id, state('idle'))
    expect(sessions.list()[0]?.nativeSessionId).toBe(B)
    say(id, state('blocked', ':kind=auth'))
    title(id, { conversation_id: B, agent_state: 'working' })
    await hooksTaken(id)
    await answerFromOutside(id, 'yes', 'an ask Koloft would read first')
    expect(sent('GetCascadeTrajectory')).not.toContainEqual({ cascadeId: B })
    expect(sessions.openApproval(id)).toBeUndefined()
  })

  // AGY§9 AGY§10
  it("the first ask of a new conversation begun with /clear is named, though Koloft was still reading the old conversation's ask", async () => {
    fake.apiAnswers = true
    fake.trajectoryHeldUntil = new Promise((resolve) => (fake.letTheTrajectoryGo = resolve))
    fake.trajectoriesOf = {
      [A]: trajectoryOf('t9', waits('10', toRun('ls'))),
      [B]: trajectoryOf('t-new', waits('30', toRun('npm test')))
    }
    const id = await boundTab()
    const told = asksToldToWhoeverShowsThem(id)
    say(id, blockedOn('ls'))
    await vi.waitFor(() => expect(sent('GetCascadeTrajectory')).toContainEqual({ cascadeId: A }))
    title(id, { conversation_id: B })
    say(id, state('idle'))
    say(id, state('working'))
    say(id, blockedOn('npm test'))
    fake.letTheTrajectoryGo()
    const ask = await askNamed(id, 'npm test')
    expect(told).toEqual(['npm test'])
    expect(await answerFromOutside(id, 'yes', ask)).toEqual({ taken: 'now' })
    expect(sent('HandleCascadeUserInteraction')).toEqual([allows(1, B, 't-new')])
  })

  // AGY§10 AGY§14
  it.each(KEYS_AROUND_A_QUESTION_THAT_WAITS_SINCE_13)(
    'a question that follows a command in one reply, with a key the owner pressed $pressed: only a key for the question leaves it to its terminal',
    async ({ keyAt, outcome }) => {
      fake.apiAnswers = true
      fake.trajectory = trajectoryOf(
        't9',
        waitedAndRan('10', '12', toRun('ls')),
        waits('13', toPickAColour('Which colour?'))
      )
      const id = await boundTab()
      say(id, state('blocked', `:kind=question:msg=${b64('Which colour?')}`))
      await vi.waitFor(() => expect(sessions.openQuestion(id)).toBeDefined())
      const ask = String(sessions.openQuestion(id)!.id)
      expect(await answerFromOutside(id, 'Green', ask, momentOf(keyAt))).toEqual(outcome)
      expect(sent('HandleCascadeUserInteraction')).toEqual(
        'taken' in outcome ? [picksGreen('Which colour?', 2)] : []
      )
      noKeyWasPressed()
    }
  )

  // AGY§16
  it.each(['has named the next ask', 'still reads the next ask', 'has not noticed yet'])(
    'a late yes meant for an ask already answered in the terminal runs nothing when Koloft %s: it is refused as no longer open, and the next ask is named, waits, and takes its own yes',
    async (koloft) => {
      fake.apiAnswers = true
      fake.refusesInteraction = (step) =>
        step === 1 ? 'input not registered for step 1' : undefined
      fake.trajectory = trajectoryOf(
        't9',
        waits('10.1', toRun('ls')),
        waits('10.2', toRun('rm -rf dist'))
      )
      const id = await boundTab()
      say(id, blockedOn('ls'))
      const first = await askNamed(id, 'ls')
      fake.trajectory = trajectoryOf(
        't9',
        waitedAndRan('10.1', '20', toRun('ls')),
        waits('10.2', toRun('rm -rf dist'))
      )
      if (koloft !== 'has not noticed yet') {
        say(id, state('working'))
        say(id, blockedOn('rm -rf dist'))
      }
      if (koloft === 'has named the next ask') await askNamed(id, 'rm -rf dist')

      expect(await answerFromOutside(id, 'yes', first)).toEqual({ refused: 'not-this-ask' })
      const refusedByAgy = koloft === 'has not noticed yet' ? [allows(1)] : []
      expect(sent('HandleCascadeUserInteraction')).toEqual(refusedByAgy)
      const second = await askNamed(id, 'rm -rf dist')
      expect(await answerFromOutside(id, 'yes', second)).toEqual({ taken: 'now' })
      expect(sent('HandleCascadeUserInteraction')).toEqual([...refusedByAgy, allows(2)])
      noKeyWasPressed()
    }
  )

  // AGY§14
  it("while agy's API cannot be reached or refuses an answer, the answer is refused as one only its terminal can take, no key is pressed, and the ask stays open and named; once the API takes answers again, so does the ask", async () => {
    fake.apiAnswers = true
    fake.trajectory = waitingStep(toRun('npm test'))
    const id = await boundTab()
    say(id, blockedOn('npm test'))
    const ask = await askNamed(id, 'npm test')
    const refused = { refused: 'only-in-the-terminal' }

    fake.apiAnswers = false
    expect(await answerFromOutside(id, 'yes', ask)).toEqual(refused)
    expect(sessions.openApproval(id)).toMatchObject({ id: ask, command: 'npm test' })
    fake.apiAnswers = true
    fake.refusesInteraction = () => 'not now'
    expect(await answerFromOutside(id, 'use pnpm instead', ask)).toEqual(refused)
    expect(sessions.openApproval(id)).toMatchObject({ id: ask, command: 'npm test' })
    noKeyWasPressed()

    fake.refusesInteraction = undefined
    expect(await answerFromOutside(id, 'yes', ask)).toEqual({ taken: 'now' })
    noKeyWasPressed()
  }, 20_000)

  // AGY§14 AGY§16
  it.each([
    { names: 'names its ask', agy: 'hangs up' as const, refused: 'not-this-ask' },
    { names: 'names its ask', agy: 'never answers' as const, refused: 'not-this-ask' },
    { names: 'names no ask', agy: 'hangs up' as const, refused: 'only-in-the-terminal' }
  ])(
    'a yes that $names and that agy takes, but then $agy, is not sent a second time and does not run the next command, which is then named',
    async ({ names, agy, refused }) => {
      fake.apiAnswers = true
      const [one, next] = [toRun('ls'), toRun('rm -rf dist')]
      fake.trajectory = trajectoryOf('t9', waits('10.1', one), waits('10.2', next))
      const id = await boundTab()
      say(id, blockedOn('ls'))
      const ask = await askNamed(id, 'ls')
      fake.takesInteractionThenLosesItsReply = () => {
        fake.trajectory = trajectoryOf('t9', waitedAndRan('10.1', '20', one), waits('10.2', next))
        return agy
      }
      const outcome = await answerFromOutside(
        id,
        'yes',
        names === 'names its ask' ? ask : undefined
      )
      expect(outcome).toEqual({ refused })
      await askNamed(id, 'rm -rf dist')
      expect(sent('HandleCascadeUserInteraction')).toEqual([allows(1)])
      noKeyWasPressed()
    },
    40_000
  )

  // AGY§14
  it("a question whose answer agy's API refuses is left to its terminal too: no key is pressed, and it stays open and named", async () => {
    fake.apiAnswers = true
    fake.refusesInteraction = () => 'not now'
    fake.trajectory = waitingStep({
      askQuestion: {
        questions: [{ question: 'Which fruit?', options: [{ id: 'a', text: 'Kiwi' }] }]
      }
    })
    const id = await boundTab()
    say(id, state('blocked', `:kind=question:msg=${b64('Which fruit?')}`))
    await vi.waitFor(() => expect(sessions.openQuestion(id)).toBeDefined())
    const ask = String(sessions.openQuestion(id)!.id)
    for (const reply of ['1', 'A ripe mango', 'no'])
      expect(await answerFromOutside(id, reply, ask)).toEqual({ refused: 'only-in-the-terminal' })
    expect(sessions.openQuestion(id)).toMatchObject({
      id: ask,
      questions: [{ question: 'Which fruit?' }]
    })
    noKeyWasPressed()
  })

  // AGY§14
  it.each(['permission', 'question'])(
    "a yes to an ask of the %s kind that Koloft could never read, as agy's API was never reachable, is refused as one only its terminal can take, with no key pressed",
    async (kind) => {
      const id = await boundTab()
      say(id, state('blocked', `:kind=${kind}:msg=${b64('Approve RunCommand: npm test')}`))
      expect(await answerFromOutside(id, 'yes')).toEqual({ refused: 'only-in-the-terminal' })
      noKeyWasPressed()
    },
    20_000
  )

  // AGY§10
  it("an ask is named though agy's API lists it only a moment after its status frame, and with no second frame", async () => {
    fake.apiAnswers = true
    fake.trajectory = trajectoryOf('t9', isNotAskedYet(toRun('npm test')))
    const id = await boundTab()
    say(id, blockedOn('npm test'))
    await vi.waitFor(() => expect(sent('GetCascadeTrajectory')).not.toHaveLength(0))
    fake.trajectory = trajectoryOf('t9', waits('10', toRun('npm test')))
    await askNamed(id, 'npm test')
  })

  // AGY§10
  it("a blocked status frame that comes twice for one ask neither makes it a new ask nor, after its yes, brings it back while agy's API still lists it", async () => {
    fake.apiAnswers = true
    fake.trajectory = trajectoryOf('t9', waits('10', toRun('npm test')))
    const id = await boundTab()
    const reads = (): number => sent('GetCascadeTrajectory').length
    say(id, blockedOn('npm test'))
    const ask = await askNamed(id, 'npm test')
    const before = reads()
    say(id, blockedOn('npm test'))
    await vi.waitFor(() => expect(reads()).toBeGreaterThan(before))
    await vi.waitFor(() => expect(sessions['runs'].get(id)?.readingAsk).toBeUndefined())
    expect(sessions.openApproval(id)?.id).toBe(ask)

    expect(await answerFromOutside(id, 'yes', ask)).toEqual({ taken: 'now' })
    const afterTheYes = reads()
    say(id, blockedOn('npm test'))
    await vi.waitFor(() => expect(reads()).toBeGreaterThan(afterTheYes))
    expect(sessions.openApproval(id)).toBeUndefined()
  })

  // AGY§10 AGY§16
  it("when only a subagent waits, its ask is named and answered in the subagent's own conversation; when the main agent asks too, the main agent's box is what shows; no key is pressed for either", async () => {
    fake.apiAnswers = true
    fake.trajectoriesOf = {
      [A]: trajectoryOf('t9', neverAsked()),
      [CHILD]: trajectoryOf('t-child', neverAsked(), waits('10', toRun('curl example.com')))
    }
    const id = await boundTab()
    say(id, state('working'))
    hook(id, 'PreToolUse', {
      stepIdx: 1,
      toolCall: {
        name: 'invoke_subagent',
        args: { Subagents: [{ TypeName: 'research', Role: 'Reader' }] }
      }
    })
    hook(id, 'SessionStart', { conversationId: CHILD, parentConversationId: A })
    await hooksTaken(id)
    say(id, state('blocked', `:kind=permission:msg=${b64('Approve subagent action')}`))
    const childs = await askNamed(id, 'curl example.com')

    fake.trajectoriesOf[A] = trajectoryOf('t9', neverAsked(), waits('30', toRun('npm test')))
    say(id, blockedOn('npm test'))
    const mains = await askNamed(id, 'npm test')
    expect(await answerFromOutside(id, 'yes', childs)).toEqual({ refused: 'not-this-ask' })
    expect(await answerFromOutside(id, 'yes', mains)).toEqual({ taken: 'now' })
    expect(sent('HandleCascadeUserInteraction')).toEqual([allows(2)])

    fake.trajectoriesOf[A] = trajectoryOf(
      't9',
      neverAsked(),
      waitedAndRan('30', '40', toRun('npm test'))
    )
    say(id, state('blocked', `:kind=permission:msg=${b64('Approve subagent action')}`))
    await askNamed(id, 'curl example.com')
    expect(await answerFromOutside(id, 'yes', childs)).toEqual({ taken: 'now' })
    expect(sent('HandleCascadeUserInteraction')).toEqual([allows(2), allows(2, CHILD, 't-child')])
    noKeyWasPressed()
  })

  // AGY§26
  it('names the MCP server, tool and arguments of an ask to use one, from the call that waits, not from the hook that came last', async () => {
    fake.apiAnswers = true
    const args = { url: 'https://example.com/a?b=1', count: 3 }
    fake.trajectory = trajectoryOf(
      't9',
      waits(
        '10',
        { permission: { resource: { action: 'mcp', target: 'probe/ping' } } },
        toolCall('call_mcp_tool', { ServerName: 'probe', ToolName: 'ping', Arguments: args })
      )
    )
    const id = await boundTab()
    await callsToRun(id, 'ls')
    say(id, state('blocked', `:kind=permission:msg=${b64('Approve McpTool: probe/ping')}`))
    await vi.waitFor(() =>
      expect(sessions.openApproval(id)).toMatchObject({
        tool: { name: 'probe/ping', nameWithoutItsServer: 'ping' },
        input: JSON.stringify(args)
      })
    )
    expect(sessions.openApproval(id)?.command).toBeUndefined()
  })

  // AGY§26
  it.each([
    { action: 'read_file', names: { read: true }, reply: 'no' },
    { action: 'write_file', names: {}, reply: '不要' }
  ])('names the file of a $action ask, and declines it with no key pressed', async (ask) => {
    fake.apiAnswers = true
    const file = '/elsewhere/outside.txt'
    fake.trajectory = waitingStep({
      permission: { resource: { action: ask.action, target: file } }
    })
    const id = await boundTab()
    say(id, state('blocked', `:kind=permission:msg=${b64(`Approve ReadFile: Read: ${file}`)}`))
    await vi.waitFor(() =>
      expect(sessions.openApproval(id)).toEqual({
        id: expect.any(String),
        command: file,
        file,
        ...ask.names
      })
    )
    expect(await sessions.answer(id, ask.reply)).toEqual({ taken: 'now' })
    expect(sent('HandleCascadeUserInteraction')).toEqual([
      {
        cascadeId: A,
        interaction: { trajectoryId: 't9', stepIndex: 2, permission: { allow: false } }
      }
    ])
    noKeyWasPressed()
  })

  // AGY§14
  it("other words to an approval go through agy's API as a no that carries them, taken at once with no key pressed and nothing left to say after", async () => {
    fake.apiAnswers = true
    fake.trajectory = waitingStep(toRun('npm i'))
    const id = await boundTab()
    say(id, blockedOn('npm i'))
    await askNamed(id, 'npm i')
    expect(await sessions.answer(id, ' use pnpm instead ')).toEqual({ taken: 'now' })
    expect(sent('HandleCascadeUserInteraction')).toEqual([
      {
        cascadeId: A,
        interaction: {
          trajectoryId: 't9',
          stepIndex: 2,
          permission: { allow: false, userDenyInstruction: 'use pnpm instead' }
        }
      }
    ])
    noKeyWasPressed()
  })

  it("answers each question of an ask through the API, a picked option by its id and the owner's own words as a write-in", async () => {
    fake.apiAnswers = true
    fake.trajectory = waitingStep({
      askQuestion: {
        questions: [
          {
            question: 'Which fruit?',
            options: [
              { id: 'a', text: 'Apple' },
              { id: 'b', text: 'Banana' }
            ]
          },
          { question: 'Which size?', options: [{ id: 's', text: 'Small' }] }
        ]
      }
    })
    const id = await boundTab()
    say(id, state('blocked', `:kind=question:msg=${b64('Which fruit?')}`))
    await vi.waitFor(() =>
      expect(sessions.openQuestion(id)?.questions).toEqual([
        {
          question: 'Which fruit?',
          options: [{ label: 'Apple' }, { label: 'Banana' }],
          takesOwnWords: true,
          picksSeveral: false
        },
        {
          question: 'Which size?',
          options: [{ label: 'Small' }],
          takesOwnWords: true,
          picksSeveral: false
        }
      ])
    )
    expect(await sessions.answer(id, 'banana')).toBe(false)
    expect(sent('HandleCascadeUserInteraction')).toEqual([])
    expect(await sessions.answer(id, 'banana\nMedium, please')).toEqual({ taken: 'now' })
    expect(sent('HandleCascadeUserInteraction')).toEqual([
      {
        cascadeId: A,
        interaction: {
          trajectoryId: 't9',
          stepIndex: 2,
          askQuestion: {
            responses: [
              { question: 'Which fruit?', selectedOptionIds: ['b'] },
              { question: 'Which size?', writeInResponse: 'Medium, please' }
            ]
          }
        }
      }
    ])
    noKeyWasPressed()
  })

  it('a question answered through the API keeps the next ask that came while the answer was on its way', async () => {
    fake.apiAnswers = true
    fake.trajectory = waitingStep({
      askQuestion: {
        questions: [{ question: 'Which fruit?', options: [{ id: 'a', text: 'Apple' }] }]
      }
    })
    const id = await boundTab()
    say(id, state('blocked', `:kind=question:msg=${b64('Which fruit?')}`))
    await vi.waitFor(() => expect(sessions.openQuestion(id)).toBeDefined())
    let letTheAnswerIn!: () => void
    fake.interactionHeldUntil = new Promise((resolve) => (letTheAnswerIn = resolve))
    const answering = sessions.answer(id, '1')
    await vi.waitFor(() => expect(sent('HandleCascadeUserInteraction')).toHaveLength(1))
    const oneStepLater = 2
    fake.trajectory = waitingStep(
      {
        askQuestion: {
          questions: [{ question: 'Which size?', options: [{ id: 's', text: 'Small' }] }]
        }
      },
      oneStepLater
    )
    say(id, state('working'))
    say(id, state('blocked', `:kind=question:msg=${b64('Which size?')}`))
    await vi.waitFor(() =>
      expect(sessions.openQuestion(id)?.questions[0].question).toBe('Which size?')
    )
    letTheAnswerIn()
    expect(await answering).toEqual({ taken: 'now' })
    expect(sessions.openQuestion(id)?.questions[0].question).toBe('Which size?')
  })

  it.each([
    {
      what: 'a command',
      kind: 'permission',
      asked: toRun('npm test'),
      reply: 'yes',
      reaches: allows(1)
    },
    {
      what: 'a question',
      kind: 'question',
      asked: toPickAColour('Which colour?'),
      reply: 'Green',
      reaches: picksGreen('Which colour?', 1)
    }
  ])(
    'while Koloft still reads that $what is asked, an answer that names no ask reaches nothing and is left to the terminal, and one that names the ask waits for that read and reaches it',
    async ({ kind, asked, reply, reaches }) => {
      fake.apiAnswers = true
      fake.trajectory = trajectoryOf('t9', waits('10', asked))
      const id = await boundTab()
      const itAsks = state('blocked', `:kind=${kind}`)
      say(id, itAsks)
      await vi.waitFor(() => expect(sessions.openAsk(id)).toBeDefined())
      const ask = String(sessions.openAsk(id)!.id)
      const readsBefore = sent('GetCascadeTrajectory').length
      fake.trajectoryHeldUntil = new Promise((resolve) => (fake.letTheTrajectoryGo = resolve))
      say(id, state('working'))
      say(id, itAsks)
      await vi.waitFor(() =>
        expect(sent('GetCascadeTrajectory').length).toBeGreaterThan(readsBefore)
      )
      expect(await answerFromOutside(id, reply)).toEqual({ refused: 'only-in-the-terminal' })
      expect(sent('HandleCascadeUserInteraction')).toEqual([])

      const namesIt = answerFromOutside(id, reply, ask)
      fake.letTheTrajectoryGo()
      expect(await namesIt).toEqual({ taken: 'now' })
      expect(sent('HandleCascadeUserInteraction')).toEqual([reaches])
      noKeyWasPressed()
    }
  )

  // AGY§14
  it.each([
    { reply: 'banana, 1', sent: { selectedOptionIds: ['a', 'b'] } },
    { reply: 'cherry, dark', sent: { selectedOptionIds: ['c'] } },
    { reply: 'A ripe mango', sent: { writeInResponse: 'A ripe mango' } }
  ])(
    'holds a question that takes several picks open as one; its answer "$reply" goes as the ids of every option it names, a comma inside a name or not, or else as own words',
    async ({ reply, sent: said }) => {
      fake.apiAnswers = true
      fake.trajectory = waitingStep({
        askQuestion: {
          questions: [
            {
              question: 'Which fruits?',
              options: [
                { id: 'a', text: 'Apple' },
                { id: 'b', text: 'Banana' },
                { id: 'c', text: 'Cherry, dark' }
              ],
              isMultiSelect: true
            }
          ]
        }
      })
      const id = await boundTab()
      say(id, state('blocked', `:kind=question:msg=${b64('Which fruits?')}`))
      await vi.waitFor(() =>
        expect(sessions.openQuestion(id)?.questions).toEqual([
          {
            question: 'Which fruits?',
            options: [{ label: 'Apple' }, { label: 'Banana' }, { label: 'Cherry, dark' }],
            takesOwnWords: true,
            picksSeveral: true
          }
        ])
      )
      expect(await sessions.answer(id, reply)).toEqual({ taken: 'now' })
      expect(sent('HandleCascadeUserInteraction')).toEqual([
        {
          cascadeId: A,
          interaction: {
            trajectoryId: 't9',
            stepIndex: 2,
            askQuestion: { responses: [{ question: 'Which fruits?', ...said }] }
          }
        }
      ])
      noKeyWasPressed()
    }
  )

  it('a plan waiting for review carries its own text, and approving it sends agy "[Approved] <plan>" through its API, with the conversation\'s own settings', async () => {
    fake.apiAnswers = true
    fake.trajectory = waitingStep({})
    const brain = path.join(gemini, 'antigravity-cli', 'brain', A)
    fs.mkdirSync(brain, { recursive: true })
    fs.writeFileSync(path.join(brain, 'implementation_plan.md'), '# Plan\n\n1. Do the thing.\n')
    fs.writeFileSync(
      path.join(brain, 'implementation_plan.md.metadata.json'),
      JSON.stringify({ summary: 'x', requestFeedback: true })
    )
    fs.writeFileSync(
      path.join(brain, 'notes.md.metadata.json'),
      JSON.stringify({ summary: 'y', userFacing: true })
    )
    const id = await boundTab()
    say(id, state('blocked', `:kind=permission:msg=${b64('Approve plan')}`))
    expect(sessions.openApproval(id)).toMatchObject({
      command: 'implementation_plan.md',
      reason: '# Plan\n\n1. Do the thing.',
      plan: true
    })
    expect(await sessions.answer(id, 'yes')).toEqual({ taken: 'now' })
    expect(sent('SendUserCascadeMessage')).toEqual([
      {
        cascadeId: A,
        items: [{ text: '[Approved] implementation_plan.md' }],
        cascadeConfig: { plannerConfig: { planModel: 'M36' } }
      }
    ])
    expect(pty.write).not.toHaveBeenCalled()
  })

  // AGY§10 AGY§11
  it('a command that asks right after the owner approved a plan in the terminal is named and told, though its blocked frame comes before the title line that ends the review; a yes from outside then runs that command and approves no plan', async () => {
    fake.apiAnswers = true
    fake.trajectory = trajectoryOf('t9', waits('10', toRun('npm test')))
    const brain = path.join(gemini, 'antigravity-cli', 'brain', A)
    fs.mkdirSync(brain, { recursive: true })
    fs.writeFileSync(
      path.join(brain, 'implementation_plan.md.metadata.json'),
      JSON.stringify({ requestFeedback: true })
    )
    const id = await boundTab()
    const told = asksToldToWhoeverShowsThem(id)
    title(id, { conversation_id: A, agent_state: 'reviewing' })
    say(id, state('blocked', `:kind=permission:msg=${b64('Approve plan')}`))
    await hooksTaken(id)
    expect(sessions.openApproval(id)).toMatchObject({ plan: true })

    say(id, blockedOn('npm test'))
    const ask = await askNamed(id, 'npm test')
    title(id, { conversation_id: A, agent_state: 'tool_use', tool_confirmation_pending: true })
    await hooksTaken(id)
    expect(sessions.openApproval(id)?.id).toBe(ask)
    expect(told).toEqual(['plan', 'npm test'])
    expect(await answerFromOutside(id, 'yes', ask)).toEqual({ taken: 'now' })
    expect(sent('HandleCascadeUserInteraction')).toEqual([allows(1)])
    expect(sent('SendUserCascadeMessage')).toEqual([])
    noKeyWasPressed()
  })

  it('rejects a plan by pasting "[Rejected] <plan>" into agy when its API does not answer; the plan agy writes again after that is a new ask, so a card already shown for the old one does not hide it', async () => {
    const brain = path.join(gemini, 'antigravity-cli', 'brain', A)
    fs.mkdirSync(brain, { recursive: true })
    const sidecar = path.join(brain, 'implementation_plan.md.metadata.json')
    fs.writeFileSync(sidecar, JSON.stringify({ requestFeedback: true, updatedAt: 'T1' }))
    const id = await boundTab()
    say(id, state('blocked', `:kind=permission:msg=${b64('Approve plan')}`))
    const first = sessions.openApproval(id)
    expect(first).toMatchObject({ command: 'implementation_plan.md' })
    await sessions.answer(id, 'no')
    expect(pty.write.mock.calls).toEqual([
      [id, '\x1b[200~[Rejected] implementation_plan.md\x1b[201~\r']
    ])

    say(id, state('working'))
    fs.writeFileSync(sidecar, JSON.stringify({ requestFeedback: true, updatedAt: 'T2' }))
    say(id, state('blocked', `:kind=permission:msg=${b64('Approve plan')}`))
    expect(sessions.openApproval(id)?.id).not.toBe(first?.id)
  })

  // AGY§14
  it('other words to a plan reject it in one message, "[Rejected] <plan>" with the words on the next line, and leave nothing to say after', async () => {
    fake.apiAnswers = true
    fake.trajectory = waitingStep({})
    const brain = path.join(gemini, 'antigravity-cli', 'brain', A)
    fs.mkdirSync(brain, { recursive: true })
    fs.writeFileSync(
      path.join(brain, 'implementation_plan.md.metadata.json'),
      JSON.stringify({ requestFeedback: true })
    )
    const id = await boundTab()
    say(id, state('blocked', `:kind=permission:msg=${b64('Approve plan')}`))
    expect(await sessions.answer(id, 'Add a step for the tests')).toEqual({ taken: 'now' })
    expect(sent('SendUserCascadeMessage')).toMatchObject([
      { items: [{ text: '[Rejected] implementation_plan.md\nAdd a step for the tests' }] }
    ])
    expect(pty.write).not.toHaveBeenCalled()
  })

  it("delivers a message Koloft sends to the tab through agy's API, and says so when it could not", async () => {
    fake.apiAnswers = true
    fake.trajectory = waitingStep({})
    const id = await boundTab()
    expect(await sessions.deliver(id, 'hi')).toBe(true)
    expect(sent('SendUserCascadeMessage')).toMatchObject([{ items: [{ text: 'hi' }] }])
    fake.apiAnswers = false
    expect(await sessions.deliver(id, 'again')).toBe(false)
  })

  it("runs a tab whose agy's process id is not known yet, and reaches that agy's API once it is", async () => {
    const terminal: { pid: number | undefined } = { pid: undefined }
    const create = pty.create.getMockImplementation() as (args: unknown) => object
    pty.create.mockImplementationOnce((args: unknown) => ({ ...create(args), proc: terminal }))
    fake.apiAnswers = true
    fake.trajectory = waitingStep({})
    const { id } = await launch()
    title(id, { conversation_id: A, model: { id: 'gemini-3.1-pro-low' } })
    say(id, state('idle'))
    expect(runtime.statusOf(id)).toBe('waiting')
    expect(await sessions.deliver(id, 'too early')).toBe(false)

    terminal.pid = process.pid
    expect(await sessions.deliver(id, 'hi')).toBe(true)
    expect(sent('SendUserCascadeMessage')).toMatchObject([{ items: [{ text: 'hi' }] }])
  })

  it("a message agy's API does not take leaves one line in Koloft's log naming the tab and what the API answered, never the message or the tab's API token, and a message it takes leaves none", async () => {
    const linesAbout = koloftLogLinesAbout()
    fake.trajectory = waitingStep({})
    const id = await boundTab()
    expect(await sessions.deliver(id, 'the private words')).toBe(false)
    const [line, ...more] = linesAbout(id)
    expect(more).toEqual([])
    expect(line).toMatch(/^\[koloft\]/)
    expect(line).toMatch(
      new RegExp(`\\b${(server.address() as AddressInfo).port}\\b.*\\b503\\b.*\\bdown\\b`)
    )
    expect(line).not.toContain('the private words')
    expect(line).not.toContain(tokenOf(id))

    fake.apiAnswers = true
    expect(await sessions.deliver(id, 'the private words')).toBe(true)
    expect(linesAbout(id)).toEqual([line])
  })

  it("says a different why in Koloft's log for a tab Koloft does not run, a tab with no conversation yet, and a conversation with no settings to send a message with", async () => {
    const linesAbout = koloftLogLinesAbout()
    expect(await sessions.deliver('pty-nobody', 'x')).toBe(false)
    const { id } = await launch()
    expect(await sessions.deliver(id, 'x')).toBe(false)
    title(id, { conversation_id: A, model: { id: 'gemini-3.1-pro-low' } })
    say(id, state('idle'))
    expect(sessions.list()[0]?.nativeSessionId).toBe(A)
    fake.apiAnswers = true
    fake.trajectory = { trajectoryId: 't9', steps: [{ plannerResponse: {} }] }
    expect(await sessions.deliver(id, 'x')).toBe(false)
    expect(sent('SendUserCascadeMessage')).toEqual([])

    const nobody = linesAbout('pty-nobody')
    const tab = linesAbout(id)
    expect(nobody).toHaveLength(1)
    expect(tab).toHaveLength(2)
    expect([...nobody, ...tab].every((l) => l.startsWith('[koloft]'))).toBe(true)
    const whys = [nobody[0].split('pty-nobody')[1], ...tab.map((l) => l.split(id)[1])]
    expect(new Set(whys).size).toBe(3)
  })
})

describe('messages an Esc leaves unread in a tab (AGY§16)', () => {
  const A_START_WOULD_HAVE_REACHED_AGY_MS = 500
  const WHILE_KOLOFT_LOOKS_AGAIN = { timeout: 5000 }
  const starts = (): unknown[] => sent('SendUserCascadeMessage')
  const reads = (): number => sent('GetCascadeTrajectory').length

  function agySays(answer: object): void {
    const { status, trajectory } = answer as { status: string; trajectory: unknown }
    fake.cascadeStatus = status
    fake.trajectory = trajectory
  }

  async function tabWithAMessageWaiting(): Promise<string> {
    fake.apiAnswers = true
    const id = await boundTab()
    agySays(STOPPED_BY_ESC)
    leaveUnread(gemini, A, 'm1')
    return id
  }

  it.each([
    { while: 'agy works', before: state('working'), then: state('idle') },
    {
      while: 'agy waits for an approval',
      before:
        state('working') +
        state('blocked', `:kind=permission:msg=${b64('Approve RunCommand: ls')}`),
      then: state('idle')
    },
    {
      while: 'agy 1.4.0 works, which may say done before idle,',
      before: state('working'),
      then: state('done') + state('idle')
    }
  ])('an Esc while $while starts them, with nothing typed', async ({ before, then }) => {
    const id = await tabWithAMessageWaiting()
    say(id, before)
    expect(starts()).toEqual([])
    say(id, then)
    await vi.waitFor(() => expect(starts()).toEqual([startsWhatWaits(A)]), WHILE_KOLOFT_LOOKS_AGAIN)
    expect(pty.write).not.toHaveBeenCalled()
  })

  it('a tab whose stop begins while Koloft still waits for what agy says after the Esc starts none', async () => {
    const id = await tabWithAMessageWaiting()
    fake.trajectoryHeldUntil = new Promise((resolve) => (fake.letTheTrajectoryGo = resolve))
    say(id, state('working'))
    say(id, state('idle'))
    await vi.waitFor(() => expect(reads()).toBe(1), WHILE_KOLOFT_LOOKS_AGAIN)
    const stopped = sessions.stop(id)
    fake.letTheTrajectoryGo()
    await stopped
    await new Promise((resolve) => setTimeout(resolve, A_START_WOULD_HAVE_REACHED_AGY_MS))
    expect(starts()).toEqual([])
  })

  it('a tab whose stop begins while Koloft looks again, as agy has not settled after the Esc, starts none once agy has', async () => {
    const id = await tabWithAMessageWaiting()
    agySays(STILL_STOPPING)
    say(id, state('working'))
    say(id, state('idle'))
    await vi.waitFor(() => expect(reads()).toBeGreaterThan(1), WHILE_KOLOFT_LOOKS_AGAIN)
    const stopped = sessions.stop(id)
    agySays(STOPPED_BY_ESC)
    await stopped
    await new Promise((resolve) => setTimeout(resolve, A_START_WOULD_HAVE_REACHED_AGY_MS))
    expect(starts()).toEqual([])
  })

  it('a tab moved to another conversation while Koloft looks again after the Esc starts none in the one it left, where nobody would see the turn', async () => {
    const id = await tabWithAMessageWaiting()
    agySays(STILL_STOPPING)
    say(id, state('working'))
    say(id, state('idle'))
    await vi.waitFor(() => expect(reads()).toBeGreaterThan(1), WHILE_KOLOFT_LOOKS_AGAIN)
    title(id, { conversation_id: B })
    say(id, state('idle'))
    expect(sessions.list()[0].nativeSessionId).toBe(B)
    agySays(STOPPED_BY_ESC)
    await new Promise((resolve) => setTimeout(resolve, A_START_WOULD_HAVE_REACHED_AGY_MS))
    expect(starts()).toEqual([])
  })
})

describe('AgySessions search (AGY§8)', () => {
  it('finds a conversation by what the owner said or agy replied, not by tool output', async () => {
    writeSummaries(gemini, [
      { conversation_id: A, workspace_uris: JSON.stringify([pathToFileURL(repo).href]) }
    ])
    appendConversation(gemini, A, [
      { type: 'USER_INPUT', content: ownerTyped('first ask') },
      { type: 'GENERIC', content: 'zebra' },
      { type: 'PLANNER_RESPONSE', content: 'The lantern is lit.' }
    ])
    await sessions.availability()
    await sessions.refreshHistory()
    expect(await sessions.searchSnippets('LANTERN')).toEqual([
      { id: agySessionKey(A), snippet: 'The lantern is lit.' }
    ])
    expect(await sessions.searchSnippets('zebra')).toEqual([])
  })
})

describe('conversations a script started with agy -p, which agy can keep out of its lists (AGY§8)', () => {
  const OFF = { showHeadlessSessions: false }
  const ON = { showHeadlessSessions: true }
  const accountFolder = (name: string): string => path.join(home, 'userData', 'agy-homes', name)
  const scriptedRunAndATypedOne = (): void => {
    const inRepo = { workspace_uris: JSON.stringify([pathToFileURL(repo).href]) }
    writeSummaries(gemini, [
      { conversation_id: A, ...inRepo, non_top_level: 1 },
      { conversation_id: B, ...inRepo, non_top_level: 0 }
    ])
  }
  const listed = (): string[] =>
    sessions
      .rows(repo)
      .map((row) => row.id)
      .sort()
  const BOTH = [agySessionKey(A), agySessionKey(B)]
  const TYPED_ONLY = [agySessionKey(B)]

  it.each<{
    when: string
    owners?: Record<string, unknown>
    accounts?: Record<string, unknown>
    removedAccounts?: Record<string, unknown>
    shows: string[]
  }>([
    { when: 'listed when nobody touched the setting', shows: BOTH },
    { when: "left out when the owner's own settings say off", owners: OFF, shows: TYPED_ONLY },
    {
      when: "listed when the owner's own settings say on, whatever an account's say",
      owners: ON,
      accounts: OFF,
      shows: BOTH
    },
    {
      when: "left out when only an account's settings say off, as /config in a Koloft tab writes it",
      accounts: OFF,
      shows: TYPED_ONLY
    },
    {
      when: "listed when an account's off is only what Koloft copied from the owner, who took it out since",
      accounts: { ...OFF, koloftCopiedFromTheUsers: ['showHeadlessSessions'] },
      shows: BOTH
    },
    {
      when: 'listed when only the folder of an account taken out of Koloft says off',
      removedAccounts: OFF,
      shows: BOTH
    }
  ])('are $when; their usage keeps its place either way', async (at) => {
    const { owners, accounts, removedAccounts, shows } = at
    scriptedRunAndATypedOne()
    if (owners) writeSettings(gemini, owners)
    if (accounts) writeSettings(accountFolder('work'), accounts)
    if (removedAccounts) writeSettings(accountFolder('removed-from-koloft'), removedAccounts)
    expect((await sessions.historyRows(repo)).map((row) => row.id).sort()).toEqual(shows)
    expect(await sessions.localHistoryFolders()).toHaveLength(shows.length)
    expect(sessions.sessionPlaces()(A)?.workspace).toBe(repo)
  })

  it('one taken in when its folder was pinned but never opened is left out too; once opened in a tab it stays on the list, tab or not, until its owner closes it', async () => {
    scriptedRunAndATypedOne()
    await sessions.refreshHistory()
    sessions.adopt([agySessionKey(A)])
    writeSettings(gemini, OFF)
    await sessions.refreshHistory()
    expect(listed()).toEqual(TYPED_ONLY)

    const { id } = await sessions.resume({ sessionId: agySessionKey(A), cwd: repo })
    title(id, { conversation_id: A })
    await hooksTaken(id)
    expect(listed()).toEqual(BOTH)
    await sessions.stop(id)
    expect(listed()).toEqual(BOTH)
    sessions.archive(agySessionKey(A))
    expect(listed()).toEqual(TYPED_ONLY)
  })
})

describe('Antigravity in a remote workspace (AGY§4 AGY§11 AGY§12)', () => {
  const mirrored = (tabId: string, lines: unknown[]): void => {
    fs.appendFileSync(
      path.join(mirror, `${tabId}.agy.jsonl`),
      lines.map((l) => JSON.stringify(l) + '\n').join('')
    )
    sessions.mirrorPulled('devbox')
  }
  const remoteMember = (id: string): void => {
    sessions.store.upsertMember({
      id,
      key: agySessionKey(id, 'devbox'),
      workspacePath: REMOTE_WS,
      cwd: REMOTE_WS,
      title: 'Remote',
      createdAt: 1,
      updatedAt: 1
    })
  }
  const shown = (): SessionEvent[] =>
    vi
      .mocked(sessions['deps'].events)
      .mock.calls.map(([, e]) => e)
      .filter((e) => ['prompt', 'notify', 'stop'].includes(e.type))
  const titleSays = (agentState: string, taskCount?: number): Record<string, unknown> => ({
    conversation_id: A,
    agent_state: agentState,
    ...(taskCount ? { task_count: taskCount } : {}),
    ...(agentState === 'tool_use' ? { tool_confirmation_pending: true } : {})
  })

  it("a message the machine's agy API does not take leaves one line in Koloft's log naming the tab and why, never the message, and one it takes leaves none", async () => {
    const linesAbout = koloftLogLinesAbout()
    const { id } = await sessions.launch({ kind: 'agy', cwd: REMOTE_WS })
    mirrored(id, [titleSays('idle')])
    await vi.waitFor(() => expect(sessions.list()[0].nativeSessionId).toBe(A))

    expect(await sessions.deliver(id, 'the private words')).toBe(true)
    expect(overSsh.send).toHaveBeenLastCalledWith(
      expect.anything(),
      expect.any(String),
      A,
      'the private words'
    )
    expect(linesAbout(id)).toEqual([])

    overSsh.send.mockRejectedValueOnce(
      new Error('ssh: connect to host 10.0.0.9: Connection refused')
    )
    expect(await sessions.deliver(id, 'the private words')).toBe(false)

    const [line, ...more] = linesAbout(id)
    expect(more).toEqual([])
    expect(line).toMatch(/^\[koloft\].*Connection refused/)
    expect(line).not.toContain('the private words')
  })

  // AGY§16
  it.each([
    { while: 'agy works there', before: [titleSays('working')] },
    { while: 'agy waits for an approval there', before: [titleSays('tool_use')] }
  ])(
    'an Esc while $while has the machine, once, start what waits unread in the conversation in the tmux session the tab has, with nothing typed',
    async ({ before }) => {
      const { id } = await sessions.launch({ kind: 'agy', cwd: REMOTE_WS })
      mirrored(id, [
        { event: 'SessionStart', input: { conversationId: A } },
        { event: 'PreInvocation', input: { conversationId: A } },
        ...before
      ])
      await vi.waitFor(() => expect(sessions.list()[0].nativeSessionId).toBe(A))
      expect(overSsh.call).not.toHaveBeenCalled()
      mirrored(id, [titleSays('idle')])
      expect(overSsh.call.mock.calls).toEqual([[expect.anything(), `k-${A}`, A, 'carry-on', '']])
      expect(pty.write).not.toHaveBeenCalled()
    }
  )

  // ADR-0044
  it("while another tmux session on the machine has the conversation's name, a message to the tab goes to the tmux session the tab really has, and only that name finds the tab; once a later rename works both go by the new name; a machine whose title script tells no name has the tab under the conversation's name, and before any title the tab keeps its launch name, also once a hook named its conversation", async () => {
    Object.assign(pty, { get: () => ({ alive: true }) })
    const { id } = await sessions.launch({ kind: 'agy', cwd: REMOTE_WS })
    const firstName = `m-${id}-t`
    const messageGoesTo = async (tabId: string): Promise<unknown> => {
      expect(await sessions.deliver(tabId, 'hello')).toBe(true)
      return overSsh.send.mock.lastCall?.[1]
    }
    const tabUnder = (name: string): string | undefined => sessions.tabOfTmuxSession('devbox', name)

    mirrored(id, [{ event: 'SessionStart', input: { conversationId: A } }])
    expect(await messageGoesTo(id)).toBe(firstName)
    expect([firstName, `k-${A}`].map(tabUnder)).toEqual([id, undefined])

    mirrored(id, [titleSays('idle'), { tmux: firstName }])
    expect(await messageGoesTo(id)).toBe(firstName)
    expect([firstName, `k-${A}`].map(tabUnder)).toEqual([id, undefined])

    mirrored(id, [titleSays('working'), titleSays('idle')])
    expect(await messageGoesTo(id)).toBe(firstName)

    mirrored(id, [titleSays('idle'), { tmux: `k-${A}` }])
    expect(await messageGoesTo(id)).toBe(`k-${A}`)
    expect([firstName, `k-${A}`].map(tabUnder)).toEqual([undefined, id])

    mirrored(id, [{ ...titleSays('idle'), conversation_id: B }, { tmux: `k-${A}` }])
    expect(await messageGoesTo(id)).toBe(`k-${A}`)
    expect([`k-${A}`, `k-${B}`].map(tabUnder)).toEqual([id, undefined])

    const older = await sessions.launch({ kind: 'agy', cwd: REMOTE_WS })
    mirrored(older.id, [{ ...titleSays('idle'), conversation_id: CHILD }])
    expect(await messageGoesTo(older.id)).toBe(`k-${CHILD}`)
    expect(tabUnder(`k-${CHILD}`)).toBe(older.id)
  })

  // AGY§13
  it.each([
    {
      first: 'command',
      call: command('sleep 60'),
      before: [titleSays('tool_use'), titleSays('working')],
      after: [titleSays('tool_use', 1), titleSays('working', 1)],
      item: { kind: 'command', label: 'sleep 60', state: 'working', stoppable: true }
    },
    {
      first: 'timer',
      call: TIMER,
      before: [],
      after: [titleSays('tool_use', 1), titleSays('working', 1)],
      item: { kind: 'monitor', label: 'Timer (30m): Look again', state: 'waiting' }
    }
  ])(
    'a remote tab shows a background $first agy started when the next command of the same reply is declined, never shows the declined one, and drops the first once it ends',
    async ({ call, before, after, item }) => {
      const { id } = await sessions.launch({ kind: 'agy', cwd: REMOTE_WS })
      const first = { conversationId: A, stepIdx: 2, toolCall: call }
      mirrored(id, [
        { event: 'SessionStart', input: { conversationId: A } },
        { event: 'PreInvocation', input: { conversationId: A, invocationNum: 0 } },
        { event: 'PreToolUse', input: first },
        ...before,
        {
          event: 'PreToolUse',
          input: { conversationId: A, stepIdx: 3, toolCall: command('echo declined-one') }
        },
        ...after,
        titleSays('idle', 1)
      ])
      expect(sessions.list()[0].background).toEqual([{ id: `${A}/task-2`, ...item }])

      mirrored(id, [{ event: 'PostToolUse', input: first }, titleSays('idle', 1)])
      expect(sessions.list()[0].background).toBeUndefined()
      mirrored(id, [titleSays('idle')])
      expect(sessions.list()[0].background).toBeUndefined()
    }
  )

  // AGY§13 AGY§26
  it.each([
    { declined: 'command', call: command('echo declined-one') },
    {
      declined: 'file write',
      call: { name: 'write_to_file', args: { TargetFile: '/home/me/proj/a.txt' } }
    }
  ])(
    'a remote tab declining a $declined after a background command of the same reply, while its ask is open, shows the background command and never the declined call',
    async ({ call }) => {
      const { id } = await sessions.launch({ kind: 'agy', cwd: REMOTE_WS })
      const first = { conversationId: A, stepIdx: 2, toolCall: command('sleep 60') }
      mirrored(id, [
        { event: 'SessionStart', input: { conversationId: A } },
        { event: 'PreInvocation', input: { conversationId: A, invocationNum: 0 } },
        { event: 'PreToolUse', input: first },
        titleSays('tool_use'),
        titleSays('working'),
        { event: 'PreToolUse', input: { conversationId: A, stepIdx: 3, toolCall: call } },
        titleSays('tool_use', 1)
      ])
      await vi.waitFor(() => expect(runtime.statusOf(id)).toBe('approval'))
      mirrored(id, [titleSays('idle', 1)])
      expect(sessions.list()[0].background?.map((b) => b.label)).toEqual(['sleep 60'])
      mirrored(id, [{ event: 'PostToolUse', input: first }, titleSays('idle', 1)])
      expect(sessions.list()[0].background).toBeUndefined()
    }
  )

  // AGY§13
  it('a remote tab shows only the background commands of a reply before its declined command, even when the title input still counts a task that just ended', async () => {
    const { id } = await sessions.launch({ kind: 'agy', cwd: REMOTE_WS })
    const step = (stepIdx: number, line: string): Record<string, unknown> => ({
      conversationId: A,
      stepIdx,
      toolCall: command(line)
    })
    mirrored(id, [
      { event: 'SessionStart', input: { conversationId: A } },
      { event: 'PreInvocation', input: { conversationId: A, invocationNum: 0 } },
      { event: 'PreToolUse', input: step(2, 'sleep 3') },
      { event: 'PreToolUse', input: step(3, 'sleep 60') },
      { event: 'PreToolUse', input: step(4, 'echo declined-one') },
      titleSays('tool_use', 2),
      titleSays('working', 2),
      { event: 'PostToolUse', input: step(2, 'sleep 3') },
      titleSays('idle', 2)
    ])
    expect(sessions.list()[0].background?.map((b) => b.label)).toEqual(['sleep 60'])
    mirrored(id, [titleSays('idle', 1)])
    expect(sessions.list()[0].background?.map((b) => b.label)).toEqual(['sleep 60'])
  })

  // AGY§8
  it('a remembered conversation on that machine stays while its list cannot be read, and leaves once the machine lists without it', async () => {
    remoteMember(A)
    machine.rows = undefined as never
    await sessions.availability()
    await sessions.refreshHistory()
    expect(sessions.rows(REMOTE_WS).map((row) => row.id)).toEqual([agySessionKey(A, 'devbox')])
    machine.rows = []
    await sessions.refreshHistory()
    expect(sessions.rows(REMOTE_WS)).toEqual([])
  })

  // AGY§29
  it('a conversation of the workspace whose tmux session that machine still lists is one running there, and ending it there ends that tmux session; one the machine does not list, or another agent’s session the machine lists, is not; and one that stops there leaves the owner told nothing', async () => {
    remoteMember(A)
    remoteMember(B)
    machine.rows = undefined as never
    await sessions.availability()
    await sessions.refreshHistory()
    machine.alive.add(A)
    machine.alive.add('a-claude-code-session-there')

    expect(sessions.sessionsRunningOnTheMachine(REMOTE_WS)).toEqual([agySessionKey(A, 'devbox')])
    expect(sessions.sessionsRunningOnTheMachine(path.join(home, 'proj'))).toEqual([])
    expect(sessions.goneFromTheMachine('devbox', agySessionKey(A, 'devbox'))).toBe(false)
    expect(sessions.goneFromTheMachine('devbox', agySessionKey(B, 'devbox'))).toBe(true)

    expect(await sessions.endOnTheMachine('devbox', agySessionKey(A, 'devbox'))).toBe(false)
    expect(machine.ended).toEqual([`k-${A}`])
    expect(sessions['deps'].error).not.toHaveBeenCalled()
  })

  it('ending a conversation on its machine when the machine will not stop it shows the owner why, naming the machine and the problem, and answers that the owner was told', async () => {
    remoteMember(A)
    const deps = sessions['deps']
    const there = deps.remote.machine('devbox')
    vi.spyOn(deps.remote, 'machine').mockReturnValue({
      ...there,
      tmux: { ...there.tmux, end: async () => 'ssh exited with 255' }
    } as Machine)

    const told = await sessions.endOnTheMachine('devbox', agySessionKey(A, 'devbox'))

    expect(told).toBe(true)
    expect(deps.error).toHaveBeenCalledWith(
      expect.stringContaining('on devbox: ssh exited with 255')
    )
  })

  it('ending a conversation on its machine when reaching the machine fails shows the owner that failure and answers that the owner was told', async () => {
    remoteMember(A)
    const deps = sessions['deps']
    const there = deps.remote.machine('devbox')
    vi.spyOn(deps.remote, 'machine').mockReturnValue({
      ...there,
      tmux: {
        ...there.tmux,
        end: async () => {
          throw new Error('ssh: connect to host devbox: Connection refused')
        }
      }
    } as Machine)

    const told = await sessions.endOnTheMachine('devbox', agySessionKey(A, 'devbox'))

    expect(told).toBe(true)
    expect(deps.error).toHaveBeenCalledWith(expect.stringContaining('Connection refused'))
  })

  it("starts agy on that machine over ssh, on the account's own folder there with Koloft's title and hook scripts from its machine package, the owner's own settings kept and their hooks too but for the items agy refuses, the API key in the tab's env, and the folder trusted when asked", async () => {
    fake.apiKey = 'key-1'
    machine.config = {
      ...machine.config,
      ownersSettings: { theme: 'dark', trustedWorkspaces: ['/elsewhere'] },
      ownersHooks: { mine: { Stop: [] }, entries: [{ path: 'x' }], $schema: 'x' }
    }
    await sessions.launch({ kind: 'agy', cwd: REMOTE_WS, trustFolder: true })
    const [spec] = machine.launches
    expect(created).toHaveLength(1)
    expect(spec.cwd).toBe(REMOTE_WS)
    expect(spec.env).toEqual({ ANT_ACCOUNT: 'work', KOLOFT_AGY_KEY: 'key-1' })
    const settings = JSON.parse(spec.program.files['pty-1.settings.json'])
    expect(settings).toMatchObject({
      theme: 'dark',
      modelProvider: 'gemini',
      title: { command: '/bin/sh "$HOME/.koloft/m-test/agy-title.sh"' }
    })
    expect(settings.trustedWorkspaces.sort()).toEqual(['/elsewhere', '/home/me/proj'])
    const hooks = JSON.parse(spec.program.files['pty-1.hooks.json'])
    expect(Object.keys(hooks).sort()).toEqual(['koloft', 'mine'])
    expect(JSON.stringify(hooks.koloft)).toContain('$HOME/.koloft/m-test/agy-hook.sh')
    expect(spec.program.run).toContain(`--gemini_dir="$HOME/.koloft/agy"/'work'`)
  })

  // AGY§43
  it("a setting the owner takes out of that machine's ~/.gemini is gone from the next tab there, and one they made only in a Koloft tab there stays", async () => {
    const settingsOfTheNextTab = async (): Promise<Record<string, unknown>> => {
      const { id } = await sessions.launch({ kind: 'agy', cwd: REMOTE_WS })
      return JSON.parse(machine.launches.at(-1)!.program.files[`${id}.settings.json`])
    }
    machine.config = { ...machine.config, ownersSettings: { toolPermission: 'strict' } }
    const first = await settingsOfTheNextTab()
    expect(first).toMatchObject({ toolPermission: 'strict' })
    machine.config = {
      ...machine.config,
      ownersSettings: {},
      ownSettings: { ...first, madeInATab: 'on' }
    }
    const next = await settingsOfTheNextTab()
    expect(next).toMatchObject({ madeInATab: 'on' })
    expect(next).not.toHaveProperty('toolPermission')
  })

  it("an account signed in with Google hands its sign-in to a tab on that machine in the tab's env, with the account's key, never as a file of its own", async () => {
    const signIn = path.join(
      home,
      'agy-homes',
      'work',
      'antigravity-cli',
      'antigravity-oauth-token'
    )
    fs.mkdirSync(path.dirname(signIn), { recursive: true })
    fs.writeFileSync(signIn, '{"refresh":"r"}')
    await sessions.launch({ kind: 'agy', cwd: REMOTE_WS })
    const [spec] = machine.launches
    expect(spec.env).toEqual({ ANT_ACCOUNT: 'work', KOLOFT_AGY_SIGN_IN: '{"refresh":"r"}' })
    expect(Object.keys(spec.program.files).filter((n) => n.includes('auth'))).toEqual([])
  })

  // ADR-0071
  it.each(['/review the docs', 'review the docs'])(
    'a first prompt (%s) is left to that machine to type and is not in the command that starts agy; once agy there is idle this Mac types nothing, and nobody else is told the tab takes typing before its conversation is known',
    async (firstPrompt) => {
      const { id } = await sessions.launch({ kind: 'agy', cwd: REMOTE_WS, firstPrompt })
      const { firstMessage, run } = machine.launches[0].program
      expect(firstMessage?.pieces.join('').trimEnd()).toBe(firstPrompt)
      expect(run).not.toContain('review the docs')
      expect(run).not.toContain("'-i'")
      say(id, state('idle'))
      mirrored(id, [{ conversation_id: '', agent_state: 'idle' }])
      expect(sessions.showsPromptBeforeBind(id)).toBe(false)
      expect(pty.write).not.toHaveBeenCalled()
    }
  )

  it('a resume there hands the machine no first prompt to type, though its launch named one', async () => {
    remoteMember(A)
    await sessions.launch({
      kind: 'agy',
      cwd: REMOTE_WS,
      resumeSessionId: agySessionKey(A, 'devbox'),
      firstPrompt: 'review the docs'
    })
    const [{ program }] = machine.launches
    expect(program.run).toContain(`--conversation=${A}`)
    expect(program.run).not.toContain('review the docs')
    expect(program.firstMessage).toBeUndefined()
  })

  // AGY§11
  it("keeps each turn's cost in the tab's cost file there while the tab is open, writes none for a turn that ends as the tab closes, and removes the file once the tab is closed", async () => {
    const { id } = await sessions.launch({ kind: 'agy', cwd: REMOTE_WS })
    const costFile = `${id}.agy-cost`
    const costCalls = (): string[] =>
      machine.sh
        .filter((c) => c.args[0] === costFile)
        .map((c) =>
          c.script === AGY_KEEP_COST_SH ? 'keep' : c.script === AGY_DROP_COST_SH ? 'drop' : '?'
        )
    const turn = (said: string): void => {
      appendConversation(path.join(home, 'mirror-gemini'), A, [
        { type: 'USER_INPUT', content: ownerTyped(said) },
        { type: 'PLANNER_RESPONSE', content: 'Done.', input_tokens: 1000, output_tokens: 200 }
      ])
      mirrored(id, [
        { conversation_id: A, agent_state: 'working', model: FLASH_HIGH_AS_AGY_REPORTS_IT },
        { event: 'PreInvocation', input: { conversationId: A } },
        { event: 'Stop', input: { conversationId: A, fullyIdle: true } }
      ])
    }
    turn('first')
    await vi.waitFor(() => expect(costCalls()).toEqual(['keep']))
    let pulled!: () => void
    const pull = new Promise<void>((resolve) => (pulled = resolve))
    const waiting = vi.fn(() => pull)
    sessions['deps'].remote.nextPull = waiting
    turn('second')
    await vi.waitFor(() => expect(waiting).toHaveBeenCalled())
    const closed = sessions.stop(id)
    pulled()
    await closed
    await vi.waitFor(() => expect(events('usage')).toHaveLength(2))
    expect(costCalls()).toEqual(['keep', 'drop'])
  })

  // AGY§8 AGY§21
  it("a remote tab whose model agy names with no version has, in the tab's cost file there, what the version its calls ran on costs, and no cost once a turn runs on a version with no price", async () => {
    const { id } = await sessions.launch({ kind: 'agy', cwd: REMOTE_WS })
    const tabsThere = path.join(home, '.koloft', 'tabs')
    fs.mkdirSync(tabsThere, { recursive: true })
    const { remote } = sessions['deps']
    const there = remote.machine('devbox')
    vi.spyOn(remote, 'machine').mockReturnValue({
      ...there,
      sh: async (script: string, args: string[], opts?: { input?: Buffer }) => ({
        code: 0,
        stdout: Buffer.from(
          runWithATimeLimit('/bin/sh', ['-c', script, 'sh', ...args], {
            input: opts?.input?.toString('utf8'),
            env: { HOME: home, PATH: '/usr/bin:/bin' }
          })
        ),
        stderr: ''
      })
    } as unknown as Machine)
    const costThere = (): string => {
      const file = path.join(tabsThere, `${id}.agy-cost`)
      return fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : ''
    }
    const turnOn = async (family: string, model: string): Promise<void> => {
      const before = events('usage').length
      appendConversation(path.join(home, 'mirror-gemini'), A, [
        { type: 'USER_INPUT', content: ownerTyped('fix the docs') },
        {
          type: 'PLANNER_RESPONSE',
          content: 'Done.',
          model,
          input_tokens: 1000,
          output_tokens: 200
        }
      ])
      mirrored(id, [
        {
          conversation_id: A,
          agent_state: 'working',
          model: namedWithNoVersion(family, 'low')
        },
        { event: 'PreInvocation', input: { conversationId: A } },
        { event: 'Stop', input: { conversationId: A, fullyIdle: true } }
      ])
      await vi.waitFor(() => expect(events('usage')).toHaveLength(before + 1))
    }

    await turnOn('Neon', 'gemini-4-neon-low')
    await vi.waitFor(() => expect(Number(costThere())).toBeCloseTo((1000 * 3 + 200 * 15) / 1e6, 10))
    await turnOn('Flash', 'gemini-3.7-flash-low')
    await vi.waitFor(() => expect(costThere()).toBe(''))
  })

  // AGY§21
  it("a remote Gemini 3.8 Flash session's cost, like a local one's, adds the old price for an answer made before midnight of 2027-01-01 on this Mac's clock to the new price for one made from it on", async () => {
    const { id } = await sessions.launch({ kind: 'agy', cwd: REMOTE_WS })
    const { lastSecondBefore, atMidnight, oldUsd, newUsd } = callsAroundTheFlashPriceRise()
    appendConversation(path.join(home, 'mirror-gemini'), A, [
      { type: 'USER_INPUT', content: ownerTyped('fix the docs') },
      lastSecondBefore,
      atMidnight
    ])
    mirrored(id, [
      { conversation_id: A, agent_state: 'working', model: FLASH_HIGH_AS_AGY_REPORTS_IT },
      { event: 'PreInvocation', input: { conversationId: A } },
      { event: 'Stop', input: { conversationId: A, fullyIdle: true } }
    ])
    await vi.waitFor(() => expect(events('usage')).toHaveLength(1))
    const [{ usage }] = events('usage') as Extract<SessionEvent, { type: 'usage' }>[]
    expect(usage.costUsd).toBeCloseTo(oldUsd + newUsd, 10)
  })

  // AGY§12 AGY§22
  it('a remote Stop with terminationReason ERROR marks the stop failed and tags any pre-error reply as cutShort failed so it is never nudged', async () => {
    const { id } = await sessions.launch({ kind: 'agy', cwd: REMOTE_WS })
    appendConversation(path.join(home, 'mirror-gemini'), A, [
      { type: 'USER_INPUT', content: ownerTyped('check the build') },
      { type: 'PLANNER_RESPONSE', content: 'Let me inspect the logs first.' }
    ])
    mirrored(id, [
      { event: 'SessionStart', input: { conversationId: A } },
      { event: 'PreInvocation', input: { conversationId: A } },
      {
        event: 'Stop',
        input: {
          conversationId: A,
          terminationReason: 'ERROR',
          error: 'API error 429: rate limit exceeded',
          fullyIdle: true
        }
      },
      { conversation_id: A, agent_state: 'idle' }
    ])
    expect(shown()).toEqual([
      { type: 'prompt' },
      { type: 'stop', failed: 'API error 429: rate limit exceeded' }
    ])
    expect(runtime.failedTurn(id)).toBe('API error 429: rate limit exceeded')
    await vi.waitFor(() =>
      expect(events('turn-ended')).toEqual([
        {
          type: 'turn-ended',
          turn: expect.objectContaining({
            reply: 'Let me inspect the logs first.',
            cutShort: 'failed',
            error: 'API error 429: rate limit exceeded'
          })
        }
      ])
    )
  })

  // AGY§12 AGY§22
  it('if a new remote turn starts before the failed turn finishes pulling its transcript, the failure stays pinned on the failed turn and leaves the still-running turn unread until it stops', async () => {
    let pulled!: () => void
    const pull = new Promise<void>((resolve) => (pulled = resolve))
    const waiting = vi.fn(() => pull)
    sessions['deps'].remote.nextPull = waiting
    const { id } = await sessions.launch({ kind: 'agy', cwd: REMOTE_WS })
    mirrored(id, [
      { event: 'SessionStart', input: { conversationId: A } },
      { event: 'PreInvocation', input: { conversationId: A } },
      {
        event: 'Stop',
        input: {
          conversationId: A,
          terminationReason: 'ERROR',
          error: 'Error 500',
          fullyIdle: true
        }
      },
      { conversation_id: A, agent_state: 'idle' }
    ])
    await vi.waitFor(() => expect(waiting).toHaveBeenCalled())
    appendConversation(path.join(home, 'mirror-gemini'), A, [
      { type: 'USER_INPUT', content: ownerTyped('cancelled earlier') },
      { type: 'PLANNER_RESPONSE', content: 'Cancelled part.' },
      { type: 'USER_INPUT', content: ownerTyped('first') },
      { type: 'PLANNER_RESPONSE', content: 'Looking into it first.' },
      { type: 'USER_INPUT', content: ownerTyped('second') },
      { type: 'PLANNER_RESPONSE', content: 'Working on it...' }
    ])
    mirrored(id, [{ event: 'PreInvocation', input: { conversationId: A } }])
    pulled()
    await vi.waitFor(() =>
      expect(events('turn-ended')).toEqual([
        {
          type: 'turn-ended',
          turn: expect.objectContaining({ reply: 'Cancelled part.' }),
          endedAfterTheNextBegan: true
        },
        {
          type: 'turn-ended',
          turn: expect.objectContaining({
            reply: 'Looking into it first.',
            cutShort: 'failed',
            error: 'Error 500'
          }),
          endedAfterTheNextBegan: true
        }
      ])
    )
    sessions['deps'].remote.nextPull = async () => {}
    appendConversation(path.join(home, 'mirror-gemini'), A, [
      { type: 'PLANNER_RESPONSE', content: 'All fixed.' }
    ])
    mirrored(id, [{ event: 'Stop', input: { conversationId: A, fullyIdle: true } }])
    await vi.waitFor(() => expect(events('turn-ended')).toHaveLength(3))
    expect(events('turn-ended')[2]).toEqual({
      type: 'turn-ended',
      turn: expect.objectContaining({ reply: 'Working on it...\n\nAll fixed.' })
    })
    expect(events('turn-ended')[2]).not.toMatchObject({ turn: { cutShort: 'failed' } })
  })

  // AGY§12 AGY§22
  it('a remote turn that ends normally but is read only after the next turn began says so, so the running turn is not taken as ended', async () => {
    let pulled!: () => void
    const pull = new Promise<void>((resolve) => (pulled = resolve))
    const waiting = vi.fn(() => pull)
    sessions['deps'].remote.nextPull = waiting
    const { id } = await sessions.launch({ kind: 'agy', cwd: REMOTE_WS })
    mirrored(id, [
      { event: 'SessionStart', input: { conversationId: A } },
      { event: 'PreInvocation', input: { conversationId: A } },
      { event: 'Stop', input: { conversationId: A, fullyIdle: true } },
      { conversation_id: A, agent_state: 'idle' }
    ])
    await vi.waitFor(() => expect(waiting).toHaveBeenCalled())
    appendConversation(path.join(home, 'mirror-gemini'), A, [
      { type: 'USER_INPUT', content: ownerTyped('first') },
      { type: 'PLANNER_RESPONSE', content: 'First done.' },
      { type: 'USER_INPUT', content: ownerTyped('second') },
      { type: 'PLANNER_RESPONSE', content: 'Working on it...' }
    ])
    mirrored(id, [{ event: 'PreInvocation', input: { conversationId: A } }])
    pulled()
    await vi.waitFor(() =>
      expect(events('turn-ended')).toEqual([
        {
          type: 'turn-ended',
          turn: expect.objectContaining({ reply: 'First done.' }),
          endedAfterTheNextBegan: true
        }
      ])
    )
  })

  const TURN_BEGINS = [
    { event: 'SessionStart', input: { conversationId: A } },
    { event: 'PreInvocation', input: { conversationId: A } }
  ]
  const callHook = (commandLine: string): Record<string, unknown> => ({
    event: 'PreToolUse',
    input: { conversationId: A, toolCall: command(commandLine) }
  })
  const namedThere = async (id: string, commandLine: string, notThisAsk?: string) => {
    await vi.waitFor(
      () => {
        expect(sessions.openApproval(id)).toMatchObject({ command: commandLine })
        expect(sessions.openApproval(id)!.id).not.toBe(notThisAsk)
      },
      { timeout: 5000 }
    )
    return String(sessions.openApproval(id)!.id)
  }

  // AGY§16 AGY§29
  it("shows its state from the log the machine mirrors back: the first hook binds the tab, a model call is working, an open ask waits for approval and is answered through that machine's API with no key pressed, Stop ends the turn", async () => {
    const { id } = await sessions.launch({ kind: 'agy', cwd: REMOTE_WS })
    overSsh.trajectories[A] = trajectoryOf('t9', waits('10', toRun('ls')))
    mirrored(id, [...TURN_BEGINS, callHook('ls'), titleSays('tool_use')])
    expect(sessions.list()[0].nativeSessionId).toBe(A)
    await namedThere(id, 'ls')
    expect(await sessions.answer(id, 'yes')).toEqual({ taken: 'now' })
    expect(overSsh.answersTaken).toEqual([allows(1)])
    noKeyWasPressed()
    mirrored(id, [
      titleSays('working'),
      { event: 'Stop', input: { conversationId: A, fullyIdle: true } }
    ])
    expect(shown()).toEqual([
      { type: 'prompt' },
      { type: 'notify', need: 'approval' },
      { type: 'prompt' },
      { type: 'stop' }
    ])
  })

  // AGY§11 AGY§16 AGY§29
  it('of two asks waiting at once there, the one in the box is named though the other one’s hook came last; its no lets the turn go on with the words told to the model, and then the other is named and answered, though the title lines still say what they said, and a late yes for the first runs nothing', async () => {
    const { id } = await sessions.launch({ kind: 'agy', cwd: REMOTE_WS })
    const told = asksToldToWhoeverShowsThem(id)
    const [box, next] = [toRun('npm i'), toRun('npm i -g')]
    overSsh.trajectories[A] = trajectoryOf('t9', waits('10.1', box), waits('10.2', next))
    mirrored(id, [
      ...TURN_BEGINS,
      callHook('npm i'),
      titleSays('tool_use'),
      callHook('npm i -g'),
      titleSays('tool_use')
    ])
    const first = await namedThere(id, 'npm i')
    expect(await answerFromOutside(id, 'use pnpm instead', first)).toEqual({ taken: 'now' })
    expect(overSsh.answersTaken).toEqual([
      {
        cascadeId: A,
        interaction: {
          trajectoryId: 't9',
          stepIndex: 1,
          permission: { allow: false, userDenyInstruction: 'use pnpm instead' }
        }
      }
    ])

    overSsh.trajectories[A] = trajectoryOf(
      't9',
      waitedAndWasRefused('10.1', '20', box),
      waits('10.2', next)
    )
    const second = await namedThere(id, 'npm i -g')
    expect(shown()).toEqual([{ type: 'prompt' }, { type: 'notify', need: 'approval' }])
    expect(told).toEqual(['npm i', 'npm i -g'])
    expect(await answerFromOutside(id, 'yes', first)).toEqual({ refused: 'not-this-ask' })
    expect(overSsh.answersTaken).toHaveLength(1)
    expect(await answerFromOutside(id, 'yes', second)).toEqual({ taken: 'now' })
    expect(overSsh.answersTaken.at(-1)).toEqual(allows(2))
    noKeyWasPressed()
  })

  // AGY§10 AGY§29
  it('of two commands there that began to wait at almost the same moment, the one named and answered is the one in the box on that tab’s screen, though the other began to wait a hair before it', async () => {
    const { id } = await sessions.launch({ kind: 'agy', cwd: REMOTE_WS })
    overSsh.trajectories[A] = trajectoryOf(
      't9',
      waits('10.0002', toRun('touch a')),
      waits('10.0001', toRun('touch b'))
    )
    fake.screenOf[id] = boxToRun('touch a')
    mirrored(id, [...TURN_BEGINS, callHook('touch b'), titleSays('tool_use')])
    const ask = await namedThere(id, 'touch a')
    expect(await answerFromOutside(id, 'yes', ask)).toEqual({ taken: 'now' })
    expect(overSsh.answersTaken).toEqual([allows(1)])
  })

  // AGY§13 AGY§16
  it.each([
    { reply: 'no', running: undefined },
    { reply: 'use pnpm instead', running: undefined },
    { reply: 'yes', running: ['npm i'] },
    { reply: '没问题', running: ['npm i'] }
  ])(
    'a command there answered "$reply" from outside counts as running in the background, once the turn goes on with no word that the command ended, only when it was allowed',
    async ({ reply, running }) => {
      const { id } = await sessions.launch({ kind: 'agy', cwd: REMOTE_WS })
      overSsh.trajectories[A] = trajectoryOf('t9', waits('10', toRun('npm i')))
      const call = { conversationId: A, stepIdx: 1, toolCall: command('npm i') }
      mirrored(id, [...TURN_BEGINS, { event: 'PreToolUse', input: call }, titleSays('tool_use')])
      const ask = await namedThere(id, 'npm i')
      expect(await answerFromOutside(id, reply, ask)).toEqual({ taken: 'now' })
      mirrored(id, [
        titleSays('working'),
        { event: 'PreInvocation', input: { conversationId: A, invocationNum: 1 } }
      ])
      expect(sessions.list()[0].background?.map((b) => b.label)).toEqual(running)
    }
  )

  // AGY§16 AGY§29
  it('an ask there answered in its terminal while Koloft still shows it is refused a late yes, which that machine’s agy does not take, and is not passed on to the next ask, which is then named', async () => {
    const { id } = await sessions.launch({ kind: 'agy', cwd: REMOTE_WS })
    const again = toRun('npm test')
    overSsh.trajectories[A] = trajectoryOf('t9', waits('10.1', again), waits('10.2', again))
    mirrored(id, [...TURN_BEGINS, callHook('npm test'), titleSays('tool_use')])
    const first = await namedThere(id, 'npm test')
    overSsh.trajectories[A] = trajectoryOf(
      't9',
      waitedAndRan('10.1', '20', again),
      waits('10.2', again)
    )
    expect(await answerFromOutside(id, 'yes', first)).toEqual({ refused: 'not-this-ask' })
    expect(overSsh.answersTaken).toEqual([])
    const second = await namedThere(id, 'npm test', first)
    expect(await answerFromOutside(id, 'yes', second)).toEqual({ taken: 'now' })
    expect(overSsh.answersTaken).toEqual([allows(2)])
    noKeyWasPressed()
  })

  // AGY§10 AGY§29
  it('an ask there whose read takes three seconds, while the log lines of a busy subagent keep coming, is told to whoever shows asks as soon as it is read, and who asked for it meanwhile gets it, not word that there is none', async () => {
    const THREE_SECONDS = 3000
    const { id } = await sessions.launch({ kind: 'agy', cwd: REMOTE_WS })
    const told = asksToldToWhoeverShowsThem(id)
    overSsh.trajectories[A] = trajectoryOf('t9', waits('10', toRun('ls')))
    let letTheFirstReadGo!: () => void
    const firstRead = new Promise<void>((resolve) => (letTheFirstReadGo = resolve))
    const aSubagentsLine = {
      event: 'PreInvocation',
      input: { conversationId: CHILD, parentConversationId: A }
    }
    overSsh.whileAnAskIsRead = async () => {
      mirrored(id, [aSubagentsLine])
      await firstRead
    }
    mirrored(id, [...TURN_BEGINS, callHook('ls'), titleSays('tool_use')])
    expect(runtime.statusOf(id)).toBe('approval')
    const askedFor = askSeenByAnotherSession(id)
    await new Promise((resolve) => setTimeout(resolve, THREE_SECONDS))
    expect(told).toEqual([])
    letTheFirstReadGo()
    expect(await askedFor).toMatchObject({ what: { command: 'ls' } })
    await vi.waitFor(() => expect(told).toEqual(['ls']))
  })

  // AGY§10 AGY§29
  it('an ask there that begins to wait while the one before it is being read is named and told too, with no line after it', async () => {
    const { id } = await sessions.launch({ kind: 'agy', cwd: REMOTE_WS })
    const told = asksToldToWhoeverShowsThem(id)
    overSsh.trajectories[A] = trajectoryOf('t9', waits('10', toRun('ls')))
    overSsh.whileAnAskIsRead = () => {
      overSsh.whileAnAskIsRead = undefined
      overSsh.trajectories[A] = trajectoryOf(
        't9',
        waitedAndRan('10', '20', toRun('ls')),
        waits('21', toRun('npm test'))
      )
      mirrored(id, [titleSays('tool_use')])
    }
    mirrored(id, [...TURN_BEGINS, callHook('ls'), titleSays('tool_use')])
    await namedThere(id, 'npm test')
    await vi.waitFor(() => expect(told).toEqual(['ls', 'npm test']))
  })

  // AGY§29
  it('an ask there that no read could reach for many seconds, as the link was down, is named and told once the machine is back, though agy writes nothing more', async () => {
    const A_WHILE_MS = 20_000
    const { id } = await sessions.launch({ kind: 'agy', cwd: REMOTE_WS })
    const told = asksToldToWhoeverShowsThem(id)
    overSsh.trajectories[A] = trajectoryOf('t9', waits('10', toRun('ls')))
    overSsh.unreachable = true
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      mirrored(id, [...TURN_BEGINS, callHook('ls'), titleSays('tool_use')])
      await vi.advanceTimersByTimeAsync(A_WHILE_MS)
      expect(told).toEqual([])
      overSsh.unreachable = false
      await vi.advanceTimersByTimeAsync(A_WHILE_MS)
      expect(sessions.openApproval(id)).toMatchObject({ command: 'ls' })
      expect(told).toEqual(['ls'])
    } finally {
      vi.useRealTimers()
    }
  })

  const fakeTimeGoesByWithTheLinkServed = async (ms: number): Promise<void> => {
    const STEP_MS = 100
    for (let gone = 0; gone < ms; gone += STEP_MS) {
      await vi.advanceTimersByTimeAsync(STEP_MS)
      await new Promise((served) => setImmediate(served))
    }
  }
  const olderLines = (): unknown[] => [
    { event: 'PostToolUse', input: { conversationId: A, toolCall: command('ls') } },
    titleSays('working')
  ]
  const asksBeforeItsLogTells = async (commandLine: string): Promise<string> => {
    const { id } = await sessions.launch({ kind: 'agy', cwd: REMOTE_WS })
    mirrored(id, [...TURN_BEGINS, titleSays('working')])
    overSsh.trajectories[A] = trajectoryOf('t9', waits('10', toRun(commandLine)))
    fake.screenOf[id] = boxToRun(commandLine)
    expect(runtime.statusOf(id)).toBe('working')
    return id
  }

  // AGY§10 AGY§16 AGY§29
  it.each([
    { meanwhile: 'nothing more of its log came', lines: () => [] },
    { meanwhile: 'only older lines of its log came', lines: olderLines }
  ])(
    'a look at the box of an ask there before the log tells of it is a look at that ask: once the owner answered it in the terminal and the next one is up, while $meanwhile, the late yes runs nothing, and the next is named once the log tells of it',
    async ({ lines }) => {
      const id = await asksBeforeItsLogTells('touch b')
      const seen = await askSeenByAnotherSession(id)
      expect(seen).toMatchObject({ what: { command: 'touch b' } })

      overSsh.trajectories[A] = trajectoryOf(
        't9',
        waitedAndRan('10', '20', toRun('touch b')),
        waits('21', toRun('touch c'))
      )
      fake.screenOf[id] = boxToRun('touch c')
      mirrored(id, lines())
      expect(await answerFromOutside(id, 'yes', seen!.id)).toHaveProperty('refused')
      expect(overSsh.answersTaken).toEqual([])

      mirrored(id, [callHook('touch c'), titleSays('tool_use')])
      const next = await namedThere(id, 'touch c')
      expect(await answerFromOutside(id, 'yes', next)).toEqual({ taken: 'now' })
      expect(overSsh.answersTaken).toEqual([allows(2)])
      noKeyWasPressed()
    }
  )

  // AGY§16 AGY§29
  it('a yes from a session that looked before the log there told of an ask, and that comes once the owner answered it and the next one is named, runs nothing, whatever that look saw; the next stays named and takes its own yes', async () => {
    const id = await asksBeforeItsLogTells('touch b')
    const seen = (await askSeenByAnotherSession(id))?.id ?? LOOKED_AND_SAW_NO_ASK
    overSsh.trajectories[A] = trajectoryOf(
      't9',
      waitedAndRan('10', '20', toRun('touch b')),
      waits('21', toRun('touch c'))
    )
    fake.screenOf[id] = boxToRun('touch c')
    mirrored(id, [callHook('touch c'), titleSays('tool_use')])
    const next = await namedThere(id, 'touch c')
    for (const late of [seen, LOOKED_AND_SAW_NO_ASK])
      expect(await answerFromOutside(id, 'yes', late)).toEqual({ refused: 'not-this-ask' })
    expect(overSsh.answersTaken).toEqual([])
    expect(await answerFromOutside(id, 'yes', next)).toEqual({ taken: 'now' })
    expect(overSsh.answersTaken).toEqual([allows(2)])
    noKeyWasPressed()
  })

  // AGY§16 AGY§29
  it('a yes that names an ask there reaches it though the log, still behind, says the agent works', async () => {
    const id = await asksBeforeItsLogTells('touch b')
    const seen = await askSeenByAnotherSession(id)
    mirrored(id, olderLines())
    expect(runtime.statusOf(id)).toBe('working')
    expect(await answerFromOutside(id, 'yes', seen!.id)).toEqual({ taken: 'now' })
    expect(overSsh.answersTaken).toEqual([allows(1)])
    noKeyWasPressed()
  })

  // AGY§10 AGY§29
  it('a look at a tab there that works and shows no choices on its screen asks the machine nothing, and one that shows them does', async () => {
    const id = await asksBeforeItsLogTells('touch b')
    const askedTheMachine = vi.fn()
    overSsh.whileAnAskIsRead = askedTheMachine
    const withChoices = fake.screenOf[id]
    fake.screenOf[id] = ['Generating...', '> ', 'esc to cancel']
    expect(await askSeenByAnotherSession(id)).toBeUndefined()
    expect(askedTheMachine).not.toHaveBeenCalled()
    fake.screenOf[id] = withChoices
    expect(await askSeenByAnotherSession(id)).toMatchObject({ what: { command: 'touch b' } })
    expect(askedTheMachine).toHaveBeenCalledTimes(1)
  })

  // AGY§10 AGY§29
  it.each([
    { theLog: 'brings older lines first and then tells of it', behind: true },
    { theLog: 'brings no line at all', behind: false }
  ])(
    'after an answer from outside there, the next ask is told once and stays named, when the log $theLog',
    async ({ behind }) => {
      const THE_LOG_IS_BEHIND_BY_MS = 2000
      const SOME_SECONDS = 10_000
      const { id } = await sessions.launch({ kind: 'agy', cwd: REMOTE_WS })
      const told = asksToldToWhoeverShowsThem(id)
      overSsh.trajectories[A] = trajectoryOf('t9', waits('10', toRun('ls')))
      mirrored(id, [...TURN_BEGINS, callHook('ls'), titleSays('tool_use')])
      const first = await namedThere(id, 'ls')
      const named: (string | undefined)[] = []
      const noteTheNamed = (): number => named.push(sessions.openApproval(id)?.command)
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      try {
        expect(await answerFromOutside(id, 'yes', first)).toEqual({ taken: 'now' })
        overSsh.trajectories[A] = trajectoryOf(
          't9',
          waitedAndRan('10', '20', toRun('ls')),
          waits('21', toRun('npm test'))
        )
        await fakeTimeGoesByWithTheLinkServed(THE_LOG_IS_BEHIND_BY_MS)
        noteTheNamed()
        if (behind) {
          mirrored(id, olderLines())
          noteTheNamed()
          await fakeTimeGoesByWithTheLinkServed(THE_LOG_IS_BEHIND_BY_MS)
          noteTheNamed()
          mirrored(id, [callHook('npm test'), titleSays('tool_use')])
        }
        await fakeTimeGoesByWithTheLinkServed(SOME_SECONDS)
        noteTheNamed()
        expect(named.at(-1)).toBe('npm test')
        expect(new Set(named.slice(named.indexOf('npm test')))).toEqual(new Set(['npm test']))
        expect(told).toEqual(['ls', 'npm test'])
      } finally {
        vi.useRealTimers()
      }
    }
  )

  // AGY§14 AGY§29
  it('while the machine cannot be reached, an answer to an ask there is refused as one only its terminal can take, no key is pressed, and the ask stays open and named', async () => {
    const { id } = await sessions.launch({ kind: 'agy', cwd: REMOTE_WS })
    overSsh.trajectories[A] = trajectoryOf('t9', waits('10', toRun('ls')))
    mirrored(id, [...TURN_BEGINS, callHook('ls'), titleSays('tool_use')])
    const ask = await namedThere(id, 'ls')
    overSsh.unreachable = true
    for (const reply of ['yes', 'no', 'use pnpm instead'])
      expect(await answerFromOutside(id, reply, ask)).toEqual({ refused: 'only-in-the-terminal' })
    expect(sessions.openApproval(id)).toMatchObject({ id: ask, command: 'ls' })
    noKeyWasPressed()
  }, 20_000)

  // AGY§10 AGY§11
  it.each(['working', 'idle'])(
    "a subagent's ask there, told by a title line that says a confirmation is pending while the main agent is %s, waits for approval and stays named, with every subagent still listed, while more such lines come, and is answered in the subagent's own conversation with no key pressed",
    async (mainAgentIs) => {
      const asksMeanwhile = {
        ...titleSays(mainAgentIs),
        task_count: 1,
        tool_confirmation_pending: true
      }
      const { id } = await sessions.launch({ kind: 'agy', cwd: REMOTE_WS })
      overSsh.trajectories[A] = trajectoryOf('t9', neverAsked())
      overSsh.trajectories[CHILD] = trajectoryOf('t-child', waits('10', toRun('curl example.com')))
      mirrored(id, [
        ...TURN_BEGINS,
        {
          event: 'PreToolUse',
          input: {
            conversationId: A,
            stepIdx: 1,
            toolCall: {
              name: 'invoke_subagent',
              args: {
                Subagents: [
                  { TypeName: 'research', Role: 'Reader' },
                  { TypeName: 'research', Role: 'Writer' }
                ]
              }
            }
          }
        },
        {
          event: 'SessionStart',
          input: { conversationId: CHILD, parentConversationId: A }
        },
        asksMeanwhile
      ])
      const ask = await namedThere(id, 'curl example.com')
      const running = sessions.list()[0].background
      expect(running).toMatchObject([{ id: CHILD, kind: 'agent' }, { kind: 'agent' }])
      mirrored(id, [
        ...(mainAgentIs === 'working'
          ? [{ event: 'PreInvocation', input: { conversationId: A, invocationNum: 1 } }]
          : []),
        asksMeanwhile
      ])
      expect(sessions.openApproval(id)?.id).toBe(ask)
      expect(sessions.list()[0].background).toEqual(running)
      expect(shown()).toEqual([{ type: 'prompt' }, { type: 'notify', need: 'approval' }])
      expect(await answerFromOutside(id, 'yes', ask)).toEqual({ taken: 'now' })
      expect(overSsh.answersTaken).toEqual([allows(1, CHILD, 't-child')])
      noKeyWasPressed()
    }
  )

  // AGY§10 AGY§11
  it("a subagent's ask there that still waits when the main agent's turn ends asks for approval again, and is told again to whoever shows asks", async () => {
    const { id } = await sessions.launch({ kind: 'agy', cwd: REMOTE_WS })
    const told = asksToldToWhoeverShowsThem(id)
    overSsh.trajectories[A] = trajectoryOf('t9', neverAsked())
    overSsh.trajectories[CHILD] = trajectoryOf('t-child', waits('10', toRun('curl example.com')))
    const asksWhile = (mainAgentIs: string): Record<string, unknown> => ({
      ...titleSays(mainAgentIs),
      tool_confirmation_pending: true
    })
    mirrored(id, [
      ...TURN_BEGINS,
      { event: 'SessionStart', input: { conversationId: CHILD, parentConversationId: A } },
      asksWhile('working')
    ])
    await namedThere(id, 'curl example.com')
    mirrored(id, [
      { event: 'Stop', input: { conversationId: A, fullyIdle: false } },
      asksWhile('idle')
    ])
    await namedThere(id, 'curl example.com')
    await vi.waitFor(() => expect(told).toEqual(['curl example.com', 'curl example.com']))
    expect(shown()).toEqual([
      { type: 'prompt' },
      { type: 'notify', need: 'approval' },
      { type: 'stop' },
      { type: 'notify', need: 'approval' }
    ])
  })

  const questionHook = (question: string, stepIdx = 1): Record<string, unknown> => ({
    event: 'PreToolUse',
    input: {
      conversationId: A,
      stepIdx,
      toolCall: {
        name: 'ask_question',
        args: { questions: [{ question, options: ['Red', 'Green'] }] }
      }
    }
  })
  const questionNamed = (id: string, question: string): Promise<void> =>
    vi.waitFor(() => expect(sessions.openQuestion(id)?.questions).toMatchObject([{ question }]), {
      timeout: 5000
    })

  // AGY§11 AGY§29
  it.each(KEYS_AROUND_A_QUESTION_THAT_WAITS_SINCE_13)(
    'a question agy asks there, whose title line says tool_use with no confirmation pending, waits for an answer; with a key the owner pressed $pressed, it is left to its terminal only when that key was for it',
    async ({ keyAt, outcome }) => {
      const { id } = await sessions.launch({ kind: 'agy', cwd: REMOTE_WS })
      overSsh.trajectories[A] = trajectoryOf(
        't9',
        waitedAndRan('10', '12', toRun('ls')),
        waits('13', toPickAColour('Which colour?'))
      )
      mirrored(id, [
        ...TURN_BEGINS,
        questionHook('Which colour?'),
        { conversation_id: A, agent_state: 'tool_use' }
      ])
      await questionNamed(id, 'Which colour?')
      expect(shown()).toEqual([{ type: 'prompt' }, { type: 'notify', need: 'input' }])
      expect(await answerFromOutside(id, 'Green', undefined, momentOf(keyAt))).toEqual(outcome)
      expect(overSsh.answersTaken).toEqual(
        'taken' in outcome ? [picksGreen('Which colour?', 2)] : []
      )
      noKeyWasPressed()
    }
  )

  // AGY§11 AGY§29
  it.each([
    ['once Koloft showed the first', true],
    ['in the pull that also brought the first', false]
  ])(
    'a second question agy asks there, in the same mirror pull that ends the first one the owner answered in the terminal, %s, still takes an outside answer, as the keys on the first came before it',
    async (_when, firstShown) => {
      const { id } = await sessions.launch({ kind: 'agy', cwd: REMOTE_WS })
      const first = [
        ...TURN_BEGINS,
        questionHook('Which colour?'),
        { conversation_id: A, agent_state: 'tool_use' }
      ]
      if (firstShown) {
        overSsh.trajectories[A] = trajectoryOf('t9', waits('10', toPickAColour('Which colour?')))
        mirrored(id, first)
        await questionNamed(id, 'Which colour?')
      }
      overSsh.trajectories[A] = trajectoryOf(
        't9',
        waitedAndRan('10', '20', toPickAColour('Which colour?')),
        waits('21', toPickAColour('Which shape?'))
      )
      const keyOnTheFirstAt = momentOf('20')
      mirrored(id, [
        ...(firstShown ? [] : first),
        { conversation_id: A, agent_state: 'working' },
        {
          event: 'PostToolUse',
          input: { conversationId: A, stepIdx: 1, toolCall: { name: 'ask_question', args: {} } }
        },
        questionHook('Which shape?', 2),
        { conversation_id: A, agent_state: 'tool_use' }
      ])
      await questionNamed(id, 'Which shape?')
      expect(await answerFromOutside(id, 'Green', undefined, keyOnTheFirstAt)).toEqual({
        taken: 'now'
      })
      expect(overSsh.answersTaken).toEqual([picksGreen('Which shape?', 2)])
      noKeyWasPressed()
    }
  )

  // AGY§11 AGY§13
  it('a question agy asks there stays a question when an earlier call ends while it is open, as a schedule ends when its timer fires', async () => {
    const { id } = await sessions.launch({ kind: 'agy', cwd: REMOTE_WS })
    overSsh.trajectories[A] = trajectoryOf('t9', waits('10', toPickAColour('Which colour?')))
    const call = (stepIdx: number, name: string, args: Record<string, unknown>) => ({
      conversationId: A,
      stepIdx,
      toolCall: { name, args }
    })
    mirrored(id, [
      { event: 'SessionStart', input: { conversationId: A } },
      { event: 'PreInvocation', input: { conversationId: A } },
      { event: 'PreToolUse', input: call(1, 'schedule', { DurationSeconds: 25 }) },
      {
        event: 'PreToolUse',
        input: call(2, 'ask_question', { questions: [{ question: 'Which colour?' }] })
      },
      { event: 'PostToolUse', input: call(1, 'schedule', { DurationSeconds: 25 }) },
      { conversation_id: A, agent_state: 'tool_use' }
    ])
    await vi.waitFor(() =>
      expect(sessions.openQuestion(id)?.questions).toMatchObject([{ question: 'Which colour?' }])
    )
  })

  // AGY§11 AGY§12
  it('a tool_use title line there after its question was answered, with no new tool call before it, is no question', async () => {
    const { id } = await sessions.launch({ kind: 'agy', cwd: REMOTE_WS })
    overSsh.trajectories[A] = trajectoryOf('t9', waits('10', toPickAColour('Which colour?')))
    const asked = {
      event: 'PreToolUse',
      input: {
        conversationId: A,
        toolCall: { name: 'ask_question', args: { questions: [{ question: 'Which colour?' }] } }
      }
    }
    mirrored(id, [
      { event: 'SessionStart', input: { conversationId: A } },
      { event: 'PreInvocation', input: { conversationId: A } },
      asked,
      { conversation_id: A, agent_state: 'tool_use' }
    ])
    await vi.waitFor(() => expect(sessions.openQuestion(id)).toBeDefined())
    mirrored(id, [
      { conversation_id: A, agent_state: 'working' },
      { event: 'PostToolUse', input: { ...asked.input } },
      { conversation_id: A, agent_state: 'tool_use' }
    ])
    expect(sessions.openQuestion(id)).toBeUndefined()
    expect(shown()).toEqual([
      { type: 'prompt' },
      { type: 'notify', need: 'input' },
      { type: 'prompt' }
    ])
  })

  it('an ask declined with Esc or 4 there, which sends the title script idle and no Stop, leaves waiting for approval at once', async () => {
    const asking = { conversation_id: A, agent_state: 'tool_use', tool_confirmation_pending: true }
    const idle = { conversation_id: A, agent_state: 'idle' }
    const afterEsc = [idle, idle]
    const afterFour = [asking, idle]
    overSsh.trajectories[A] = trajectoryOf('t9', waits('10', toRun('ls')))
    for (const declined of [afterEsc, afterFour]) {
      vi.mocked(sessions['deps'].events).mockClear()
      const { id } = await sessions.launch({ kind: 'agy', cwd: REMOTE_WS })
      mirrored(id, [
        { event: 'SessionStart', input: { conversationId: A } },
        { event: 'PreInvocation', input: { conversationId: A } },
        {
          event: 'PreToolUse',
          input: {
            conversationId: A,
            toolCall: { name: 'run_command', args: { CommandLine: 'ls' } }
          }
        },
        asking
      ])
      await vi.waitFor(() => expect(sessions.openApproval(id)).toMatchObject({ command: 'ls' }))
      mirrored(id, declined)
      expect(shown()).toEqual([
        { type: 'prompt' },
        { type: 'notify', need: 'approval' },
        { type: 'stop' }
      ])
      expect(sessions.openApproval(id)).toBeUndefined()
      await sessions.stop(id)
    }
  })

  it('a turn stopped with Esc there, which sends the title script idle and no Stop, ends once the title has said working, but not on the idle line every prompt sends just before or just after its PreInvocation', async () => {
    const idle = { conversation_id: A, agent_state: 'idle' }
    const working = { conversation_id: A, agent_state: 'working' }
    const preInvocation = { event: 'PreInvocation', input: { conversationId: A } }
    const idleFirst = [idle, preInvocation]
    const idleAfter = [preInvocation, idle]
    for (const prompt of [idleFirst, idleAfter]) {
      vi.mocked(sessions['deps'].events).mockClear()
      const { id } = await sessions.launch({ kind: 'agy', cwd: REMOTE_WS })
      mirrored(id, [
        { event: 'SessionStart', input: { conversationId: A } },
        preInvocation,
        { event: 'Stop', input: { conversationId: A, fullyIdle: true } },
        idle,
        ...prompt
      ])
      const firstTurnAndPrompt = [{ type: 'prompt' }, { type: 'stop' }, { type: 'prompt' }]
      expect(shown()).toEqual(firstTurnAndPrompt)
      mirrored(id, [working, idle, idle])
      expect(shown()).toEqual([...firstTurnAndPrompt, { type: 'stop' }])
      await sessions.stop(id)
    }
  })

  it('a tab started on a conversation there, whose first title line carries its id and idle before anyone types, shows idle so Koloft can type into it, and again when it moves to another conversation, but not on the idle line that follows a finished turn', async () => {
    const { id } = await sessions.launch({ kind: 'agy', cwd: REMOTE_WS })
    mirrored(id, [{ conversation_id: A, agent_state: 'idle' }])
    expect(sessions.list()[0].nativeSessionId).toBe(A)
    expect(shown()).toEqual([{ type: 'stop' }])
    mirrored(id, [
      { event: 'PreInvocation', input: { conversationId: A } },
      { event: 'Stop', input: { conversationId: A, fullyIdle: true } },
      { conversation_id: A, agent_state: 'idle' },
      { conversation_id: B, agent_state: 'idle' }
    ])
    expect(sessions.list()[0].nativeSessionId).toBe(B)
    expect(shown()).toEqual([
      { type: 'stop' },
      { type: 'prompt' },
      { type: 'stop' },
      { type: 'stop' }
    ])
  })

  // AGY§12
  it("a tab on that machine learns where agy keeps its conversations there from the first hook, and its Scratchpad follows it to the next conversation after /clear, even when that one's first hook comes before the switch", async () => {
    const { id } = await sessions.launch({ kind: 'agy', cwd: REMOTE_WS })
    const brain = '/home/me/.koloft/agy/work/antigravity-cli/brain'
    mirrored(id, [
      {
        event: 'SessionStart',
        input: { conversationId: A, artifactDirectoryPath: `${brain}/${A}` }
      }
    ])
    expect(sessions.list()[0].scratchpadDir).toBe(`ssh://devbox${brain}/${A}`)
    mirrored(id, [
      {
        event: 'SessionStart',
        input: { conversationId: B, artifactDirectoryPath: `${brain}/${B}` }
      },
      { conversation_id: B, agent_state: 'idle' }
    ])
    expect(sessions.list()[0]).toMatchObject({
      nativeSessionId: B,
      scratchpadDir: `ssh://devbox${brain}/${B}`
    })
  })

  // ADR-0066
  it('what the start on that machine wrote about the agy that runs is told once, in a notice that names the machine, and not again when Koloft starts again and attaches to a session it was already told of', async () => {
    const words = 'This session runs Antigravity CLI 1.6.0. Koloft is tested with 1.6.4.'
    const told = vi.mocked(sessions['deps'].error).mock.calls
    const { id } = await sessions.launch({ kind: 'agy', cwd: REMOTE_WS })
    mirrored(id, [{ koloft: words }])
    mirrored(id, [{ event: 'SessionStart', input: { conversationId: A } }])
    expect(sessions.list().map((s) => s.nativeSessionId)).toEqual([A])
    expect(told).toEqual([[`On devbox: ${words}`]])

    machine.attach = true
    machine.alive.add(B)
    machine.held = true
    remoteMember(B)
    fs.writeFileSync(path.join(mirror, `k-${B}.agy-log`), 'pty-old.agy.jsonl')
    mirrored('pty-old', [
      { koloft: words },
      { event: 'SessionStart', input: { conversationId: B } }
    ])
    koloftQuitWithTheMirrorAsItIsNow()
    const attached = await sessions.resume({
      sessionId: agySessionKey(B, 'devbox'),
      cwd: REMOTE_WS
    })
    await vi.waitFor(() => expect(sessions.list()).toHaveLength(2))
    mirrored('pty-old', [{ event: 'PreInvocation', input: { conversationId: B } }])
    expect(runtime.statusOf(attached.id)).toBe('working')
    expect(told).toHaveLength(1)
  })

  it("closing the tab ends the machine's tmux session by the name agy's title script gave it, by the conversation's name when only a title that tells no name came, and by the tab's launch name before any title, bound by a hook or not; quitting Koloft leaves a tab with a conversation running, also one whose tmux session still has its launch name, and ends one with none under its launch name alone", async () => {
    const first = await sessions.launch({ kind: 'agy', cwd: REMOTE_WS })
    machine.tmuxThere = `k-${B}`
    await sessions.stop(first.id)
    machine.tmuxThere = null
    const second = await sessions.launch({ kind: 'agy', cwd: REMOTE_WS })
    mirrored(second.id, [{ event: 'SessionStart', input: { conversationId: A } }])
    await sessions.stop(second.id)
    const older = await sessions.launch({ kind: 'agy', cwd: REMOTE_WS })
    mirrored(older.id, [titleSays('idle')])
    await sessions.stop(older.id)
    const third = await sessions.launch({ kind: 'agy', cwd: REMOTE_WS })
    await sessions.stop(third.id)
    const closed = [`k-${B}`, `m-${second.id}-t`, `k-${A}`, `m-${third.id}-t`]
    expect(machine.ended).toEqual(closed)
    const talking = await sessions.launch({ kind: 'agy', cwd: REMOTE_WS })
    mirrored(talking.id, [{ event: 'SessionStart', input: { conversationId: A } }])
    const neverRenamed = await sessions.launch({ kind: 'agy', cwd: REMOTE_WS })
    mirrored(neverRenamed.id, [
      { ...titleSays('idle'), conversation_id: B },
      { tmux: `m-${neverRenamed.id}-t` }
    ])
    const untouched = await sessions.launch({ kind: 'agy', cwd: REMOTE_WS })
    machine.tmuxThere = `k-${B}`
    await sessions.stopAll()
    expect(machine.ended).toEqual([...closed, `m-${untouched.id}-t`])
  })

  const filesTheCostIsKeptIn = (): string[] =>
    machine.sh.filter((c) => c.script === AGY_KEEP_COST_SH).map((c) => c.args[0])
  const costFilesRemoved = (): string[] =>
    machine.sh.filter((c) => c.script === AGY_DROP_COST_SH).map((c) => c.args[0])

  const takenBackAfterARestart = async (attach: boolean) => {
    remoteMember(A)
    machine.attach = attach
    if (attach) machine.alive.add(A)
    const deps = sessions['deps']
    const there = deps.remote.machine('devbox')
    const end = vi.fn<Machine['tmux']['end']>(async () => undefined)
    vi.spyOn(deps.remote, 'machine').mockReturnValue({
      ...there,
      tmux: { ...there.tmux, end }
    } as Machine)
    const { id } = await sessions.resume({
      sessionId: agySessionKey(A, 'devbox'),
      cwd: REMOTE_WS,
      agentStartedUnder: 'pty-gone'
    })
    return { id, end }
  }

  // ADR-0044
  it.each([
    { how: 'when it came back on the agy that still runs', attach: true },
    { how: 'when the machine could not say that it still runs', attach: false }
  ])(
    'closing a tab taken back after a Koloft restart tells the machine which tab started its agy, so that one is ended, and removes the cost file with it, $how',
    async ({ attach }) => {
      const { id, end } = await takenBackAfterARestart(attach)
      await sessions.stop(id)
      expect(end.mock.calls).toEqual([[expect.any(String), id, 'pty-gone']])
      expect(costFilesRemoved()).toEqual([`${attach ? 'pty-gone' : id}.agy-cost`])
    }
  )

  // ADR-0044
  it('a tab taken back after a Koloft restart whose terminal ends by itself, as when its files could not land on the machine, names no other tab there, so the agy that still works there is left alone, with the cost file its status line reads', async () => {
    const FILES_DID_NOT_LAND_EXIT = 4
    const { id, end } = await takenBackAfterARestart(true)
    vi.mocked(pty.get).mockReturnValue({ id, alive: false })
    await sessions.stop(id, FILES_DID_NOT_LAND_EXIT)
    expect(end.mock.calls).toEqual([[expect.any(String), id, undefined]])
    expect(costFilesRemoved()).toEqual([])
  })

  it("a tab whose tmux session left the machine closes once the machine still lacks it a moment later, also when the tab shows a newer conversation by then; a tab whose own session has another name stays open, its session running, when another tmux session that had its conversation's name leaves", async () => {
    vi.useFakeTimers({ toFake: ['setTimeout'] })
    try {
      const { id } = await sessions.launch({ kind: 'agy', cwd: REMOTE_WS })
      mirrored(id, [titleSays('idle'), { tmux: `k-${A}` }])
      sessions.noticeRemoteExits('devbox', [A])
      await vi.runAllTimersAsync()
      expect(sessions.list()).toEqual([])
      expect(machine.ended).toEqual([`k-${A}`])

      const movedOn = await sessions.launch({ kind: 'agy', cwd: REMOTE_WS })
      mirrored(movedOn.id, [
        { ...titleSays('idle'), conversation_id: CHILD },
        { tmux: `k-${CHILD}` },
        { ...titleSays('idle'), conversation_id: B },
        { tmux: `k-${CHILD}` }
      ])
      sessions.noticeRemoteExits('devbox', [B])
      await vi.runAllTimersAsync()
      expect(sessions.list().map((s) => s.nativeSessionId)).toEqual([B])
      expect(machine.ended).toEqual([`k-${A}`])
      sessions.noticeRemoteExits('devbox', [CHILD])
      await vi.runAllTimersAsync()
      expect(sessions.list()).toEqual([])
      expect(machine.ended).toEqual([`k-${A}`, `k-${CHILD}`])

      const neverRenamed = await sessions.launch({ kind: 'agy', cwd: REMOTE_WS })
      mirrored(neverRenamed.id, [
        { ...titleSays('idle'), conversation_id: B },
        { tmux: `m-${neverRenamed.id}-t` }
      ])
      sessions.noticeRemoteExits('devbox', [B])
      await vi.runAllTimersAsync()
      expect(sessions.list().map((s) => s.nativeSessionId)).toEqual([B])
      expect(machine.ended).toEqual([`k-${A}`, `k-${CHILD}`])
    } finally {
      vi.useRealTimers()
    }
  })

  // AGY§11
  it.each([
    {
      how: 'found through the pointer the title script left, whichever tab started that agy',
      pointer: 'pty-old.agy.jsonl',
      agentStartedUnder: 'pty-gone'
    },
    {
      how: 'named by the tab that started that agy when this Mac has no such pointer',
      pointer: undefined,
      agentStartedUnder: 'pty-old'
    }
  ])(
    'resuming a conversation tmux still runs there attaches to it: the tab binds at once, reads waiting from the turn that already ended without reporting that turn or what it asked again (nor when its background work ends), follows the log its agy writes, and keeps the cost in the file the status line there reads, both $how',
    async ({ pointer, agentStartedUnder }) => {
      machine.attach = true
      machine.alive.add(A)
      machine.held = true
      remoteMember(A)
      if (pointer) fs.writeFileSync(path.join(mirror, `k-${A}.agy-log`), pointer)
      const old = path.join(mirror, 'pty-old.agy.jsonl')
      const prompt = JSON.stringify({ event: 'PreInvocation', input: { conversationId: A } }) + '\n'
      const stop = (fullyIdle: boolean): string =>
        JSON.stringify({ event: 'Stop', input: { conversationId: A, fullyIdle } }) + '\n'
      const askedThenAnswered = JSON.stringify(titleSays('tool_use')) + '\n'
      fs.writeFileSync(old, prompt + askedThenAnswered + stop(false))
      const conversation = path.join(home, 'mirror-gemini')
      appendConversation(conversation, A, [
        { type: 'USER_INPUT', content: ownerTyped('before the restart') },
        { type: 'PLANNER_RESPONSE', content: 'Already told.' }
      ])
      koloftQuitWithTheMirrorAsItIsNow()
      const { id } = await sessions.resume({
        sessionId: agySessionKey(A, 'devbox'),
        cwd: REMOTE_WS,
        agentStartedUnder
      })
      await vi.waitFor(() => expect(sessions.list()[0]?.nativeSessionId).toBe(A))
      expect(shown()).toEqual([{ type: 'stop' }])
      fs.appendFileSync(old, stop(true) + prompt)
      sessions.mirrorPulled('devbox')
      expect(runtime.statusOf(id)).toBe('working')
      expect(shown()).toEqual([{ type: 'stop' }, { type: 'prompt' }])
      expect(events('turn-ended')).toEqual([])

      appendConversation(conversation, A, [
        { type: 'USER_INPUT', content: ownerTyped('after the restart') },
        { type: 'PLANNER_RESPONSE', content: 'Done.', input_tokens: 1000, output_tokens: 200 }
      ])
      const model = {
        conversation_id: A,
        agent_state: 'working',
        model: FLASH_HIGH_AS_AGY_REPORTS_IT
      }
      fs.appendFileSync(old, JSON.stringify(model) + '\n' + stop(true))
      sessions.mirrorPulled('devbox')
      await vi.waitFor(() => expect(filesTheCostIsKeptIn()).toEqual(['pty-old.agy-cost']))
      expect(events('turn-ended')).toHaveLength(1)
    }
  )

  // AGY§11
  it('a tab taken back after a Koloft restart whose agy is gone there, so that it starts its own, follows the log and keeps the cost under its own name', async () => {
    remoteMember(A)
    const { id } = await sessions.resume({
      sessionId: agySessionKey(A, 'devbox'),
      cwd: REMOTE_WS,
      agentStartedUnder: 'pty-old'
    })
    appendConversation(path.join(home, 'mirror-gemini'), A, [
      { type: 'USER_INPUT', content: ownerTyped('after the restart') },
      { type: 'PLANNER_RESPONSE', content: 'Done.', input_tokens: 1000, output_tokens: 200 }
    ])
    mirrored(id, [
      { conversation_id: A, agent_state: 'working', model: FLASH_HIGH_AS_AGY_REPORTS_IT },
      { event: 'PreInvocation', input: { conversationId: A } },
      { event: 'Stop', input: { conversationId: A, fullyIdle: true } }
    ])
    await vi.waitFor(() => expect(filesTheCostIsKeptIn()).toEqual([`${id}.agy-cost`]))
  })

  describe('a conversation that ran on there while Koloft was closed, taken back once Koloft reopens', () => {
    const AGY_LOG_END_READ_ON_ATTACH_BYTES = 256 * 1024
    const logLines = (lines: unknown[]): string =>
      lines.map((l) => JSON.stringify(l) + '\n').join('')
    const hookLine = (event: string, input: Record<string, unknown> = {}): unknown => ({
      event,
      input: { conversationId: A, ...input }
    })
    const promptSent = hookLine('PreInvocation')
    const turnEnded = hookLine('Stop', { fullyIdle: true })
    const turnFailed = hookLine('Stop', {
      terminationReason: 'ERROR',
      error: 'API error 429: rate limit exceeded',
      fullyIdle: true
    })
    const asked = (words: string): StepFixture => ({
      type: 'USER_INPUT',
      content: ownerTyped(words)
    })
    const answered = (words: string): StepFixture => ({ type: 'PLANNER_RESPONSE', content: words })
    const OLDER = [asked('an older question'), answered('an older answer')]
    const OPEN_AT_THE_QUIT = [asked('the question open at the quit'), answered('the answer to it')]
    const RUN_WHILE_CLOSED = [asked('a later question'), answered('a later answer')]
    const BEFORE_THE_QUIT = [hookLine('SessionStart'), promptSent, turnEnded, promptSent]
    const oldLog = (): string => path.join(mirror, 'pty-old.agy.jsonl')
    const reported = (): unknown[] =>
      events('turn-ended').map((e) => {
        const { turn } = e as Extract<SessionEvent, { type: 'turn-ended' }>
        return {
          said: turn.said.map((l) => l.text),
          reply: turn.reply,
          ...(turn.cutShort && { cutShort: turn.cutShort, error: turn.error })
        }
      })
    const theOneOpenAtTheQuit = {
      said: ['the question open at the quit'],
      reply: 'the answer to it'
    }

    function koloftQuitThenTheConversationRanOn(
      beforeTheQuit: unknown[],
      whileClosed: unknown[],
      conversation: StepFixture[]
    ): void {
      machine.attach = true
      machine.alive.add(A)
      machine.held = true
      remoteMember(A)
      fs.writeFileSync(path.join(mirror, `k-${A}.agy-log`), 'pty-old.agy.jsonl')
      fs.writeFileSync(oldLog(), logLines(beforeTheQuit))
      appendConversation(path.join(home, 'mirror-gemini'), A, conversation)
      koloftQuitWithTheMirrorAsItIsNow()
      fs.appendFileSync(oldLog(), logLines(whileClosed))
    }

    async function takeItBack(): Promise<string> {
      const { id } = await sessions.resume({
        sessionId: agySessionKey(A, 'devbox'),
        cwd: REMOTE_WS
      })
      await vi.waitFor(() => expect(sessions.list()[0]?.nativeSessionId).toBe(A))
      return id
    }

    function aLiveTurn(words: string): void {
      appendConversation(path.join(home, 'mirror-gemini'), A, [
        asked(words),
        answered(`Answer to: ${words}`)
      ])
      fs.appendFileSync(oldLog(), logLines([promptSent, turnEnded]))
      sessions.mirrorPulled('devbox')
    }

    it('reports the turn that was open when Koloft quit and ended while it was closed once, with its own words, as a turn just ended, and then the turns that run after the attach as they come', async () => {
      koloftQuitThenTheConversationRanOn(
        BEFORE_THE_QUIT,
        [turnEnded],
        [...OLDER, ...OPEN_AT_THE_QUIT]
      )
      const id = await takeItBack()
      await vi.waitFor(() => expect(reported()).toEqual([theOneOpenAtTheQuit]))
      expect(shown()).toEqual([{ type: 'prompt' }, { type: 'stop' }])
      expect(runtime.statusOf(id)).not.toBe('working')
      aLiveTurn('a live question')
      await vi.waitFor(() =>
        expect(reported()).toEqual([
          theOneOpenAtTheQuit,
          { said: ['a live question'], reply: 'Answer to: a live question' }
        ])
      )
    })

    // AGY§12 AGY§22
    it('reports the turn that was open when Koloft quit and ended with an error while it was closed as failed, with that error', async () => {
      koloftQuitThenTheConversationRanOn(
        BEFORE_THE_QUIT,
        [turnFailed],
        [...OLDER, ...OPEN_AT_THE_QUIT]
      )
      const id = await takeItBack()
      await vi.waitFor(() =>
        expect(reported()).toEqual([
          {
            ...theOneOpenAtTheQuit,
            cutShort: 'failed',
            error: 'API error 429: rate limit exceeded'
          }
        ])
      )
      expect(runtime.failedTurn(id)).toBe('API error 429: rate limit exceeded')
    })

    it('of the turns that ran while Koloft was closed, reports only the end of the one open when Koloft quit, with its own words, never one that started after it', async () => {
      koloftQuitThenTheConversationRanOn(
        BEFORE_THE_QUIT,
        [turnEnded, promptSent, turnEnded, promptSent, turnFailed],
        [...OLDER, ...OPEN_AT_THE_QUIT, ...RUN_WHILE_CLOSED, ...RUN_WHILE_CLOSED]
      )
      await takeItBack()
      await vi.waitFor(() => expect(reported()).toEqual([theOneOpenAtTheQuit]))
      aLiveTurn('a live question')
      await vi.waitFor(() => expect(reported()).toHaveLength(2))
      expect(reported()).toEqual([
        theOneOpenAtTheQuit,
        { said: ['a live question'], reply: 'Answer to: a live question' }
      ])
    })

    it('reports the end of the turn open when Koloft quit with its own words, and leaves a turn started after it while Koloft was closed running and unreported', async () => {
      koloftQuitThenTheConversationRanOn(
        BEFORE_THE_QUIT,
        [turnEnded, promptSent],
        [...OLDER, ...OPEN_AT_THE_QUIT, RUN_WHILE_CLOSED[0]]
      )
      const id = await takeItBack()
      await vi.waitFor(() => expect(reported()).toEqual([theOneOpenAtTheQuit]))
      expect(runtime.statusOf(id)).toBe('working')
      expect(shown().at(-1)).toEqual({ type: 'prompt' })
    })

    it('reports nothing of a turn open when Koloft quit that was stopped with Esc while it was closed, and does not take the end of the turn after it as its end', async () => {
      koloftQuitThenTheConversationRanOn(
        [...BEFORE_THE_QUIT, { conversation_id: A, agent_state: 'working' }],
        [{ conversation_id: A, agent_state: 'idle' }, promptSent, turnEnded],
        [...OLDER, asked('the question open at the quit'), ...RUN_WHILE_CLOSED]
      )
      await takeItBack()
      aLiveTurn('a live question')
      await vi.waitFor(() => expect(reported()).not.toEqual([]))
      expect(reported()).toEqual([
        { said: ['a live question'], reply: 'Answer to: a live question' }
      ])
    })

    it('reports the turn that was open when Koloft quit even when the log grew by more than one read of its end while Koloft was closed', async () => {
      const cronFiringsLongerThanOneReadOfTheLog = logLines([turnEnded]).repeat(
        LOTS_OF_CRON_FIRINGS
      )
      expect(cronFiringsLongerThanOneReadOfTheLog.length).toBeGreaterThan(
        AGY_LOG_END_READ_ON_ATTACH_BYTES
      )
      koloftQuitThenTheConversationRanOn(
        BEFORE_THE_QUIT,
        [turnEnded],
        [...OLDER, ...OPEN_AT_THE_QUIT]
      )
      fs.appendFileSync(oldLog(), cronFiringsLongerThanOneReadOfTheLog)
      await takeItBack()
      await vi.waitFor(() => expect(reported()).toEqual([theOneOpenAtTheQuit]))
    })

    it('when the first pull of the hook folder in this run failed and the mirror still holds the log as it was before Koloft quit, reports of what the next good pull brings only the end of the turn open when Koloft quit', async () => {
      koloftQuitThenTheConversationRanOn(
        BEFORE_THE_QUIT,
        [],
        [...OLDER, ...OPEN_AT_THE_QUIT, ...RUN_WHILE_CLOSED]
      )
      machine.mirrorPulledThisRun = false
      await takeItBack()
      fs.appendFileSync(oldLog(), logLines([turnEnded, promptSent, turnEnded]))
      machine.mirrorPulledThisRun = true
      sessions.mirrorPulled('devbox')
      await vi.waitFor(() => expect(reported()).toEqual([theOneOpenAtTheQuit]))
      aLiveTurn('a live question')
      await vi.waitFor(() => expect(reported()).toHaveLength(2))
      expect(reported()).toEqual([
        theOneOpenAtTheQuit,
        { said: ['a live question'], reply: 'Answer to: a live question' }
      ])
    })

    it('does not report again the end of the turn open when Koloft quit when the same conversation is taken back a second time in the same run', async () => {
      koloftQuitThenTheConversationRanOn(
        BEFORE_THE_QUIT,
        [turnEnded],
        [...OLDER, ...OPEN_AT_THE_QUIT]
      )
      const first = await takeItBack()
      await vi.waitFor(() => expect(reported()).toEqual([theOneOpenAtTheQuit]))
      await sessions.stop(first)
      const itsTmuxStillRunsThere = (): void => void machine.ended.splice(0)
      itsTmuxStillRunsThere()
      await takeItBack()
      aLiveTurn('a live question')
      await vi.waitFor(() => expect(reported()).toHaveLength(2))
      expect(reported()).toEqual([
        theOneOpenAtTheQuit,
        { said: ['a live question'], reply: 'Answer to: a live question' }
      ])
    })
  })

  // AGY§8
  it('a conversation resumed there lists the files it wrote before, under that machine, from the transcript the machine mirrors back', async () => {
    machine.attach = true
    machine.alive.add(A)
    machine.held = true
    remoteMember(A)
    fs.writeFileSync(path.join(mirror, `k-${A}.agy-log`), 'pty-old.agy.jsonl')
    fs.writeFileSync(path.join(mirror, 'pty-old.agy.jsonl'), '')
    appendConversation(
      path.join(home, 'mirror-gemini'),
      A,
      writesBeforeTheResume('/home/me/proj/made.txt', '/home/me/proj/edited.md', '/home/me/gone')
    )
    await sessions.resume({ sessionId: agySessionKey(A, 'devbox'), cwd: REMOTE_WS })
    await vi.waitFor(() => expect(sessions.list()[0]?.files).toHaveLength(2))
    expect(sessions.list()[0].files!.map((f) => [f.src, f.added, f.removed])).toEqual([
      [`${REMOTE_WS}/made.txt`, 2, undefined],
      [`${REMOTE_WS}/edited.md`, 2, 1]
    ])
    expect(sessions.list()[0].liveWrites ?? 0).toBe(0)
  })

  // AGY§8 AGY§12
  it.each(['before', 'after'] as const)(
    'another open session is told of the file a conversation resumed there writes now, its lines counted once, and not of the files it wrote before, when the write is seen %s the mirrored transcript that already has it is read',
    async (seen) => {
      let transcriptIsMirrored = (): void => {}
      const pull = new Promise<void>((resolve) => (transcriptIsMirrored = resolve))
      sessions['deps'].remote.nextPull = () => pull
      machine.attach = true
      machine.alive.add(A)
      machine.held = true
      remoteMember(A)
      const log = path.join(mirror, 'pty-old.agy.jsonl')
      fs.writeFileSync(path.join(mirror, `k-${A}.agy-log`), 'pty-old.agy.jsonl')
      fs.writeFileSync(log, '')
      const made = '/home/me/proj/made.txt'
      appendConversation(
        path.join(home, 'mirror-gemini'),
        A,
        writesBeforeTheResume(made, '/home/me/proj/edited.md', '/home/me/gone')
      )
      await sessions.resume({ sessionId: agySessionKey(A, 'devbox'), cwd: REMOTE_WS })
      await vi.waitFor(() => expect(sessions.list()[0]?.nativeSessionId).toBe(A))

      const now = () =>
        events('files-changed').at(-1) as Extract<SessionEvent, { type: 'files-changed' }>
      const theTranscriptIsRead = async (): Promise<void> => {
        transcriptIsMirrored()
        await vi.waitFor(() => expect(now().files).toHaveLength(2))
      }
      const theWriteIsSeen = async (): Promise<void> => {
        const input = {
          conversationId: A,
          stepIdx: MADE_AT_STEP,
          error: '',
          toolCall: { name: 'write_file', args: { Path: made, Content: 'one\ntwo\n' } }
        }
        fs.appendFileSync(log, JSON.stringify({ event: 'PostToolUse', input }) + '\n')
        sessions.mirrorPulled('devbox')
        await vi.waitFor(() => expect(now().liveWrites).toBe(1))
      }
      if (seen === 'before') await theWriteIsSeen()
      await theTranscriptIsRead()
      if (seen === 'after') await theWriteIsSeen()

      expect(await filesToldToASessionThatWroteThemAll(REMOTE_WS, now())).toEqual(['made.txt'])
      expect(now().files.find((f) => f.label === 'made.txt')).toMatchObject({ added: 2 })
    }
  )

  // AGY§13
  it('attaching to a conversation tmux still runs there shows a background command started before the restart when the next command of that reply was declined', async () => {
    machine.attach = true
    machine.alive.add(A)
    machine.held = true
    remoteMember(A)
    fs.writeFileSync(path.join(mirror, `k-${A}.agy-log`), 'pty-old.agy.jsonl')
    const hookLine = (event: string, input: Record<string, unknown>): Record<string, unknown> => ({
      event,
      input: { conversationId: A, ...input }
    })
    fs.writeFileSync(
      path.join(mirror, 'pty-old.agy.jsonl'),
      [
        hookLine('SessionStart', {}),
        hookLine('PreInvocation', { invocationNum: 0 }),
        hookLine('PreToolUse', { stepIdx: 2, toolCall: command('sleep 60') }),
        titleSays('tool_use'),
        titleSays('working'),
        hookLine('PreToolUse', { stepIdx: 3, toolCall: command('echo declined-one') }),
        titleSays('tool_use', 1),
        titleSays('working', 1),
        titleSays('idle', 1)
      ]
        .map((l) => JSON.stringify(l) + '\n')
        .join('')
    )
    koloftQuitWithTheMirrorAsItIsNow()
    await sessions.resume({ sessionId: agySessionKey(A, 'devbox'), cwd: REMOTE_WS })
    await vi.waitFor(() => expect(sessions.list()[0]?.nativeSessionId).toBe(A))
    expect(sessions.list()[0].background).toEqual([
      { id: `${A}/task-2`, kind: 'command', label: 'sleep 60', state: 'working', stoppable: true }
    ])
  })

  // AGY§13 AGY§16
  it('attaching to a conversation tmux still runs there, whose log names no end for a command declined from outside nor for one still running, shows only what agy there says is running', async () => {
    machine.attach = true
    machine.alive.add(A)
    machine.held = true
    remoteMember(A)
    fs.writeFileSync(path.join(mirror, `k-${A}.agy-log`), 'pty-old.agy.jsonl')
    const hookLine = (event: string, input: Record<string, unknown>): Record<string, unknown> => ({
      event,
      input: { conversationId: A, ...input }
    })
    fs.writeFileSync(
      path.join(mirror, 'pty-old.agy.jsonl'),
      [
        hookLine('SessionStart', {}),
        hookLine('PreInvocation', { invocationNum: 0 }),
        hookLine('PreToolUse', { stepIdx: 2, toolCall: command('sleep 60') }),
        hookLine('PreToolUse', { stepIdx: 3, toolCall: command('echo declined-one') }),
        titleSays('tool_use'),
        titleSays('working'),
        hookLine('PreInvocation', { invocationNum: 1 }),
        hookLine('Stop', { fullyIdle: false })
      ]
        .map((l) => JSON.stringify(l) + '\n')
        .join('')
    )
    overSsh.runningInTheBackground = [
      { conversationId: A, taskId: `${A}/task-2`, toolName: 'run_command' }
    ]
    koloftQuitWithTheMirrorAsItIsNow()
    await sessions.resume({ sessionId: agySessionKey(A, 'devbox'), cwd: REMOTE_WS })
    await vi.waitFor(() =>
      expect(sessions.list()[0]?.background?.map((b) => b.label)).toEqual(['sleep 60'])
    )
  })

  // AGY§13
  it('of the commands of one reply that also asks a question there, the tab lists the one agy there says is running, and not the one a hook refused', async () => {
    const { id } = await sessions.launch({ kind: 'agy', cwd: REMOTE_WS })
    overSsh.runningInTheBackground = [
      { conversationId: A, taskId: `${A}/task-3`, toolName: 'run_command' }
    ]
    const question = { name: 'ask_question', args: { questions: [{ question: 'Which colour?' }] } }
    const inOneReply = [command('echo refused'), command('sleep 60'), question]
    mirrored(id, [
      { event: 'SessionStart', input: { conversationId: A } },
      { event: 'PreInvocation', input: { conversationId: A, invocationNum: 0 } },
      ...inOneReply.map((toolCall, i) => ({
        event: 'PreToolUse',
        input: { conversationId: A, stepIdx: i + 2, toolCall }
      }))
    ])
    await vi.waitFor(() =>
      expect(sessions.list()[0]?.background?.map((b) => b.label)).toEqual(['sleep 60'])
    )
  })

  it('attaching to a conversation tmux still runs there holds the tab for a standing cron set before the restart, however long ago, and not for one killed before it', async () => {
    machine.attach = true
    machine.alive.add(A)
    machine.held = true
    remoteMember(A)
    fs.writeFileSync(path.join(mirror, `k-${A}.agy-log`), 'pty-old.agy.jsonl')
    const old = path.join(mirror, 'pty-old.agy.jsonl')
    const line = (event: string, input: Record<string, unknown>): string =>
      JSON.stringify({ event, input: { conversationId: A, ...input } }) + '\n'
    fs.writeFileSync(
      old,
      line('PreToolUse', { toolCall: STANDING_CRON, stepIdx: 2 }) +
        line('PreInvocation', { invocationNum: 1 }) +
        line('PostToolUse', { stepIdx: 4, error: '', toolCall: killTask(`${A}/task-2`) }) +
        line('PreToolUse', { toolCall: STANDING_CRON, stepIdx: 6 }) +
        line('PreInvocation', { invocationNum: 2 }) +
        line('Stop', { fullyIdle: true }).repeat(LOTS_OF_CRON_FIRINGS) +
        line('Stop', { fullyIdle: true })
    )
    koloftQuitWithTheMirrorAsItIsNow()
    const { id } = await sessions.resume({ sessionId: agySessionKey(A, 'devbox'), cwd: REMOTE_WS })
    await vi.waitFor(() => expect(shown()).toEqual([{ type: 'stop' }]))
    expect(await runtime.stillWorking(id)).toBe(true)
    fs.appendFileSync(old, line('PostToolUse', { toolCall: STANDING_CRON, stepIdx: 6 }))
    sessions.mirrorPulled('devbox')
    expect(await runtime.stillWorking(id)).toBe(false)
  })

  it('a remote tab, with no task list to ask, shows a daemon and names a plain background command once a turn-over title counts tasks, drops them once one counts none, and never shows a command that was declined, which no model call follows; on an agy that never sends task_count it keeps them', async () => {
    const background = (tabId: string): unknown =>
      sessions.list().find((s) => s.tabId === tabId)?.background
    const pre = (
      conversationId: string,
      stepIdx = 2,
      toolCall = daemon('npm run dev')
    ): unknown => ({
      event: 'PreToolUse',
      input: { conversationId, stepIdx, toolCall }
    })
    const modelCall = (conversationId: string, invocationNum: number): unknown => ({
      event: 'PreInvocation',
      input: { conversationId, invocationNum }
    })
    const counting = (await sessions.launch({ kind: 'agy', cwd: REMOTE_WS })).id
    mirrored(counting, [
      { event: 'SessionStart', input: { conversationId: A } },
      modelCall(A, 0),
      pre(A),
      { conversation_id: A, agent_state: 'tool_use', tool_confirmation_pending: true }
    ])
    expect(background(counting)).toBeUndefined()
    mirrored(counting, [
      modelCall(A, 1),
      pre(A, 4, command('sleep 45')),
      modelCall(A, 2),
      { event: 'Stop', input: { conversationId: A, fullyIdle: false } },
      modelCall(A, 0),
      pre(A, 8, command('rm -rf build')),
      { conversation_id: A, agent_state: 'idle', task_count: 2 }
    ])
    expect(background(counting)).toEqual([
      {
        id: `${A}/task-2`,
        kind: 'server',
        label: 'npm run dev',
        state: 'waiting'
      },
      { id: `${A}/task-4`, kind: 'command', label: 'sleep 45', state: 'working', stoppable: true }
    ])
    mirrored(counting, [{ conversation_id: A, agent_state: 'idle' }])
    expect(background(counting)).toBeUndefined()
    const older = (await sessions.launch({ kind: 'agy', cwd: REMOTE_WS })).id
    mirrored(older, [
      { event: 'SessionStart', input: { conversationId: B } },
      pre(B),
      modelCall(B, 1),
      { conversation_id: B, agent_state: 'idle' }
    ])
    expect(background(older)).toEqual([
      { id: `${B}/task-2`, kind: 'server', label: 'npm run dev', state: 'waiting' }
    ])
  })

  it('attaching to a conversation tmux still runs there shows the daemons it left running, and not one a later turn-over title stopped counting', async () => {
    machine.attach = true
    machine.alive.add(A)
    machine.held = true
    remoteMember(A)
    fs.writeFileSync(path.join(mirror, `k-${A}.agy-log`), 'pty-old.agy.jsonl')
    const line = (event: string, input: Record<string, unknown>): string =>
      JSON.stringify({ event, input: { conversationId: A, ...input } }) + '\n'
    const titled = (taskCount: number): string =>
      JSON.stringify({ conversation_id: A, agent_state: 'idle', task_count: taskCount }) + '\n'
    fs.writeFileSync(
      path.join(mirror, 'pty-old.agy.jsonl'),
      line('PreToolUse', { toolCall: daemon('python3 -m http.server 8077'), stepIdx: 2 }) +
        line('PreInvocation', { invocationNum: 1 }) +
        titled(1) +
        JSON.stringify({ conversation_id: A, agent_state: 'idle' }) +
        '\n' +
        line('PreToolUse', { toolCall: daemon('npm run watch'), stepIdx: 6 }) +
        line('PreInvocation', { invocationNum: 1 }) +
        line('Stop', { fullyIdle: true }) +
        titled(1)
    )
    await sessions.resume({ sessionId: agySessionKey(A, 'devbox'), cwd: REMOTE_WS })
    await vi.waitFor(() =>
      expect(sessions.list()[0]?.background).toEqual([
        {
          id: `${A}/task-6`,
          kind: 'server',
          label: 'npm run watch',
          state: 'waiting'
        }
      ])
    )
  })

  it('a finished remote tab that never scheduled anything is not held once /clear moves it on', async () => {
    machine.attach = true
    machine.alive.add(A)
    machine.held = true
    remoteMember(A)
    fs.writeFileSync(path.join(mirror, `k-${A}.agy-log`), 'pty-old.agy.jsonl')
    const old = path.join(mirror, 'pty-old.agy.jsonl')
    fs.writeFileSync(
      old,
      JSON.stringify({ event: 'Stop', input: { conversationId: A, fullyIdle: true } }) + '\n'
    )
    const { id } = await sessions.resume({ sessionId: agySessionKey(A, 'devbox'), cwd: REMOTE_WS })
    await vi.waitFor(() => expect(shown()).toEqual([{ type: 'stop' }]))
    fs.appendFileSync(old, JSON.stringify({ conversation_id: B, agent_state: 'idle' }) + '\n')
    sessions.mirrorPulled('devbox')
    await vi.waitFor(() => expect(sessions.list()[0].nativeSessionId).toBe(B))
    expect(await runtime.stillWorking(id)).toBe(false)
  })

  it('attaching to a conversation tmux still runs there while it waits for an approval shows it waiting for that approval again', async () => {
    overSsh.trajectories[A] = trajectoryOf('t9', waits('10', toRun('ls')))
    machine.attach = true
    machine.alive.add(A)
    machine.held = true
    remoteMember(A)
    fs.writeFileSync(path.join(mirror, `k-${A}.agy-log`), 'pty-old.agy.jsonl')
    fs.writeFileSync(
      path.join(mirror, 'pty-old.agy.jsonl'),
      [
        { event: 'PreInvocation', input: { conversationId: A } },
        {
          event: 'PreToolUse',
          input: {
            conversationId: A,
            toolCall: { name: 'run_command', args: { CommandLine: 'ls' } }
          }
        },
        { conversation_id: A, agent_state: 'tool_use', tool_confirmation_pending: true }
      ]
        .map((l) => JSON.stringify(l) + '\n')
        .join('')
    )
    koloftQuitWithTheMirrorAsItIsNow()
    const { id } = await sessions.resume({ sessionId: agySessionKey(A, 'devbox'), cwd: REMOTE_WS })
    await vi.waitFor(() => expect(sessions.openApproval(id)).toMatchObject({ command: 'ls' }))
    expect(shown()).toEqual([{ type: 'notify', need: 'approval' }])
  })

  it('refuses to resume a conversation another agy on that machine holds', async () => {
    machine.held = true
    remoteMember(A)
    await expect(
      sessions.resume({ sessionId: agySessionKey(A, 'devbox'), cwd: REMOTE_WS })
    ).rejects.toThrow(/open in another agy window/)
    expect(machine.launches).toEqual([])
  })

  it('refuses to resume a conversation another agy on that machine holds when Koloft just ended its tmux and the last pull still listed it', async () => {
    machine.held = true
    machine.alive.add(A)
    machine.ended.push(`k-${A}`)
    remoteMember(A)
    await expect(
      sessions.resume({ sessionId: agySessionKey(A, 'devbox'), cwd: REMOTE_WS })
    ).rejects.toThrow(/open in another agy window/)
    expect(machine.launches).toEqual([])
  })

  it("lists the conversations in the machine's own store under its remote workspace", async () => {
    machine.rows = [
      {
        conversation_id: B,
        title: 'Remote work',
        preview: '',
        workspace_uris: JSON.stringify(['file:///home/me/proj']),
        last_modified_time: '2026-10-16 08:00:00+00:00',
        step_count: 2,
        born: 1_700_000_000_000
      }
    ]
    await sessions.refreshHistory()
    expect(sessions.rows(REMOTE_WS)).toEqual([
      expect.objectContaining({
        id: agySessionKey(B, 'devbox'),
        title: 'Remote work',
        cwd: 'ssh://devbox/home/me/proj',
        invalidCwd: false,
        createdAt: 1_700_000_000_000
      })
    ])
    expect(sessions.rows(repo)).toEqual([])
  })

  it('opening a remote conversation by its id before the background sync has reached the machine asks the machine itself and finds it; a machine out of reach is said to be so, one whose shared connection is full is said to be that, and one that wants a sign-in is said to want it first', async () => {
    machine.connected = false
    machine.rows = [
      {
        conversation_id: B,
        title: 'Remote work',
        preview: '',
        workspace_uris: JSON.stringify(['file:///home/me/proj']),
        last_modified_time: '2026-10-16 08:00:00+00:00',
        step_count: 2,
        born: 1_700_000_000_000
      }
    ]
    const probes = {
      dirExists: async () => true,
      halfMade: async () => false,
      occupantOf: () => null,
      ...gitProbes(localGitOut)
    }
    const backend = agyBackend(
      sessions,
      probes,
      () => probes,
      () => false
    )
    const plan = () => backend.resumePlan(agySessionKey(B, 'devbox'))
    onTestFinished(() => void (overSsh.listingRefused = undefined))
    overSsh.listingRefused = { code: 255, stderr: 'ssh: connect to host devbox: timed out' }
    expect(await plan()).toEqual({ action: 'unavailable', reason: 'unreachable' })
    overSsh.listingRefused = SHARED_CONNECTION_IS_FULL
    expect(await plan()).toEqual({ action: 'unavailable', reason: 'connection-full' })
    overSsh.listingRefused = WANTS_A_SIGN_IN
    expect(await plan()).toEqual({ action: 'unavailable', reason: 'sign-in-first' })
    overSsh.listingRefused = undefined
    expect(await plan()).toEqual({ action: 'direct', cwd: REMOTE_WS })
  })

  it("with no agy on this Mac, the machine's conversations are still listed under its remote workspace, and this Mac's own are not", async () => {
    mocks.runtime.mockRejectedValue(new Error('no agy on this Mac'))
    writeSummaries(gemini, [
      { conversation_id: A, workspace_uris: JSON.stringify([pathToFileURL(repo).href]) }
    ])
    appendConversation(gemini, A, [{ type: 'USER_INPUT', content: ownerTyped('on this Mac') }])
    machine.rows = [
      {
        conversation_id: B,
        title: 'Remote work',
        preview: '',
        workspace_uris: JSON.stringify(['file:///home/me/proj']),
        last_modified_time: '2026-10-16 08:00:00+00:00',
        step_count: 2,
        born: 1_700_000_000_000
      }
    ]
    expect((await sessions.availability()).available).toBe(false)
    expect((await sessions.historyRows(REMOTE_WS)).map((row) => row.id)).toEqual([
      agySessionKey(B, 'devbox')
    ])
    expect(sessions.rows(repo)).toEqual([])
  })

  // AGY§29
  it('a conversation the machine lists whose tmux session still runs there is not offered to restore, and ⌘P finds it running, as its row already shows it', async () => {
    machine.rows = [
      {
        conversation_id: B,
        title: 'Remote work',
        preview: '',
        workspace_uris: JSON.stringify(['file:///home/me/proj']),
        last_modified_time: '2026-10-16 08:00:00+00:00',
        step_count: 2,
        born: 1_700_000_000_000
      }
    ]
    await sessions.refreshHistory()
    expect((await sessions.historyRows(REMOTE_WS)).map((r) => r.id)).toEqual([
      agySessionKey(B, 'devbox')
    ])
    const runningInPalette = (): (boolean | undefined)[] =>
      sessions.searchable([REMOTE_WS]).map((c) => c.row.running)
    expect(runningInPalette()).toEqual([false])
    machine.alive.add(B)
    expect(await sessions.historyRows(REMOTE_WS)).toEqual([])
    expect(runningInPalette()).toEqual([true])
  })

  // AGY§8 AGY§29
  it('a conversation a script started there, never opened in this Koloft and left out as the setting is off there, is listed as running there while its tmux session still runs, and left out once that is gone', async () => {
    const scripted: SummaryRow = {
      conversation_id: B,
      title: 'Scripted',
      preview: '',
      workspace_uris: JSON.stringify(['file:///home/me/proj']),
      last_modified_time: '2026-10-16 08:00:00+00:00',
      step_count: 2,
      non_top_level: 1
    }
    machine.rows = leaveOutScriptedRuns([scripted], true)
    machine.alive.add(B)
    await sessions.refreshHistory()
    expect(sessions.rows(REMOTE_WS).map((row) => row.id)).toEqual([agySessionKey(B, 'devbox')])
    expect(sessions.sessionsRunningOnTheMachine(REMOTE_WS)).toEqual([agySessionKey(B, 'devbox')])
    machine.alive.delete(B)
    expect(sessions.rows(REMOTE_WS)).toEqual([])
  })

  it('a remote tab tracks child subagents, timers, and title.subagents over mirrored hooks without flipping main status on child Stop, and restores subagents on reattach', async () => {
    const { id } = await sessions.launch({ kind: 'agy', cwd: REMOTE_WS })
    mirrored(id, [
      { event: 'SessionStart', input: { conversationId: A } },
      { event: 'PreInvocation', input: { conversationId: A, invocationNum: 0 } },
      {
        event: 'PreToolUse',
        input: {
          conversationId: A,
          stepIdx: 1,
          toolCall: {
            name: 'invoke_subagent',
            args: { Subagents: [{ TypeName: 'research', Role: 'Check remote logs' }] }
          }
        }
      },
      { event: 'SessionStart', input: { conversationId: CHILD } },
      { event: 'PreToolUse', input: { conversationId: A, stepIdx: 2, toolCall: TIMER } },
      { event: 'PreInvocation', input: { conversationId: A, invocationNum: 1 } }
    ])
    expect(runtime.statusOf(id)).toBe('working')
    expect(runtime.turnOver(id)).toBe(false)
    expect(sessions.list()[0].background).toEqual([
      { id: CHILD, kind: 'agent', label: 'research: Check remote logs', state: 'working' },
      { id: `${A}/task-2`, kind: 'monitor', label: 'Timer (30m): Look again', state: 'waiting' }
    ])
    mirrored(id, [{ event: 'Stop', input: { conversationId: A, fullyIdle: false } }])
    expect(runtime.statusOf(id)).toBe('working')
    expect(runtime.turnOver(id)).toBe(true)

    mirrored(id, [
      { event: 'Stop', input: { conversationId: CHILD, fullyIdle: true } },
      { event: 'PostToolUse', input: { conversationId: A, stepIdx: 2, toolCall: TIMER } }
    ])
    expect(sessions.list()[0].background).toBeUndefined()
    expect(runtime.statusOf(id)).toBe('waiting')

    mirrored(id, [
      {
        conversation_id: A,
        agent_state: 'idle',
        subagents: [{ conversation_id: B, name: 'swarm_worker', role: 'Patch CSS', state: 'idle' }]
      }
    ])
    expect(sessions.list()[0].background).toEqual([
      { id: 'teammates', kind: 'teammate', label: '1 idle', state: 'waiting' }
    ])
    expect(runtime.statusOf(id)).toBe('waiting')
    mirrored(id, [{ conversation_id: A, agent_state: 'idle', subagents: [] }])
    expect(sessions.list()[0].background).toBeUndefined()

    const REATTACH = '9f8e7d6c-5b4a-4321-8765-43210fedcba9'
    machine.attach = true
    machine.alive.add(REATTACH)
    machine.held = true
    remoteMember(REATTACH)
    fs.writeFileSync(path.join(mirror, `k-${REATTACH}.agy-log`), 'pty-reattach.agy.jsonl')
    fs.writeFileSync(
      path.join(mirror, 'pty-reattach.agy.jsonl'),
      [
        { event: 'SessionStart', input: { conversationId: REATTACH } },
        { event: 'PreInvocation', input: { conversationId: REATTACH, invocationNum: 0 } },
        {
          event: 'PreToolUse',
          input: {
            conversationId: REATTACH,
            stepIdx: 1,
            toolCall: {
              name: 'invoke_subagent',
              args: { Subagents: [{ TypeName: 'self', Role: 'Still running' }] }
            }
          }
        },
        { event: 'SessionStart', input: { conversationId: CHILD } },
        { event: 'Stop', input: { conversationId: REATTACH, fullyIdle: false } }
      ]
        .map((l) => JSON.stringify(l) + '\n')
        .join('')
    )
    const reattached = await sessions.resume({
      sessionId: agySessionKey(REATTACH, 'devbox'),
      cwd: REMOTE_WS
    })
    await vi.waitFor(() =>
      expect(sessions.list().find((s) => s.tabId === reattached.id)?.background).toEqual([
        { id: CHILD, kind: 'agent', label: 'Still running', state: 'working' }
      ])
    )
    expect(runtime.statusOf(reattached.id)).toBe('working')
    expect(runtime.turnOver(reattached.id)).toBe(true)
  })

  // AGY§13
  it.each(['subagent', 'command'])(
    'a remote tab shows a subagent and a background command started in one reply side by side after the turn, and when the %s ends first each leaves the row as it ends, even with the title input still saying the subagent runs',
    async (first) => {
      const { id } = await sessions.launch({ kind: 'agy', cwd: REMOTE_WS })
      const helper = {
        name: 'invoke_subagent',
        args: { TypeName: 'self', Role: 'Check the logs', Prompt: 'Read the logs and report' }
      }
      const sleep = { conversationId: A, stepIdx: 3, toolCall: command('sleep 60') }
      const titleSays = (status: string, commands: number): Record<string, unknown> => ({
        conversation_id: A,
        agent_state: 'idle',
        ...(commands ? { task_count: commands } : {}),
        subagents: [{ name: 'self', role: 'Read the logs and report', status }]
      })
      const shown = (): unknown => sessions.list()[0].background
      const sleeping = {
        id: `${A}/task-3`,
        kind: 'command',
        label: 'sleep 60',
        state: 'working',
        stoppable: true
      }
      const helping = { id: CHILD, kind: 'agent', label: 'Check the logs', state: 'working' }
      mirrored(id, [
        { event: 'SessionStart', input: { conversationId: A } },
        { event: 'PreInvocation', input: { conversationId: A, invocationNum: 0 } },
        { event: 'PreToolUse', input: { conversationId: A, stepIdx: 2, toolCall: helper } },
        { event: 'PostToolUse', input: { conversationId: A, stepIdx: 2, toolCall: helper } },
        { event: 'SessionStart', input: { conversationId: CHILD } },
        { event: 'PreToolUse', input: sleep },
        { event: 'PreInvocation', input: { conversationId: CHILD, invocationNum: 0 } },
        { event: 'PreInvocation', input: { conversationId: A, invocationNum: 1 } },
        { event: 'Stop', input: { conversationId: A, fullyIdle: false } },
        titleSays('running', 1)
      ])
      expect(shown()).toEqual([helping, sleeping])
      expect(runtime.statusOf(id)).toBe('working')
      expect(runtime.turnOver(id)).toBe(true)

      if (first === 'subagent') {
        mirrored(id, [
          { event: 'Stop', input: { conversationId: CHILD, fullyIdle: true } },
          { event: 'PreInvocation', input: { conversationId: A, invocationNum: 0 } },
          { event: 'Stop', input: { conversationId: A, fullyIdle: false } },
          titleSays('running', 1)
        ])
        expect(shown()).toEqual([sleeping])
        mirrored(id, [titleSays('completed', 1)])
        expect(shown()).toEqual([sleeping])
        expect(runtime.statusOf(id)).toBe('working')
        mirrored(id, [
          { event: 'PostToolUse', input: sleep },
          { event: 'PreInvocation', input: { conversationId: A, invocationNum: 0 } },
          { event: 'Stop', input: { conversationId: A, fullyIdle: true } },
          titleSays('completed', 0)
        ])
      } else {
        mirrored(id, [
          { event: 'PostToolUse', input: sleep },
          titleSays('running', 0),
          { event: 'PreInvocation', input: { conversationId: A, invocationNum: 0 } },
          { event: 'Stop', input: { conversationId: A, fullyIdle: false } },
          titleSays('running', 0)
        ])
        expect(shown()).toEqual([helping])
        expect(runtime.statusOf(id)).toBe('working')
        mirrored(id, [
          { event: 'Stop', input: { conversationId: CHILD, fullyIdle: true } },
          { event: 'PreInvocation', input: { conversationId: A, invocationNum: 0 } },
          { event: 'Stop', input: { conversationId: A, fullyIdle: true } },
          titleSays('running', 0)
        ])
        expect(shown()).toBeUndefined()
        mirrored(id, [titleSays('completed', 0)])
      }
      expect(shown()).toBeUndefined()
      expect(runtime.statusOf(id)).toBe('waiting')
    }
  )

  // AGY§11 AGY§13
  it('a remote tab shows from the title input alone a subagent its hooks have not named yet, after an earlier subagent ended', async () => {
    const { id } = await sessions.launch({ kind: 'agy', cwd: REMOTE_WS })
    mirrored(id, [
      { event: 'SessionStart', input: { conversationId: A } },
      { event: 'SessionStart', input: { conversationId: CHILD } },
      { event: 'Stop', input: { conversationId: CHILD, fullyIdle: true } },
      { event: 'Stop', input: { conversationId: A, fullyIdle: true } },
      {
        conversation_id: A,
        agent_state: 'idle',
        subagents: [{ name: 'self', role: 'First look', status: 'completed' }]
      }
    ])
    expect(sessions.list()[0].background).toBeUndefined()
    mirrored(id, [
      {
        conversation_id: A,
        agent_state: 'idle',
        subagents: [
          { name: 'self', role: 'First look', status: 'completed' },
          { name: 'self', role: 'Second look', status: 'running' }
        ]
      }
    ])
    expect(sessions.list()[0].background).toEqual([
      { id: 'title-subagent:1', kind: 'agent', label: 'Second look', state: 'working' }
    ])
  })

  // AGY§11 AGY§13
  it('a subagent known only from the title input keeps the Role it was first named by when later title inputs give its Prompt, short or long, in that field', async () => {
    const { id } = await sessions.launch({ kind: 'agy', cwd: REMOTE_WS })
    const titleSays = (role: string): Record<string, unknown> => ({
      conversation_id: A,
      agent_state: 'working',
      subagents: [{ name: 'self', role, status: 'running' }]
    })
    const row = (label: string): unknown => [
      { id: 'title-subagent:0', kind: 'agent', label, state: 'working' }
    ]
    mirrored(id, [
      { event: 'SessionStart', input: { conversationId: A } },
      titleSays('probe helper')
    ])
    expect(sessions.list()[0].background).toEqual(row('probe helper'))
    mirrored(id, [titleSays('Find every config reader')])
    expect(sessions.list()[0].background).toEqual(row('probe helper'))
    mirrored(id, [
      titleSays(
        'Look through the repo for every place that reads the config file.\nReport each one.'
      )
    ])
    expect(sessions.list()[0].background).toEqual(row('probe helper'))
  })

  it('StoredSessions handles compacting and compacted events for both active and idle auto-compaction', async () => {
    const { id } = await sessions.launch({ kind: 'agy', cwd: REMOTE_WS })
    mirrored(id, [
      { event: 'SessionStart', input: { conversationId: A } },
      { event: 'Stop', input: { conversationId: A, fullyIdle: true } }
    ])
    expect(runtime.statusOf(id)).toBe('waiting')
    sessions.observe(id, { type: 'compacting', trigger: 'auto' })
    expect(runtime.statusOf(id)).toBe('waiting')
    sessions.observe(id, { type: 'compacting', trigger: 'manual' })
    expect(runtime.statusOf(id)).toBe('working')
    sessions.observe(id, { type: 'compacted' })
    expect(runtime.statusOf(id)).toBe('waiting')
  })

  it('resets mainTurnActive on remote idle and exits approval on reviewing -> idle without trapping /clear', async () => {
    const { id } = await sessions.launch({ kind: 'agy', cwd: REMOTE_WS })
    const brain = '/home/me/.koloft/agy/work/antigravity-cli/brain'
    const planDir = path.join(home, 'mirror-gemini', 'antigravity-cli', 'brain', A)
    fs.mkdirSync(planDir, { recursive: true })
    fs.writeFileSync(path.join(planDir, 'implementation_plan.md'), '# Plan\n')
    fs.writeFileSync(
      path.join(planDir, 'implementation_plan.md.metadata.json'),
      JSON.stringify({ requestFeedback: true, updatedAt: 'T1' })
    )
    mirrored(id, [
      {
        event: 'SessionStart',
        input: { conversationId: A, artifactDirectoryPath: `${brain}/${A}` }
      },
      { event: 'PreInvocation', input: { conversationId: A } },
      { conversation_id: A, agent_state: 'working' },
      { conversation_id: A, agent_state: 'reviewing' }
    ])
    await vi.waitFor(() => expect(runtime.statusOf(id)).toBe('approval'))
    mirrored(id, [{ conversation_id: A, agent_state: 'idle' }])
    expect(sessions.openApproval(id)).toBeUndefined()
    expect(runtime.statusOf(id)).toBe('waiting')

    mirrored(id, [
      { event: 'PreInvocation', input: { conversationId: A } },
      { conversation_id: A, agent_state: 'working' },
      { conversation_id: A, agent_state: 'idle' },
      {
        event: 'SessionStart',
        input: { conversationId: B, artifactDirectoryPath: `${brain}/${B}` }
      },
      { conversation_id: B, agent_state: 'idle' }
    ])
    expect(sessions.list()[0].nativeSessionId).toBe(B)
    expect(sessions.list()[0].background).toBeUndefined()
  })

  it('handles multi-anonymous and shrinking title.subagents, clears fromTitle and declined spawns on idle or /clear, and scopes replayTasks accurately', async () => {
    const { id } = await sessions.launch({ kind: 'agy', cwd: REMOTE_WS })
    mirrored(id, [
      { event: 'SessionStart', input: { conversationId: A } },
      { event: 'PreInvocation', input: { conversationId: A } },
      {
        event: 'PreToolUse',
        input: {
          conversationId: A,
          stepIdx: 1,
          toolCall: {
            name: 'invoke_subagent',
            args: { Subagents: [{ TypeName: 'research', Role: 'Check logs' }] }
          }
        }
      },
      { conversation_id: A, agent_state: 'tool_use', tool_confirmation_pending: true },
      { conversation_id: A, agent_state: 'idle' }
    ])
    expect(sessions.list()[0].background).toBeUndefined()

    mirrored(id, [
      {
        conversation_id: A,
        agent_state: 'working',
        subagents: [
          { name: 'explorer', state: 'working' },
          { name: 'worker', state: 'working' }
        ]
      }
    ])
    expect(sessions.list()[0].background).toEqual([
      { id: 'title-subagent:0', kind: 'agent', label: 'explorer', state: 'working' },
      { id: 'title-subagent:1', kind: 'agent', label: 'worker', state: 'working' }
    ])

    mirrored(id, [
      {
        conversation_id: A,
        agent_state: 'working',
        subagents: [
          { conversation_id: 'sub-1', name: 'one', state: 'working' },
          { conversation_id: 'sub-2', name: 'two', state: 'working' }
        ]
      }
    ])
    expect(sessions.list()[0].background?.map((b) => b.id)).toEqual(['sub-1', 'sub-2'])
    mirrored(id, [
      {
        conversation_id: A,
        agent_state: 'working',
        subagents: [{ conversation_id: 'sub-2', name: 'two', state: 'working' }]
      }
    ])
    expect(sessions.list()[0].background?.map((b) => b.id)).toEqual(['sub-2'])
    mirrored(id, [{ conversation_id: B, agent_state: 'idle' }])
    expect(sessions.list()[0].nativeSessionId).toBe(B)
    expect(sessions.list()[0].background).toBeUndefined()

    const REATTACH = '9f8e7d6c-5b4a-4321-8765-43210fedcba9'
    machine.attach = true
    machine.alive.add(REATTACH)
    machine.held = true
    remoteMember(REATTACH)
    fs.writeFileSync(path.join(mirror, `k-${REATTACH}.agy-log`), 'pty-reattach-scoped.agy.jsonl')
    fs.writeFileSync(
      path.join(mirror, 'pty-reattach-scoped.agy.jsonl'),
      [
        {
          conversation_id: A,
          agent_state: 'idle',
          subagents: [{ conversation_id: 'old-sub', name: 'stale', state: 'working' }]
        },
        { event: 'SessionStart', input: { conversationId: REATTACH } },
        { event: 'PreInvocation', input: { conversationId: REATTACH, invocationNum: 0 } },
        {
          event: 'PreToolUse',
          input: {
            conversationId: REATTACH,
            stepIdx: 1,
            toolCall: {
              name: 'invoke_subagent',
              args: { Subagents: [{ TypeName: 'self', Role: 'Killed' }] }
            }
          }
        },
        { event: 'SessionStart', input: { conversationId: CHILD } },
        {
          event: 'PostToolUse',
          input: {
            conversationId: REATTACH,
            stepIdx: 2,
            error: '',
            toolCall: {
              name: 'manage_subagents',
              args: { Action: 'kill', ConversationIds: [CHILD] }
            }
          }
        },
        {
          event: 'PreToolUse',
          input: {
            conversationId: REATTACH,
            stepIdx: 3,
            toolCall: {
              name: 'invoke_subagent',
              args: { Subagents: [{ TypeName: 'self', Role: 'Sync done' }] }
            }
          }
        },
        {
          event: 'PostToolUse',
          input: {
            conversationId: REATTACH,
            stepIdx: 3,
            error: '',
            toolCall: { name: 'invoke_subagent', args: {} }
          }
        },
        {
          event: 'PreToolUse',
          input: {
            conversationId: REATTACH,
            stepIdx: 4,
            toolCall: { name: 'swarm', args: { action: 'add', name: 'scout', brief: 'Watch' } }
          }
        },
        {
          event: 'PostToolUse',
          input: {
            conversationId: REATTACH,
            stepIdx: 4,
            error: '',
            toolCall: { name: 'swarm', args: { action: 'add', name: 'scout' } }
          }
        },
        {
          event: 'SessionStart',
          input: { conversationId: CHILD }
        },
        {
          event: 'PreToolUse',
          input: {
            conversationId: CHILD,
            stepIdx: 1,
            toolCall: { name: 'swarm_wait', args: { since: 1 } }
          }
        },
        {
          event: 'Stop',
          input: { conversationId: CHILD, fullyIdle: true }
        },
        {
          event: 'PreToolUse',
          input: {
            conversationId: REATTACH,
            stepIdx: 6,
            toolCall: { name: 'post_message', args: { text: '@scout go' } }
          }
        },
        {
          conversation_id: REATTACH,
          agent_state: 'working',
          subagents: [{ conversation_id: 'cur-sub', name: 'current', state: 'working' }]
        }
      ]
        .map((l) => JSON.stringify(l) + '\n')
        .join('')
    )
    const reattached = await sessions.resume({
      sessionId: agySessionKey(REATTACH, 'devbox'),
      cwd: REMOTE_WS
    })
    await vi.waitFor(() =>
      expect(sessions.list().find((s) => s.tabId === reattached.id)?.background).toEqual([
        { id: CHILD, kind: 'agent', label: 'scout', state: 'working' },
        { id: 'cur-sub', kind: 'agent', label: 'current', state: 'working' }
      ])
    )
  })

  it('replays standing crons started before /clear on remote reattach', async () => {
    machine.attach = true
    machine.alive.add(B)
    machine.held = true
    remoteMember(B)
    fs.writeFileSync(path.join(mirror, `k-${B}.agy-log`), 'pty-clear-cron.agy.jsonl')
    fs.writeFileSync(
      path.join(mirror, 'pty-clear-cron.agy.jsonl'),
      [
        { event: 'SessionStart', input: { conversationId: A } },
        { event: 'PreToolUse', input: { conversationId: A, stepIdx: 2, toolCall: STANDING_CRON } },
        { event: 'PreInvocation', input: { conversationId: A, invocationNum: 1 } },
        { event: 'Stop', input: { conversationId: A, fullyIdle: true } },
        { event: 'SessionStart', input: { conversationId: B } },
        { conversation_id: B, agent_state: 'idle' }
      ]
        .map((l) => JSON.stringify(l) + '\n')
        .join('')
    )
    const { id } = await sessions.resume({ sessionId: agySessionKey(B, 'devbox'), cwd: REMOTE_WS })
    await vi.waitFor(() => expect(sessions.list()[0]?.nativeSessionId).toBe(B))
    expect(sessions.list()[0].background).toEqual([
      {
        id: `${A}/task-2`,
        kind: 'monitor',
        label: 'Cron (0 * * * *): Check the build',
        state: 'waiting'
      }
    ])
    expect(await runtime.stillWorking(id)).toBe(true)
  })

  it('upgrades a fromTitle subagent on SessionStart hook so subsequent subagents: [] does not delete it early', async () => {
    const { id } = await sessions.launch({ kind: 'agy', cwd: REMOTE_WS })
    mirrored(id, [
      { event: 'SessionStart', input: { conversationId: A } },
      {
        conversation_id: A,
        agent_state: 'working',
        subagents: [{ conversation_id: CHILD, name: 'research', state: 'working' }]
      },
      { event: 'SessionStart', input: { conversationId: CHILD } },
      { conversation_id: A, agent_state: 'idle', subagents: [] }
    ])
    expect(sessions.list()[0].background).toEqual([
      { id: CHILD, kind: 'agent', label: 'research', state: 'working' }
    ])
    mirrored(id, [{ event: 'Stop', input: { conversationId: CHILD, fullyIdle: true } }])
    expect(sessions.list()[0].background).toBeUndefined()
  })

  it('exits approval on remote idle -> reviewing -> idle and exits working on working -> tool_use -> Esc idle', async () => {
    const { id } = await sessions.launch({ kind: 'agy', cwd: REMOTE_WS })
    const brain = '/home/me/.koloft/agy/work/antigravity-cli/brain'
    const planDir = path.join(home, 'mirror-gemini', 'antigravity-cli', 'brain', A)
    fs.mkdirSync(planDir, { recursive: true })
    fs.writeFileSync(path.join(planDir, 'implementation_plan.md'), '# Plan\n')
    fs.writeFileSync(
      path.join(planDir, 'implementation_plan.md.metadata.json'),
      JSON.stringify({ requestFeedback: true, updatedAt: 'T1' })
    )
    mirrored(id, [
      {
        event: 'SessionStart',
        input: { conversationId: A, artifactDirectoryPath: `${brain}/${A}` }
      },
      { conversation_id: A, agent_state: 'idle' }
    ])
    expect(runtime.statusOf(id)).toBe('waiting')
    mirrored(id, [{ conversation_id: A, agent_state: 'reviewing' }])
    await vi.waitFor(() => expect(runtime.statusOf(id)).toBe('approval'))
    mirrored(id, [{ conversation_id: A, agent_state: 'idle' }])
    expect(sessions.openApproval(id)).toBeUndefined()
    expect(runtime.statusOf(id)).toBe('waiting')

    mirrored(id, [
      { event: 'PreInvocation', input: { conversationId: A } },
      { conversation_id: A, agent_state: 'working' },
      { conversation_id: A, agent_state: 'tool_use', tool_confirmation_pending: false },
      { conversation_id: A, agent_state: 'idle' }
    ])
    expect(runtime.statusOf(id)).toBe('waiting')
  })

  it('prunes declined invoke_subagent pendingSpawns on remote idle even while an unrelated task_count > 0 command runs', async () => {
    const { id } = await sessions.launch({ kind: 'agy', cwd: REMOTE_WS })
    mirrored(id, [
      { event: 'SessionStart', input: { conversationId: A } },
      {
        event: 'PreToolUse',
        input: { conversationId: A, stepIdx: 1, toolCall: command('sleep 60') }
      },
      { event: 'PreInvocation', input: { conversationId: A, invocationNum: 1 } },
      { conversation_id: A, agent_state: 'idle', task_count: 1 },
      { event: 'PreInvocation', input: { conversationId: A, invocationNum: 2 } },
      {
        event: 'PreToolUse',
        input: {
          conversationId: A,
          stepIdx: 2,
          toolCall: {
            name: 'invoke_subagent',
            args: { Subagents: [{ TypeName: 'research', Role: 'Declined while cmd runs' }] }
          }
        }
      },
      { conversation_id: A, agent_state: 'tool_use', tool_confirmation_pending: true },
      { conversation_id: A, agent_state: 'idle', task_count: 1 }
    ])
    expect(sessions.list()[0].background).toEqual([
      { id: `${A}/task-1`, kind: 'command', label: 'sleep 60', state: 'working', stoppable: true }
    ])
  })

  it('prunes declined IsDaemon schedule and run_command on remote idle even while an unrelated task_count > 0 command runs', async () => {
    const { id } = await sessions.launch({ kind: 'agy', cwd: REMOTE_WS })
    mirrored(id, [
      { event: 'SessionStart', input: { conversationId: A } },
      {
        event: 'PreToolUse',
        input: { conversationId: A, stepIdx: 1, toolCall: command('sleep 60') }
      },
      { event: 'PreInvocation', input: { conversationId: A, invocationNum: 1 } },
      { conversation_id: A, agent_state: 'idle', task_count: 1 },
      { event: 'PreInvocation', input: { conversationId: A, invocationNum: 2 } },
      {
        event: 'PreToolUse',
        input: { conversationId: A, stepIdx: 2, toolCall: STANDING_CRON }
      },
      {
        conversation_id: A,
        agent_state: 'tool_use',
        tool_confirmation_pending: true,
        task_count: 1
      },
      { conversation_id: A, agent_state: 'idle', task_count: 1 },
      {
        event: 'PreToolUse',
        input: { conversationId: A, stepIdx: 3, toolCall: command('rm -rf /tmp/bad') }
      },
      {
        conversation_id: A,
        agent_state: 'tool_use',
        tool_confirmation_pending: true,
        task_count: 1
      },
      { conversation_id: A, agent_state: 'idle', task_count: 1 },
      { event: 'PreInvocation', input: { conversationId: A, invocationNum: 1 } },
      { event: 'Stop', input: { conversationId: A, fullyIdle: false } }
    ])
    expect(sessions.list()[0].background).toEqual([
      { id: `${A}/task-1`, kind: 'command', label: 'sleep 60', state: 'working', stoppable: true }
    ])
  })

  it('replays 3 /clear hops without creating a zombie Subagent when the first conversation ended mid-turn', async () => {
    const C = 'c3d4e5f6-a7b8-4c9d-8e0f-1a2b3c4d5e6f'
    machine.attach = true
    machine.alive.add(C)
    machine.held = true
    remoteMember(C)
    fs.writeFileSync(path.join(mirror, `k-${C}.agy-log`), 'pty-3hops.agy.jsonl')
    fs.writeFileSync(
      path.join(mirror, 'pty-3hops.agy.jsonl'),
      [
        { event: 'SessionStart', input: { conversationId: A } },
        { event: 'PreInvocation', input: { conversationId: A, invocationNum: 0 } },
        { event: 'PreToolUse', input: { conversationId: A, stepIdx: 1, toolCall: STANDING_CRON } },
        { event: 'PreInvocation', input: { conversationId: A, invocationNum: 1 } },
        { event: 'SessionStart', input: { conversationId: B } },
        { conversation_id: B, agent_state: 'idle' },
        { event: 'SessionStart', input: { conversationId: C } },
        { conversation_id: C, agent_state: 'idle' }
      ]
        .map((l) => JSON.stringify(l) + '\n')
        .join('')
    )
    const { id } = await sessions.resume({ sessionId: agySessionKey(C, 'devbox'), cwd: REMOTE_WS })
    await vi.waitFor(() => expect(sessions.list()[0]?.nativeSessionId).toBe(C))
    expect(sessions.list()[0].background).toEqual([
      {
        id: `${A}/task-1`,
        kind: 'monitor',
        label: 'Cron (0 * * * *): Check the build',
        state: 'waiting'
      }
    ])
    expect(runtime.statusOf(id)).toBe('waiting')
    expect(await runtime.stillWorking(id)).toBe(true)
  })

  it('replays declined invoke_subagent pendingSpawns while task_count > 0 on remote reattach', async () => {
    machine.attach = true
    machine.alive.add(A)
    machine.held = true
    remoteMember(A)
    fs.writeFileSync(path.join(mirror, `k-${A}.agy-log`), 'pty-reattach-declined-spawn.agy.jsonl')
    fs.writeFileSync(
      path.join(mirror, 'pty-reattach-declined-spawn.agy.jsonl'),
      [
        { event: 'SessionStart', input: { conversationId: A } },
        {
          event: 'PreToolUse',
          input: { conversationId: A, stepIdx: 1, toolCall: command('sleep 60') }
        },
        { event: 'PreInvocation', input: { conversationId: A, invocationNum: 1 } },
        { conversation_id: A, agent_state: 'idle', task_count: 1 },
        { event: 'PreInvocation', input: { conversationId: A, invocationNum: 2 } },
        {
          event: 'PreToolUse',
          input: {
            conversationId: A,
            stepIdx: 2,
            toolCall: {
              name: 'invoke_subagent',
              args: { Subagents: [{ TypeName: 'research', Role: 'Declined while cmd runs' }] }
            }
          }
        },
        { conversation_id: A, agent_state: 'tool_use', tool_confirmation_pending: true },
        { conversation_id: A, agent_state: 'idle', task_count: 1 }
      ]
        .map((l) => JSON.stringify(l) + '\n')
        .join('')
    )
    await sessions.resume({ sessionId: agySessionKey(A, 'devbox'), cwd: REMOTE_WS })
    await vi.waitFor(() => expect(sessions.list()[0]?.nativeSessionId).toBe(A))
    expect(sessions.list()[0].background).toEqual([
      { id: `${A}/task-1`, kind: 'command', label: 'sleep 60', state: 'working', stoppable: true }
    ])
  })

  it('preserves earlier-turn async subagents on remote reattach when the latest log line is tool_confirmation_pending', async () => {
    overSsh.trajectories[A] = trajectoryOf('t9', waits('10', toRun('rm -rf dist')))
    machine.attach = true
    machine.alive.add(A)
    machine.held = true
    remoteMember(A)
    fs.writeFileSync(path.join(mirror, `k-${A}.agy-log`), 'pty-reattach-blocked.agy.jsonl')
    fs.writeFileSync(
      path.join(mirror, 'pty-reattach-blocked.agy.jsonl'),
      [
        { event: 'SessionStart', input: { conversationId: A } },
        { event: 'PreInvocation', input: { conversationId: A, invocationNum: 0 } },
        {
          event: 'PreToolUse',
          input: {
            conversationId: A,
            stepIdx: 1,
            toolCall: {
              name: 'invoke_subagent',
              args: { Subagents: [{ TypeName: 'research', Role: 'Async worker' }] }
            }
          }
        },
        {
          event: 'PostToolUse',
          input: {
            conversationId: A,
            stepIdx: 1,
            error: '',
            toolCall: { name: 'invoke_subagent', args: {} }
          }
        },
        { conversation_id: A, agent_state: 'idle', task_count: 1 },
        { event: 'SessionStart', input: { conversationId: CHILD } },
        { event: 'PreInvocation', input: { conversationId: A, invocationNum: 1 } },
        {
          event: 'PreToolUse',
          input: { conversationId: A, stepIdx: 2, toolCall: command('rm -rf dist') }
        },
        { conversation_id: A, agent_state: 'tool_use', tool_confirmation_pending: true }
      ]
        .map((l) => JSON.stringify(l) + '\n')
        .join('')
    )
    const { id } = await sessions.resume({ sessionId: agySessionKey(A, 'devbox'), cwd: REMOTE_WS })
    await vi.waitFor(() => expect(sessions.list()[0]?.nativeSessionId).toBe(A))
    await vi.waitFor(() =>
      expect(sessions.openApproval(id)).toMatchObject({ command: 'rm -rf dist' })
    )
    expect(sessions.list()[0].background).toEqual([
      { id: CHILD, kind: 'agent', label: 'research: Async worker', state: 'working' }
    ])
  })

  it('replays 3 /clear hops without creating a zombie Subagent when the intermediate conversation had no title line', async () => {
    const C = 'c3d4e5f6-a7b8-4c9d-8e0f-1a2b3c4d5e6f'
    machine.attach = true
    machine.alive.add(C)
    machine.held = true
    remoteMember(C)
    fs.writeFileSync(path.join(mirror, `k-${C}.agy-log`), 'pty-3hops-notitle.agy.jsonl')
    fs.writeFileSync(
      path.join(mirror, 'pty-3hops-notitle.agy.jsonl'),
      [
        { event: 'SessionStart', input: { conversationId: A } },
        { event: 'PreInvocation', input: { conversationId: A, invocationNum: 0 } },
        { event: 'PreToolUse', input: { conversationId: A, stepIdx: 1, toolCall: STANDING_CRON } },
        { event: 'PreInvocation', input: { conversationId: A, invocationNum: 1 } },
        { event: 'SessionStart', input: { conversationId: B } },
        { event: 'SessionStart', input: { conversationId: C } }
      ]
        .map((l) => JSON.stringify(l) + '\n')
        .join('')
    )
    await sessions.resume({ sessionId: agySessionKey(C, 'devbox'), cwd: REMOTE_WS })
    await vi.waitFor(() => expect(sessions.list()[0]?.nativeSessionId).toBe(C))
    expect(sessions.list()[0].background).toEqual([
      {
        id: `${A}/task-1`,
        kind: 'monitor',
        label: 'Cron (0 * * * *): Check the build',
        state: 'waiting'
      }
    ])
  })
})
