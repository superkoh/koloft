import fs from 'fs'
import path from 'path'
import { describe, expect, it } from 'vitest'
import { readForModelRetirement } from '../../src/agents/codex/main/modelRetirement'

// CODEX§14
const QUESTION = fs.readFileSync(
  path.join(__dirname, '../e2e/fixtures/codex-model-retirement-question.bin'),
  'utf8'
)

describe("Codex's model-retirement question, read from the TUI's raw output", () => {
  it('is seen once its two option rows have arrived, wherever a read splits the real bytes', () => {
    for (let at = 0; at <= QUESTION.length; at++) {
      const first = readForModelRetirement('', QUESTION.slice(0, at))
      const second = readForModelRetirement(first.tail, QUESTION.slice(at))
      expect([first.asked, second.asked].filter(Boolean), `split at ${at}`).toHaveLength(1)
    }
  })

  it('is not seen from the new-model row alone, nor on a model page that offers the same two rows for a model that is not retiring', () => {
    const keepRow = QUESTION.indexOf('2. Use existing model')
    expect(readForModelRetirement('', QUESTION.slice(0, keepRow)).asked).toBe(false)
    const notRetiring = QUESTION.replace('retires on', 'is out since')
    expect(readForModelRetirement('', notRetiring).asked).toBe(false)
  })
})
