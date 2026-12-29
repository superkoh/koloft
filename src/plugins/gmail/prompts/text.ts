import type { TextBlock } from '@core/plugin'

export const textWhenConnected = (connected: string): readonly TextBlock[] => [
  {
    slot: 'owners-ai-koloft',
    when: connected,
    text: " koloft gmail searches and reads the owner's Gmail and saves attachments from it; run koloft gmail help to see how."
  }
]
