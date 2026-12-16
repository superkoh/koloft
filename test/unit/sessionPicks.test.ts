import { describe, expect, it } from 'vitest'
import {
  TIER_PICKS,
  pickFlags,
  resolvePick,
  type ListedModel,
  type PickFacts
} from '../../src/shared/sessionPicks'
import { newestNamed } from '../../src/shared/modelNames'
import { NAMED_MODELS, effortsFor } from '../../src/shared/cronModels'
import { CRON_EFFORTS } from '../../src/shared/efforts'
import { TASK_TIERS, type ModelPick } from '../../src/core/agent/manifest'
import { AGENT_IDS, agentManifest, type AgentId } from '../../src/core/agent/registry'
import { codexListedModels } from '../../src/agents/codex/main/codexSessions'
import { agyListedModels } from '../../src/agents/agy/main/agyAccounts'
import { AccountPicker } from '../../src/agents/claude/main/claudeAccountPicker'
import { meta, NOW_MS, usage } from './helpers/accounts'

const PINNED = './session-picks-text'
const ALLOWANCE_USED_LEFT = 0.2
const ALLOWANCE_USED_UP = 0.99
const FULL_IDS_ASKED: Partial<Record<AgentId, string[]>> = {
  claude: ['claude-fable-5'],
  codex: ['gpt-5-luna'],
  agy: ['gemini-9-neon']
}

function claudePickerWithItsAllowance(left: boolean): AccountPicker {
  const account = meta({ name: 'only' })
  const cache = new Map([
    [
      'oauth:only',
      usage({
        hasOi: true,
        soi: 'allowed',
        uoi: left ? ALLOWANCE_USED_LEFT : ALLOWANCE_USED_UP
      })
    ]
  ])
  return new AccountPicker(
    {
      listAccounts: () => [account],
      fablePriority: () => true,
      readSecret: async () => null,
      probe: async () => ({ ok: false, error: 'network' }),
      onProbeOutcome: () => {},
      launchedSessions: () => [],
      recordPick: () => {},
      now: () => NOW_MS
    },
    cache
  )
}

const STAND_IN_OF: Record<AgentId, (left: boolean) => ModelPick | null> = {
  claude: (left) => claudePickerWithItsAllowance(left).standInForTheStrongestModel(),
  codex: () => null,
  agy: () => null
}

const factsFor = (backend: AgentId, left: boolean, listed?: ListedModel[]): PickFacts => ({
  standInForTheStrongestModel: STAND_IN_OF[backend](left),
  ...(listed && { listed })
})

const everyNamedModel = (backend: AgentId): ListedModel[] =>
  NAMED_MODELS[backend].map((m) => ({ id: m.id, efforts: [...effortsFor(backend, m.id)] }))

const listsOf = (backend: AgentId): [string, ListedModel[] | undefined][] => [
  ['unread', undefined],
  ['lists every named model', everyNamedModel(backend)],
  [
    'lacks the strongest model',
    everyNamedModel(backend).filter(
      (m) => !m.id.endsWith(`-${agentManifest(backend).strongestModelFamily}`)
    )
  ]
]

const modelsAsked = (backend: AgentId): string[] => [
  ...new Set([
    ...TASK_TIERS.map((tier) => TIER_PICKS[backend][tier].model),
    agentManifest(backend).strongestModelFamily,
    ...NAMED_MODELS[backend].map((m) => m.id),
    ...(FULL_IDS_ASKED[backend] ?? [])
  ])
]

function everyPickOf(backend: AgentId): string {
  const rows: string[] = []
  for (const model of modelsAsked(backend))
    for (const effort of CRON_EFFORTS)
      for (const left of [true, false])
        for (const [listName, listed] of listsOf(backend)) {
          const got = resolvePick(backend, { model, effort }, factsFor(backend, left, listed))
          const outcome = got.ok
            ? `${pickFlags(got.pick)}${got.note === undefined ? '' : ` · says: ${got.note}`}`
            : `refused: ${got.error}`
          const allowance = left ? 'allowance left' : 'no allowance left'
          rows.push(`--model ${model} --effort ${effort} · ${allowance} · ${listName} → ${outcome}`)
        }
  return rows.join('\n') + '\n'
}

