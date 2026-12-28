import { describe, expect, it } from 'vitest'
import fs from 'fs'
import {
  A_BROWSER_SIGN_IN_AND_A_TOKEN,
  A_TOKEN_IN_PLACE_OF_A_BROWSER_SIGN_IN,
  MACHINE,
  SIGN_IN_TO,
  eachCaseHasAFreshMacAndMachine,
  machineGcm,
  type RunningKoloft
} from './helpers/gitAccountsWorld'
import {
  EVERY_CALL_TRIED_WITHIN_MS,
  LinkToTheMachine,
  MachineWithDave,
  accountOnTheMachine,
  anAccountCheckRuns,
  backToNormal,
  gitOnTheMachineAnswersWith,
  gitSetupOnTheMachine,
  gitSetupOnTheMachineSoonIs,
  keysAFailedTryMayLeave,
  keysOnTheMachineSoonAre,
  ownerSees,
  repoKeyOnTheMachine,
  whatTheOwnerSees,
  type Break,
  type DaveBefore,
  type Key
} from './helpers/gitSignInOverABreakingLink'

const A_REMOVAL_GETS_GOING_WITHIN_MS = 300

const NEXT_THINGS: {
  next: string
  leaves: Key[]
  happens(k: RunningKoloft, machine: MachineWithDave): Promise<unknown>
}[] = [
  { next: 'trying again', leaves: ['newest'], happens: (k, m) => m.signIn(k, 'newest') },
  {
    next: 'picking it for one more repo',
    leaves: ['old'],
    happens: (k) =>
      k.service.pick(repoKeyOnTheMachine('lib'), accountOnTheMachine('dave')?.id ?? null)
  },
  {
    next: 'removing another account',
    leaves: ['old'],
    happens: (k) => k.service.remove(accountOnTheMachine('erin')!.id, MACHINE)
  },
  {
    next: 'removing the account itself',
    leaves: [],
    happens: async (k) => k.service.remove(accountOnTheMachine('dave')?.id ?? '', MACHINE)
  }
]

eachCaseHasAFreshMacAndMachine()

describe('what a sign-in that fails because the link broke leaves on a remote machine', () => {
  it.each([...A_BROWSER_SIGN_IN_AND_A_TOKEN, A_TOKEN_IN_PLACE_OF_A_BROWSER_SIGN_IN])(
    "a new sign-in ($way) added over an account that works: it is always shown as ok and git there always has a key that works; once the machine is back, the next check puts back git's setup from before and leaves one key, the one from before unless a new token had already replaced it",
    async (w) => {
      const machine = await MachineWithDave.where('ok', w)
      await machine.afterEveryCallThatChangesTheMachine(async (at, when) => {
        const link = new LinkToTheMachine(at)
        const k = await machine.asItWasBehind(link)
        const before = whatTheOwnerSees(k)
        const setupBefore = gitSetupOnTheMachine()
        if (!(await machine.signInFails(k, when))) return
        ownerSees(k, before, when)
        expect
          .soft(['old', 'new'], `${when}: a key git there has`)
          .toContain(await gitOnTheMachineAnswersWith(w))

        link.isBack()
        await anAccountCheckRuns(k)
        const afterACheck = `${when}, then a check`
        const [key] = await keysOnTheMachineSoonAre(keysAFailedTryMayLeave(w, at), afterACheck)
        expect.soft(await gitOnTheMachineAnswersWith(w), afterACheck).toBe(key)
        await gitSetupOnTheMachineSoonIs(setupBefore, afterACheck)
        ownerSees(k, before, afterACheck)
      })
    },
    EVERY_CALL_TRIED_WITHIN_MS
  )

  it.each(A_BROWSER_SIGN_IN_AND_A_TOKEN)(
    'a brand-new account ($way): it is not listed and gets no card, and once the machine is back, the next check takes its key off it, whether or not Koloft restarted in between',
    async (w) => {
      const machine = await MachineWithDave.where('not there', w)
      const failsAndLeavesNothing = async (
        at: Break,
        when: string,
        restarts = false
      ): Promise<void> => {
        const link = new LinkToTheMachine(at)
        let k = await machine.asItWasBehind(link)
        const nothing = whatTheOwnerSees(k)
        if (!(await machine.signInFails(k, when))) return
        ownerSees(k, nothing, when)

        if (restarts) k = await machine.restartKoloft(k)
        link.isBack()
        await anAccountCheckRuns(k)
        const afterACheck = `${when}, then ${restarts ? 'a restart and ' : ''}a check`
        await keysOnTheMachineSoonAre([[]], afterACheck)
        ownerSees(k, nothing, afterACheck)
      }
      await machine.afterEveryCallThatChangesTheMachine(failsAndLeavesNothing)
      await machine.atTheLastCallThatFailsIt((at, when) => failsAndLeavesNothing(at, when, true))
    },
    EVERY_CALL_TRIED_WITHIN_MS
  )

  it.each(NEXT_THINGS)(
    'Sign in again in the browser, then a restart: once the machine is back, $next leaves these keys of the account there: $leaves',
    async ({ happens, leaves }) => {
      const machine = await MachineWithDave.where('expired', SIGN_IN_TO.gitea)
      await machine.atTheLastCallThatFailsIt(async (at, when) => {
        const link = new LinkToTheMachine(at)
        let k = await machine.asItWasBehind(link)
        if (!(await machine.signInFails(k, when))) return
        k = await machine.restartKoloft(k)
        link.isBack()
        await happens(k, machine)
        await keysOnTheMachineSoonAre([leaves], when)
      })
    },
    EVERY_CALL_TRIED_WITHIN_MS
  )
})

