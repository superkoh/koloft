import { describe, it, expect, afterEach } from 'vitest'
import { spawnSync } from 'child_process'
import fs from 'fs'
import os from 'os'
import path from 'path'

const script = path.resolve(__dirname, '../../scripts/check-agent-imports.mjs')
const ALLOWED = 'scripts/agent-words-allowed.json'

const createdDirs: string[] = []
afterEach(() => {
  for (const d of createdDirs.splice(0)) fs.rmSync(d, { recursive: true, force: true })
})

type Allowed = { file: string; text: string; namesAnAgent: boolean; reason: string }[]

const lines = (...l: string[]): string => l.join('\n') + '\n'

const ALWAYS_THERE: Record<string, string> = {
  'src/agents/list.ts': lines(
    "import { agent as alpha } from './alpha/agent'",
    "import { agent as beta } from './beta/agent'",
    'export const AGENTS = [alpha, beta] as const',
    'export const PICKED = alpha'
  ),
  'src/agents/alpha/agent.ts': "export const agent = { id: 'alpha' }\n",
  'src/agents/beta/agent.ts': "export const agent = { id: 'beta' }\n",
  'src/core/agent/registry.ts': lines(
    "import { AGENTS, PICKED } from '@agents/list'",
    'export const IDS = AGENTS.map((a) => a.id)',
    'export const FIRST = PICKED'
  )
}

function fixtureRepo(files: Record<string, string>, allowed?: Allowed): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'koloft-agent-imports-'))
  createdDirs.push(dir)
  const all: Record<string, string> = { ...ALWAYS_THERE, ...files }
  if (allowed) all[ALLOWED] = JSON.stringify(allowed)
  for (const [rel, text] of Object.entries(all)) {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true })
    fs.writeFileSync(path.join(dir, rel), text)
  }
  return dir
}

function check(
  dir: string,
  ...args: string[]
): { code: number | null; out: string; crossings: string[] } {
  const r = spawnSync('node', [script, ...args], { cwd: dir, encoding: 'utf8' })
  const out = r.stdout + r.stderr
  return {
    code: r.status,
    out,
    crossings: [...out.matchAll(/^ {2}(src\/\S+):\d+ {2}\[(\S+)\] {2}→ (\S+)/gm)]
      .map((m) => `${m[1]} [${m[2]}] ${m[3]}`)
      .sort()
  }
}

const A_PLUGIN_BEHIND_THE_LIST_AND_SHARED_CODE_THAT_IMPORTS_IT = {
  'src/plugins/list.ts': "import { plugin } from './p/plugin'\nexport const PLUGINS = [plugin]\n",
  'src/plugins/p/plugin.ts':
    "import { FIRST } from '@core/agent/registry'\nexport const plugin = [FIRST]\n",
  'src/plugins/p/shared/types.ts': 'export type T = 1\n',
  'src/shared/keys.ts': "import type { T } from '@plugins/p/shared/types'\nexport const key = 1\n"
}

