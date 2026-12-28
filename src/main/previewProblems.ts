import { previewProblemOf, type PreviewProblem } from '@shared/preview'

export class PreviewProblems {
  private readsStarted = 0
  private latest = new Map<string, { read: number; problem: PreviewProblem | null }>()

  of(view: string): PreviewProblem | null {
    return this.latest.get(view)?.problem ?? null
  }

  async watch<T>(view: string, read: () => Promise<T>): Promise<T> {
    const mine = ++this.readsStarted
    const settle = (problem: PreviewProblem | null): void => {
      if (mine > (this.latest.get(view)?.read ?? 0)) this.latest.set(view, { read: mine, problem })
    }
    try {
      const data = await read()
      settle(null)
      return data
    } catch (e) {
      settle(previewProblemOf(String((e as Error)?.message ?? '')))
      throw e
    }
  }
}
