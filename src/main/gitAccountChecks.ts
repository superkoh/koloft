import type { AccountStatus, GitAccount } from '@shared/types'

export const GIT_ACCOUNT_CHECK_EVERY_MS = 6 * 3_600_000
const FIRST_CHECK_AFTER_MS = 3_000
const SAME_CHECK_GAP_MS = 60_000

export type AccountHealth = 'ok' | 'expired' | 'offline' | 'unknown'

export interface GitAccountChecksDeps {
  accounts(machine?: string): GitAccount[]
  machines(): string[]
  health(a: GitAccount): Promise<AccountHealth>
  healthOnMachine(machine: string, accounts: GitAccount[]): Promise<Map<string, AccountHealth>>
  setStatus(id: string, s: AccountStatus, machine?: string): void
  setOffline(id: string, offline: boolean, machine?: string): void
}

export function accountKey(id: string, machine?: string): string {
  return machine ? `${machine} ${id}` : id
}

export class GitAccountChecks {
  private lastStarted = new Map<string, number>()
  private running = new Map<string, Promise<void>>()
  private signInSavedAt = new Map<string, number>()

  constructor(private d: GitAccountChecksDeps) {}

  start(): void {
    setTimeout(() => void this.checkAll(), FIRST_CHECK_AFTER_MS).unref?.()
    setInterval(() => void this.checkAll(), GIT_ACCOUNT_CHECK_EVERY_MS).unref?.()
  }

  async whileSavingSignIn(id: string, machine: string, save: () => Promise<void>): Promise<void> {
    const key = accountKey(id, machine)
    this.signInSavedAt.set(key, Infinity)
    try {
      await save()
    } catch (e) {
      this.signInSavedAt.set(key, Date.now())
      throw e
    }
    this.signedIn(id, machine)
  }

  signedIn(id: string, machine?: string): void {
    this.signInSavedAt.set(accountKey(id, machine), Date.now())
    this.d.setOffline(id, false, machine)
  }

  async checkAll(): Promise<void> {
    await Promise.all([
      ...this.d.accounts().map((a) => this.checkOne(a.id)),
      ...this.d.machines().map((m) => this.atMostOnceAMinute(`on ${m}`, () => this.checkMachine(m)))
    ])
  }

  checkOne(id: string): Promise<void> {
    return this.atMostOnceAMinute(id, () => this.check(id))
  }

  private atMostOnceAMinute(key: string, check: () => Promise<void>): Promise<void> {
    const pending = this.running.get(key)
    if (pending) return pending
    const last = this.lastStarted.get(key)
    if (last !== undefined && Date.now() - last < SAME_CHECK_GAP_MS) return Promise.resolve()
    this.lastStarted.set(key, Date.now())
    const run = check().finally(() => this.running.delete(key))
    this.running.set(key, run)
    return run
  }

  private async check(id: string): Promise<void> {
    const a = this.d.accounts().find((x) => x.id === id)
    if (!a) return
    const askedAt = Date.now()
    this.found(id, await this.d.health(a), askedAt)
  }

  private async checkMachine(machine: string): Promise<void> {
    const askedAt = Date.now()
    const health = await this.d.healthOnMachine(machine, this.d.accounts(machine))
    for (const [id, h] of health) this.found(id, h, askedAt, machine)
  }

  private found(id: string, h: AccountHealth, askedAt: number, machine?: string): void {
    if ((this.signInSavedAt.get(accountKey(id, machine)) ?? -1) >= askedAt) return
    const machineAnswered = machine !== undefined && h !== 'offline'
    if (h !== 'unknown' || machineAnswered) this.d.setOffline(id, h === 'offline', machine)
    if (h === 'ok' || h === 'expired') this.setStatus(id, h, machine)
  }

  private setStatus(id: string, s: AccountStatus, machine?: string): void {
    const now = this.d.accounts(machine).find((a) => a.id === id)
    if (now && now.status !== s) this.d.setStatus(id, s, machine)
  }
}
