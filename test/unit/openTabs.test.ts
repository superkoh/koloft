import fs from 'fs'
import os from 'os'
import path from 'path'
import { describe, it, expect, onTestFinished } from 'vitest'
import { BackgroundFile } from '../../src/main/backgroundFile'
import {
  OpenTabsFile,
  openTabsNow,
  readOpenTabs,
  restorePlan,
  type OpenTab
} from '../../src/main/openTabs'

const tab = (sessionId: string, over: Partial<OpenTab> = {}): OpenTab => ({
  sessionId,
  kind: 'claude',
  title: `Title ${sessionId}`,
  cwd: '/repo',
  ...over
})

describe('restorePlan: which saved tabs come back running and which come back asleep', () => {
  it('brings the selected tab back first, keeps the others in order, and leaves sleepers asleep', () => {
    const plan = restorePlan(
      { tabs: [tab('a'), tab('b', { asleep: true }), tab('c')], active: 'c' },
      []
    )
    expect(plan.awake.map((t) => t.sessionId)).toEqual(['c', 'a'])
    expect(plan.asleep.map((t) => t.sessionId)).toEqual(['b'])
  })

  it('a Keep running session always comes back running, even when its tab was asleep or closed', () => {
    const plan = restorePlan({ tabs: [tab('a', { asleep: true })] }, ['a', 'closed'])
    expect(plan.awake).toEqual([tab('a')])
    expect(plan.keepRunningOnly).toEqual(['closed'])
    expect(plan.asleep).toEqual([])
  })
})

const tempDir = (): string => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'koloft-open-tabs-'))
  onTestFinished(async () => {
    await BackgroundFile.whenAllWritten()
    fs.rmSync(dir, { recursive: true, force: true })
  })
  return dir
}

describe('the open-tabs file', () => {
  it('a missing or broken file restores nothing', () => {
    const dir = tempDir()
    expect(readOpenTabs(path.join(dir, 'none.json'))).toEqual({ tabs: [] })
    fs.writeFileSync(path.join(dir, 'broken.json'), '{"tabs": [')
    expect(readOpenTabs(path.join(dir, 'broken.json'))).toEqual({ tabs: [] })
  })

  it('reads back what was written: running tabs, sleepers, the selected one, and the session’s own folder beside the one its agent moved to', () => {
    const dir = tempDir()
    const movedIntoASubmodule = { cwd: '/repo/vendor/lib', treeRoot: '/repo' }
    const file = path.join(dir, 'open-tabs.json')
    const state = openTabsNow(
      [
        ['t1', tab('a')],
        ['t2', tab('m', { kind: 'agy' })]
      ],
      [['t3', tab('b', movedIntoASubmodule)]],
      'b'
    )
    const onDisk = new OpenTabsFile(file, { tabs: [] })
    onDisk.write(state)
    onDisk.flushSync()
    expect(readOpenTabs(file)).toEqual({
      tabs: [
        tab('a'),
        tab('m', { kind: 'agy' }),
        tab('b', { ...movedIntoASubmodule, asleep: true })
      ],
      active: 'b'
    })
  })

  it('saves a tab still falling asleep, its terminal not yet gone, as asleep, while a woken copy in a new tab stays awake', () => {
    const falling = openTabsNow([['t1', tab('a')]], [['t1', tab('a')]], undefined)
    expect(falling.tabs).toEqual([tab('a', { asleep: true })])
    const woken = openTabsNow([['t2', tab('a')]], [['t1', tab('a')]], undefined)
    expect(woken.tabs).toEqual([tab('a')])
    const newSession = openTabsNow([['t1', tab('b')]], [['t1', tab('a')]], undefined)
    expect(newSession.tabs).toEqual([tab('b'), tab('a', { asleep: true })])
  })
})
