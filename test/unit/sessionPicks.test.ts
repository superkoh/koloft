import { describe, expect, it } from 'vitest'
import { newestOf, resolvePick, TIER_PICKS } from '../../src/shared/sessionPicks'
import { TASK_TIERS } from '../../src/core/agent/manifest'
import { agentManifest } from '../../src/core/agent/registry'
import { codexListedModels } from '../../src/agents/codex/main/codexSessions'
import { agyListedModels } from '../../src/agents/agy/main/agyAccounts'

describe('the models an account lists', () => {
  it('reads Codex’s model/list answer, keeping only the efforts Koloft can pass', () => {
    expect(
      codexListedModels({
        data: [
          {
            id: 'gpt-6.1-sol',
            supportedReasoningEfforts: [
              { reasoningEffort: 'low' },
              { reasoningEffort: 'max' },
              { reasoningEffort: 'ultra' }
            ]
          },
          { id: 'gpt-6-luna', supportedReasoningEfforts: ['low', 'medium'] },
          { displayName: 'no id' }
        ]
      })
    ).toEqual([
      { id: 'gpt-6.1-sol', efforts: ['low', 'max'] },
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
      const ran = resolvePick('agy', asked, { fableLeft: true, listed })
      expect(ran, tier).toMatchObject({ ok: true, pick: { effort: asked.effort } })
      expect(ran, tier).not.toHaveProperty('note')
    }
    for (const job of Object.values(agentManifest('agy').smallJobModels)) {
      const model = listed.find((m) => m.id === job.model)
      expect(model?.efforts, job.model).toContain(job.effort)
    }
  })

  it('takes the highest version of a family, 6.1 over 6 and 3.10 over 3.8', () => {
    const listed = ['gpt-6-sol', 'gpt-6.1-sol', 'gpt-5.6-sol', 'gpt-6-astra'].map((id) => ({
      id,
      efforts: []
    }))
    expect(newestOf('sol', listed)?.id).toBe('gpt-6.1-sol')
    expect(newestOf('terra', listed)).toBeUndefined()
    const flash = ['gemini-3.8-flash', 'gemini-3.10-flash'].map((id) => ({ id, efforts: [] }))
    expect(newestOf('flash', flash)?.id).toBe('gemini-3.10-flash')
  })
})
