import { envMs } from '@core/agent/sessionRuntime'

const STOPS_WHAT_RESTS_WITHOUT_KOLOFT_AFTER_MS = 30 * 60_000

// ADR-0062
export const stopsWhatRestsWithoutKoloftAfterMs = (): number =>
  envMs('KOLOFT_STOPS_WHAT_RESTS_MS', STOPS_WHAT_RESTS_WITHOUT_KOLOFT_AFTER_MS)
