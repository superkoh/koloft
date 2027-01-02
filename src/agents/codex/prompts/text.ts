// CODEX§20
const WHERE_THE_TOOL_THAT_WAITS_IS =
  'If your tool list has {{question-tool}}, call it as a tool of its own, not inside exec. If your tool list has only {{question-tool}}_async, the one that waits is inside exec: await tools.message_user__{{question-tool}}(...).'

const ASK_WITH_THE_TOOL_THAT_WAITS = `When the owner has to choose or answer something, ask with {{question-tool}}: it shows the owner a box with choices and waits for the answer. Never call {{question-tool}}_async: it shows the owner no box and does not wait. ${WHERE_THE_TOOL_THAT_WAITS_IS} When exec returns with that cell still running, the owner has not answered yet: call wait on the cell until the answer comes. Never sleep, and never ask again, while you wait.`

// CODEX§20
export const ASK_AGAIN_WITH_THE_TOOL_THAT_WAITS = `The owner was not asked: {{question-tool}}_async shows them no box. Ask the same thing again now with the tool that waits for the answer. ${WHERE_THE_TOOL_THAT_WAITS_IS}`

export const SLOT_FILLS = {
  'session-send-left-to-its-own-tool': '',
  'session-started-reached-by-its-own-tool': '',
  // CODEX§20
  'discord-setup-question-tool-note':
    ' (call it as a tool of its own; never {{question-tool}}_async, which does not wait; if your tool list has only that one, await tools.message_user__{{question-tool}}(...) inside exec, and call wait on the cell until the answer comes)',
  'session-helper-rules': `1. {{helper-rule-own-worktree}}. {{helper-rule-shared-checkout}}
2. {{helper-rule-watched-session}}
3. A side job that only hands you back an answer, like searching, reading or checking: never a Koloft session. Use a sub-agent (spawn_agent) when the owner asked for sub-agents or for work in the background; otherwise do it yourself. Your sub-agents share this folder, so never let two of them change files at the same time; use rule 1 for that.
4. {{helper-rule-anything-else}}`,
  // CODEX§20
  'session-questions': `

QUESTIONS

${ASK_WITH_THE_TOOL_THAT_WAITS}`,
  // CODEX§20
  'butler-questions': ` ${ASK_WITH_THE_TOOL_THAT_WAITS}`
}

export const SLOT_ADDITIONS = {
  'koloft-help-session-new-examples': `
    Example: koloft session new --workspace koloft --backend codex -- "Find why the latest release is missing files."`,
  // CODEX§21
  'koloft-help-new-conversation-also': ' or /new in Codex',
  'koloft-help-secret-url-like': ', like codex login',
  'koloft-help-secret-url-examples': `
    Example: koloft secret url "https://auth.openai.com/oauth/authorize?..."`
}
