import { expect } from 'vitest'

const REACT_TASK_LAG_MS = 40
const realSetImmediate = globalThis.setImmediate
let reactTasksLag = false
let laggedTasks = 0
const heldBack = new Map<ReturnType<typeof setTimeout>, () => void>()
Object.assign(globalThis, {
  setImmediate: (run: (...args: unknown[]) => void, ...args: unknown[]) => {
    if (!reactTasksLag) return realSetImmediate(run, ...args)
    laggedTasks++
    const timer = setTimeout(() => {
      heldBack.delete(timer)
      run(...args)
    }, REACT_TASK_LAG_MS)
    heldBack.set(timer, () => run(...args))
    return timer
  }
})

export const lagReactTasks = (): void => {
  reactTasksLag = true
  laggedTasks = 0
}

export const stopLaggingReactTasks = (): void => {
  reactTasksLag = false
  const stillHeld = [...heldBack]
  heldBack.clear()
  for (const [timer] of stillHeld) clearTimeout(timer)
  for (const [, run] of stillHeld) run()
}

export const expectReactTasksLagged = (): void =>
  expect(laggedTasks, 'React’s scheduler went through the lagging setImmediate').toBeGreaterThan(0)