describe('check-agent-imports: who may import whom around src/agents', () => {
  it('lets the lists import the agents, an agent import core, shared, kit, its own folder and a main-process module that names no agent, and common code import the lists', () => {
    const dir = fixtureRepo({
      'src/agents/starts.ts':
        "import { start } from './alpha/main/start'\nexport const S = [start]\n",
      'src/agents/uis.ts': "import { ui } from './alpha/renderer/ui'\nexport const U = [ui]\n",
      'src/agents/alpha/main/start.ts': lines(
        "import type { Manifest } from '@core/agent/manifest'",
        "import { IDS } from '@core/agent/registry'",
        "import { key } from '@shared/keys'",
        "import { store } from '@agents/kit/main/store'",
        "import { own } from '../shared/own'",
        "import { agent } from '../agent'",
        "import { openTerminal } from '../../../main/terminal'",
        "import fs from 'node:fs'",
        'export const start = 1'
      ),
      'src/agents/alpha/shared/own.ts':
        "import { key } from '@shared/keys'\nexport const own = key\n",
      'src/agents/alpha/renderer/ui.tsx': lines(
        "import { own } from '../shared/own'",
        "import { Row } from '@core/ui'",
        'export const ui = <Row>{own}</Row>'
      ),
      'src/agents/kit/main/store.ts': lines(
        "import { openTerminal } from '../../../main/terminal'",
        'export const store = openTerminal'
      ),
      'src/main/terminal.ts':
        "import { key } from '@shared/keys'\nexport const openTerminal = [key]\n",
      'src/main/index.ts': lines(
        "import { S } from '@agents/starts'",
        "import { FIRST } from '@core/agent/registry'"
      ),
      'src/renderer/src/App.tsx': "import { U } from '@agents/uis'\n",
      ...A_PLUGIN_BEHIND_THE_LIST_AND_SHARED_CODE_THAT_IMPORTS_IT,
      'src/core/ui.ts': 'export const Row = 1\n',
      'src/core/agent/manifest.ts': 'export interface Manifest {\n  id: string\n}\n'
    })
    const r = check(dir)
    expect(r.out).toContain('no import crosses a boundary')
    expect(r.code).toBe(0)
  })

  it('fails on each kind of import that crosses a boundary, whether static, type-only, re-exported, dynamic or for its side effect, and says the rule and how to fix it', () => {
    const dir = fixtureRepo({
      'src/plugins/p/main/a.ts': "import { x } from '@agents/alpha/main/x'\n",
      'src/main/m.ts': "import type { X } from '../agents/alpha/main/x'\n",
      'src/renderer/src/r.tsx': "const b = import('@agents/beta/shared/b')\n",
      'src/shared/s.ts': "export { x } from '@agents/alpha/main/x'\n",
      'src/core/c.ts': "type B = typeof import('@agents/beta/shared/b')\n",
      'src/preload/p.ts': "import '@agents/alpha/agent'\n",
      'src/plugins/uis.ts': "import { ui } from '@agents/beta/renderer/ui'\n",
      'src/main/k.ts': "import { store } from '@agents/kit/main/store'\n",
      'src/plugins/p/main/l.ts': "import { AGENTS } from '@agents/list'\n",
      'src/agents/uis.ts': "import { y } from './beta/main/y'\n",
      'src/plugins/p/main/k.ts': "import { store } from '@agents/kit/main/store'\n",
      'src/agents/alpha/main/x.ts': lines(
        "import { api } from '@plugins/p/api'",
        "import { AGENTS } from '@agents/list'",
        "import { b } from '@agents/beta/shared/b'",
        "import { Row } from '@renderer/components/Row'",
        'export const x = 1'
      ),
      'src/agents/kit/main/store.ts': lines(
        "import { PLUGINS } from '@plugins/list'",
        "import { S } from '../../starts'",
        "import { x } from '../../alpha/main/x'",
        'export const store = 1'
      ),
      'src/agents/beta/shared/b.ts':
        "import { t } from '../../../main/terminal'\nexport const b = t\n",
      'src/agents/beta/agent.ts':
        "import { y } from './main/y'\nexport const agent = { id: 'beta' }\n",
      'src/agents/beta/renderer/ui.tsx':
        "import { store } from '@agents/kit/main/store'\nexport const ui = [store]\n",
      'src/agents/beta/main/y.ts': 'export const y = 1\n',
      'src/agents/beta/prompts/text.ts': "import { t } from '../../../main/terminal'\n",
      'src/agents/starts.ts': 'export const S = []\n',
      'src/main/terminal.ts': 'export const t = 1\n',
      'src/renderer/src/components/Row.tsx': 'export const Row = 1\n',
      'src/plugins/p/api.ts': 'export const api = 1\n',
      'src/plugins/list.ts': 'export const PLUGINS = []\n'
    })
    const r = check(dir)
    expect(r.code).toBe(1)
    expect(r.crossings).toEqual([
      'src/agents/alpha/main/x.ts [agent-into-agent] src/agents/beta/shared/b.ts',
      'src/agents/alpha/main/x.ts [agent-into-list] src/agents/list.ts',
      'src/agents/alpha/main/x.ts [agent-into-plugin] src/plugins/p/api.ts',
      'src/agents/alpha/main/x.ts [agent-into-window] src/renderer/src/components/Row.tsx',
      'src/agents/beta/agent.ts [outside-main-into-main] src/agents/beta/main/y.ts',
      'src/agents/beta/prompts/text.ts [outside-main-into-main] src/main/terminal.ts',
      'src/agents/beta/renderer/ui.tsx [outside-main-into-main] src/agents/kit/main/store.ts',
      'src/agents/beta/shared/b.ts [outside-main-into-main] src/main/terminal.ts',
      'src/agents/kit/main/store.ts [agent-into-agent] src/agents/alpha/main/x.ts',
      'src/agents/kit/main/store.ts [agent-into-list] src/agents/starts.ts',
      'src/agents/kit/main/store.ts [agent-into-plugin] src/plugins/list.ts',
      'src/agents/uis.ts [list-past-entry] src/agents/beta/main/y.ts',
      'src/core/c.ts [common-into-agent] src/agents/beta/shared/b.ts',
      'src/main/k.ts [outside-into-kit] src/agents/kit/main/store.ts',
      'src/main/m.ts [common-into-agent] src/agents/alpha/main/x.ts',
      'src/plugins/p/main/a.ts [plugin-into-agent] src/agents/alpha/main/x.ts',
      'src/plugins/p/main/k.ts [outside-into-kit] src/agents/kit/main/store.ts',
      'src/plugins/p/main/l.ts [plugin-into-list] src/agents/list.ts',
      'src/plugins/uis.ts [plugin-into-agent] src/agents/beta/renderer/ui.tsx',
      'src/preload/p.ts [common-into-agent] src/agents/alpha/agent.ts',
      'src/renderer/src/r.tsx [common-into-agent] src/agents/beta/shared/b.ts',
      'src/shared/s.ts [common-into-agent] src/agents/alpha/main/x.ts'
    ])
    expect(r.out).toContain('[plugin-into-agent] Nothing under src/plugins imports an agent’s')
    expect(r.out).toContain('src/agents/<id>/')
    expect(r.out).toContain('There is no list of exceptions')
  })

  it('fails when a manifest loads, at run time, a file that loads the list of agents, straight or through its own shared file, and lets a type-only import or re-export through', () => {
    const dir = fixtureRepo({
      'src/agents/alpha/agent.ts': lines(
        "import type { Kind } from '@shared/types'",
        "import { type Other, DEFAULT } from '@shared/types'",
        "import { label } from './shared/label'",
        "import { own } from './shared/own'",
        "export const agent = { id: 'alpha' }"
      ),
      'src/shared/types.ts': lines(
        "import { IDS } from '@core/agent/registry'",
        'export const DEFAULT = IDS[0]',
        'export type Kind = string',
        'export type Other = string'
      ),
      'src/agents/alpha/shared/label.ts':
        "import { DEFAULT } from '@shared/types'\nexport const label = DEFAULT\n",
      'src/agents/alpha/shared/own.ts': lines(
        "import type { Kind } from '@shared/types'",
        "export { type Other } from '@shared/types'",
        'export const own = 1'
      )
    })
    const r = check(dir)
    expect(r.crossings).toEqual([
      'src/agents/alpha/agent.ts [manifest-loads-list] src/agents/alpha/shared/label.ts',
      'src/agents/alpha/agent.ts [manifest-loads-list] src/shared/types.ts'
    ])
    expect(r.out).toContain(
      'it loads src/shared/types.ts → src/core/agent/registry.ts → src/agents/list.ts'
    )
  })

  it('fails when an agent’s main imports a main-process module that has a line allowed by name as naming an agent, or leads through src/main to plugin code, a list of agents or another agent’s folder, and says which; a line allowed as a false hit, and shared code that imports a plugin, do not count', () => {
    const dir = fixtureRepo(
      {
        'src/agents/alpha/main/x.ts': lines(
          "import { named } from '../../../main/named'",
          "import { falseHit } from '../../../main/falseHit'",
          "import { neutral } from '../../../main/neutral'",
          "import { toPlugin } from '../../../main/toPlugin'",
          "import { toBeta } from '../../../main/toBeta'",
          "import { everyPlugin } from '../../../main/toPluginList'",
          "import { everyAgent } from '../../../main/toAgentList'",
          'export const x = 1'
        ),
        'src/main/toPluginList.ts':
          "import { PLUGINS } from '@plugins/list'\nexport const everyPlugin = [PLUGINS]\n",
        'src/main/toAgentList.ts':
          "import { AGENTS } from '@agents/list'\nexport const everyAgent = [AGENTS]\n",
        'src/main/falseHit.ts': "export const falseHit = 'alpha-numeric'\n",
        'src/agents/beta/main/b.ts':
          "import { toBeta } from '../../../main/toBeta'\nexport const b = 1\n",
        'src/agents/kit/main/store.ts':
          "import { toBeta } from '../../../main/toBeta'\nexport const s = 1\n",
        'src/main/named.ts': 'export const named = 1\nconst alphaHome = 1\n',
        'src/main/neutral.ts': "import { key } from '@shared/keys'\nexport const neutral = [key]\n",
        'src/main/toPlugin.ts': "import { deep } from './deep'\nexport const toPlugin = [deep]\n",
        'src/main/deep.ts': "import { api } from '@plugins/p/api'\nexport const deep = [api]\n",
        'src/main/toBeta.ts':
          "import { usesBeta } from './usesBeta'\nexport const toBeta = [usesBeta]\n",
        'src/main/usesBeta.ts':
          "import { b } from '@agents/beta/main/b'\nexport const usesBeta = [b]\n",
        ...A_PLUGIN_BEHIND_THE_LIST_AND_SHARED_CODE_THAT_IMPORTS_IT,
        'src/plugins/p/api.ts': 'export const api = 1\n'
      },
      [
        {
          file: 'src/main/named.ts',
          text: 'const alphaHome = 1',
          namesAnAgent: true,
          reason: 'waits for #1'
        },
        {
          file: 'src/main/falseHit.ts',
          text: "export const falseHit = 'alpha-numeric'",
          namesAnAgent: false,
          reason: 'a kind of text, not an agent'
        }
      ]
    )
    const r = check(dir)
    expect(r.crossings).toEqual([
      'src/agents/alpha/main/x.ts [agent-main-into-mixed-main] src/main/named.ts',
      'src/agents/alpha/main/x.ts [agent-main-into-mixed-main] src/main/toAgentList.ts',
      'src/agents/alpha/main/x.ts [agent-main-into-mixed-main] src/main/toBeta.ts',
      'src/agents/alpha/main/x.ts [agent-main-into-mixed-main] src/main/toPlugin.ts',
      'src/agents/alpha/main/x.ts [agent-main-into-mixed-main] src/main/toPluginList.ts',
      'src/agents/kit/main/store.ts [agent-main-into-mixed-main] src/main/toBeta.ts',
      'src/main/usesBeta.ts [common-into-agent] src/agents/beta/main/b.ts'
    ])
    expect(r.out).toContain('it names an agent on 1 lines allowed by name')
    expect(r.out).toContain(
      'it leads to src/main/toPlugin.ts → src/main/deep.ts → src/plugins/p/api.ts'
    )
    expect(r.out).toContain(
      'it leads to src/main/toBeta.ts → src/main/usesBeta.ts → src/agents/beta/main/b.ts'
    )
  })

  it('counts an import where the name is really declared: passed on under another name, by a re-export, a re-exported import, a constant, a local name, `export default`, `export *`, or taken whole; and not a name the passing file declares itself', () => {
    const dir = fixtureRepo({
      'src/agents/alpha/main/x.ts': 'export const x = 1\nexport const other = 2\n',
      'src/core/pass.ts': lines(
        "export { x as renamed } from '@agents/alpha/main/x'",
        "import { other } from '@agents/alpha/main/x'",
        'export const alias = other',
        'export const cast = other as number',
        'const local = other',
        'export { local as viaLocal }',
        'export { other as again }',
        'export default other',
        'export const mine = 1'
      ),
      'src/core/star.ts': "export * from './pass'\nexport const own = 1\n",
      'src/plugins/p/main/named.ts': "import { renamed as r } from '@core/pass'\n",
      'src/plugins/p/main/alias.ts': "import { alias } from '@core/pass'\n",
      'src/plugins/p/main/cast.ts': "import { cast } from '@core/pass'\n",
      'src/plugins/p/main/viaLocal.ts': "import { viaLocal } from '@core/pass'\n",
      'src/plugins/p/main/byDefault.ts': "import other from '@core/pass'\n",
      'src/plugins/p/main/again.ts': "import { again } from '@core/star'\n",
      'src/plugins/p/main/whole.ts': "import * as all from '@core/pass'\n",
      'src/plugins/p/main/lazy.ts': "const all = import('@core/pass')\n",
      'src/plugins/p/main/typed.ts': "type R = import('@core/pass').renamed\n",
      'src/plugins/p/main/mine.ts': "import { mine } from '@core/pass'\n",
      'src/plugins/p/main/starMine.ts': "import { mine } from '@core/star'\n",
      'src/plugins/p/main/starOwn.ts': "import { own } from '@core/star'\n",
      'src/main/first.ts': "import { FIRST } from '@core/agent/registry'\n"
    })
    const r = check(dir)
    const through = (file: string): string =>
      `src/plugins/p/main/${file}.ts [plugin-into-agent] src/agents/alpha/main/x.ts`
    expect(r.crossings).toEqual([
      'src/core/pass.ts [common-into-agent] src/agents/alpha/main/x.ts',
      'src/core/star.ts [common-into-agent] src/agents/alpha/main/x.ts',
      ...['again', 'alias', 'byDefault', 'cast', 'lazy', 'named', 'typed', 'viaLocal', 'whole'].map(
        through
      )
    ])
    expect(r.out).toContain('passed on by src/core/pass.ts')
    expect(r.out).toContain('passed on by src/core/star.ts')
  })

  it('counts both the file an import names and the file the name is declared in, even under the same rule', () => {
    const dir = fixtureRepo({
      'src/agents/alpha/main/relay.ts': "export { b } from '../../beta/main/b'\n",
      'src/agents/beta/main/b.ts': 'export const b = 1\n',
      'src/plugins/p/main/two.ts': "import { b } from '@agents/alpha/main/relay'\n"
    })
    expect(check(dir).crossings).toEqual([
      'src/agents/alpha/main/relay.ts [agent-into-agent] src/agents/beta/main/b.ts',
      'src/plugins/p/main/two.ts [plugin-into-agent] src/agents/alpha/main/relay.ts',
      'src/plugins/p/main/two.ts [plugin-into-agent] src/agents/beta/main/b.ts'
    ])
  })
})

