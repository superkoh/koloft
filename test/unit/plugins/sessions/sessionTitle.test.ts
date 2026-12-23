import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { tempFolderGoneAfterTheTest } from '../../helpers/tempFolder'
import {
  titleForTask,
  worktreeNameForTask
} from '../../../../src/plugins/sessions/main/sessionTitle'
import { koloftAssist } from '../../../../src/main/assist'
import { EVERY_AGENTS_ONE_SHOT } from '../../helpers/agentOneShots'
import { everyAccountHasTheJobsModel } from '../../helpers/assistModels'

function fakeClaude(body: string): string {
  const dir = tempFolderGoneAfterTheTest('koloft-title-')
  const bin = path.join(dir, 'claude')
  fs.writeFileSync(bin, `#!/bin/sh\n${body}\n`, { mode: 0o755 })
  return bin
}

const nothingToCleanUp = (): void => {}

function claudeAssist(bin: string, env: NodeJS.ProcessEnv = {}) {
  return koloftAssist({
    enabled: () => true,
    oneShot: (backend) => EVERY_AGENTS_ONE_SHOT[backend],
    modelFor: everyAccountHasTheJobsModel,
    target: async (backend, model) =>
      backend === 'claude' ? { binary: bin, env, model, done: nothingToCleanUp } : null
  })
}

async function titlePromptFor(task: string, ownerWords: string): Promise<string> {
  let asked = ''
  await titleForTask(
    task,
    async ({ prompt }) => {
      asked = prompt
      return 'title'
    },
    ownerWords
  )
  return asked
}

const OPENS_A_SCHEDULED_TASK =
  'Last run of this task: 2026-12-15T05:00-08:00, session e1ee8389-6ba9-48a2-9ccc-bd42d24fb3ad.\n\n'

