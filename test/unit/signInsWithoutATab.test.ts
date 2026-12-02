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
    expect([signIns.isSigningIn('t1'), signIns.isOne('t1')]).toEqual([false, true])

    expect(signIns.terminalEnded('t1')).toBe(true)
    expect(signIns.isOne('t1')).toBe(false)
    expect(signIns.terminalEnded('t1')).toBe(false)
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