describe('check-agent-imports: no exceptions', () => {
  const crossing = {
    'src/agents/alpha/main/x.ts': 'export const x = 1\n',
    'src/main/a.ts': "import { x } from '@agents/alpha/main/x'\nexport const y = 'alpha'\n"
  }

  it('fails on a crossing even when the importing line, or another line of that file, is allowed by name', () => {
    const r = check(
      fixtureRepo(crossing, [
        {
          file: 'src/main/a.ts',
          text: "import { x } from '@agents/alpha/main/x'",
          namesAnAgent: true,
          reason: 'waits for #1'
        },
        {
          file: 'src/main/a.ts',
          text: "export const y = 'alpha'",
          namesAnAgent: false,
          reason: 'a kind of text, not an agent'
        }
      ])
    )
    expect(r.code).toBe(1)
    expect(r.crossings).toEqual(['src/main/a.ts [common-into-agent] src/agents/alpha/main/x.ts'])
    expect(r.out).toContain('There is no list of exceptions')
  })

  it('stops with exit 2 and names the file when the lines allowed by name cannot be read', () => {
    const dir = fixtureRepo(crossing, [])
    fs.writeFileSync(path.join(dir, ALLOWED), '<<<<<<< HEAD\n[]\n')
    const r = check(dir)
    expect(r.code).toBe(2)
    expect(r.out).toContain(ALLOWED)
  })
})

