import { useEffect, useRef, type RefObject } from 'react'
import type { ModelSetting } from '@shared/pickAgain'
import { useStore } from './store'

export function usePickAgain(
  isThisOne: (asked: ModelSetting) => boolean,
  open: () => void
): RefObject<HTMLDivElement | null> {
  const asked = useStore((s) => s.pickAgain)
  const row = useRef<HTMLDivElement | null>(null)
  useEffect(() => {
    if (!asked || !isThisOne(asked)) return
    useStore.getState().pickedAgain()
    open()
    requestAnimationFrame(() => row.current?.scrollIntoView({ block: 'center' }))
  }, [asked])
  return row
}
