import { expect, vi } from 'vitest'
import { AsyncLocalStorage } from 'async_hooks'
import fs from 'fs'
import path from 'path'
import {
  MACHINE,
  OLD_SECRET,
  SIGN_IN_TO,
  filesUnder,
  installGcmOnTheMachine,
  launchKoloft,
  machineHome,
  openCardIds,
  passTime,
  restartKoloft,
  runOnMachine,
  userData,
  type EndOfSignIn,
  type RunningKoloft,
  type WayToSignIn
} from './gitAccountsWorld'
import { GitAccountChecks } from '../../../src/main/gitAccountChecks'
import { listGitAccounts, listGitPicks } from '../../../src/main/gitAccounts'
import type { MachineRun } from '../../../src/main/gitMachineAccounts'
import { REMOTE_GIT_DIR } from '../../../src/main/remote/install'
import { SSH_LINK_BROKE_EXIT } from '../../../src/main/remote/ssh'
import { loadSettings, saveSettings } from '../../../src/main/settings'
import { formatRemoteKey } from '../../../src/shared/remoteKey'
import type { GitAccount, GitAccountView } from '../../../src/shared/types'

const LONGER_THAN_THE_GAP_BETWEEN_TWO_CHECKS_MS = 61_000
const CLEANED_UP_WITHIN_MS = 3_000
export const EVERY_CALL_TRIED_WITHIN_MS = 180_000
const KEYS = {
  old: OLD_SECRET,
  new: 'secret-of-the-try-whose-link-breaks',
  newest: 'secret-of-the-try-after-that'
}
export type Key = keyof typeof KEYS
const COMMIT_NAME: Record<Key, string> = {
  old: 'Dave',
  new: 'Dave Renamed',
  newest: 'Dave Renamed Twice'
}
const KEY_NAMES = Object.keys(KEYS) as Key[]

export type HowACallBreaks = 'the call never ran' | 'the call ran but its answer was lost'
export interface Break {
  atCall: number
  how: HowACallBreaks
  backAtOnce?: boolean
}

const LOG_OF_THE_FAKE_GCM = 'fake-gcm-calls.txt'
const LINK_BROKE = { code: SSH_LINK_BROKE_EXIT, stdout: '', stderr: 'Connection closed\n' }
const insideACheck = new AsyncLocalStorage<true>()

export class LinkToTheMachine {
  callsNotMadeByAnAccountCheck = 0
  readonly callsThatChangedTheMachine: number[] = []
  private heldAnswersToChecks = 0
  private checksMayHear: Promise<void> | undefined
  private theNextCheckLosesACall = false
  private down = false
  private running = new Set<Promise<unknown>>()

  constructor(
    private breaks?: Break,
    private beforeEachCall?: (nth: number) => Promise<void>
  ) {}

  readonly run: MachineRun = (...call) => {
    const answer = this.answer(call)
    this.running.add(answer)
    void answer.finally(() => this.running.delete(answer))
    return answer
  }

  private async answer(call: Parameters<MachineRun>): ReturnType<MachineRun> {
    if (!insideACheck.getStore()) {
      const nth = ++this.callsNotMadeByAnAccountCheck
      await this.beforeEachCall?.(nth)
      if (!this.down && nth === this.breaks?.atCall) {
        this.down = !this.breaks.backAtOnce
        if (this.breaks.how !== 'the call never ran') await runOnMachine(...call)
        return LINK_BROKE
      }
      if (!this.breaks) return this.runAndSeeIfItChangedTheMachine(nth, call)
    }
    if (insideACheck.getStore() && this.theNextCheckLosesACall) {
      this.theNextCheckLosesACall = false
      return LINK_BROKE
    }
    const answer = this.down ? LINK_BROKE : await runOnMachine(...call)
    if (insideACheck.getStore() && this.checksMayHear) {
      this.heldAnswersToChecks++
      await this.checksMayHear
    }
    return answer
  }

  holdAnswersToChecks(): () => void {
    let letThrough = (): void => {}
    this.checksMayHear = new Promise((done) => (letThrough = done))
    return letThrough
  }

  async heldAnAnswerToACheck(): Promise<void> {
    await vi
      .waitFor(() => expect(this.heldAnswersToChecks).toBeGreaterThan(0), CLEANED_UP_WITHIN_MS)
      .catch(() => {})
  }

