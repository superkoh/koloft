import { SessionSync, type SyncSession } from '../../../src/plugins/sessions/main/sessionSync'

export async function filesToldToASessionThatWroteThemAll(
  treeRoot: string,
  { files = [], liveWrites }: Pick<SyncSession, 'files' | 'liveWrites'>
): Promise<string[]> {
  let told = ''
  const sync = new SessionSync({
    repoOf: async () => 'repo',
    gitOut: async () => null,
    notice: (tabId) => ({
      leave: async (text) => {
        if (tabId === 'other') told = text
        return { kept: 'fresh', unread: '' }
      },
      drop: async () => undefined
    })
  })
  const session = (tabId: string, now: Partial<SyncSession> = {}): SyncSession => ({
    tabId,
    sessionId: tabId,
    title: tabId,
    treeRoot,
    ...now
  })
  const other = session('other', {
    files: files.map(({ src, label }) => ({ src, label, access: 'wrote', wroteAt: 1 })),
    liveWrites: 1
  })
  await sync.observe([session('resumed'), session('other')])
  await sync.observe([session('resumed'), other])
  await sync.observe([session('resumed', { files, liveWrites }), other])
  await new Promise((resolve) => setTimeout(resolve, 0))
  const named = /changed files you changed too: (.*?)\. It works in/.exec(told)
  return named ? named[1].split(', ').sort() : []
}
