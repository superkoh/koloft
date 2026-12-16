import { CRON_EFFORTS, type CronEffort } from '@shared/efforts'
import { withoutBrandOrVersion } from '@shared/modelIdWords'

const LOW_MEDIUM_HIGH: readonly CronEffort[] = ['low', 'medium', 'high']
const LOW_TO_XHIGH: readonly CronEffort[] = [...LOW_MEDIUM_HIGH, 'xhigh']
const AGY_EFFORTS_EVERY_MODEL_TAKES: readonly CronEffort[] = ['low', 'high']
const EFFORTS_OF_A_MODEL_KOLOFT_HAS_NOT_RUN: readonly CronEffort[] = CRON_EFFORTS
const AGY_EFFORTS_OF: ReadonlyMap<string, readonly CronEffort[]> = new Map([
  ['gemini-4-carbon', LOW_MEDIUM_HIGH],
  ['gemini-4-neon', LOW_TO_XHIGH],
  ['gemini-4-hydrogen', LOW_TO_XHIGH],
  ['gemini-4-argon', LOW_MEDIUM_HIGH],
  ['gemini-3.8-flash', LOW_MEDIUM_HIGH],
  ['gemini-3.7-flash', LOW_MEDIUM_HIGH],
  ['gemini-3.6-flash', LOW_MEDIUM_HIGH],
  ['gemini-3.1-pro', AGY_EFFORTS_EVERY_MODEL_TAKES],
  ['claude-opus-5-5', LOW_MEDIUM_HIGH],
  ['claude-sonnet-5-5', LOW_MEDIUM_HIGH]
])

// AGY§21
export const AGY_MODEL_IDS_START_WITH = 'gemini'

const AGY_EFFORTS_BY_SHORT_NAME: ReadonlyMap<string, readonly CronEffort[]> = new Map(
  [...AGY_EFFORTS_OF].map(([id, efforts]) => [
    withoutBrandOrVersion(id, AGY_MODEL_IDS_START_WITH),
    efforts
  ])
)

// AGY§21
export function agyEffortsAModelTakes(model: string | undefined): readonly CronEffort[] {
  if (!model) return AGY_EFFORTS_EVERY_MODEL_TAKES
  const named = LOW_TO_XHIGH.find((e) => model.endsWith(`-${e}`))
  if (named) return [named]
  return (
    AGY_EFFORTS_OF.get(model) ??
    AGY_EFFORTS_BY_SHORT_NAME.get(model) ??
    EFFORTS_OF_A_MODEL_KOLOFT_HAS_NOT_RUN
  )
}
