import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import type { AccountStatus, GitAccount } from '@shared/types'
import {
  GIT_ACCOUNT_CHECK_EVERY_MS,
  GitAccountChecks,
  type AccountHealth
} from '../../src/main/gitAccountChecks'

const FIRST_CHECK_AFTER_MS = 3_000
const SAME_CHECK_GAP_MS = 60_000

const account = (login: string, status: AccountStatus = 'ok'): GitAccount => ({
  id: `github.com/${login}`,
  platform: 'github',
  url: 'https://github.com',
  host: 'github.com',
  login,
  default: false,
  status,
  addedAt: 0
})

describe('GitAccountChecks', () => {
  let accounts: GitAccount[]
  let answers: Record<string, AccountHealth>
  let asked: string[]
  let onMachines: Record<string, GitAccount[]>
  let machinesAsked: [string, string[]][]
  let onMachinesAll: AccountHealth
  let statuses: [string, AccountStatus][]
  let offline: [string, boolean][]
  let checks: GitAccountChecks

  beforeEach(() => {
    vi.useFakeTimers()
    accounts = [account('bob'), account('alice')]
    answers = { 'github.com/bob': 'ok', 'github.com/alice': 'ok' }
    asked = []
    onMachines = {}
    machinesAsked = []
    onMachinesAll = 'ok'
    statuses = []
    offline = []
    checks = new GitAccountChecks({
      accounts: (machine) => (machine ? onMachines[machine] : accounts),
      machines: () => Object.keys(onMachines),
      health: async (a) => {
        asked.push(a.id)
        return answers[a.id]
      },
      healthOnMachine: async (machine, there) => {
        machinesAsked.push([machine, there.map((a) => a.login)])
        return new Map(there.map((a) => [a.id, onMachinesAll]))
      },
      setStatus: (id, s) => {
        statuses.push([id, s])
        accounts = accounts.map((a) => (a.id === id ? { ...a, status: s } : a))
      },
      setOffline: (id, o) => offline.push([id, o])
    })
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('one 401 marks the account expired; offline leaves the status alone and only flags it offline', async () => {
    answers['github.com/bob'] = 'expired'
    answers['github.com/alice'] = 'offline'
    await checks.checkAll()
    expect(statuses).toEqual([['github.com/bob', 'expired']])
    expect(offline).toContainEqual(['github.com/alice', true])
  })

  it('an expired account that answers again goes back to ok', async () => {
    accounts = [account('bob', 'expired')]
    await checks.checkOne('github.com/bob')
    expect(statuses).toEqual([['github.com/bob', 'ok']])
  })

  it('an account whose health cannot be told changes nothing', async () => {
    answers['github.com/bob'] = 'unknown'
    await checks.checkOne('github.com/bob')
    expect(statuses).toEqual([])
    expect(offline).toEqual([])
  })

  it('checks 3 s after start and again every 6 h, the accounts of each machine in the same rounds, one ask per machine for all of them', async () => {
    onMachines = { box: [account('bob'), account('carol')], lab: [account('dan')] }
    const machineRound = [
      ['box', ['bob', 'carol']],
      ['lab', ['dan']]
    ]
    checks.start()
    await vi.advanceTimersByTimeAsync(FIRST_CHECK_AFTER_MS - 1)
    expect(asked).toEqual([])
    expect(machinesAsked).toEqual([])
    await vi.advanceTimersByTimeAsync(1)
    expect(asked.sort()).toEqual(['github.com/alice', 'github.com/bob'])
    expect(machinesAsked).toEqual(machineRound)
    await vi.advanceTimersByTimeAsync(GIT_ACCOUNT_CHECK_EVERY_MS)
    expect(asked.length).toBe(4)
    expect(machinesAsked).toEqual([...machineRound, ...machineRound])
  })

  it('asks about one account at most once a minute', async () => {
    await checks.checkOne('github.com/bob')
    await checks.checkOne('github.com/bob')
    expect(asked).toEqual(['github.com/bob'])
    await vi.advanceTimersByTimeAsync(SAME_CHECK_GAP_MS)
    await checks.checkOne('github.com/bob')
    expect(asked).toEqual(['github.com/bob', 'github.com/bob'])
  })

  it('asks one machine at most once a minute, however often a round is started', async () => {
    onMachines = { box: [account('bob')] }
    await checks.checkAll()
    await checks.checkAll()
    expect(machinesAsked).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(SAME_CHECK_GAP_MS)
    await checks.checkAll()
    expect(machinesAsked).toHaveLength(2)
  })

  it('a machine out of reach at one check and reached at the next no longer shows its account offline, even when that check cannot tell its state', async () => {
    accounts = []
    onMachines = { box: [account('bob')] }
    onMachinesAll = 'offline'
    await checks.checkAll()
    expect(offline.at(-1)).toEqual(['github.com/bob', true])
    onMachinesAll = 'unknown'
    await vi.advanceTimersByTimeAsync(SAME_CHECK_GAP_MS)
    await checks.checkAll()
    expect(offline.at(-1)).toEqual(['github.com/bob', false])
    expect(statuses).toEqual([])
  })
})
