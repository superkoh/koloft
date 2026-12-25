import type { ModelPricing } from '@shared/pricing'

const GEMINI_WINDOW_TOKENS = 1_048_576
const OTHER_MAKERS_WINDOW_TOKENS = 1_000_000

function withNoCacheWrites(
  inPerM: number,
  cacheReadPerM: number,
  outPerM: number,
  windowTokens: number
): ModelPricing {
  return {
    inPerM,
    outPerM,
    cacheWritePerM: 0,
    cacheWrite1hPerM: 0,
    cacheReadPerM,
    windowTokens
  }
}

const gemini = (inPerM: number, cacheReadPerM: number, outPerM: number): ModelPricing =>
  withNoCacheWrites(inPerM, cacheReadPerM, outPerM, GEMINI_WINDOW_TOKENS)

// AGY§21
export const GEMINI_PRICING: Record<string, ModelPricing> = {
  'gemini-4-carbon': gemini(4, 0.2, 20),
  'gemini-4-argon': gemini(4, 0.2, 20),
  'gemini-4-neon': gemini(3, 0.15, 15),
  'gemini-helium': gemini(1.5, 0.075, 7.5),
  'gemini-4-hydrogen': gemini(1.5, 0.075, 7.5),
  'gemini-3.1-pro': gemini(2, 0.2, 12),
  'gemini-3.8-flash': gemini(0.75, 0.075, 3.75),
  'gemini-3.6-flash': gemini(0.75, 0.075, 3.75),
  'gemini-3.1-flash-lite': gemini(0.25, 0.025, 1.5)
}

// AGY§21
const AGY_PRICING: Record<string, ModelPricing> = {
  ...GEMINI_PRICING,
  'claude-opus-5-5': withNoCacheWrites(4, 0.2, 20, OTHER_MAKERS_WINDOW_TOKENS),
  'claude-sonnet-5-5': withNoCacheWrites(2, 0.1, 10, OTHER_MAKERS_WINDOW_TOKENS)
}

// AGY§21
const FLASH_PRICE_RISE_DAY = '2027-01-01'
const PRICING_SINCE_THE_FLASH_PRICE_RISE: Record<string, ModelPricing> = {
  'gemini-3.8-flash': gemini(1.5, 0.15, 7.5),
  'gemini-3.6-flash': gemini(1.5, 0.15, 7.5)
}

// AGY§21
const VARIANT = /-(?:preview|low|medium|high|xhigh|max|tiered|d)$/

export function agyPriceOf(model: string, day = ''): ModelPricing | undefined {
  let base = model
  while (VARIANT.test(base)) base = base.replace(VARIANT, '')
  if (day >= FLASH_PRICE_RISE_DAY && Object.hasOwn(PRICING_SINCE_THE_FLASH_PRICE_RISE, base))
    return PRICING_SINCE_THE_FLASH_PRICE_RISE[base]
  return Object.hasOwn(AGY_PRICING, base) ? AGY_PRICING[base] : undefined
}
