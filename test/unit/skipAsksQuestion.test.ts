import { describe, expect, it } from 'vitest'
import { SkipAsksQuestion } from '../../src/main/skipAsksQuestion'

const wouldStart = async (): Promise<boolean> => true

function world() {
  const log: string[] = []
  let answered = false
  const question = new SkipAsksQuestion({
    answered: () => answered,
    show: (agent) => log.push(agent ? `asks about ${agent}` : 'closes'),
    save: (answer) => {
      answered = true
      log.push(`saves ${answer}`)
    }
  })
  return {
    log,
    question,
    answerElsewhere: () => (answered = true),
    async start(agent: 'claude' | 'codex'): Promise<void> {
      const starts = await question.mayStart(agent, wouldStart)
      log.push(`${agent} ${starts ? 'starts' : 'is called off'}`)
    }
  }
}

const asked = () => new Promise((resolve) => setTimeout(resolve))

describe('the one question about skipping permission asks', () => {
  it('two starts made before it is answered share one question, about the first one’s agent, and its answer is saved before either starts', async () => {
    const w = world()
    const starts = [w.start('claude'), w.start('codex')]
    await asked()
    expect(w.question.askedAbout()).toBe('claude')
    w.question.answer('ask')
    await Promise.all(starts)
    expect(w.log).toEqual([
      'asks about claude',
      'saves ask',
      'closes',
      'claude starts',
      'codex starts'
    ])
    expect(w.question.askedAbout()).toBeNull()
  })

  it('calling it off stops every start that waits and saves nothing, and the next start asks again', async () => {
    const w = world()
    const starts = [w.start('claude'), w.start('codex')]
    await asked()
    w.question.callOff()
    await Promise.all(starts)
    expect(w.log).toEqual([
      'asks about claude',
      'closes',
      'claude is called off',
      'codex is called off'
    ])

    void w.start('codex')
    await asked()
    expect(w.question.askedAbout()).toBe('codex')
  })

  it('a start is not asked about when the answer came from elsewhere, like the Assist set-up, while Koloft checked whether it could start', async () => {
    const w = world()
    const starts = await w.question.mayStart('claude', async () => w.answerElsewhere())
    expect(starts).toBe(true)
    expect(w.log).toEqual([])
  })
})
