import { describe, it, expect } from 'vitest'
import type { PreviewItem } from '@shared/types'
import { routeFor } from '@shared/browserRoute'
import { previewDocs } from '../../src/renderer/src/components/workbenchPreviewModel'
import type { WorkbenchTab } from '../../src/renderer/src/components/workbenchTabs'

const wrote = (src: string, wroteAt: number): PreviewItem => ({
  src,
  label: src.split('/').pop() ?? src,
  access: 'wrote',
  wroteAt
})

const webTab = (url: string, agentOpenedAt?: number): WorkbenchTab => ({
  id: url,
  kind: 'web',
  url,
  title: '',
  unread: agentOpenedAt !== undefined,
  openedByAgent: agentOpenedAt !== undefined ? true : undefined,
  agentOpenedAt
})

describe('Workbench preview card: the docs it lists', () => {
  it('lists only the Markdown and HTML files the agent wrote or opened, newest first, each once', () => {
    const docs = previewDocs({
      files: [
        wrote('/repo/docs/old.md', 100),
        wrote('/repo/src/app.ts', 900),
        { src: '/repo/README.md', label: 'README.md', access: 'read' },
        wrote('/repo/notes.mdx', 950),
        wrote('/tmp/scratch/mock.html', 300),
        wrote('/repo/docs/plan.md', 500)
      ],
      webTabs: [
        webTab('file:///tmp/scratch/mock.html', 700),
        webTab('file:///repo/site/index.html'),
        webTab('https://example.com/page.html', 800)
      ],
      openFile: { src: '/repo/docs/guide.md', openedAt: 400 }
    })
    expect(docs.map((d) => d.src)).toEqual([
      '/tmp/scratch/mock.html',
      '/repo/docs/plan.md',
      '/repo/docs/guide.md',
      '/repo/docs/old.md'
    ])
    expect(docs[0]).toEqual({ src: '/tmp/scratch/mock.html', kind: 'page', at: 700 })
  })

  it('leaves out what the agent writes for itself — memory, CLAUDE.md/AGENTS.md/SKILL.md, skill and agent config — unless the agent opens it', () => {
    const docs = previewDocs({
      files: [
        wrote('/Users/koh/.claude/projects/-Users-koh-repo/memory/MEMORY.md', 100),
        wrote('ssh://devbox/home/koh/.claude/projects/-home-koh-repo/memory/note.md', 110),
        wrote('/repo/CLAUDE.md', 120),
        wrote('/repo/sub/AGENTS.md', 130),
        wrote('/repo/plugins/p/skills/review/SKILL.md', 140),
        wrote('/repo/plugins/p/skills/review/references/rules.md', 150),
        wrote('/repo/.claude/agents/helper.md', 160),
        wrote('/repo/.claude/commands/ship.md', 170),
        wrote('/repo/.claude/worktrees/wt/.claude/skills/x/guide.md', 180),
        wrote('/repo/.claude/skills/x/notes.md', 181),
        wrote('/Users/koh/.claude/skills/y/guide.md', 182),
        wrote('/Users/koh/.claude/commands/review.md', 183),
        wrote('ssh://devbox/home/koh/repo/.claude/agents/helper.md', 184),
        wrote('/repo/.claude/worktrees/wt/docs/design.html', 190),
        wrote('/Users/koh/.claude/plans/plan.md', 200),
        wrote('/tmp/review.md', 210)
      ],
      webTabs: [],
      openFile: { src: '/repo/CLAUDE.md', openedAt: 300 }
    })
    expect(docs.map((d) => d.src).sort()).toEqual([
      '/Users/koh/.claude/plans/plan.md',
      '/repo/.claude/worktrees/wt/docs/design.html',
      '/repo/CLAUDE.md',
      '/tmp/review.md'
    ])
  })

  it('follows Assist: drops a written doc it judged not for the reader, adds one it pointed to that no tool wrote, and leaves unjudged docs, pages and opened files alone', () => {
    const docs = previewDocs({
      files: [
        wrote('/tmp/pad/pr-body.md', 100),
        wrote('/repo/docs/report.md', 200),
        wrote('/repo/docs/older.md', 50)
      ],
      verdicts: {
        '/tmp/pad/pr-body.md': { show: false, at: 300 },
        '/repo/docs/report.md': { show: true, at: 300 },
        '/repo/out/summary.md': { show: true, at: 300 },
        '/repo/docs/guide.md': { show: false, at: 300 },
        '/tmp/scratch/mock.html': { show: false, at: 300 }
      },
      webTabs: [webTab('file:///tmp/scratch/mock.html', 400)],
      openFile: { src: '/repo/docs/guide.md', openedAt: 500 }
    })
    expect(docs.map((d) => [d.src, d.at])).toEqual([
      ['/repo/docs/guide.md', 500],
      ['/tmp/scratch/mock.html', 400],
      ['/repo/out/summary.md', 300],
      ['/repo/docs/report.md', 200],
      ['/repo/docs/older.md', 50]
    ])
  })

  it('leaves out a file the user opened in Browse themselves, and a page the user opened', () => {
    const docs = previewDocs({
      files: [],
      webTabs: [webTab('file:///repo/site/index.html')],
      openFile: { src: '/repo/docs/guide.md' }
    })
    expect(docs).toEqual([])
  })

  it('lists a page the agent opened on an ssh machine by its path there, once, beside the same file it wrote', () => {
    const src = 'ssh://devbox/home/koh/report.html'
    const docs = previewDocs({
      files: [wrote(src, 100)],
      webTabs: [webTab(routeFor(src, 'agent').target, 200)],
      openFile: null
    })
    expect(docs).toEqual([{ src, kind: 'page', at: 200 }])
  })
})