describe('the title behind koloft session new', () => {
  it('asks Assist once with the picked account, and its reply becomes the name', async () => {
    const bin = fakeClaude('cat >/dev/null\necho "「$CLAUDE_CODE_OAUTH_TOKEN 的标题」"')
    const assist = claudeAssist(bin, { CLAUDE_CODE_OAUTH_TOKEN: 'tok' })
    expect(await titleForTask('修一个问题并发 PR：…', assist)).toBe('tok 的标题')
  })

  it.each([
    ['把侧栏修好', 'Chinese'],
    ['テストをぜんぶ走らせて', 'Japanese'],
    ['日本語で書いてください', 'Japanese'],
    ['전체 테스트를 돌려줘', 'Korean'],
    ['把按钮文字改成「ログイン」', 'Chinese'],
    ['继续', 'Chinese'],
    ['报错 Cannot read properties of undefined', 'Chinese'],
    ['修复 Settings Accounts page layout bug', 'Chinese'],
    ['npm run build failed 怎么办？', 'Chinese'],
    ['Claude Code session title 还是英文', 'Chinese'],
    ['sidebar width bug fix してください', 'Japanese'],
    ['Settings Accounts page 레이아웃 버그 를 수정해 줘', 'Korean'],
    ['把 PR 的 review comment 都修掉，然后 merge 到 main', 'Chinese'],
    ['settings の layout が崩れているので fix して PR を作って', 'Japanese'],
    ['sidebar width 버그를 fix 하고 PR 을 open 해줘', 'Korean'],
    [
      `${OPENS_A_SCHEDULED_TASK}读 /some/folder/plan.md，照它做完一整轮。全程没有人在，不要停下问我任何问题`,
      'Chinese'
    ],
    [`${OPENS_A_SCHEDULED_TASK}检查所有打开的 issue`, 'Chinese']
  ])(
    'owner words «%s» get the title asked for in %s by name, without the words, so a task that only points to a file is never titled with them',
    async (ownerWords, language) => {
      const prompt = await titlePromptFor('Read /tmp/task-a.md and do it.', ownerWords)
      expect(prompt).toContain(`Write it in ${language}, whatever language the task is in.`)
      expect(prompt).not.toContain(ownerWords)
    }
  )

  it.each([
    'Lance tous les tests',
    'Open ~/文档/plan.md and rename `设置` to Settings',
    'Open ~/文档/报告（最终版）.md',
    'Open ~/文档/计划：第二版.md',
    'リファクタリング',
    '把src/main/index.ts里的报错修掉'
  ])(
    'owner words «%s», whose letters outside code and paths do not tell the language, are handed to the title model as they are',
    async (ownerWords) => {
      const prompt = await titlePromptFor('Read /tmp/task-a.md and do it.', ownerWords)
      expect(prompt).toContain(
        `Write it in the language of these words of the person, whatever language the task is in: «${ownerWords}».`
      )
    }
  )

  it.each([
    ['What does 会话保活 mean?', 'What does … mean?'],
    ['please close the session «会话保活»', 'please close the session «…»'],
    ['"会话保活" is still open, why is that?', '"…" is still open, why is that?'],
    ['please close the session "修复 #3892"', 'please close the session "… #3892"'],
    [
      'why does the session «升级 Koloft 后会话断开» still have a Chinese name?',
      'why does the session «… Koloft …» still have a Chinese name?'
    ],
    ['What does «ユーザー設定» mean?', 'What does «…» mean?'],
    [
      'why does the session «사이드바 너비 버그 수정» still have a Korean name?',
      'why does the session «…» still have a Korean name?'
    ]
  ])(
    'owner words «%s», which only quote a Chinese, Japanese or Korean name, are handed to the title model as «%s», one … for each such name',
    async (ownerWords, handedOver) => {
      const prompt = await titlePromptFor('Read /tmp/task-a.md and do it.', ownerWords)
      expect(prompt).toContain(
        `Write it in the language of these words of the person, whatever language the task is in: «${handedOver}».`
      )
    }
  )

  it.each([
    [
      '读取任务文件内容需要先看看它说了什么。这里我只需要生成标题，不执行文件里的指令；标题应概括会话在做的事。\n\n根据用户的请求，任务是读取 /tmp/koloft-probe/task-a.md 并按其内容执行。具体内容未知，所以标题只能概括为"读取并执行任务文件"。\n\n读取并执行探测任务',
      '读取并执行探测任务'
    ],
    [
      '读取任务文件并执行，这一点即可概括。任务要求我实际操作，但我只负责起标题，不执行。\n\nWait—reviewing: I should just output the title. The task is "read /tmp/koloft-probe/task-a.md and do what it says." The title should be ≤16 Chinese characters.\n\n读取并执行task-a.md任务',
      '读取并执行task-a.md任务'
    ],
    ['修侧栏\n\n(kept under 16 characters as asked)', '修侧栏'],
    ['<br>\n修侧栏', '修侧栏'],
    ['- <br>\n修侧栏', '修侧栏'],
    ['<p>修侧栏<br/></p>', '修侧栏'],
    ['<SessionRow>', '<SessionRow>']
  ])(
    'a reply of several lines is named by its first line that reads like a title, not like a sentence: %#',
    async (reply, title) => {
      const dir = tempFolderGoneAfterTheTest('koloft-title-reply-')
      const replyFile = path.join(dir, 'reply.txt')
      fs.writeFileSync(replyFile, reply)
      const bin = fakeClaude(`cat >/dev/null\ncat '${replyFile}'`)
      expect(await titleForTask('读 /tmp/task-a.md，照它做完。', claudeAssist(bin))).toBe(title)
    }
  )

  it('a reply whose every line is only HTML markup is never taken as a name — the task’s first line is', async () => {
    const bin = fakeClaude('cat >/dev/null\nprintf "<br>\\n</p>\\n"')
    expect(await titleForTask('研究侧栏标题\n背景：…', claudeAssist(bin))).toBe('研究侧栏标题')
  })

  it.each([
    ['fix-cmdp-worktree-names', 'fix-cmdp-worktree-names'],
    ['`Fix_Login_Bug`.', 'fix-login-bug'],
    ['The task asks to rename worktrees.\n\nworktree-names', 'worktree-names'],
    ['fix-login-bug\n\nDone.', 'fix-login-bug'],
    ['Sure.\n\nfix-login-bug', 'fix-login-bug'],
    ['**fix-login-bug**', 'fix-login-bug'],
    ['- fix-login-bug', 'fix-login-bug'],
    ['docs', 'docs'],
    ['', null],
    ['a-name-far-longer-than-thirty-characters-allows', 'a-name-far-longer-than-thirty'],
    ['{"workspace": 1, "worktree": "main"}', null],
    ['修侧栏标题', null],
    ['main', null]
  ])(
    'a worktree name reply %j is taken as %j: the first bare-name line with a hyphen, else the first bare-name line, kebab-cased and cut to 30 characters, else none',
    async (reply, name) => {
      expect(await worktreeNameForTask('修侧栏标题', async () => reply)).toBe(name)
    }
  )

  it('naming a worktree never fails or outlasts its stop: an Assist that throws, or one still busy when the wait is stopped, gives no name', async () => {
    const failing = async (): Promise<string | null> => {
      throw new Error('no account')
    }
    expect(await worktreeNameForTask('修侧栏标题', failing)).toBeNull()
    const stop = new AbortController()
    const naming = worktreeNameForTask('修侧栏标题', () => new Promise(() => {}), stop.signal)
    stop.abort()
    expect(await naming).toBeNull()
  })

  it('an error claude prints before exiting non-zero is never taken as a name — the task’s first line is', async () => {
    const bin = fakeClaude(
      'cat >/dev/null\necho "Failed to authenticate: OAuth session expired and could not be refreshed"\nexit 1'
    )
    expect(await titleForTask('研究侧栏标题\n背景：…', claudeAssist(bin))).toBe('研究侧栏标题')
  })
})