describe('check-agent-imports: no optional method on the run-time interfaces', () => {
  const interfaces = {
    'src/core/agent/sessions.ts': lines(
      'type Handler = () => void',
      'export interface Sessions {',
      '  list(): string[]',
      '  recovers?: true',
      '  answer?(tabId: string): void',
      '  deliver?: (tabId: string) => boolean',
      '  onExit?: ((code: number) => void) | undefined',
      '  viaItsName?: Handler',
      '  hooks: { onBind?(): void; label?: string }',
      '}',
      'export type Accounts = {',
      '  probe?(): void',
      '  name?: string',
      '}',
      'export type Remote = Accounts & { stopAll?(): void }',
      'export class Runtime {',
      '  activeTab?: () => string',
      '}'
    ),
    'src/core/agent/manifest.ts':
      'export interface Manifest {\n  price?(model: string): number\n}\n',
    'src/agents/kit/main/stored.ts':
      'export interface Stored {\n  follow?(host: string): void\n}\n',
    'src/main/host.ts': 'export interface Host {\n  launch?(): void\n}\n',
    'src/main/agentServices.ts':
      'export interface KoloftForAgents {\n  oneShotsEnded?(): boolean\n}\n',
    'src/agents/alpha/main/deps.ts': 'export interface Deps {\n  rules?(): string\n}\n'
  }

  it('fails on an optional method of an interface or object type in src/core/agent, src/agents/kit/main and what Koloft hands each agent (src/main/agentServices.ts), written as a method, as a function-typed field, with `| undefined`, through a function type named in the same file, inside an intersection or inside a field’s object type, and lets optional data fields, class fields, the manifest type and other folders through', () => {
    const r = check(fixtureRepo(interfaces))
    expect(r.code).toBe(1)
    expect([...r.out.matchAll(/^ {2}(src\/\S+):\d+ {2}(\w[\w.]+)$/gm)].map((m) => m[2])).toEqual([
      'Stored.follow',
      'Sessions.answer',
      'Sessions.deliver',
      'Sessions.onExit',
      'Sessions.viaItsName',
      'Sessions.hooks.onBind',
      'Accounts.probe',
      'Remote.stopAll',
      'KoloftForAgents.oneShotsEnded'
    ])
    expect(r.out).toContain('is never optional')
  })
})

