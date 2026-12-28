import fs from 'fs'
import path from 'path'
import { execFileSync } from 'child_process'
import type { Locator, Page } from '@playwright/test'
import { expect, test } from './app'
import { seedSettings, type E2EEnv } from './env'
import { centerTerm } from './p1'

function claudeTokenFromKeychain(): string {
  const account = process.env.KOLOFT_SMOKE_ACCOUNT
  if (!account) return ''
  const service = process.env.KOLOFT_SMOKE_KEYCHAIN_SERVICE ?? 'test-koloft-claude-oauth'
  try {
    return execFileSync('security', ['find-generic-password', '-s', service, '-a', account, '-w'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore']
    }).replace(/\n$/, '')
  } catch {
    return ''
  }
}

export const REAL_CLAUDE = process.env.KOLOFT_SMOKE_CLAUDE ?? ''
const CLAUDE_TOKEN = process.env.KOLOFT_SMOKE_OAUTH_TOKEN || claudeTokenFromKeychain()
export const HAVE_REAL_CLAUDE = fs.existsSync(REAL_CLAUDE) && !!CLAUDE_TOKEN

export const A_REAL_MODEL_TURN_MS = 180_000

// CC§7
const AMBIENT_ENV_THAT_WOULD_BYPASS_THE_ACCOUNT = [
  'ANTHROPIC_API_KEY',
  'ANTHROPIC_AUTH_TOKEN',
  'ANTHROPIC_MODEL'
]

export function signInToRealClaude(env: E2EEnv, trusted: string[]): void {
  for (const k of AMBIENT_ENV_THAT_WOULD_BYPASS_THE_ACCOUNT) delete env.launchEnv[k]
  // CC§9 CC§10
  fs.writeFileSync(
    path.join(env.home, '.claude.json'),
    JSON.stringify({
      hasCompletedOnboarding: true,
      bypassPermissionsModeAccepted: true,
      projects: Object.fromEntries(trusted.map((dir) => [dir, { hasTrustDialogAccepted: true }]))
    })
  )
  seedSettings(env, {
    accounts: [
      { name: 'alpha', kind: 'oauth', enabled: true, fable: 'unknown', status: 'ok', addedAt: 1 }
    ]
  })
  fs.writeFileSync(
    env.keychainFile,
    JSON.stringify({ 'koloft-dev-claude-oauth': { alpha: CLAUDE_TOKEN } })
  )
}

export function screen(page: Page, options: { timeout?: number } = {}): Promise<string> {
  return page.locator('.term-island .term-wrap:visible').innerText(options)
}

export const PAST_CODEX_PASTE_BURST_THAT_SWALLOWS_AN_EARLY_ENTER_MS = 1_000
export const ENTERS_BEFORE_GIVING_UP = 3
export const A_TAKEN_PROMPT_STARTS_WORKING_WITHIN_MS = 10_000

export async function ask(page: Page, row: Locator, text: string): Promise<void> {
  await centerTerm(page).click()
  await page.keyboard.type(text)
  for (let i = 0; i < ENTERS_BEFORE_GIVING_UP; i++) {
    await page.waitForTimeout(PAST_CODEX_PASTE_BURST_THAT_SWALLOWS_AN_EARLY_ENTER_MS)
    await page.keyboard.press('Enter')
    const working = await expect(row)
      .toHaveClass(/\bst-working\b/, { timeout: A_TAKEN_PROMPT_STARTS_WORKING_WITHIN_MS })
      .then(() => true)
      .catch(() => false)
    if (working) return
  }
  throw new Error(`the session never started on the prompt after ${ENTERS_BEFORE_GIVING_UP} Enters`)
}

const A_TERMINAL_THAT_IS_THERE_IS_READ_WITHIN_MS = 2_000

export async function keepTheScreenAndWhatClaudeDid(page: Page, env: E2EEnv): Promise<void> {
  await test.info().attach('terminal-screen', {
    body: await screen(page, { timeout: A_TERMINAL_THAT_IS_THERE_IS_READ_WITHIN_MS }).catch(
      () => '(no terminal)'
    ),
    contentType: 'text/plain'
  })
  const projects = path.join(env.home, '.claude', 'projects')
  if (!fs.existsSync(projects)) return
  for (const slug of fs.readdirSync(projects))
    for (const f of fs.readdirSync(path.join(projects, slug)).filter((n) => n.endsWith('.jsonl')))
      await test.info().attach(f, { path: path.join(projects, slug, f) })
}

export function claudeTranscript(env: E2EEnv, sessionId: string): string {
  const projects = path.join(env.home, '.claude', 'projects')
  if (!fs.existsSync(projects)) return ''
  return fs
    .readdirSync(projects)
    .map((slug) => path.join(projects, slug, `${sessionId}.jsonl`))
    .filter((f) => fs.existsSync(f))
    .map((f) => fs.readFileSync(f, 'utf8'))
    .join('\n')
}

export function everyClaudeTranscript(env: E2EEnv): string {
  const projects = path.join(env.home, '.claude', 'projects')
  if (!fs.existsSync(projects)) return ''
  return fs
    .readdirSync(projects, { recursive: true, encoding: 'utf8' })
    .filter((f) => f.endsWith('.jsonl'))
    .map((f) => fs.readFileSync(path.join(projects, f), 'utf8'))
    .join('\n')
}