  private async runAndSeeIfItChangedTheMachine(
    nth: number,
    call: Parameters<MachineRun>
  ): ReturnType<MachineRun> {
    const before = whatIsOnTheMachine()
    const answer = await runOnMachine(...call)
    if (whatIsOnTheMachine() !== before) this.callsThatChangedTheMachine.push(nth)
    return answer
  }

  willBreak(at: Break): void {
    this.breaks = { ...at, atCall: this.callsNotMadeByAnAccountCheck + at.atCall }
  }

  isBack(): void {
    this.down = false
    this.breaks = undefined
    this.beforeEachCall = undefined
  }

  isBackButTheNextCheckLosesItsFirstCall(): void {
    this.isBack()
    this.theNextCheckLosesACall = true
  }

  async cutForGood(): Promise<void> {
    this.down = true
    while (this.running.size) await Promise.all(this.running)
  }
}

const whatIsOnTheMachine = (): string =>
  JSON.stringify(
    filesUnder(machineHome)
      .filter((file) => path.basename(file) !== LOG_OF_THE_FAKE_GCM)
      .map((file) => [file, fs.readFileSync(file, 'utf8')])
  )

const filesInFolderOfGitAccounts = (folder: string): string[] =>
  fs.readdirSync(path.join(gitAccountsOnTheMachine, folder)).map((name) => `${folder}/${name}`)

const folderOnTheMachine = (name: string): string => path.join(machineHome, name)
export const repoKeyOnTheMachine = (name: string): string =>
  formatRemoteKey(MACHINE, folderOnTheMachine(name))

export const accountOnTheMachine = (login: string): GitAccount | undefined =>
  listGitAccounts(MACHINE).find((a) => a.login === login)

export function keysOnTheMachine(): Key[] {
  const all = filesUnder(path.join(machineHome, '.koloft'))
    .map((file) => fs.readFileSync(file, 'utf8'))
    .join('\n')
  return KEY_NAMES.filter((k) => all.includes(KEYS[k]))
}

export async function keysOnTheMachineSoonAre(oneOf: Key[][], when: string): Promise<Key[]> {
  await vi
    .waitFor(() => expect(oneOf).toContainEqual(keysOnTheMachine()), CLEANED_UP_WITHIN_MS)
    .catch(() => {})
  const keys = keysOnTheMachine()
  expect
    .soft(oneOf, `${when}: the keys on the machine are ${JSON.stringify(keys)}`)
    .toContainEqual(keys)
  return keys
}

const gitAccountsOnTheMachine = path.join(machineHome, REMOTE_GIT_DIR)
export const gitSetupOnTheMachine = (): Record<string, string> =>
  Object.fromEntries(
    ['config', ...['accounts', 'picks'].flatMap(filesInFolderOfGitAccounts)].map((name) => [
      name,
      fs.readFileSync(path.join(gitAccountsOnTheMachine, name), 'utf8')
    ])
  )

export async function gitSetupOnTheMachineSoonIs(
  expected: Record<string, string>,
  when: string
): Promise<void> {
  await vi
    .waitFor(() => expect(gitSetupOnTheMachine()).toEqual(expected), CLEANED_UP_WITHIN_MS)
    .catch(() => {})
  expect.soft(gitSetupOnTheMachine(), `${when}: git's setup on the machine`).toEqual(expected)
}

export async function gitOnTheMachineAnswersWith(w: WayToSignIn): Promise<Key | 'no key'> {
  const { protocol, host } = new URL(w.url)
  const { stdout } = await runOnMachine(
    MACHINE,
    `cd "$1" && printf 'protocol=%s\\nhost=%s\\n\\n' "$2" "$3" | GIT_TERMINAL_PROMPT=0 GIT_ASKPASS=false git credential fill`,
    [folderOnTheMachine('app'), protocol.replace(':', ''), host]
  )
  const password = /^password=(.*)$/m.exec(stdout)?.[1]
  return KEY_NAMES.find((k) => KEYS[k] === password) ?? 'no key'
}

export interface Seen {
  dave: unknown[]
  daveWasEverShownAs: string[]
  picks: string[]
  openCards: string[]
  lastWordsOfClosedCards: string[]
  notifications: string[]
}

const shownAs = (list: GitAccountView[]): string =>
  list.find((a) => a.login === 'dave')?.status ?? 'not listed'
const eachOnce = (all: string[]): string[] => [...new Set(all)]

