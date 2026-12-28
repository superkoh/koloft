import { describe, it, expect } from 'vitest'
import { resolvePricing } from '../../src/core/agent/prices'
import { AGENT_IDS, agentManifest } from '../../src/core/agent/registry'
import { USAGE_WORKER_SCANS } from '../../src/agents/usageWorkerScans'
import { MODEL_PRICING } from '../../src/agents/claude/shared/claudePrices'
import { OPENAI_PRICING } from '../../src/agents/codex/shared/codexPrices'
import { GEMINI_PRICING } from '../../src/agents/agy/shared/agyPrices'

describe('resolvePricing — exact then longest-prefix match', () => {
  it('resolves a bare current model id exactly', () => {
    const p = resolvePricing('claude-opus-4-8')
    expect(p).toBeDefined()
    expect(p!.inPerM).toBe(5)
    expect(p!.outPerM).toBe(25)
  })

  it('resolves a date-suffixed id via prefix to the same family price', () => {
    expect(resolvePricing('claude-opus-4-8-20260115')).toEqual(resolvePricing('claude-opus-4-8'))
  })

  it('does not collapse two price tiers of the same family (Opus 4.1 vs 4.8)', () => {
    expect(resolvePricing('claude-opus-4-1')!.inPerM).toBe(15)
    expect(resolvePricing('claude-opus-4-8')!.inPerM).toBe(5)
  })

  it('anchors the prefix at a hyphen so a future sibling id is NOT mis-priced but unknown: tokens only, never a made-up $ (#6)', () => {
    expect(resolvePricing('claude-opus-4-10')).toBeUndefined()
    expect(resolvePricing('claude-sonnet-4-99')).toBeUndefined()
  })

  it('falls back to a family row only for a date stamp, so a newer minor version with no row (5-99 after 5) is unknown, never priced as its elder', () => {
    expect(resolvePricing('claude-opus-5-99')).toBeUndefined()
    expect(resolvePricing('claude-sonnet-5-99')).toBeUndefined()
    expect(resolvePricing('claude-fable-5-3')).toBeUndefined()
  })

  it('prices the DATED 4.0-generation ids real transcripts record, since one unknown id strips the $ from the whole session', () => {
    const opus = resolvePricing('claude-opus-4-20250514')!
    expect(opus.inPerM).toBe(15)
    expect(opus.outPerM).toBe(75)
    expect(opus.windowTokens).toBe(200_000)
    const sonnet = resolvePricing('claude-sonnet-4-20250514')!
    expect(sonnet.inPerM).toBe(3)
    expect(sonnet.outPerM).toBe(15)
    expect(sonnet.windowTokens).toBe(200_000)
  })

  it("prices an OpenAI id only on an exact match, so gpt-5-mini never borrows gpt-5's price", () => {
    expect(resolvePricing('gpt-5')!.inPerM).toBe(1.25)
    expect(resolvePricing('gpt-5')!.cacheWritePerM).toBe(0)
    expect(resolvePricing('gpt-5-mini')).toBeUndefined()
    expect(resolvePricing('gpt-6-astra-2026-09-01')).toBeUndefined()
  })

  // AGY§21
  it.each([
    ['gemini-3.1-pro-low', { inPerM: 2, outPerM: 12, cacheReadPerM: 0.2 }],
    ['gemini-3.1-pro-preview', { inPerM: 2, outPerM: 12, cacheReadPerM: 0.2 }],
    ['gemini-3.8-flash-high', { inPerM: 0.75, outPerM: 3.75, cacheReadPerM: 0.075 }],
    ['gemini-3.1-flash-lite-preview', { inPerM: 0.25, outPerM: 1.5, cacheReadPerM: 0.025 }],
    ['gemini-3.8-flash-tiered', { inPerM: 0.75, outPerM: 3.75, cacheReadPerM: 0.075 }],
    ['gemini-4-carbon-high', { inPerM: 4, outPerM: 20, cacheReadPerM: 0.2 }],
    ['gemini-4-argon-medium', { inPerM: 4, outPerM: 20, cacheReadPerM: 0.2 }],
    ['gemini-4-argon-d', { inPerM: 4, outPerM: 20, cacheReadPerM: 0.2 }],
    ['gemini-4-neon-xhigh', { inPerM: 3, outPerM: 15, cacheReadPerM: 0.15 }],
    ['gemini-4-hydrogen-tiered-high', { inPerM: 1.5, outPerM: 7.5, cacheReadPerM: 0.075 }],
    ['gemini-helium-xhigh', { inPerM: 1.5, outPerM: 7.5, cacheReadPerM: 0.075 }]
  ])(
    'prices the Gemini id %s, effort, preview or recorded-name suffix and all, at its base model, with no cache-write charge and a 1M window',
    (id, expected) => {
      expect(resolvePricing(id)).toEqual({
        ...expected,
        cacheWritePerM: 0,
        cacheWrite1hPerM: 0,
        windowTokens: 1_048_576
      })
    }
  )

  // AGY§21
  it.each([
    ['claude-opus-5-5-high', { inPerM: 4, outPerM: 20, cacheReadPerM: 0.2 }],
    ['claude-sonnet-5-5-low', { inPerM: 2, outPerM: 10, cacheReadPerM: 0.1 }]
  ])(
    'prices %s, a Claude model as Antigravity records it with its effort, at the official price of that model',
    (id, expected) => {
      expect(resolvePricing(id)).toMatchObject({ ...expected, windowTokens: 1_000_000 })
    }
  )

  // AGY§21
  it.each([
    'gemini-3.8-flash',
    'gemini-3.8-flash-high',
    'gemini-3.6-flash',
    'gemini-3.6-flash-low'
  ])(
    'prices %s at the old price for every day through 2026-12-31 and at twice that from 2027-01-01 on',
    (id) => {
      const unchanged = { cacheWritePerM: 0, cacheWrite1hPerM: 0, windowTokens: 1_048_576 }
      for (const day of ['2026-10-15', '2026-12-31'])
        expect(resolvePricing(id, day), day).toEqual({
          ...unchanged,
          inPerM: 0.75,
          cacheReadPerM: 0.075,
          outPerM: 3.75
        })
      for (const day of ['2027-01-01', '2027-10-15', '2028-01-01'])
        expect(resolvePricing(id, day), day).toEqual({
          ...unchanged,
          inPerM: 1.5,
          cacheReadPerM: 0.15,
          outPerM: 7.5
        })
    }
  )

  it('prices every model but Gemini 3.8 and 3.6 Flash the same before and after 2027-01-01', () => {
    const others = [MODEL_PRICING, OPENAI_PRICING, GEMINI_PRICING]
      .flatMap((list) => Object.keys(list))
      .filter((id) => !['gemini-3.8-flash', 'gemini-3.6-flash'].includes(id))
    for (const id of [...others, 'claude-opus-5-5-high', 'claude-sonnet-5-5-low']) {
      const before = resolvePricing(id, '2026-12-31')
      expect(before, id).toBeDefined()
      expect(resolvePricing(id, '2027-01-01'), id).toEqual(before)
    }
  })

  it('leaves a Gemini model with no price row of its own unpriced, never borrowing a sibling', () => {
    expect(resolvePricing('gemini-3.9-flash-low')).toBeUndefined()
    expect(resolvePricing('gemini-3.1-pro-ultra')).toBeUndefined()
    expect(resolvePricing('gemini-pro-orchestrator')).toBeUndefined()
    expect(resolvePricing('gemini-pro-orchestrator-neon')).toBeUndefined()
  })

  it.each(['constructor', 'toString', '__proto__', 'hasOwnProperty'])(
    "leaves a model named %s, a name every plain object answers to, unpriced in each agent's price list",
    (model) => {
      for (const id of AGENT_IDS)
        expect(agentManifest(id).pureFunctions.priceOf(model), id).toBeUndefined()
    }
  )

  it('returns undefined for unknown / synthetic / empty ids (design D6: no $)', () => {
    expect(resolvePricing('gpt-4')).toBeUndefined()
    expect(resolvePricing('<synthetic>')).toBeUndefined()
    expect(resolvePricing('')).toBeUndefined()
  })

  it('prices Fable 5.1 cache reads at $0.25/Mtok, and keeps Fable 5 on its own rate', () => {
    const p51 = resolvePricing('claude-fable-5-1')!
    expect(p51.inPerM).toBe(10)
    expect(p51.outPerM).toBe(50)
    expect(p51.cacheReadPerM).toBe(0.25)
    expect(resolvePricing('claude-fable-5-1-20260901')).toEqual(p51)
  })

  it('prices Sonnet 5 at its $2/$10 list price (#5)', () => {
    const p = resolvePricing('claude-sonnet-5')!
    expect(p.inPerM).toBe(2)
    expect(p.outPerM).toBe(10)
  })

  it('prices the bare Opus 5.5 id transcripts record at its own $4/$20 rate with $0.20 cache reads, not as Opus 5', () => {
    const p55 = resolvePricing('claude-opus-5-5')!
    expect(p55.inPerM).toBe(4)
    expect(p55.outPerM).toBe(20)
    expect(p55.cacheReadPerM).toBe(0.2)
    expect(p55.windowTokens).toBe(1_000_000)
    const p5 = resolvePricing('claude-opus-5')!
    expect(p5.inPerM).toBe(5)
    expect(p5.outPerM).toBe(25)
    expect(p5.windowTokens).toBe(1_000_000)
  })

  it.each([
    ['claude-fable-5-2', { inPerM: 8, outPerM: 40, cacheReadPerM: 0.2, windowTokens: 1_000_000 }],
    ['claude-sonnet-5-5', { inPerM: 2, outPerM: 10, cacheReadPerM: 0.1, windowTokens: 1_000_000 }],
    [
      'claude-haiku-5-5',
      {
        inPerM: 0.1,
        outPerM: 0.5,
        cacheReadPerM: expect.closeTo(0.01, 10),
        windowTokens: 1_000_000
      }
    ],
    ['gpt-6.1-sol', { inPerM: 2, outPerM: 10, cacheReadPerM: 0.1 }],
    [
      'gpt-6.2-sol',
      {
        inPerM: 2,
        outPerM: 10,
        cacheReadPerM: 0.1,
        longContext: { aboveInputTokens: 272_000, inPerM: 4, cacheReadPerM: 0.2, outPerM: 15 }
      }
    ],
    [
      'gpt-6.2-astra',
      {
        inPerM: 8,
        outPerM: 40,
        cacheReadPerM: 0.4,
        longContext: { aboveInputTokens: 272_000, inPerM: 16, cacheReadPerM: 0.8, outPerM: 60 }
      }
    ],
    [
      'gpt-6.1-terra',
      {
        inPerM: 1,
        outPerM: 5,
        cacheReadPerM: 0.05,
        longContext: { aboveInputTokens: 272_000, inPerM: 2, cacheReadPerM: 0.1, outPerM: 7.5 }
      }
    ]
  ])(
    'prices %s, a model Claude Code 2.1.293+ or Codex 0.161+ offers, at its own row',
    (id, expected) => {
      expect(resolvePricing(id)).toMatchObject(expected)
    }
  )

  it('uses real per-model context windows: 1M for current families, 200k for Haiku/legacy (#7)', () => {
    expect(resolvePricing('claude-fable-5')!.windowTokens).toBe(1_000_000)
    expect(resolvePricing('claude-opus-4-8')!.windowTokens).toBe(1_000_000)
    expect(resolvePricing('claude-sonnet-5')!.windowTokens).toBe(1_000_000)
    expect(resolvePricing('claude-sonnet-4-6')!.windowTokens).toBe(1_000_000)
    expect(resolvePricing('claude-haiku-4-5')!.windowTokens).toBe(200_000)
    expect(resolvePricing('claude-opus-4-1')!.windowTokens).toBe(200_000)
    expect(resolvePricing('claude-sonnet-4-5')!.windowTokens).toBe(200_000)
  })

  it('derives cache rates from input: write = 1.25×, read = 0.1× (ccusage alignment), but for the rows with their own cache-read price', () => {
    const OWN_CACHE_READ: Record<string, number> = {
      'claude-fable-5-2': 0.2,
      'claude-fable-5-1': 0.25,
      'claude-opus-5-6': 0.2,
      'claude-opus-5-5': 0.2,
      'claude-sonnet-5-6': 0.1,
      'claude-sonnet-5-5': 0.1
    }
    for (const [id, p] of Object.entries(MODEL_PRICING)) {
      expect(p.cacheWritePerM, id).toBeCloseTo(p.inPerM * 1.25, 10)
      expect(p.cacheReadPerM, id).toBeCloseTo(OWN_CACHE_READ[id] ?? p.inPerM * 0.1, 10)
      expect([200_000, 1_000_000]).toContain(p.windowTokens)
    }
  })

  it('covers the required current families', () => {
    for (const id of [
      'claude-fable-5-2',
      'claude-fable-5-1',
      'claude-fable-5',
      'claude-sonnet-4-5',
      'claude-sonnet-4-6',
      'claude-sonnet-5',
      'claude-opus-4-8',
      'claude-haiku-4-5'
    ]) {
      expect(resolvePricing(id), id).toBeDefined()
    }
  })

  it("prices a scan in the usage worker with the same price list as each agent's manifest", () => {
    for (const scan of USAGE_WORKER_SCANS)
      expect(scan.priceOf, scan.id).toBe(agentManifest(scan.id).pureFunctions.priceOf)
    expect(USAGE_WORKER_SCANS.map((scan) => scan.id)).toEqual(AGENT_IDS)
  })
})
