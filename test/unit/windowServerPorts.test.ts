import { describe, expect, it } from 'vitest'
import { portGateRefusal, portsFromTop } from '../e2e/helpers/windowServerPorts'

const top = (portsLine: string): string => `Processes: 912 total\n\n#PORTS\n${portsLine}\n`

describe('the WindowServer port gate before an e2e run', () => {
  it('refuses the run above 200,000 ports, naming the count and the 305,834 limit', () => {
    const refusal = portGateRefusal(portsFromTop(top('200001')))
    expect(refusal).toContain('200,001')
    expect(refusal).toContain('305,834')
  })

  it('lets the run go at 200,000 ports or fewer', () => {
    expect(portGateRefusal(portsFromTop(top('200000')))).toBeNull()
    expect(portGateRefusal(portsFromTop(top('5346')))).toBeNull()
  })

  it('lets the run go when the count cannot be read, never mistaking a shortened count for a small one', () => {
    expect(portsFromTop(top('305K'))).toBeNull()
    expect(portGateRefusal(portsFromTop('top: no such process'))).toBeNull()
    expect(portGateRefusal(null)).toBeNull()
  })
})
