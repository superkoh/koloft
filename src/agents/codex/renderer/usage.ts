import type { AccountView, LimitWindow, ProbeErrorKind, WindowLimits } from '@shared/types'
import {
  FIVE_HOUR_MINUTES,
  METERED_NOTE,
  homeWalled,
  meterLevel,
  resetElapsed,
  usableAccounts,
  windowLabel,
  type Subline
} from '@shared/accountUsage'
import { probeErrorLabel, resetLabel } from '@shared/usageWords'
import type {
  AgentUsageUi,
  UsageAction,
  UsageAccount,
  UsageBody,
  UsageGroup,
  UsageText
} from '@core/agent/usageShape'
import { API_KEY_BADGE, keyTakesOver, lineUnder, pillSpoken } from '@agents/kit/shared/usage'
import { agent } from '../agent'
import { USE_A_SAVED_RESET, type CodexResetOutcome } from '../shared/savedResets'
import { codexHeaviest, codexPoolSnapshot, codexResetOffered } from '../shared/usageMeters'
import { CODEX_NOT_INSTALLED } from '../shared/codexMinimum'

function failureLabel(e: ProbeErrorKind): string {
  return e === 'program-missing' ? CODEX_NOT_INSTALLED : probeErrorLabel(e)
}

// CODEX§15
function balanceLabel(l: WindowLimits, nowMs: number): string {
  const parts: string[] = []
  if (l.credits?.unlimited) parts.push('unlimited credits')
  else if (l.credits?.balance !== undefined)
    parts.push(`${Math.floor(l.credits.balance).toLocaleString('en-US')} credits`)
  if (l.resets) {
    const n = l.resets.available
    parts.push(
      n === 0
        ? 'no resets saved'
        : `${n} reset${n === 1 ? '' : 's'} saved` +
            (l.resets.firstExpiresAt
              ? `, ${n === 1 ? 'expires' : 'first expires'} ${resetLabel(l.resets.firstExpiresAt, nowMs)}`
              : '')
    )
  }
  return parts.join(' · ')
}

function sublineOf(w: LimitWindow, nowMs: number): Subline {
  if (w.resetsAt <= 0) return { kind: 'none', epoch: 0, tone: 'faint' }
  if (resetElapsed(w.resetsAt, Math.floor(nowMs / 1000)))
    return { kind: 'due', epoch: w.resetsAt, tone: 'faint' }
  return w.used < 1
    ? { kind: 'time', epoch: w.resetsAt, tone: 'faint' }
    : { kind: 'back', epoch: w.resetsAt, tone: 'red' }
}

const RESET_OUTCOMES = {
  reset: null,
  nothingToReset: 'Codex says there is nothing to reset right now.',
  noCredit: 'No saved reset is left on this account.',
  alreadyRedeemed: 'That reset was already used.',
  failed: 'Could not reach Codex. Try again.'
} satisfies Record<CodexResetOutcome, string | null>

function resetAction(a: AccountView, walled: boolean): UsageAction {
  return {
    id: USE_A_SAVED_RESET,
    offered: walled && codexResetOffered(a),
    label: 'Use a reset',
    ask: {
      before: ['Use 1 of ', String(a.limits?.resets?.available ?? ''), ' saved resets on '],
      name: a.name,
      after: ' now? Its limits start again from 0.'
    },
    go: 'Use',
    going: 'Using…',
    outcomes: RESET_OUTCOMES
  }
}

function insteadOfBars(a: AccountView, signedOut: string): UsageText | null {
  if (a.status !== 'ok') return [signedOut]
  if (a.apiKey && !a.probeError) return [METERED_NOTE]
  if (a.limits && a.limits.windows.length > 0) return null
  return [a.probeError ? failureLabel(a.probeError) : 'Not probed yet']
}

function paneOf(a: AccountView, nowMs: number): UsageBody {
  const l = a.limits
  const first = l?.windows[0]
  const ok = a.status === 'ok'
  const balance = ok && l ? balanceLabel(l, nowMs) : ''
  return {
    instead: insteadOfBars(a, 'Not signed in — use Sign in again'),
    after: [
      ...(ok && first?.resetsAt
        ? [[windowLabel(first.minutes), ' resets', ' ', resetLabel(first.resetsAt, nowMs)]]
        : []),
      ...(balance ? [[balance]] : [])
    ]
  }
}

function topBarOf(a: AccountView, nowMs: number): UsageBody {
  const balance = a.status === 'ok' && a.limits ? balanceLabel(a.limits, nowMs) : ''
  return {
    instead: insteadOfBars(a, 'Not signed in — sign in again from Settings'),
    after: balance ? [[balance]] : []
  }
}

function account(a: AccountView, nowMs: number): UsageAccount {
  const l = a.limits
  const walled = homeWalled(a, Math.floor(nowMs / 1000))
  return {
    metered: !!a.apiKey,
    badges: a.apiKey ? [API_KEY_BADGE] : [],
    walled,
    ageShownFrom: l?.at ?? null,
    pill: l ? { used: codexHeaviest(l), second: null } : null,
    bars: (l?.windows ?? []).map((w) => {
      const label = windowLabel(w.minutes)
      return {
        column: label,
        label,
        used: w.used,
        closeness: meterLevel(w.used),
        under: lineUnder(label, w.minutes === FIVE_HOUR_MINUTES, sublineOf(w, nowMs), nowMs)
      }
    }),
    pane: paneOf(a, nowMs),
    topBar: topBarOf(a, nowMs),
    failureBesideBars: l && a.probeError ? failureLabel(a.probeError) : null,
    action: resetAction(a, walled)
  }
}

function group(accounts: readonly AccountView[], nowMs: number): UsageGroup {
  const subscriptions = accounts.filter((a) => a.enabled && !a.apiKey)
  const p = codexPoolSnapshot(subscriptions, nowMs)
  return {
    columns: p.windows.map((w) => ({ id: windowLabel(w.minutes), label: windowLabel(w.minutes) })),
    total: {
      measured: p.measured,
      usable: p.usable,
      walled: p.walled,
      used: p.tension,
      second: null,
      cells: p.windows.map((w) => ({ used: w.mean, closeness: meterLevel(w.mean) })),
      earliestBack: p.earliestBack,
      oldestAt: p.oldestAt
    },
    spoken: pillSpoken(subscriptions.length, agent.name, p.walled),
    fallbackBarLit: keyTakesOver(usableAccounts(accounts, ['codex-home']), Math.floor(nowMs / 1000))
  }
}

export const usage: AgentUsageUi = { account, group }
