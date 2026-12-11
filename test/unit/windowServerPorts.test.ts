import { describe, expect, it } from 'vitest'
import { portGateRefusal } from '../e2e/helpers/windowServerPorts'

describe('the WindowServer port gate before an e2e run', () => {
  it('refuses the run above 200,000 ports, naming the count, the limit and a restart', () => {
    const refusal = portGateRefusal(200_001)
    expect(refusal).toContain('200,001')
    expect(refusal).toContain('305,834')
    expect(refusal).toMatch(/restart the Mac/i)
  })

  it('lets the run go at 200,000 ports or fewer', () => {
    expect(portGateRefusal(200_000)).toBeNull()
    expect(portGateRefusal(5_346)).toBeNull()
  })

  it('lets the run go when the count cannot be read', () => {
    expect(portGateRefusal(null)).toBeNull()
  })
})