export const whatTheOwnerSees = (k: RunningKoloft): Seen => ({
  dave: k.service
    .views()
    .filter((a) => a.login === 'dave')
    .map(({ status, expiredAt, default: isDefault }) => ({
      status,
      ...(expiredAt !== undefined && { expiredAt }),
      default: isDefault
    })),
  daveWasEverShownAs: eachOnce([...k.listsShown, k.service.views()].map(shownAs)),
  picks: listGitPicks(MACHINE).map(
    (p) => `${path.basename(path.dirname(p.repo))} uses ${p.account.split('/').pop()}`
  ),
  openCards: openCardIds(k),
  lastWordsOfClosedCards: k.lastWordsOfClosedCards(),
  notifications: [...k.highNotices]
})

export function ownerSees(k: RunningKoloft, expected: Seen, when: string): void {
  const seen = whatTheOwnerSees(k)
  expect.soft(seen, `${when}: the owner sees ${JSON.stringify(seen)}`).toEqual(expected)
}

export const accountsKoloftCannotCheck = (k: RunningKoloft): string[] =>
  k.service
    .views()
    .filter((a) => a.checkError)
    .map((a) => a.login)

export const backToNormal = (before: Seen): Seen => ({
  ...before,
  dave: [{ status: 'ok', default: true }],
  daveWasEverShownAs: eachOnce([...before.daveWasEverShownAs, 'ok']),
  openCards: [],
  lastWordsOfClosedCards: before.openCards.map(() => 'Reconnected')
})

export async function anAccountCheckRuns(k: RunningKoloft): Promise<void> {
  passTime(LONGER_THAN_THE_GAP_BETWEEN_TWO_CHECKS_MS)
  const checkAll = vi.spyOn(GitAccountChecks.prototype, 'checkAll')
  insideACheck.run(true, () => k.service.checkAll())
  await checkAll.mock.results.at(-1)!.value
}

type Attempt = (at: Break, when: string) => Promise<void>
export type DaveBefore = 'expired' | 'ok' | 'not there'

export class MachineWithDave {
  private koloft: RunningKoloft | undefined
  private link: LinkToTheMachine | undefined
  private static readonly made = new Map<string, MachineWithDave>()
  private readonly copy: string
  private goodSignIn: LinkToTheMachine | undefined
  private lastCallThatFails: number | undefined
  private settings = loadSettings().gitMachines
  private failedTries = 0

  private constructor(
    private w: WayToSignIn,
    private dave: DaveBefore
  ) {
    this.copy = path.join(userData, `machine-home-${MachineWithDave.made.size}`)
  }

  static async where(dave: DaveBefore, w: WayToSignIn): Promise<MachineWithDave> {
    const name = `${w.platform} ${w.way} ${dave}`
    const made = MachineWithDave.made.get(name) ?? (await MachineWithDave.make(dave, w))
    MachineWithDave.made.set(name, made)
    return made
  }

  private static async make(dave: DaveBefore, w: WayToSignIn): Promise<MachineWithDave> {
    const m = new MachineWithDave(w, dave)
    installGcmOnTheMachine()
    for (const name of ['app', 'lib'])
      await runOnMachine(
        MACHINE,
        'git init -q --template= "$1" && git -C "$1" remote add origin "$2"',
        [folderOnTheMachine(name), `${w.url}/acme/${name}.git`]
      )
    if (dave !== 'not there') await m.signInDaveAndErinAndPickDave()
    if (dave === 'expired') m.daveExpires()
    m.settings = loadSettings().gitMachines
    fs.cpSync(machineHome, m.copy, { recursive: true })
    return m
  }

  private async signInDaveAndErinAndPickDave(): Promise<void> {
    const k = launchKoloft()
    for (const end of [
      await (this.w.inPlaceOf ?? this.w).signIn(k, {
        login: 'dave',
        machine: MACHINE,
        secret: KEYS.old,
        commitName: COMMIT_NAME.old
      }),
      await SIGN_IN_TO.other.signIn(k, { login: 'erin', machine: MACHINE })
    ])
      expect(end).toEqual({ saved: true })
    await k.service.pick(repoKeyOnTheMachine('app'), accountOnTheMachine('dave')!.id)
    k.service.stop()
    expect(keysOnTheMachine()).toEqual(['old'])
    expect(await gitOnTheMachineAnswersWith(this.w)).toBe('old')
  }

  private daveExpires(): void {
    const kept = loadSettings().gitMachines[MACHINE]
    const accounts = kept.accounts.map((a): GitAccount =>
      a.login === 'dave' ? { ...a, status: 'expired', expiredAt: 5 } : a
    )
    saveSettings({ gitMachines: { [MACHINE]: { ...kept, accounts } } })
  }