describe('Sign in again to an account on a remote machine that is removed while the sign-in is set up there', () => {
  it.each(A_BROWSER_SIGN_IN_AND_A_TOKEN)(
    '$way: once both are done the account is gone, with no card, and neither its old nor its new key is there',
    async (w) => {
      const machine = await MachineWithDave.where('expired', w)
      for (const atCall of await machine.callsThatChangeTheMachine()) {
        let removal: Promise<unknown> | undefined
        const removesDave = async (nth: number): Promise<void> => {
          if (nth !== atCall) return
          removal = k.service.remove(accountOnTheMachine('dave')!.id, MACHINE)
          await new Promise((r) => setTimeout(r, A_REMOVAL_GETS_GOING_WITHIN_MS))
        }
        const k = await machine.asItWasBehind(new LinkToTheMachine(undefined, removesDave))
        await machine.signIn(k, 'new')
        await removal
        const when = `removed at call ${atCall}`
        await keysOnTheMachineSoonAre([[]], when)
        expect.soft(whatTheOwnerSees(k), when).toMatchObject({ dave: [], picks: [], openCards: [] })
      }
    },
    EVERY_CALL_TRIED_WITHIN_MS
  )
})

describe('a sign-in that reaches a remote machine whose sign-in tool gives no answer with it', () => {
  it.each<{ before: DaveBefore; keys: Key[] }>([
    { before: 'expired', keys: ['old'] },
    { before: 'ok', keys: ['old'] },
    { before: 'not there', keys: [] }
  ])(
    'the account is still $before, the keys on the machine are $keys, and trying again works once the tool does',
    async ({ before: dave, keys }) => {
      const w = SIGN_IN_TO.gitea
      const machine = await MachineWithDave.where(dave, w)
      const k = await machine.asItWasBehind(new LinkToTheMachine())
      const before = whatTheOwnerSees(k)
      const tool = fs.readFileSync(machineGcm, 'utf8')
      const known = accountOnTheMachine('dave')?.gcmNamespace ?? 'none'
      const answersOnlyWithTheOldSignIn = `\n[ "$1" = --version ] || [ "$GCM_NAMESPACE" = '${known}' ] || exit 1\nexec`
      fs.writeFileSync(machineGcm, tool.replace('\nexec', answersOnlyWithTheOldSignIn))
      const when = 'the tool gave no answer'
      expect(await machine.signIn(k, 'new')).toEqual({
        message: expect.stringContaining(MACHINE)
      })
      ownerSees(k, before, when)
      await keysOnTheMachineSoonAre([keys], when)
      if (dave !== 'not there') expect.soft(await gitOnTheMachineAnswersWith(w), when).toBe('old')

      fs.writeFileSync(machineGcm, tool)
      const afterARetry = `${when}, then tried again with a tool that works`
      expect.soft(await machine.signIn(k, 'newest'), afterARetry).toEqual({ saved: true })
      ownerSees(k, backToNormal(before), afterARetry)
      await keysOnTheMachineSoonAre([['newest']], afterARetry)
    }
  )
})
