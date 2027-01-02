import { describe, expect, it } from 'vitest'
import {
  developerInstructions,
  hookOverrides,
  permissionsWithNonePicked,
  projectSettings,
  trustedInPlace
} from '../../src/agents/codex/main/codexLaunchConfig'
import { permissionFlags } from '../../src/agents/codex/shared/permissions'

// CODEX§17
describe('the developer instructions Koloft hands Codex', () => {
  it("half an emoji left alone, or a DEL character, anywhere in them, the owner's own text included, becomes the replacement character, so the value stays TOML that Codex decodes instead of taking the whole text raw; a whole emoji and the text around it stay", () => {
    expect(
      developerInstructions(
        ['rules \ud83d and \u007f', 'koloft 😀 \ude00 "quoted"\u007fend'],
        'owner \udc00 😀 \u007f'
      )
    ).toBe(
      'developer_instructions="owner � 😀 �\\n\\nrules � and �\\n\\nkoloft 😀 � \\"quoted\\"�end"'
    )
  })

  it.each([undefined, '', 42])(
    "an owner with no developer instructions of their own (%j) gets only Koloft's parts",
    (ownersOwn) => {
      expect(developerInstructions(['rules', 'koloft'], ownersOwn)).toBe(
        'developer_instructions="rules\\n\\nkoloft"'
      )
    }
  )
})

