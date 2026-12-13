# Issue 3410 probe screens (codex-cli 0.177.3, 2026-12-13)

Rendered with `pyte` at 120x40. `<folder>` stands for the trusted scratch folder.
Run: `PROBE_CODEX=<codex binary> PROBE_AUTH_JSON=<copied auth.json> PROBE_ROOT=<scratch dir> python3 probe.py <case.json>`.

## Cases

| case | config.toml | TUI line | key | result |
| --- | --- | --- | --- | --- |
| c1 | `model = "gpt-5.6-sol"` | first prompt | none, 33 s | question stays, no thread written |
| c2 | same | first prompt | `1` | "Model changed to gpt-6.2-sol low", prompt sent at once |
| c3 | same | first prompt | Enter | same as c2 |
| c4 | same | first prompt | Esc | same as c2 |
| c5 | same | `-m gpt-6.2-sol`, first prompt | none | no question, turn on gpt-6.2-sol |
| c6 | server home gpt-5.6-sol, TUI home none | first prompt | `1` | model+effort to server home, notice to TUI home |
| c7 | `model = "gpt-5.6-sol"` | no prompt | none, 28 s | only initialize, account/read, model/list sent |
| c8/c12 | same, copied home | `resume <id>` | `1` | question first, thread/resume sent 4 ms after the key |
| c9 | `gpt-6.3-astra` | `-m gpt-5.6-sol -c model_reasoning_effort="high"`, prompt | `1` | turn on gpt-6.2-sol low |
| c10 | c9's home after c9 | same flags | none | no question, turn on gpt-5.6-sol high |
| c11 | gpt-5.6-sol + effort high | prompt | `1` | effort rewritten to low |

## c1: the question, no key pressed

```
  GPT-5.6 Sol retires on December 23, 2026.

  Switch to GPT-6.2 Sol to continue working in Codex.

› 1. Try new model
  2. Use existing model

  enter/esc confirm · ⌃c quit
```

## c2: after `1`

```
• Model changed to gpt-6.2-sol low

  >_ OpenAI Codex (v0.177.3)
     <folder>

› Reply with just the word PELICAN.

• Working (2s • esc to interrupt)

› Ask Codex to do anything

  Context 0% used · weekly 97% left · 0.177.3 · GPT-6.2-Sol low · <folder>
```

## c8: resume, after `1`

```
  >_ OpenAI Codex (v0.177.3)
     <folder>

› Reply with just the word PELICAN.

■ Conversation interrupted - use /feedback if something went wrong

• Model changed to gpt-6.2-sol low

› Ask Codex to do anything
```
