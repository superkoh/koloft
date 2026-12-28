import { describe, expect, it } from 'vitest'
import {
  A_BROWSER_SIGN_IN_AND_A_TOKEN,
  MACHINE,
  SIGN_IN_TO,
  secretOf,
  eachCaseHasAFreshMacAndMachine
} from './helpers/gitAccountsWorld'
import {
  EVERY_CALL_TRIED_WITHIN_MS,
  LinkToTheMachine,
  MachineWithDave,
  accountsKoloftCannotCheck,
  anAccountCheckRuns,
  backToNormal,
  gitOnTheMachineAnswersWith,
  keysAFailedTryMayLeave,
  keysOnTheMachineSoonAre,
  ownerSees,
  whatTheOwnerSees,
  type Break
} from './helpers/gitSignInOverABreakingLink'

const A_CHECK_NEEDS_AT_MOST_MS = 500

eachCaseHasAFreshMacAndMachine()

describe('Sign in again to an expired account on a remote machine that fails because the link broke', () => {
  it.each(Object.values(SIGN_IN_TO))(
    '$platform, $way: Koloft says so and names the machine; the account is never shown as anything but expired, keeps its picks and its open card, after a restart too; once the machine is back, the next check leaves one key there',
    async (w) => {
      const machine = await MachineWithDave.where('expired', w)
      const failsAndStaysAsItWas = async (at: Break, when: string): Promise<void> => {
        const link = new LinkToTheMachine(at)
        let k = await machine.asItWasBehind(link)
        const before = whatTheOwnerSees(k)
        const failed = await machine.signInFails(k, when)
        if (!failed) return
        expect.soft(failed.message, when).toContain(MACHINE)
        ownerSees(k, before, when)

        k = await machine.restartKoloft(k)
        const stillExpired = { ...before, notifications: [] }
        ownerSees(k, stillExpired, `${when}, then a restart`)

        link.isBack()
        await anAccountCheckRuns(k)
        const afterACheck = `${when}, then a restart and a check`
        const [key] = await keysOnTheMachineSoonAre(keysAFailedTryMayLeave(w, at), afterACheck)
        const itTurnsOutToWork = key === 'new' && w.server && !w.gcm
        ownerSees(k, itTurnsOutToWork ? backToNormal(stillExpired) : stillExpired, afterACheck)
      }
      if (A_BROWSER_SIGN_IN_AND_A_TOKEN.includes(w)) await machine.atEveryCall(failsAndStaysAsItWas)
      else await machine.atTheLastCallThatFailsIt(failsAndStaysAsItWas)
    },
    EVERY_CALL_TRIED_WITHIN_MS
  )

  it.each(A_BROWSER_SIGN_IN_AND_A_TOKEN)(
    '$way, with the link back at once: one key is left on the machine, and trying again works: the account is ok and still picked, its card is gone and only the newest key is there',
    async (w) => {
      const machine = await MachineWithDave.where('expired', w)
      await machine.afterEveryCallThatChangesTheMachine(async (at, when) => {
        const k = await machine.asItWasBehind(new LinkToTheMachine({ ...at, backAtOnce: true }))
        const before = whatTheOwnerSees(k)
        if (!(await machine.signInFails(k, when))) return
        ownerSees(k, before, when)
        await keysOnTheMachineSoonAre(keysAFailedTryMayLeave(w, at), when)

        const afterARetry = `${when}, then tried again`
        expect.soft(await machine.signIn(k, 'newest'), afterARetry).toEqual({ saved: true })
        ownerSees(k, backToNormal(before), afterARetry)
        await keysOnTheMachineSoonAre([['newest']], afterARetry)
        expect.soft(await gitOnTheMachineAnswersWith(w), afterARetry).toBe('newest')
      })
    },
    EVERY_CALL_TRIED_WITHIN_MS
  )

  it.each(A_BROWSER_SIGN_IN_AND_A_TOKEN)(
    '$way: an account check that runs during the failing try, one that hears from the machine only after it, and one soon after change nothing while the server turns the old key down',
    async (w) => {
      const machine = await MachineWithDave.where('expired', w)
      await machine.atTheLastCallThatFailsIt(async (at, when) => {
        const aCheckRunsMeanwhile = (): Promise<void> =>
          Promise.race([
            anAccountCheckRuns(k),
            new Promise<void>((r) => setTimeout(r, A_CHECK_NEEDS_AT_MOST_MS))
          ])
        const link = new LinkToTheMachine({ ...at, backAtOnce: true }, aCheckRunsMeanwhile)
        const k = await machine.asItWasBehind(link)
        const before = whatTheOwnerSees(k)
        if (!(await machine.signInFails(k, when))) return
        ownerSees(k, before, when)
        link.isBack()
        await anAccountCheckRuns(k)
        ownerSees(k, before, `${when}, then one more check`)
      })
      await machine.atTheLastCallThatFailsIt(async (at, when) => {
        let lateCheck: Promise<void> | undefined
        const aCheckAsksJustBefore = async (nth: number): Promise<void> => {
          if (nth !== at.atCall) return
          lateCheck = anAccountCheckRuns(k)
          await link.heldAnAnswerToACheck()
        }
        const link = new LinkToTheMachine({ ...at, backAtOnce: true }, aCheckAsksJustBefore)
        const theCheckHears = link.holdAnswersToChecks()
        const k = await machine.asItWasBehind(link)
        const before = whatTheOwnerSees(k)
        const failed = await machine.signInFails(k, when, theCheckHears)
        theCheckHears()
        await lateCheck
        if (failed) ownerSees(k, before, `${when}, then the check heard from the machine`)
      })
    },
    EVERY_CALL_TRIED_WITHIN_MS
  )

  it(
    'in the browser, with a link that also breaks early in the next check: the account stays expired with its card open and is the only one shown as not checked, another account there whose key is turned down becomes expired and gets a card, and a check that gets through leaves no account marked that way',
    async () => {
      const machine = await MachineWithDave.where('expired', SIGN_IN_TO.gitea)
      await machine.atTheLastCallThatFailsIt(async (at, when) => {
        const link = new LinkToTheMachine()
        const k = await machine.asItWasBehind(link)
        const { gitlab } = SIGN_IN_TO
        expect(await gitlab.signIn(k, { login: 'frank', machine: MACHINE })).toEqual({
          saved: true
        })
        const before = whatTheOwnerSees(k)
        link.willBreak(at)
        if (!(await machine.signInFails(k, when))) return
        gitlab.server!.removeToken(secretOf('frank'))
        const onlyFrankExpiredToo = {
          ...before,
          openCards: [...before.openCards, expect.any(String)],
          notifications: [...before.notifications, `GitLab account expired: frank on ${MACHINE}`]
        }
        link.isBackButTheNextCheckLosesItsFirstCall()
        await anAccountCheckRuns(k)
        const afterAShakyCheck = `${when}, then a check whose first call broke`
        ownerSees(k, onlyFrankExpiredToo, afterAShakyCheck)
        expect.soft(accountsKoloftCannotCheck(k), afterAShakyCheck).toEqual(['dave'])

        await anAccountCheckRuns(k)
        const afterAGoodCheck = `${afterAShakyCheck}, then one that got through`
        ownerSees(k, onlyFrankExpiredToo, afterAGoodCheck)
        expect.soft(accountsKoloftCannotCheck(k), afterAGoodCheck).toEqual([])
        await keysOnTheMachineSoonAre([['old']], afterAGoodCheck)
      })
    },
    EVERY_CALL_TRIED_WITHIN_MS
  )
})