// ADR-0065 CODEX§11 CODEX§16
describe('the permission flags of a new Codex tab on a machine when the person picked none', () => {
  const ASKS_BY_A_TABLE = { granular: { rules: true } }
  const HOME = '/home/me'
  const REPO = `${HOME}/app`
  type Config = Record<string, unknown>

  const projectLayer = (folder: string, config: Config, trusted: boolean): Config => ({
    name: { type: 'project', dotCodexFolder: `${folder}/.codex` },
    version: 'sha256:1',
    config,
    ...(!trusted && { disabledReason: `To load project-local config, add ${REPO} as trusted` })
  })

  function flags(account: Config, projectLayers: Config[], folderTrusted: boolean): string {
    const layers = [
      ...projectLayers,
      {
        name: { type: 'user', file: `${HOME}/.koloft/codex-home/config.toml`, profile: null },
        version: 'sha256:2',
        config: { sandbox_mode: 'danger-full-access', approval_policy: 'never' }
      },
      {
        name: { type: 'system', file: '/etc/codex/config.toml' },
        version: 'sha256:3',
        config: {}
      }
    ]
    return permissionFlags(
      permissionsWithNonePicked(account, projectSettings(layers, []), folderTrusted)
    ).join(' ')
  }

  const flagsBesideAProject = (account: Config, project: Config, trusted: boolean): string =>
    flags(account, [projectLayer(REPO, project, trusted)], trusted)

  it.each([
    {
      sets: 'both the sandbox and when to ask',
      account: { sandbox_mode: 'read-only', approval_policy: 'never' },
      trusted: '-a never -s read-only',
      notTrusted: '-a never -s read-only'
    },
    {
      sets: 'the sandbox alone, which never goes out without ask-first',
      account: { sandbox_mode: 'danger-full-access', approval_policy: null },
      trusted: '-a on-request -s danger-full-access',
      notTrusted: '-a on-request -s danger-full-access'
    },
    {
      sets: 'when to ask alone',
      account: { sandbox_mode: null, approval_policy: 'never' },
      trusted: '-a never -s workspace-write',
      notTrusted: '-a never'
    },
    {
      sets: 'the sandbox, and when to ask as a table, which no flag can carry and Koloft leaves to Codex',
      account: { sandbox_mode: 'read-only', approval_policy: ASKS_BY_A_TABLE },
      trusted: '-s read-only',
      notTrusted: '-s read-only'
    },
    {
      sets: 'when to ask alone, as a table',
      account: { sandbox_mode: null, approval_policy: ASKS_BY_A_TABLE },
      trusted: '-s workspace-write',
      notTrusted: ''
    },
    ...[
      {
        sets: 'full access and the read-only profile in one file, where the profile counts, as in Codex',
        sandbox_mode: 'danger-full-access',
        default_permissions: ':read-only',
        sandbox: 'read-only'
      },
      {
        sets: 'read-only and the full-access profile in one file, where the profile counts, as in Codex',
        sandbox_mode: 'read-only',
        default_permissions: ':danger-full-access',
        sandbox: 'danger-full-access'
      },
      {
        sets: 'full access beside a profile the person wrote, which no flag can carry, so the tab gets no more than workspace-write',
        sandbox_mode: 'danger-full-access',
        default_permissions: 'my-own-profile',
        sandbox: 'workspace-write'
      },
      {
        sets: 'read-only beside a profile the person wrote, which stays read-only',
        sandbox_mode: 'read-only',
        default_permissions: 'my-own-profile',
        sandbox: 'read-only'
      }
    ].map(({ sets, sandbox, ...both }) => ({
      sets,
      account: { ...both, approval_policy: 'never' },
      trusted: `-a never -s ${sandbox}`,
      notTrusted: `-a never -s ${sandbox}`
    })),
    {
      sets: 'neither',
      account: { sandbox_mode: null, approval_policy: null },
      trusted: '-a on-request -s workspace-write',
      notTrusted: ''
    }
  ])(
    'beside a project that sets nothing, carry what the account sets in every folder, and a sandbox it does not set only in a folder the machine trusts: an account that sets $sets',
    ({ account, trusted, notTrusted }) => {
      expect(flagsBesideAProject(account, {}, true)).toBe(trusted)
      expect(flagsBesideAProject(account, {}, false)).toBe(notTrusted)
    }
  )

  it.each([
    {
      rule: 'a project takes away both the access and the never-ask its account has',
      account: { sandbox_mode: 'danger-full-access', approval_policy: 'never' },
      project: { sandbox_mode: 'read-only', approval_policy: 'on-request' },
      trusted: '-a on-request -s read-only',
      notTrusted: '-a on-request -s read-only'
    },
    {
      rule: 'a project gives neither more access nor fewer questions than its account',
      account: { sandbox_mode: 'read-only', approval_policy: 'on-request' },
      project: { sandbox_mode: 'danger-full-access', approval_policy: 'never' },
      trusted: '-a on-request -s read-only',
      notTrusted: '-a on-request -s read-only'
    },
    {
      rule: 'each key goes by its own stricter side, the sandbox by the project’s and when to ask by the account’s',
      account: { sandbox_mode: 'danger-full-access', approval_policy: 'on-request' },
      project: { sandbox_mode: 'workspace-write', approval_policy: 'never' },
      trusted: '-a on-request -s workspace-write',
      notTrusted: '-a on-request -s workspace-write'
    },
    {
      rule: 'a key the account leaves out is the project’s in full, but only once the folder is trusted, while a key the account sets is not',
      account: { sandbox_mode: null, approval_policy: 'on-request' },
      project: { sandbox_mode: 'danger-full-access', approval_policy: 'never' },
      trusted: '-a on-request -s danger-full-access',
      notTrusted: '-a on-request'
    },
    {
      rule: 'an account that leaves out both keys gets a trusted project’s own values, never-ask too, and nothing from one not trusted',
      account: { sandbox_mode: null, approval_policy: null },
      project: { sandbox_mode: 'workspace-write', approval_policy: 'never' },
      trusted: '-a never -s workspace-write',
      notTrusted: ''
    },
    {
      rule: 'an account’s table no flag can carry gives way to ask-first once the project sets the key too',
      account: { sandbox_mode: 'read-only', approval_policy: ASKS_BY_A_TABLE },
      project: { approval_policy: 'never' },
      trusted: '-a on-request -s read-only',
      notTrusted: '-a on-request -s read-only'
    },
    {
      rule: 'default_permissions beats sandbox_mode in one project file, as in Codex',
      account: { sandbox_mode: 'danger-full-access', approval_policy: 'never' },
      project: { default_permissions: ':read-only', sandbox_mode: 'danger-full-access' },
      trusted: '-a never -s read-only',
      notTrusted: '-a never -s read-only'
    }
  ])('$rule', ({ account, project, trusted, notTrusted }) => {
    expect(flagsBesideAProject(account, project, true)).toBe(trusted)
    expect(flagsBesideAProject(account, project, false)).toBe(notTrusted)
  })

  it.each([
    { as: 'a table', approval_policy: ASKS_BY_A_TABLE },
    { as: 'the old word on-failure', approval_policy: 'on-failure' }
  ])(
    'when a project says when to ask as $as, which no flag can carry, the account’s ordinary value counts, and an account that sets none leaves that flag out',
    ({ approval_policy }) => {
      const account = { sandbox_mode: 'read-only', approval_policy: 'never' }
      expect(flagsBesideAProject(account, { approval_policy }, true)).toBe('-a never -s read-only')
      const setsNothing = { sandbox_mode: null, approval_policy: null }
      expect(flagsBesideAProject(setsNothing, { approval_policy }, true)).toBe('-s workspace-write')
    }
  )

  it.each([
    [':read-only', 'read-only'],
    [':workspace', 'workspace-write'],
    [':danger-full-access', 'danger-full-access']
  ])(
    'a project’s default_permissions %s counts as the sandbox %s: a full-access account gets it even before the folder is trusted, an account that sets nothing once it is, and a read-only account stays read-only',
    (default_permissions, sandbox) => {
      const project = { default_permissions }
      const fullAccess = { sandbox_mode: 'danger-full-access', approval_policy: 'never' }
      expect(flagsBesideAProject(fullAccess, project, true)).toBe(`-a never -s ${sandbox}`)
      expect(flagsBesideAProject(fullAccess, project, false)).toBe(`-a never -s ${sandbox}`)
      expect(flagsBesideAProject({}, project, true)).toBe(`-a on-request -s ${sandbox}`)
      const readOnly = { sandbox_mode: 'read-only', approval_policy: 'never' }
      expect(flagsBesideAProject(readOnly, project, true)).toBe('-a never -s read-only')
    }
  )

  it('when a project’s default_permissions names a profile the person wrote, which no flag can carry, the sandbox the account sets counts, and an account that sets none leaves that flag out, so Codex reads the project’s file', () => {
    const project = { default_permissions: 'my-own-profile' }
    const account = { sandbox_mode: 'workspace-write', approval_policy: 'never' }
    expect(flagsBesideAProject(account, project, true)).toBe('-a never -s workspace-write')
    expect(flagsBesideAProject({}, project, true)).toBe('-a on-request')
  })

  it.each([{ folder: 'trusts' }, { folder: 'does not trust yet' }])(
    'an account limited by default_permissions = ":read-only", which reads back with no sandbox_mode, stays read-only beside a project asking for full access in a folder the machine $folder; left without a sandbox flag, Codex would follow the project once the folder is trusted',
    ({ folder }) => {
      const account = {
        default_permissions: ':read-only',
        sandbox_mode: null,
        approval_policy: null
      }
      const project = { sandbox_mode: 'danger-full-access' }
      expect(flagsBesideAProject(account, project, folder === 'trusts')).toBe(
        '-a on-request -s read-only'
      )
    }
  )

  it.each(['sandbox_mode = read-only', 'default_permissions = :read-only'])(
    'where a repository and a folder inside it each have a project file, the nearer trusted one counts, as in Codex, also when the farther one says %s',
    (farther) => {
      const [key, value] = farther.split(' = ')
      const layers = [
        projectLayer(`${REPO}/pkg`, { sandbox_mode: 'workspace-write' }, true),
        projectLayer(REPO, { [key]: value, approval_policy: 'never' }, true)
      ]
      expect(flags({}, layers, true)).toBe('-a never -s workspace-write')
    }
  )

  it('the machine user’s own ~/.codex, which Codex lists as a project’s in their home folder, counts as no project’s, while a project file in a folder of a repository rooted there does', () => {
    const machineUsersOwn = projectLayer(
      HOME,
      { sandbox_mode: 'danger-full-access', approval_policy: 'never' },
      true
    )
    expect(flags({}, [machineUsersOwn], true)).toBe('-a on-request -s workspace-write')
    const project = projectLayer(REPO, { sandbox_mode: 'read-only' }, true)
    expect(flags({}, [project, machineUsersOwn], true)).toBe('-a on-request -s read-only')
  })

  it('a folder marked untrusted inside a trusted repository that takes access away cannot give it back to a full-access account', () => {
    const layers = [
      projectLayer(
        `${REPO}/pkg`,
        { sandbox_mode: 'danger-full-access', approval_policy: 'never' },
        false
      ),
      projectLayer(REPO, { sandbox_mode: 'read-only', approval_policy: 'on-request' }, true)
    ]
    const account = { sandbox_mode: 'danger-full-access', approval_policy: 'never' }
    expect(flags(account, layers, false)).toBe('-a on-request -s read-only')
  })
})

// CODEX§27
describe("Koloft's Codex hooks on an app-server's command line", () => {
  const look = { event: 'PreToolUse', matcher: 'Bash', command: 'look' }
  const hold = { event: 'PreToolUse', matcher: 'Bash', command: 'hold' }
  const tool = { event: 'PostToolUse', command: 'tool' }

  it('two hooks of one event go in one value, as two groups in order', () => {
    expect(hookOverrides([look, hold, tool])).toEqual([
      'hooks.PreToolUse=[{matcher="Bash",hooks=[{type="command",command="look"}]},{matcher="Bash",hooks=[{type="command",command="hold"}]}]',
      'hooks.PostToolUse=[{hooks=[{type="command",command="tool"}]}]'
    ])
  })

  it('a hook Codex does not trust leaves out the later hooks of its event too, so none of them moves onto the trust key of the group before it; other events keep theirs', () => {
    expect(trustedInPlace([look, hold, tool], new Set(['hold', 'tool']))).toEqual([tool])
    expect(trustedInPlace([look, hold, tool], new Set(['look', 'tool']))).toEqual([look, tool])
  })
})
