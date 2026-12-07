import type { AccountView, ProbeErrorKind, QuotaBucket } from '@shared/types'
import { AGY_NOT_INSTALLED } from '../shared/agyInstaller'
import { METERED_NOTE, homeWalled, meterLevel, usableAccounts } from '@shared/accountUsage'
import { probeErrorLabel, resetLabel } from '@shared/usageWords'
import type {
  AgentUsageUi,
  UsageAccount,
  UsageBody,
  UsageGroup,
  UsageText
} from '@core/agent/usageShape'
import { API_KEY_BADGE, NO_LINE, keyTakesOver, pillSpoken } from '@agents/kit/shared/usage'
import { agent } from '../agent'

function failureLabel(e: ProbeErrorKind): string {
  return e === 'program-missing' ? AGY_NOT_INSTALLED : probeErrorLabel(e)
}

function heaviest(quota: readonly QuotaBucket[]): number {
  return Math.max(0, ...quota.map((q) => q.used))
}

function firstResets(quota: readonly QuotaBucket[], nowMs: number): UsageText[] {
  const first = quota[0]
  return first?.resetsAt ? [[first.label, ' resets ', resetLabel(first.resetsAt, nowMs)]] : []
}

function paneOf(a: AccountView, nowMs: number): UsageBody {
  if (a.status === 'ok' && a.quota && a.quota.length > 0)
    return { instead: null, after: firstResets(a.quota, nowMs) }
  const instead =
    a.status !== 'ok'
      ? 'Not signed in — use Sign in again'
      : a.apiKey && !a.probeError
        ? METERED_NOTE
        : a.probeError
          ? failureLabel(a.probeError)
          : 'Not probed yet'
  return { instead: [instead], after: [] }
}

function topBarOf(a: AccountView, nowMs: number): UsageBody {
  if (a.status !== 'ok')
    return { instead: ['Not signed in — sign in again from Settings'], after: [] }
  if (a.apiKey && !a.probeError) return { instead: [METERED_NOTE], after: [] }
  if (!a.quota?.length)
    return {
      instead: [a.probeError ? failureLabel(a.probeError) : 'Not probed yet'],
      after: []
    }
  return { instead: null, after: firstResets(a.quota, nowMs) }
}

// AGY§23
function account(a: AccountView, nowMs: number): UsageAccount {
  const quota = a.quota ?? []
  return {
    metered: !!a.apiKey,
    badges: a.apiKey ? [API_KEY_BADGE] : [],
    walled: homeWalled(a, Math.floor(nowMs / 1000)),
    ageShownFrom: a.quotaAt ?? null,
    pill: quota.length > 0 ? { used: heaviest(quota), second: null } : null,
    bars: quota.map((q) => ({
      column: '',
      label: q.label,
      used: q.used,
      closeness: meterLevel(q.used),
      under: NO_LINE
    })),
    pane: paneOf(a, nowMs),
    topBar: topBarOf(a, nowMs),
    failureBesideBars: quota.length > 0 && a.probeError ? failureLabel(a.probeError) : null,
    action: null
  }
}

function group(accounts: readonly AccountView[], nowMs: number): UsageGroup {
  const measured = accounts.filter((a) => a.enabled && !a.apiKey)
  return {
    columns: [],
    total: null,
    spoken: pillSpoken(
      measured.length,
      agent.name,
      measured.filter((a) => a.status === 'ok' && homeWalled(a, Math.floor(nowMs / 1000))).length
    ),
    fallbackBarLit: keyTakesOver(usableAccounts(accounts, ['agy-home']), Math.floor(nowMs / 1000))
  }
}

export const usage: AgentUsageUi = { account, group }