const MANIFEST_TYPES = 'src/core/agent/manifest.ts'
const manifestTypes = (...flags: string[]): string =>
  lines(
    'export interface PerHost {',
    '  local: boolean',
    '  ssh: boolean',
    '}',
    'export interface AgentFlags {',
    ...flags.map((flag) => `  ${flag}`),
    '}',
    'export interface AgentManifest {',
    '  id: string',
    '  name: string',
    '  fileNames: readonly string[]',
    '  flags: AgentFlags',
    '}'
  )
const manifestOf = (id: string, name: string, flags: string): string =>
  `export const agent = {\n  id: '${id}',\n  name: '${name}',\n  fileNames: ['${name}.md'],\n  flags: ${flags}\n} as const\n`
const AGENTS_WITH_MANIFESTS = {
  [MANIFEST_TYPES]: manifestTypes('keepsLineFeeds: boolean', 'takesAName: PerHost'),
  'src/agents/alpha/agent.ts': manifestOf(
    'alpha',
    'Alpha',
    '{ keepsLineFeeds: true, takesAName: { local: true, ssh: false } }'
  ),
  'src/agents/beta/agent.ts': manifestOf(
    'beta',
    'Beta',
    '{ keepsLineFeeds: false, takesAName: { local: true, ssh: true } }'
  ),
  'src/core/agent/registry.ts': lines(
    "import { AGENTS, PICKED } from '@agents/list'",
    'export const IDS = AGENTS.map((a) => a.id)',
    'export const FIRST = PICKED',
    'export const AGENT_MANIFESTS = AGENTS',
    'export function agentManifest(id: string): (typeof AGENTS)[number] {',
    '  return AGENT_MANIFESTS.find((a) => a.id === id)!',
    '}'
  )
}

