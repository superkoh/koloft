import fs from 'fs'
import path from 'path'
import { describe, expect, it } from 'vitest'
import { ModelRetirementWatch } from '../../src/agents/codex/main/modelRetirement'

// CODEX§14
const QUESTION = fs
  .readFileSync(path.join(__dirname, '../e2e/fixtures/codex-model-retirement-question.bin'))
  .toString('utf8')

describe("Codex's model-retirement question, read from the TUI's raw output", () => {
  it('is seen once its two option rows have arrived, wherever a read splits the real bytes', () => {
    for (let at = 0; at <= QUESTION.length; at++) {
      const watch = new ModelRetirementWatch()
      const seen = [QUESTION.slice(0, at), QUESTION.slice(at)].map((part) =>
        watch.asksToSwitchModel('tab', part)
      )
      expect(seen.filter(Boolean), `split at ${at}`).toHaveLength(1)
    }
  })

  it('is not seen from the new-model row alone, nor from the old-model row printed above it', () => {
    const keepRow = QUESTION.indexOf('2. Use existing model')
    expect(new ModelRetirementWatch().asksToSwitchModel('tab', QUESTION.slice(0, keepRow))).toBe(
      false
    )
    const backwards = '  2. Use existing model\r\n› 1. Try new model\r\n'
    expect(new ModelRetirementWatch().asksToSwitchModel('tab', backwards)).toBe(false)
  })
})
