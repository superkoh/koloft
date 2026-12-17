import fs from 'fs'
import { splitAtDashes } from '@core/command'
import type {
  ConnectorActionClassification,
  ConnectorDefinition,
  ConnectorHealthResult,
  ConnectorRunContext,
  ConnectorRunResult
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

export function createTestConnectorDefinition(
  logFile?: string,
  healthFile?: string
): ConnectorDefinition {
  return {
    id: TEST_CONNECTOR_ID,
    name: 'Test Service',
    verb: TEST_CONNECTOR_VERB,
    help: 'Usage: koloft test-connector read | send <target> [--attach <file>] [--fail <msg>] [--delay <ms>] -- <body>',
    requiresSecret: false,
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
