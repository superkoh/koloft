const asyncVerifiers = new WeakMap<() => boolean, () => Promise<boolean>>()

export function withAsyncLivenessCheck(
  stillWaiting: () => boolean,
  verify: () => Promise<boolean>
): () => boolean {
  asyncVerifiers.set(stillWaiting, verify)
  return stillWaiting
}

export async function verifyCallerStillWaiting(
  stillWaiting: (() => boolean) | undefined
): Promise<boolean> {
  if (!stillWaiting) return true
  const verify = asyncVerifiers.get(stillWaiting)
  return verify ? verify() : stillWaiting()
}
