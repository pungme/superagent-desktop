# 2.1.25

- **Antigravity keeps going when a model's allowance runs out.** Superagent first selects an available model in a different quota pool on your existing account, keeps the conversation and pending task, and shows the selected model. It skips exhausted shared pools, bounds retries, and uses the existing provider fallback when no Antigravity pool remains. Context-window errors do not trigger quota fallback.
- **Switching to Antigravity** no longer drops sends or revives the previous provider. Allowance notices appear once per handoff, and late verification failures end cleanly.
- **Cloud environments** let chats run over SSH and reconnect after sleep or a dropped connection.
- **PR auto-fix** can watch failing CI and run a guarded fixer on the PR branch, with duplicate failures combined.
- **Paired phones** support secret rotation and re-pairing after 90 days unused.
- **Typing and dictation** keep keyboard focus when browser pages finish loading and stop a polishing shimmer after a stalled cleanup. Dictate anywhere improvements remain beta-only.
- **Agent list and panes** improve status ordering, opening and closing performance, and the bottom-edge fade, with related performance-test updates.

Superagent Control remains disabled in stable builds.
