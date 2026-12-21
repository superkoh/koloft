import { BsClaude } from 'react-icons/bs'
import type { AgentAccountsUiOf, AgentUi } from '@core/agent/agentUi'
import { agent } from '../agent'
import { SHIM_FOUND_NO_ACCOUNT_NOTICE } from '../shared/shimFoundNoAccount'
import { usage } from './usage'
import './ui.css'

const VERIFIED_THEN_LOCKED_ON_THIS_MAC =
  'What you paste is used only to verify it, then Koloft locks it and keeps it on this Mac — never echoed, never written in plain text. A failed check still saves the account, marked UNVERIFIED.'

const accounts = {
  emptyLine: `No accounts yet — add one below. ${agent.name} sessions start only once there is one.`,
  ownSettingRows: [
    {
      setting: 'fablePriority',
      title: 'Prefer accounts with fable allowance',
      note: 'Off, accounts are picked by weekly use alone, skipping any near its 5-hour limit — use that when fable is nearly spent and one account is taking every session.'
    }
  ],
  signIn: {
    button: 'Sign in',
    buttonTitle: `Runs ${agent.signInCommand} in the background and stores the token for you`,
    pasteButton: 'Paste token',
    inATab: false
  },
  pasteForms: {
    oauth: {
      title: 'Paste token',
      placeholder: `sk-ant-oat01-… (from ${agent.signInCommand})`,
      hint: VERIFIED_THEN_LOCKED_ON_THIS_MAC
    },
    apikey: {
      title: 'Add API key',
      placeholder: 'sk-ant-api03-…',
      hint: VERIFIED_THEN_LOCKED_ON_THIS_MAC
    },
    custom: {
      title: 'Add custom endpoint',
      placeholder: 'Key issued by that endpoint',
      hint: VERIFIED_THEN_LOCKED_ON_THIS_MAC
    }
  },
  baseUrlPlaceholders: { custom: 'Base URL (e.g. https://example.com/api/anthropic)' }
} as const satisfies AgentAccountsUiOf<typeof agent>

export const ui: AgentUi = {
  id: agent.id,
  mark: BsClaude,
  accounts,
  welcome: {
    howItSignsIn:
      'Your browser opens once. Koloft keeps the account: no terminal, nothing to paste.',
    // CC§9 CC§14
    whatItsSessionsAsk: {
      asks: 'Claude Code asks only about risky steps (its auto mode). Press Shift+Tab in a session to be asked every step.',
      askInstead: 'Ask about risky steps instead'
    }
  },
  settings: {
    whatItRunsOn: 'a Claude account'
  },
  usage,
  shimFindsNoAccount: { inItsSessionTab: true, notice: SHIM_FOUND_NO_ACCOUNT_NOTICE }
}
