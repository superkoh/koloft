import type { TextBlock } from '@core/plugin'

export const textWhenConnected = (connected: string): readonly TextBlock[] => [
  {
    slot: 'owners-ai-koloft',
    when: connected,
    text: " koloft gmail reads the owner's Gmail, and writes, sends and tidies mail once the owner allows it in a box Koloft shows them; run koloft gmail help to see how."
  }
]
