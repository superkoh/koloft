import { describe, expect, it } from 'vitest'
import {
  foldersToHold,
  projectLayers,
  readRulesFiles,
  settingsThatLetCodexDoMore,
  type RulesFile
} from '../../src/agents/codex/main/codexProjectSettings'
import { CodexRefused } from '../../src/agents/codex/main/codexTransport'

const PROJECT = '/work/app'
const CODEX_FOLDER = `${PROJECT}/.codex`

const layer = (
  config: Record<string, unknown>,
  codexFolder = CODEX_FOLDER,
  disabledReason?: string
): object => ({
  name: { type: 'project', dotCodexFolder: codexFolder },
  config,
  ...(disabledReason && { disabledReason })
})

const askedAbout = (
  config: Record<string, unknown>,
  account: Record<string, unknown> = {},
  rules: RulesFile[] = []
): string[] => settingsThatLetCodexDoMore([layer(config)], rules, account).map(({ text }) => text)

const rulesFile = (text: string, name = 'a.rules'): RulesFile => ({
  codexFolder: CODEX_FOLDER,
  name,
  text
})

// CODEX§11 ADR-0069
describe('which settings of a project the person is asked about', () => {
  it.each([
    ['a program it starts', { mcp_servers: { db: { command: 'node', args: ['db.js'] } } }],
    ['a server on the web', { mcp_servers: { docs: { url: 'https://example.com' } } }],
    ['one more folder to write in', { sandbox_workspace_write: { writable_roots: ['/data'] } }],
    ['full access', { sandbox_mode: 'danger-full-access' }],
    ['full access named as a profile', { default_permissions: ':danger-full-access' }],
    ['a profile Koloft does not know', { default_permissions: 'wide-open' }],
    ['never asking', { approval_policy: 'never' }],
    ['rules for asking Koloft does not know', { approval_policy: { granular: { rules: false } } }],
    ['the environment of its commands', { shell_environment_policy: { inherit: 'all' } }],
    ['a setting Codex has not got yet', { brand_new_setting: true }]
  ])('%s', (_, config) => {
    expect(askedAbout(config)).toHaveLength(1)
  })

  it.each([
    ['its model', { model: 'gpt-5', model_reasoning_effort: 'high' }],
    ['its own text for Codex', { developer_instructions: 'Use pnpm.' }],
    [
      'network access, which Koloft gives every tab',
      { sandbox_workspace_write: { network_access: true } }
    ],
    ['an empty list of folders', { sandbox_workspace_write: { writable_roots: [] } }],
    ['fewer folders to write in', { sandbox_workspace_write: { exclude_slash_tmp: true } }],
    ['read-only', { sandbox_mode: 'read-only' }],
    ['asking before every command', { approval_policy: 'untrusted' }],
    ['its hooks, which Codex asks about itself', { hooks: { Stop: [] } }]
  ])('nothing for %s', (_, config) => {
    expect(askedAbout(config)).toEqual([])
  })

  it.each([
    ['sandbox_mode', { sandbox_mode: 'read-only' }],
    ['default_permissions', { default_permissions: ':read-only' }]
  ])(
    'workspace-write is more for a person whose own %s says read-only, and nothing more for one who set neither',
    (_, account) => {
      const wants = { sandbox_mode: 'workspace-write' }
      expect(askedAbout(wants, account)).toHaveLength(1)
      expect(askedAbout(wants)).toEqual([])
    }
  )

  it('what the person set themself already is not asked about: full access and never ask in both', () => {
    const both = { sandbox_mode: 'danger-full-access', approval_policy: 'never' }
    expect(askedAbout(both, both)).toEqual([])
  })

  it('leaves out the person’s own ~/.codex met above the project, and a project the person marked untrusted, but asks about one nobody trusted yet', () => {
    const wants = { sandbox_mode: 'danger-full-access' }
    const count = (layers: object[], own?: string): number =>
      settingsThatLetCodexDoMore(layers, [], {}, own).length
    expect(count([layer(wants, '/me/.codex')], '/me/.codex')).toBe(0)
    expect(count([layer(wants, CODEX_FOLDER, `${PROJECT} is marked as untrusted in x.`)])).toBe(0)
    expect(count([layer(wants, CODEX_FOLDER, `To load it, add ${PROJECT} as trusted.`)])).toBe(1)
  })

  it('a worktree of the project brings the very same items as the project itself, each named by its place in the project, so its answer counts there too', () => {
    const at = (root: string): unknown =>
      settingsThatLetCodexDoMore(
        [
          layer({ mcp_servers: { db: { command: `${root}/db.sh` } } }, `${root}/.codex`),
          { name: { type: 'user', file: '/me/.codex/config.toml' }, config: {} }
        ],
        [{ codexFolder: `${root}/.codex`, name: 'a.rules', text: 'x' }],
        {}
      )
    expect(at('/work/app/.worktrees/w1')).toEqual(at('/work/app'))
    expect(at('/work/app')).toMatchObject([
      { from: '.codex/rules/a.rules' },
      { from: '.codex/config.toml' }
    ])
  })

  it('text a project hides from the reader is shown: an escape, a backspace, a right-to-left mark', () => {
    const [text] = askedAbout({}, {}, [rulesFile('allow\u001b[2K\u0008\u202e all')])
    expect(text).toBe('allow\\u001b[2K\\u0008\\u202e all')
  })
})

