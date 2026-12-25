import { describe, expect, it } from 'vitest'
import { AGENT_IDS, agentManifest } from '../../src/core/agent/registry'
import { agentsWithTheirCatalogs } from './helpers/agentCatalogs'

const listsItsModels = (id: (typeof AGENT_IDS)[number]): boolean =>
  agentManifest(id).flags.listsTheModelsAnAccountCanRun

describe('an agent that lists no models an account can run', () => {
  it('reads no model list for any account', async () => {
    const agents = agentsWithTheirCatalogs({ codexConfig: '/nowhere', ownersGemini: '/nowhere' })
    const notListing = AGENT_IDS.filter((id) => !listsItsModels(id))
    expect(notListing.length).toBeGreaterThan(0)
    for (const id of notListing) expect(await agents.listedModelsOf(id, 'work')).toBeUndefined()
  })
})