describe('every pick koloft session new resolves, with and without the strongest model’s own allowance', () => {
  for (const backend of AGENT_IDS)
    it(`${backend}: each model and effort asked, allowance left or not, the account’s models read or not`, async () => {
      await expect(everyPickOf(backend)).toMatchFileSnapshot(`${PINNED}/${backend}.txt`)
    })
})

describe('the models an account lists', () => {
  it('reads Codex’s model/list answer, keeping only the efforts Koloft can pass', () => {
    expect(
      codexListedModels({
        data: [
          {
            id: 'gpt-6.1-sol',
            isDefault: true,
            supportedReasoningEfforts: [
              { reasoningEffort: 'low' },
              { reasoningEffort: 'max' },
              { reasoningEffort: 'ultra' }
            ]
          },
          { id: 'gpt-6-luna', isDefault: false, supportedReasoningEfforts: ['low', 'medium'] },
          { displayName: 'no id' }
        ]
      })
    ).toEqual([
      { id: 'gpt-6.1-sol', efforts: ['low', 'max'], isDefault: true },
      { id: 'gpt-6-luna', efforts: ['low', 'medium'] }
    ])
    expect(codexListedModels({ data: [] })).toEqual([])
    expect(codexListedModels(undefined)).toEqual([])
  })

  it('reads agy models rows into one model per family with the efforts its rows name', () => {
    expect(
      agyListedModels(
        [
          'gemini-4-carbon-medium\tGemini 4 Carbon (Medium)',
          'gemini-4-carbon-high\tGemini 4 Carbon (High)',
          'gemini-4-carbon-low\tGemini 4 Carbon (Low)',
          'gemini-3.8-flash-high\tGemini 3.8 Flash (High)',
          '',
          'Fetching available models...'
        ].join('\n')
      )
    ).toEqual([
      { id: 'gemini-4-carbon', efforts: ['low', 'medium', 'high'] },
      { id: 'gemini-3.8-flash', efforts: ['high'] }
    ])
  })

  // AGY§21
  it('runs every Antigravity tier and every Assist small job on a model that a signed-in account listed under agy 1.5.21', () => {
    const efforts = (family: string, list: string[]): string[] =>
      list.map((e) => `gemini-4-${family}-${e}\tGemini 4 ${family} (${e})`)
    const listed = agyListedModels(
      [
        ...efforts('neon', ['high', 'xhigh', 'medium', 'low']),
        ...efforts('carbon', ['medium', 'high', 'low']),
        ...efforts('hydrogen', ['high', 'xhigh', 'medium', 'low']),
        'gemini-pro-orchestrator-neon\tOrchestrator (Neon)',
        'gemini-pro-orchestrator\tOrchestrator (Carbon)',
        'claude-sonnet-5-5-low\tClaude Sonnet 5.5 (Low)',
        '',
        'Fetching available models...'
      ].join('\n')
    )
    for (const tier of TASK_TIERS) {
      const asked = TIER_PICKS.agy[tier]
      const ran = resolvePick('agy', asked, { standInForTheStrongestModel: null, listed })
      expect(ran, tier).toMatchObject({ ok: true, pick: { effort: asked.effort } })
      expect(ran, tier).not.toHaveProperty('note')
    }
    for (const job of Object.values(agentManifest('agy').smallJobModels)) {
      const model = listed.find((m) => m.id === job.model)
      expect(model?.efforts, job.model).toContain(job.effort)
    }
  })

  it('takes the highest version of a short name, 6.1 over 6 and 3.10 over 3.8, also for another maker’s model an Antigravity account lists', () => {
    const listed = ['gpt-6-sol', 'gpt-6.1-sol', 'gpt-5.6-sol', 'gpt-6-astra'].map((id) => ({
      id,
      efforts: []
    }))
    expect(newestNamed('codex', 'sol', listed)?.id).toBe('gpt-6.1-sol')
    expect(newestNamed('codex', 'terra', listed)).toBeUndefined()
    const flash = ['gemini-3.8-flash', 'gemini-3.10-flash'].map((id) => ({ id, efforts: [] }))
    expect(newestNamed('agy', 'flash', flash)?.id).toBe('gemini-3.10-flash')
    const opus = ['claude-opus-5-5', 'claude-opus-6', 'claude-sonnet-6-1'].map((id) => ({
      id,
      efforts: []
    }))
    expect(newestNamed('agy', 'claude-opus', opus)?.id).toBe('claude-opus-6')
  })
})
