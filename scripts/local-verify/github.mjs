import { exec } from './exec.mjs'
import { STAMP_CONTEXT } from './stamp.mjs'
import { readE2eRecord } from './e2e.mjs'

const LABEL_EXISTS = /already exists/ // PLATFORM§32
const BASE_MOVED = /Base branch was modified/ // PLATFORM§32
const CI_WORKFLOW = 'ci.yml'
const CI_RUNS_LOOKED_AT = 30
const RUN_ENDINGS_THAT_SAY_NOTHING = new Set(['cancelled', 'skipped'])
const MERGE_RETRY_PAUSE_MS = 1500
const MERGE_COMMIT_POLLS = 10
const MERGE_COMMIT_POLL_MS = 1000

const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

function jsonLines(text) {
  return text
    .split('\n')
    .filter((l) => l.trim() !== '')
    .map((l) => JSON.parse(l))
}

export function githubVia({ cwd, run = exec, wait = pause }) {
  async function gh(args, what, input) {
    const r = await run('gh', args, { cwd, input })
    if (r.status !== 0) throw new Error(`${what} failed (gh exit ${r.status}): ${r.stderr.trim()}`)
    return r.stdout
  }

  async function pr(number) {
    return JSON.parse(
      await gh(
        [
          'pr',
          'view',
          String(number),
          '--json',
          'number,state,headRefOid,headRefName,baseRefName,isCrossRepository,mergeCommit,labels'
        ],
        `reading PR #${number}`
      )
    )
  }

  return {
    pr,

    async ensureLabel(label) {
      const r = await run(
        'gh',
        [
          'label',
          'create',
          label,
          '--color',
          'fbca04',
          '--description',
          'Handed to scripts/local-verify.mjs --merge: verified on this Mac, then merged'
        ],
        { cwd }
      )
      if (r.status !== 0 && !LABEL_EXISTS.test(r.stderr))
        throw new Error(`creating label ${label} failed: ${r.stderr.trim()}`)
    },

    async addLabel(number, label) {
      await gh(['pr', 'edit', String(number), '--add-label', label], `labelling #${number}`)
    },

    async removeLabel(number, label) {
      await gh(['pr', 'edit', String(number), '--remove-label', label], `unlabelling #${number}`)
    },

    async comment(number, body) {
      await gh(
        ['pr', 'comment', String(number), '--body-file', '-'],
        `commenting on #${number}`,
        body
      )
    },

    async queued({ label, base }) {
      const prs = JSON.parse(
        await gh(
          [
            'pr',
            'list',
            '--state',
            'open',
            '--label',
            label,
            '--base',
            base,
            '--limit',
            '200',
            '--json',
            'number'
          ],
          `listing PRs labelled ${label}`
        )
      )
      const stillQueued = (await Promise.all(prs.map((p) => pr(p.number)))).filter(
        (p) =>
          p.state === 'OPEN' && p.baseRefName === base && p.labels.some((l) => l.name === label)
      ) // PLATFORM§32
      const withTimes = await Promise.all(
        stillQueued.map(async (p) => {
          const events = jsonLines(
            await gh(
              [
                'api',
                `repos/{owner}/{repo}/issues/${p.number}/events`,
                '--paginate',
                '--jq',
                '.[] | select(.event == "labeled") | {label: .label.name, created_at}'
              ],
              `reading the events of #${p.number}`
            )
          )
          const times = events.filter((e) => e.label === label).map((e) => e.created_at)
          return { ...p, labeledAt: times.sort().at(-1) ?? '' }
        })
      )
      return withTimes.sort((a, b) => a.labeledAt.localeCompare(b.labeledAt) || a.number - b.number)
    },

    async lastFinishedCi(base) {
      const runs = JSON.parse(
        await gh(
          [
            'run',
            'list',
            '--branch',
            base,
            '--workflow',
            CI_WORKFLOW,
            '--limit',
            String(CI_RUNS_LOOKED_AT),
            '--json',
            'conclusion,status,headSha,url'
          ],
          `listing the CI runs of ${base}`
        )
      )
      return (
        runs.find(
          (r) => r.status === 'completed' && !RUN_ENDINGS_THAT_SAY_NOTHING.has(r.conclusion)
        ) ?? null
      )
    },

    async merge(number, head) {
      const args = [
        'pr',
        'merge',
        String(number),
        '--squash',
        '--admin',
        '--match-head-commit',
        head
      ]
      for (let i = 0; i < MERGE_COMMIT_POLLS; i++) {
        if ((await pr(number)).headRefOid === head) break
        await wait(MERGE_COMMIT_POLL_MS)
      } // PLATFORM§32
      let r = await run('gh', args, { cwd })
      if (r.status !== 0 && BASE_MOVED.test(r.stderr)) {
        await wait(MERGE_RETRY_PAUSE_MS)
        r = await run('gh', args, { cwd })
      }
      if (r.status !== 0) throw new Error(`gh pr merge #${number} refused: ${r.stderr.trim()}`)
      for (let i = 0; i < MERGE_COMMIT_POLLS; i++) {
        const after = await pr(number)
        if (after.state === 'MERGED' && after.mergeCommit?.oid) return after.mergeCommit.oid
        await wait(MERGE_COMMIT_POLL_MS)
      }
      throw new Error(`#${number} merged, but GitHub named no merge commit for it`)
    },

    async stampOn(sha) {
      const out = await gh(
        [
          'api',
          `repos/{owner}/{repo}/commits/${sha}/statuses`,
          '--paginate',
          '--jq',
          `.[] | select(.context == "${STAMP_CONTEXT}") | {state, description, created_at}`
        ],
        `reading the statuses of ${sha}`
      )
      return jsonLines(out).find((s) => s.state === 'success') ?? null
    },

    async mergedSince({ base, since }) {
      return JSON.parse(
        await gh(
          [
            'pr',
            'list',
            '--state',
            'merged',
            '--base',
            base,
            '--search',
            `merged:>=${since.slice(0, 10)}`,
            '--limit',
            '500',
            '--json',
            'number,headRefOid,mergeCommit,mergedAt'
          ],
          `listing PRs merged into ${base}`
        )
      ).filter((p) => p.mergedAt >= since)
    },

    e2eRecord(number) {
      return readE2eRecord({ pr: number, cwd, run })
    },

    async hasCommit(sha) {
      const r = await run('gh', ['api', `repos/{owner}/{repo}/commits/${sha}`, '--jq', '.sha'], {
        cwd
      })
      return r.status === 0
    }
  }
}