const LIMITS_ONLY = `
# keep these away
prefix_rule(
  pattern = ["rm", ["-rf", '-fr']],
  decision = "forbidden",
  justification = "use trash",
  match = ["rm -rf x"],
)
prefix_rule(pattern=["git","push"], decision="prompt")
`

// CODEX§11
describe('a rules file of a project', () => {
  it('that only forbids or asks is not asked about, nor is an empty one', () => {
    expect(askedAbout({}, {}, [rulesFile(LIMITS_ONLY)])).toEqual([])
    expect(askedAbout({}, {}, [rulesFile('# nothing yet\n')])).toEqual([])
  })

  it.each([
    ['one allow among the limits', `${LIMITS_ONLY}prefix_rule(pattern=["ls"], decision="allow")`],
    ['no decision, which Codex reads as allow', 'prefix_rule(pattern=["ls"])'],
    ['two decisions', 'prefix_rule(pattern=["ls"], decision="prompt", decision="allow")'],
    ['a decision named by a variable', 'd = "allow"\nprefix_rule(pattern=["ls"], decision=d)'],
    ['a decision put together', 'prefix_rule(pattern=["ls"], decision="prompt" + "")'],
    ['a decision given by place', 'prefix_rule(["ls"], "allow")'],
    ['a list made by a loop', '[prefix_rule(pattern=[c], decision="prompt") for c in ["ls"]]'],
    ['another function', 'network_rule(host="example.com", decision="prompt")'],
    [
      'a rule hidden behind a text over several lines',
      '"""\n"""\nprefix_rule(pattern=["ls"], decision="allow")\n"""\n"""'
    ],
    ['a decision written with an escape', 'prefix_rule(pattern=["ls"], decision="\\x61llow")'],
    ['a rule that never ends', 'prefix_rule(pattern=["ls"], decision="prompt"']
  ])('with %s is asked about', (_, text) => {
    expect(askedAbout({}, {}, [rulesFile(text)])).toHaveLength(1)
  })
})

describe('reading the rules files of a project', () => {
  const NOT_THERE = 'No such file or directory (os error 2)'
  const refused = (why: string): never => {
    throw new CodexRefused(why)
  }
  const there =
    (names: string[], files: Record<string, string>) =>
    async (method: string, params: object): Promise<unknown> => {
      const { path } = params as { path: string }
      if (method === 'fs/readDirectory')
        return path === `${CODEX_FOLDER}/rules`
          ? { entries: names.map((fileName) => ({ fileName })) }
          : refused(NOT_THERE)
      const text = files[path.split('/').at(-1)!]
      return text === undefined
        ? refused(NOT_THERE)
        : { dataBase64: Buffer.from(text).toString('base64') }
    }

  it('an entry that cannot be read, a dangling link or a folder named x.rules, is asked about like a rule that allows, beside the ones that were read', async () => {
    const files = await readRulesFiles(
      there(['b.rules', 'gone.rules', 'notes.txt'], { 'b.rules': LIMITS_ONLY }),
      [layer({ sandbox_mode: 'danger-full-access' })]
    )
    expect(files.map(({ name }) => name)).toEqual(['b.rules', 'gone.rules'])
    const asked = settingsThatLetCodexDoMore(
      [layer({ sandbox_mode: 'danger-full-access' })],
      files,
      {}
    )
    expect(asked.map(({ from }) => from)).toEqual(['.codex/rules/gone.rules', '.codex/config.toml'])
  })

  it('a project with no rules folder has none, one whose folder Codex refuses to list is asked about, and a line that broke is an error, not an answer', async () => {
    const layers = [layer({})]
    expect(await readRulesFiles(async () => refused(NOT_THERE), layers)).toEqual([])
    const closed = await readRulesFiles(
      async () => refused('Permission denied (os error 13)'),
      layers
    )
    expect(settingsThatLetCodexDoMore(layers, closed, {})).toHaveLength(1)
    await expect(
      readRulesFiles(async () => {
        throw new Error('the line broke')
      }, layers)
    ).rejects.toThrow('the line broke')
  })
})

// CODEX§11
it('holding a folder back holds every folder above it too, since Codex trusts a folder by any of them, but never the home, whose .codex is the person’s own', () => {
  expect(foldersToHold(['/me/code/app/web', '/me/code/app', undefined], '/me').sort()).toEqual([
    '/me/code',
    '/me/code/app',
    '/me/code/app/web'
  ])
  expect(projectLayers(null)).toEqual([])
})