  async asItWasBehind(link: LinkToTheMachine): Promise<RunningKoloft> {
    await this.link?.cutForGood()
    this.koloft?.service.stop()
    fs.rmSync(machineHome, { recursive: true, force: true })
    fs.cpSync(this.copy, machineHome, { recursive: true })
    saveSettings({ gitMachines: this.settings })
    if (this.dave === 'expired') this.w.server?.removeToken(KEYS.old)
    else this.w.server?.addUser(KEYS.old, { login: 'dave' })
    this.link = link
    this.koloft = launchKoloft(null, { runOnMachine: link.run })
    return this.koloft
  }

  async restartKoloft(k: RunningKoloft): Promise<RunningKoloft> {
    this.koloft = await restartKoloft(k, { runOnMachine: this.link!.run })
    return this.koloft
  }

  signIn(k: RunningKoloft, key: Key): Promise<EndOfSignIn> {
    return this.w.signIn(k, {
      login: 'dave',
      machine: MACHINE,
      secret: KEYS[key],
      commitName: COMMIT_NAME[key],
      ...(this.dave === 'expired' && { again: 'dave' })
    })
  }

  async signInFails(
    k: RunningKoloft,
    when: string,
    onceSaved?: () => void
  ): Promise<{ message: string } | null> {
    const before = whatTheOwnerSees(k)
    const end = await this.signIn(k, 'new')
    if ('message' in end) {
      this.failedTries++
      return end
    }
    onceSaved?.()
    const itSaid = `${when}, yet Koloft said it signed in`
    ownerSees(k, backToNormal(before), itSaid)
    if (this.dave !== 'not there')
      expect.soft(await gitOnTheMachineAnswersWith(this.w), itSaid).toBe('new')
    this.link!.isBack()
    await anAccountCheckRuns(k)
    await keysOnTheMachineSoonAre([['new']], `${itSaid}, then a check`)
    return null
  }

  private async aGoodSignIn(): Promise<LinkToTheMachine> {
    if (this.goodSignIn) return this.goodSignIn
    const link = new LinkToTheMachine()
    expect(await this.signIn(await this.asItWasBehind(link), 'newest')).toEqual({ saved: true })
    expect(link.callsThatChangedTheMachine).not.toEqual([])
    return (this.goodSignIn = link)
  }

  async callsThatChangeTheMachine(): Promise<number[]> {
    return (await this.aGoodSignIn()).callsThatChangedTheMachine
  }

  private async tryIt(at: Break, attempt: Attempt): Promise<void> {
    const calls = (await this.aGoodSignIn()).callsNotMadeByAnAccountCheck
    await attempt(at, `link broke at call ${at.atCall} of ${calls}, ${at.how}`)
    await this.link?.cutForGood()
  }

  async atEveryCall(attempt: Attempt): Promise<void> {
    const calls = (await this.aGoodSignIn()).callsNotMadeByAnAccountCheck
    for (let atCall = 1; atCall <= calls; atCall++)
      await this.tryIt({ atCall, how: 'the call never ran' }, attempt)
    await this.afterEveryCallThatChangesTheMachine(attempt)
  }

  async afterEveryCallThatChangesTheMachine(attempt: Attempt): Promise<void> {
    const failedBefore = this.failedTries
    for (const atCall of await this.callsThatChangeTheMachine())
      await this.tryIt({ atCall, how: 'the call ran but its answer was lost' }, attempt)
    expect(this.failedTries).toBeGreaterThan(failedBefore)
  }

  async atTheLastCallThatFailsIt(attempt: Attempt): Promise<void> {
    const failedBefore = this.failedTries
    let atCall = this.lastCallThatFails ?? (await this.aGoodSignIn()).callsNotMadeByAnAccountCheck
    for (; atCall > 0; atCall--) {
      await this.tryIt({ atCall, how: 'the call never ran' }, attempt)
      if (this.failedTries > failedBefore) break
    }
    expect(this.failedTries).toBeGreaterThan(failedBefore)
    this.lastCallThatFails = atCall
  }
}

export const keysAFailedTryMayLeave = (w: WayToSignIn, at: Break): Key[][] =>
  !w.gcm && !w.inPlaceOf && at.how === 'the call ran but its answer was lost'
    ? [['old'], ['new']]
    : [['old']]
