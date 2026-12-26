import { describe, expect, it } from 'vitest'
import type { TakesCareOfIt } from '@core/inboxLine'
import {
  heldBack,
  koloftWithOneAccount,
  nextLook,
  pass,
  type OneAccount
} from './helpers/inboxLine'

const PULL_REQUEST: TakesCareOfIt = { id: 'pull', name: 'Pull request 398' }

async function anIssueWithACard(): Promise<OneAccount & { card: string }> {
  const all = await koloftWithOneAccount()
  all.mail.arrives('issue')
  await nextLook()
  return { ...all, card: all.koloft.card('issue').id }
}

describe('a thing that another one takes care of', () => {
  const ways: Record<
    string,
    {
      by?: Partial<TakesCareOfIt>
      begins?: (all: OneAccount) => void
      isGone?: (all: OneAccount) => void
    }
  > = {
    'waits in the line itself': {
      begins: ({ mail }) => mail.arrives('pull'),
      isGone: ({ mail }) => mail.changes('pull', { finishedBecause: 'Closed without merging' })
    },
    'has a session on it, though it never waits in the line': {
      begins: ({ mac }) => mac.sessions.opensOn('pull'),
      isGone: ({ mac }) => mac.sessions.closesOn('pull')
    },
    'will join the line later': { by: { joinsTheLineLater: true } }
  }

  it.each(Object.entries(ways))(
    'steps aside while the other one %s: its card goes to Done and names the other; once the other is gone without finishing it, the same card is back',
    async (_, { by, begins, isGone }) => {
      const all = await anIssueWithACard()
      const { koloft, mail, card } = all
      mail.changes('issue', { takenCareOfBy: [{ ...PULL_REQUEST, ...by }] })
      begins?.(all)
      await nextLook()
      expect(koloft.waitingIds()).not.toContain('issue')
      expect(koloft.done()).toMatchObject([
        { title: 'Title of issue', status: 'Pull request 398 takes care of it' }
      ])

      mail.changes('issue', { takenCareOfBy: [] })
      isGone?.(all)
      await nextLook()
      expect(koloft.waitingIds()).toEqual(['issue'])
      expect(koloft.card('issue').id).toBe(card)
    }
  )

  it('gets no card at all when both come in at once: one job, one card', async () => {
    const { koloft, mail } = await koloftWithOneAccount()
    mail.arrives('issue', { takenCareOfBy: [PULL_REQUEST] })
    mail.arrives('pull')
    await nextLook()
    await nextLook()
    expect(koloft.waitingIds()).toEqual(['pull'])
    expect(koloft.done()).toEqual([])
  })

  it.each<[string, (all: OneAccount) => void]>([
    ['is not in the line and no session is on it', () => {}],
    [
      'is left out by the words of the owner',
      ({ mac, mail }) => {
        mail.arrives('pull')
        mac.ai.says('pull', { skip: true })
      }
    ]
  ])('keeps its card when the other one never gets a card: it %s', async (_, given) => {
    const all = await anIssueWithACard()
    all.mail.changes('issue', { takenCareOfBy: [PULL_REQUEST] })
    given(all)
    await nextLook()
    await nextLook()
    expect(all.koloft.waitingIds()).toEqual(['issue'])
  })
})

describe('the session on the thing that takes care of another one ends', () => {
  const beingWorkedOn = async (): Promise<OneAccount> => {
    const all = await anIssueWithACard()
    all.mail.changes('issue', { takenCareOfBy: [PULL_REQUEST] })
    all.mac.sessions.opensOn('pull')
    await nextLook()
    expect(all.koloft.waitingIds()).toEqual([])
    return all
  }

  it('the other one does not come back before the next look, which may tell that it is finished too', async () => {
    const { mac, koloft, mail } = await beingWorkedOn()
    await pass(1)
    mac.sessions.closesOn('pull')
    await pass(1)
    expect(koloft.waitingIds()).toEqual([])

    mail.changes('issue', { finishedBecause: 'Closed' })
    await nextLook()
    expect(koloft.waitingIds()).toEqual([])
  })

  it('a look that was already on its way when the session ended does not bring the other one back either', async () => {
    const { mac, koloft, mail } = await beingWorkedOn()
    const running = heldBack()
    mac.outside.onLook = () => running.wait
    await nextLook()
    mac.sessions.closesOn('pull')
    await pass(1)
    mac.outside.works()
    await running.letGo()
    expect(koloft.waitingIds()).toEqual([])

    mail.changes('issue', { finishedBecause: 'Closed' })
    await nextLook()
    expect(koloft.waitingIds()).toEqual([])
  })
})
