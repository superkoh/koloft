import fs from 'fs'
import { splitAtDashes } from '@core/command'
import {
  FeedSlowDown,
  type ConnectorActionClassification,
  type ConnectorDefinition,
  type ConnectorHealthResult,
  type ConnectorRunContext,
  type ConnectorRunResult,
  type ConnectorVerifyResult,
  type FeedCard,
  type FeedItem,
  type InboxFeed
} from '@core/connector'
import { PLUGIN_FORMAT_VERSION, type PluginManifest } from '@core/plugin'

export const TEST_CONNECTOR_ID = 'test-connector'
export const TEST_CONNECTOR_VERB = 'test-connector'

export const TEST_CONNECTOR_MANIFEST: PluginManifest = {
  formatVersion: PLUGIN_FORMAT_VERSION,
  id: TEST_CONNECTOR_ID,
  name: 'Test Service',
  does: 'Test-only connector verb for write confirmation end-to-end tests.',
  mandatory: true,
  kind: 'connector',
  needs: [],
  commands: [
    {
      verb: TEST_CONNECTOR_VERB,
      waitsForOwner: true
    }
  ]
}

export function testConnectorEnabled(): boolean {
  return process.env.KOLOFT_TEST_BACKGROUND === '1' && process.env.KOLOFT_TEST_CONNECTOR === '1'
}

export function runtimePluginsWithTestConnector(
  plugins: readonly PluginManifest[]
): readonly PluginManifest[] {
  return testConnectorEnabled() ? [...plugins, TEST_CONNECTOR_MANIFEST] : plugins
}

interface ParsedSendArgs {
  target: string
  body: string
  attachments: string[]
  failWith?: string
  delayMs: number
}

function parseSendArgs(args: string[]): ParsedSendArgs {
  const { before, after } = splitAtDashes(args)
  const attachments: string[] = []
  let failWith: string | undefined
  let delayMs = 0
  const positional: string[] = []

  for (let i = 1; i < before.length; i++) {
    const arg = before[i]
    if (arg === '--attach' && i + 1 < before.length) {
      attachments.push(before[++i])
    } else if (arg === '--fail' && i + 1 < before.length) {
      failWith = before[++i]
    } else if (arg === '--delay' && i + 1 < before.length) {
      const parsed = Number(before[++i])
      if (Number.isFinite(parsed) && parsed > 0) delayMs = parsed
    } else {
      positional.push(arg)
    }
  }

  return {
    target: positional.join(' ') || 'default-target',
    body: after,
    attachments,
    ...(failWith !== undefined && { failWith }),
    delayMs
  }
}

const VALID_HEALTH = new Set<ConnectorHealthResult>(['ok', 'expired', 'offline', 'unknown'])

function readTestHealth(healthFile: string | undefined, accountId: string): ConnectorHealthResult {
  if (!healthFile || !fs.existsSync(healthFile)) return 'ok'
  try {
    const raw = JSON.parse(fs.readFileSync(healthFile, 'utf8')) as unknown
    if (typeof raw === 'string' && VALID_HEALTH.has(raw as ConnectorHealthResult)) {
      return raw as ConnectorHealthResult
    }
    if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
      const map = raw as Record<string, unknown>
      const picked = map[accountId] ?? map['*']
      if (typeof picked === 'string' && VALID_HEALTH.has(picked as ConnectorHealthResult)) {
        return picked as ConnectorHealthResult
      }
    }
  } catch {
    return 'unknown'
  }
  return 'ok'
}

type TestFeedItem = FeedItem & FeedCard & { settled?: string; unreadable?: boolean }

interface TestFeedFile {
  items: TestFeedItem[]
  slowDownMs?: number
  broken?: boolean
}

function testConnectorFeed(feedFile: string): InboxFeed {
  const read = (identityKey: string): TestFeedFile => {
    const byAccount = JSON.parse(fs.readFileSync(feedFile, 'utf8')) as Record<string, TestFeedFile>
    return byAccount[identityKey] ?? { items: [] }
  }
  return {
    look: async ({ account }, since, openIds) => {
      const { items, slowDownMs, broken } = read(account.identityKey)
      if (slowDownMs !== undefined) throw new FeedSlowDown(slowDownMs)
      if (broken) throw new Error('Test Service is down.')
      return {
        items: items.filter((i) => !i.settled && i.at >= since),
        settled: items.flatMap(({ id, othersMark, settled }) =>
          settled && openIds.includes(id) ? [{ id, othersMark, reason: settled }] : []
        )
      }
    },
    describe: async ({ account }, { id }) => {
      const found = read(account.identityKey).items.find((i) => i.id === id)
      if (!found || found.unreadable) throw new Error('Test Service could not read this thing.')
      const { card, facts, forJudge, workspaces } = found
      return { card, facts, forJudge, workspaces }
    }
  }
}