describe('check-agent-imports: a flag in an agent’s manifest is yes-or-no', () => {
  it('prints, as a report that never fails, each flag’s answer for every agent on this Mac and on a remote machine, and marks a flag that is yes for one agent only', () => {
    const r = check(fixtureRepo(AGENTS_WITH_MANIFESTS, []))
    expect(r.code).toBe(0)
    expect(r.out).toMatch(/^ +alpha on this Mac +alpha remote +beta on this Mac +beta remote$/m)
    expect(r.out).toMatch(/^ +keepsLineFeeds +yes +yes +no +no +<- yes for one agent only$/m)
    expect(r.out).toMatch(/^ +takesAName +yes +no +yes +yes$/m)
  })

  it('fails on a flag whose type is a text, a choice of texts, left out by some agent, one answer per machine that is not yes-or-no, or yes-or-no answers under other names than the two kinds of machine, and on an answer an agent does not write as true or false, and says how to fix it', () => {
    const r = check(
      fixtureRepo(
        {
          ...AGENTS_WITH_MANIFESTS,
          [MANIFEST_TYPES]: manifestTypes(
            'keepsLineFeeds: boolean',
            'takesAName: PerHost',
            "howItSends: 'queue' | 'typed'",
            'label: string',
            'maybe?: boolean',
            'perMachine: { local: string; ssh: boolean }',
            'otherNames: { here: boolean; there: boolean }'
          ),
          'src/agents/alpha/agent.ts': manifestOf(
            'alpha',
            'Alpha',
            '{ keepsLineFeeds: true, takesAName: { local: true, ssh: false }, worked: 1 > 0, half: { local: true } }'
          )
        },
        []
      )
    )
    expect(r.code).toBe(1)
    expect(
      [...r.out.matchAll(/^ {2}(src\/\S+):\d+ {2}flags\.(\w+) /gm)].map((m) => `${m[1]} ${m[2]}`)
    ).toEqual([
      `${MANIFEST_TYPES} howItSends`,
      `${MANIFEST_TYPES} label`,
      `${MANIFEST_TYPES} maybe`,
      `${MANIFEST_TYPES} perMachine`,
      `${MANIFEST_TYPES} otherNames`,
      'src/agents/alpha/agent.ts worked',
      'src/agents/alpha/agent.ts half'
    ])
    expect(r.out).toContain('answers one yes-or-no')
    expect(r.out).toContain('A name, a file name or a sentence is a fact, not a flag')
  })

  it('fails, rather than passing with nothing checked, when the flags’ type is not written out in the manifest type file, an agent on the list is not a manifest written out in its agent.ts, or an agent does not write its flags out', () => {
    const r = check(
      fixtureRepo(
        {
          ...AGENTS_WITH_MANIFESTS,
          [MANIFEST_TYPES]: manifestTypes('keepsLineFeeds: boolean').replace(
            'flags: AgentFlags',
            'flags: Partial<AgentFlags>'
          ),
          'src/agents/alpha/agent.ts': manifestOf('alpha', 'Alpha', 'SOME_FLAGS'),
          'src/agents/beta/agent.ts': "export const agent = made({ id: 'beta' })\n"
        },
        []
      )
    )
    expect(r.code).toBe(1)
    expect(
      [...r.out.matchAll(/^ {2}(src\/\S+):\d+ {2}(flags|an entry of AGENTS) {2}\(/gm)].map(
        (m) => `${m[1]} ${m[2]}`
      )
    ).toEqual([
      `${MANIFEST_TYPES} flags`,
      'src/agents/list.ts an entry of AGENTS',
      'src/agents/alpha/agent.ts flags'
    ])
  })
})

describe('check-agent-imports: a text from a manifest is never compared with a text written in the code', () => {
  it('fails in common code, a plugin and kit, whether the fact comes straight from agentManifest, through a local name, a destructuring, a callback or a loop over AGENT_MANIFESTS (filtered first, or one found in it), or a table built from a fact and imported under another name, and whether it is compared with ===, !==, ==, a switch case or a list of texts', () => {
    const r = check(
      fixtureRepo(
        {
          ...AGENTS_WITH_MANIFESTS,
          'src/shared/tables.ts': lines(
            "import { IDS, agentManifest } from '@core/agent/registry'",
            'const byId = <T>(value: (id: string) => T): Record<string, T> =>',
            '  Object.fromEntries(IDS.map((id) => [id, value(id)]))',
            'export const LABEL = byId((id) => agentManifest(id).name)'
          ),
          'src/main/direct.ts': lines(
            "import { agentManifest } from '@core/agent/registry'",
            "export const a = agentManifest('x').name === 'Alpha'",
            "const m = agentManifest('x')",
            "export const b = m.name !== 'Alpha'",
            "const { name } = agentManifest('x')",
            "export const c = 'Alpha' == name"
          ),
          'src/plugins/p/main/each.ts': lines(
            "import { AGENT_MANIFESTS } from '@core/agent/registry'",
            "export const d = AGENT_MANIFESTS.filter((agent) => agent.name === 'Alpha')",
            "export const e = AGENT_MANIFESTS.some((agent) => ['Alpha.md', 'Beta.md'].includes(agent.fileNames[0]))",
            'for (const agent of AGENT_MANIFESTS)',
            '  switch (agent.name) {',
            "    case 'Alpha':",
            '      break',
            '  }',
            "export const h = AGENT_MANIFESTS.find((agent) => agent.flags.keepsLineFeeds)!.name === 'Alpha'",
            'export const i = AGENT_MANIFESTS.filter((agent) => agent.flags.keepsLineFeeds).map(',
            "  (agent) => agent.name !== 'Alpha'",
            ')'
          ),
          'src/renderer/src/table.ts': lines(
            "import { LABEL as NAME_OF } from '@shared/tables'",
            "export const f = NAME_OF.alpha === 'Alpha'"
          ),
          'src/agents/kit/main/kit.ts': lines(
            "import { agentManifest } from '@core/agent/registry'",
            "export const g = agentManifest('x').name === 'Alpha'"
          )
        },
        []
      )
    )
    expect(r.code).toBe(1)
    expect([...r.out.matchAll(/^ {2}(src\/\S+:\d+) {2}\S/gm)].map((m) => m[1])).toEqual([
      'src/agents/kit/main/kit.ts:2',
      'src/main/direct.ts:2',
      'src/main/direct.ts:4',
      'src/main/direct.ts:6',
      'src/plugins/p/main/each.ts:2',
      'src/plugins/p/main/each.ts:3',
      'src/plugins/p/main/each.ts:5',
      'src/plugins/p/main/each.ts:9',
      'src/plugins/p/main/each.ts:11',
      'src/renderer/src/table.ts:2'
    ])
    expect(r.out).toContain("src/main/direct.ts:2  agentManifest('x').name === 'Alpha'")
    expect(r.out).toContain('asks "which agent are you" without its name')
    expect(r.out).toContain('add a yes-or-no flag to the manifests')
  })

  it('lets a fact be put in a sentence, compared with a value read at run time and looked up in a list; lets a flag, a field of another object, another function’s variable of the same name and a parameter that hides a fact’s name be compared; and does not check an agent’s own folder', () => {
    const r = check(
      fixtureRepo(
        {
          ...AGENTS_WITH_MANIFESTS,
          'src/main/fine.ts': lines(
            "import { AGENT_MANIFESTS, agentManifest } from '@core/agent/registry'",
            "export const sentence = `${agentManifest('x').name} session`",
            "export const same = (typed: string): boolean => agentManifest('x').name === typed",
            'export const listed = (file: string): boolean =>',
            '  AGENT_MANIFESTS.some((agent) => agent.fileNames.includes(file))',
            "export const flag = agentManifest('x').flags.keepsLineFeeds === 'true'",
            "export const flagInBrackets = agentManifest('x')['flags'].keepsLineFeeds === 'true'",
            "const { name } = agentManifest('x')",
            'export const greeting = `Hello from ${name}`',
            "export const isAlpha = (name: string): boolean => name === 'Alpha'",
            "const other = { name: 'Alpha' }",
            "export const unrelated = other.name === 'Alpha'",
            'export const names = AGENT_MANIFESTS.map((agent) => agent.name)',
            "export const sameNameElsewhere = (agent: { name: string }): boolean => agent.name === 'Alpha'"
          ),
          'src/agents/alpha/main/own.ts': lines(
            "import { agentManifest } from '@core/agent/registry'",
            "export const own = agentManifest('alpha').name === 'Alpha'"
          )
        },
        []
      )
    )
    expect(r.out).not.toContain('compare a fact')
    expect(r.code).toBe(0)
  })
})
