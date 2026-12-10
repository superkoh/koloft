// CC§2 CC§35
export function messageText(content: unknown): string | null {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return null
  const texts = content.flatMap((b) =>
    b?.type === 'text' && typeof b.text === 'string'
      ? [b.text]
      : b?.type === 'thinking' && typeof b.thinking === 'string' && b.thinking.trim()
        ? [b.thinking]
        : []
  )
  return texts.length ? texts.join('\n') : null
}
