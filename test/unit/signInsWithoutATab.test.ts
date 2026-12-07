import { describe, expect, it } from 'vitest'
import { SignInsWithoutATab } from '../../src/main/signInsWithoutATab'

function oneOpened(): { signIns: SignInsWithoutATab; heard: string[] } {
  const signIns = new SignInsWithoutATab()
  const heard: string[] = []
  signIns.opened('t1', {
    said: (data) => heard.push(`said ${data}`),
    endedBeforeItWasDone: () => heard.push('ended before it was done')
  })
  return { signIns, heard }
}

describe('a sign-in terminal an agent opened with no tab', () => {
  it('hears what its terminal prints, and only its own, while the sign-in runs', () => {
    const { signIns, heard } = oneOpened()

    signIns.said('t1', 'a')
    signIns.said('t2', 'b')
    signIns.done('t1')
    signIns.said('t1', 'c')

    expect(heard).toEqual(['said a'])
  })

  it('stops signing in once the agent says it is done, yet stays a sign-in terminal until its terminal ends', () => {
    const { signIns } = oneOpened()

    signIns.done('t1')
    expect(signIns.isOne('t1')).toBe(true)

    expect(signIns.terminalEnded('t1')).toBe(true)
    expect(signIns.isOne('t1')).toBe(false)
    expect(signIns.terminalEnded('t1')).toBe(false)
  })

  it('stays out of a reloaded window while it signs in, and after it is done unless a tab showed it before the reload; a done one no tab showed is left behind, and a second reload before the window attaches its tabs again keeps what the first saw shown', () => {
    const { signIns } = oneOpened()
    signIns.opened('t2', { said: () => {}, endedBeforeItWasDone: () => {} })
    const hidden = (): boolean[] =>
      ['t1', 't2', 'a-plain-shell'].map((id) => signIns.staysHiddenOnReload(id))

    const reload = (isShown: (id: string) => boolean): string[] =>
      signIns.noteShownBeforeReloadAndListTheLeftBehind(isShown)

    expect(reload(() => true)).toEqual([])
    expect(hidden()).toEqual([true, true, false])

    signIns.done('t1')
    signIns.done('t2')
    expect(reload((id) => id === 't2')).toEqual(['t1'])
    expect(hidden()).toEqual([true, false, false])

    expect(reload(() => false)).toEqual(['t1'])
    expect(hidden()).toEqual([true, false, false])
  })

  it('tells the agent its terminal ended before the sign-in was done only while it is still signing in', () => {
    const { signIns, heard } = oneOpened()

    signIns.terminalEnded('t1')
    signIns.endedBeforeItWasDone('t1')
    signIns.done('t1')
    signIns.endedBeforeItWasDone('t1')

    expect(heard).toEqual(['ended before it was done'])
  })
})