function verifyTestConnectorSecret(rawSecret: string): ConnectorVerifyResult {
  const trimmed = rawSecret.trim()
  if (trimmed.startsWith('{')) {
    try {
      const parsed = JSON.parse(trimmed) as Record<string, unknown>
      const identityKey = typeof parsed.identityKey === 'string' ? parsed.identityKey.trim() : ''
      const token = typeof parsed.token === 'string' ? parsed.token.trim() : ''
      const label =
        typeof parsed.label === 'string' && parsed.label.trim() ? parsed.label.trim() : identityKey
      if (!identityKey || !token) {
        return { ok: false, error: 'Test Service JSON must include identityKey and token.' }
      }
      return {
        ok: true,
        identity: { identityKey, label },
        secretPayload: JSON.stringify({ identityKey, token })
      }
    } catch {
      return { ok: false, error: 'Test Service credential JSON could not be parsed.' }
    }
  }
  const match = /^test-key:([^:\s]+):(\S+)$/.exec(trimmed)
  if (!match) {
    return {
      ok: false,
      error: 'Invalid Test Service key format. Expected test-key:<identity>:<secret> or JSON.'
    }
  }
  const [, identityKey, token] = match
  return {
    ok: true,
    identity: { identityKey, label: identityKey },
    secretPayload: JSON.stringify({ identityKey, token })
  }
}

export function createTestConnectorDefinition(
  logFile?: string,
  healthFile?: string,
  feedFile?: string
): ConnectorDefinition {
  return {
    id: TEST_CONNECTOR_ID,
    name: 'Test Service',
    verb: TEST_CONNECTOR_VERB,
    help: 'Usage: koloft test-connector read | send <target> [--attach <file>] [--fail <msg>] [--delay <ms>] -- <body>',
    requiresSecret: false,
    ...(feedFile && { inboxFeed: testConnectorFeed(feedFile) }),
    setup: {
      steps:
        '1. Run "koloft connector-setup status".\n2. Capture a credential using "koloft connector-setup capture", "koloft connector-setup oauth", or "koloft connector-setup ask-paste".\n3. Run "koloft connector-setup done".',
      reconnectSteps:
        '1. Confirm the target account with "koloft connector-setup status".\n2. Capture a fresh credential for that same account.\n3. Run "koloft connector-setup done".',
      pageCapture: {
        urlPattern: /^http:\/\/127\.0\.0\.1:\d+\/test-connector-token(?:[/?#].*)?$/,
        script: `(() => {
          const el = document.querySelector('[data-test-secret]')
          return el ? (el.textContent || '').trim() : ''
        })()`
      },
      oauth: {
        openIn: 'workbench',
        authorizeUrl: (callbackUrl, state) => {
          const base = process.env.KOLOFT_TEST_CONNECTOR_OAUTH_URL || 'http://127.0.0.1/oauth'
          const u = new URL(base)
          u.searchParams.set('redirect_uri', callbackUrl)
          u.searchParams.set('state', state)
          return u.toString()
        },
        exchangeCode: async (code) => {
          const match = /^code:([^:\s]+):(\S+)$/.exec(code.trim())
          if (!match) {
            return { ok: false, error: 'Invalid Test Service OAuth code.' }
          }
          return { ok: true, rawSecret: `test-key:${match[1]}:${match[2]}` }
        }
      },
      paste: {
        title: 'Connect Test Service',
        hint: 'Paste a Test Service key or import a .json credentials file.',
        placeholder: 'Paste Test Service key…',
        acceptJsonFile: true,
        submitLabel: 'Save key'
      },
      verifyIdentity: async (rawSecret) => verifyTestConnectorSecret(rawSecret)
    },
    checkHealth: async (account) => readTestHealth(healthFile, account.id),
    classify(args: string[], ctx: ConnectorRunContext): ConnectorActionClassification {
      if (args[0] === 'send') {
        const parsed = parseSendArgs(args)
        return {
          tier: 'external-write',
          preview: {
            accountLabel: ctx.account.label,
            actionSummary: `Send message to ${parsed.target}`,
            target: parsed.target,
            body: parsed.body,
            ...(parsed.attachments.length > 0 && { attachments: parsed.attachments })
          }
        }
      }
      return { tier: 'read' }
    },
    async run(args: string[], ctx: ConnectorRunContext): Promise<ConnectorRunResult> {
      if (args[0] === 'send') {
        const parsed = parseSendArgs(args)
        if (parsed.delayMs > 0) {
          await new Promise((resolve) => setTimeout(resolve, parsed.delayMs))
        }
        if (parsed.failWith !== undefined) {
          return { ok: false, text: parsed.failWith }
        }
        if (logFile) {
          const record = {
            connectorId: TEST_CONNECTOR_ID,
            accountId: ctx.account.id,
            accountLabel: ctx.account.label,
            workspaceKey: ctx.workspaceKey,
            target: parsed.target,
            body: parsed.body,
            attachments: parsed.attachments,
            at: Date.now()
          }
          fs.appendFileSync(logFile, JSON.stringify(record) + '\n')
        }
        return { ok: true, text: `Sent to ${parsed.target}` }
      }
      return { ok: true, text: `Read as ${ctx.account.label}` }
    }
  }
}
