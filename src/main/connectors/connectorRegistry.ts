import type { ConnectorDefinition } from '@core/connector'
import type { PluginManifest } from '@core/plugin'
import { PLUGINS } from '@plugins/list'

export class ConnectorRegistry {
  private readonly byId = new Map<string, ConnectorDefinition>()
  private readonly byVerb = new Map<string, ConnectorDefinition>()

  constructor(private readonly plugins: readonly PluginManifest[] = PLUGINS) {}

  register(def: ConnectorDefinition): void {
    if (this.byId.has(def.id)) {
      throw new Error(`Connector "${def.id}" is already registered.`)
    }
    if (this.byVerb.has(def.verb)) {
      throw new Error(`Connector verb "${def.verb}" is already registered.`)
    }
    const manifest = this.plugins.find((p) => p.id === def.id)
    if (!manifest) {
      throw new Error(`Connector "${def.id}" has no matching plugin manifest.`)
    }
    if (manifest.kind !== 'connector') {
      throw new Error(
        `Connector "${def.id}" must declare kind: 'connector' in its plugin manifest.`
      )
    }
    const command = manifest.commands?.find((c) => c.verb === def.verb)
    if (!command) {
      throw new Error(
        `Connector "${def.id}" verb "${def.verb}" is not declared in its plugin manifest commands.`
      )
    }
    if (command.waitsForOwner !== true) {
      throw new Error(
        `Connector "${def.id}" verb "${def.verb}" must declare waitsForOwner: true in its plugin manifest.`
      )
    }
    this.byId.set(def.id, def)
    this.byVerb.set(def.verb, def)
  }

  get(connectorId: string): ConnectorDefinition | undefined {
    return this.byId.get(connectorId)
  }

  getByVerb(verb: string): ConnectorDefinition | undefined {
    return this.byVerb.get(verb)
  }

  list(): ConnectorDefinition[] {
    return [...this.byId.values()]
  }
}
