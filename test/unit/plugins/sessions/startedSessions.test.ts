import fs from 'fs'
import os from 'os'
import path from 'path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { StartedSessions } from '../../../../src/plugins/sessions/main/startedSessions'

let file: string

beforeEach(() => {
  file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'koloft-started-')), 'started.json')
})

afterEach(() => {
  fs.rmSync(path.dirname(file), { recursive: true, force: true })
})

const record = (): StartedSessions => new StartedSessions(() => file)

describe('which session started which, kept across a Koloft restart', () => {
  it('a child started before a restart still belongs to its parent session after one', () => {
    const before = record()
    before.started('kid-tab', 'parent')
    before.bound('kid-tab', 'kid')
    const after = record()
    expect(after.startedBy({ sessionId: 'kid' }, { sessionId: 'parent' })).toBe(true)
    expect(after.startedBy({ sessionId: 'kid' }, { sessionId: 'someone-else' })).toBe(false)
  })

  it('a child that has not bound yet is reached by its tab', () => {
    const started = record()
    started.started('kid-tab', 'parent')
    expect(started.startedBy({ sessionId: '', tabId: 'kid-tab' }, { sessionId: 'parent' })).toBe(
      true
    )
  })

  it('follows the parent and the child when /clear gives their tab a new session id, and knows the last session each tab held', () => {
    const started = record()
    started.bound('parent-tab', 'parent-1')
    started.started('kid-tab', 'parent-1')
    started.bound('kid-tab', 'kid-1')
    started.bound('parent-tab', 'parent-2')
    started.bound('kid-tab', 'kid-2')
    expect(['parent-tab', 'kid-tab', 'other-tab'].map((tab) => started.lastIn(tab))).toEqual([
      'parent-2',
      'kid-2',
      undefined
    ])
    const after = record()
    expect(after.startedBy({ sessionId: 'kid-2' }, { sessionId: 'parent-2' })).toBe(true)
    expect(after.startedBy({ sessionId: 'kid-1' }, { sessionId: 'parent-1' })).toBe(false)
  })

  it.each([
    ['before', ['moved', 'bound']],
    ['only after', ['bound', 'moved']]
  ])(
    'when a tab is opened again on a session that kept running, and the window says so %s the new tab holds it, a /clear there leaves the new session started by the same one, and the old one by none',
    (_when, order) => {
      const started = record()
      started.started('first-tab', 'parent')
      started.bound('first-tab', 'kid-1')
      for (const step of order)
        if (step === 'moved') started.moved('first-tab', 'second-tab')
        else started.bound('second-tab', 'kid-1')
      started.bound('second-tab', 'kid-2')
      const after = record()
      expect(after.startedBy({ sessionId: 'kid-2' }, { sessionId: 'parent' })).toBe(true)
      expect(after.startersOf({ sessionId: 'kid-1' })).toEqual([])
    }
  )

  it('after a /branch the conversation the tab left and the new one both stay under the session that started them, and what the tab started goes with it', () => {
    const started = record()
    started.started('kid-tab', 'parent')
    started.bound('kid-tab', 'kid')
    started.started('grand-tab', 'kid')
    started.bound('grand-tab', 'grand')
    started.bound('kid-tab', 'kid-branch', true)
    const after = record()
    expect(['kid', 'kid-branch', 'grand'].map((id) => after.parentOfRow(id))).toEqual([
      'parent',
      'parent',
      'kid-branch'
    ])
  })

  it('names the parent of a sidebar row while the child is starting, once bound, and after a restart', () => {
    const started = record()
    started.started('kid-tab', 'parent')
    expect(started.parentOfRow('kid-tab')).toBe('parent')
    started.bound('kid-tab', 'kid')
    expect(started.parentOfRow('kid')).toBe('parent')
    expect(started.parentOfRow('kid-tab')).toBe('parent')
    expect(record().parentOfRow('kid')).toBe('parent')
    expect(record().parentOfRow('parent')).toBeUndefined()
  })

  it('forgets a child once it is closed', () => {
    const started = record()
    started.started('kid-tab', 'parent')
    started.bound('kid-tab', 'kid')
    started.forget('kid')
    expect(record().startedBy({ sessionId: 'kid' }, { sessionId: 'parent' })).toBe(false)
  })

  it('a session a child started belongs to the child’s starter too, and moves up to it once the child is closed, so the sidebar keeps it under that session', () => {
    const started = record()
    started.started('kid-tab', 'parent')
    started.bound('kid-tab', 'kid')
    started.started('grand-tab', 'kid')
    started.bound('grand-tab', 'grand')
    expect(started.startedBy({ sessionId: 'grand' }, { sessionId: 'parent' })).toBe(true)
    started.forget('kid')
    const after = record()
    expect(after.parentOfRow('grand')).toBe('parent')
    expect(after.startedBy({ sessionId: 'grand' }, { sessionId: 'parent' })).toBe(true)
    after.forget('parent')
    expect(record().parentOfRow('grand')).toBeUndefined()
  })
})
