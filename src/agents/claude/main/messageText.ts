// CC§35
const THINKING_SHOWN_AS_UPDATES_TO_THE_OWNER = 'updates'

export function thinkingIsWrittenToTheOwner(thinkingDisplay: unknown): boolean {
  return thinkingDisplay === THINKING_SHOWN_AS_UPDATES_TO_THE_OWNER
}

// CC§2 CC§35
export function messageText(content: unknown, thinkingDisplay?: unknown): string | null {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return null
  const readsThinking = thinkingIsWrittenToTheOwner(thinkingDisplay)
  const texts = content.flatMap((b) =>
    b?.type === 'text' && typeof b.text === 'string'
      ? [b.text]
      : readsThinking &&
          b?.type === 'thinking' &&
          typeof b.thinking === 'string' &&
          b.thinking.trim()
        ? [b.thinking]
        : []
  )
  return texts.length ? texts.join('\n') : null
}
