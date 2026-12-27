# Auto in the Model menu (2026-12-22, "auto model picking mode where it pick the right model for the right task")

Not the older "Auto" (keep going) switch in the same row. `chats.model` (or the app default `cove.model`) holds `auto`;
`startAgent` turns it into a real model (`main/auto-model.ts`), so no CLI ever sees the word. Opt-in; a model picked by hand always wins.

- **Rules** (`shared/auto-model.ts`): easy = Haiku, normal = Sonnet, hard = Opus, each the current one in the CLI's list
  (missing: the next one up). Never Fable (twice Opus's price). Risky words, a release, hard words, a long or many-step brief =
  hard; nothing to go by = hard. Only the title and the start of the task are read, without the lines Superagent adds or
  what is ruled out ("no release").
- **Conductor**: Model → Auto in its box is for its NEW agents; Main keeps its own model. `conductor_spawn_session` takes
  `difficulty` (easy / normal / hard), which counts over the rules except downwards on risky work. Reviewers too. With Auto
  off, `spawn-model.ts` (checks on Sonnet) is as before.
- **Ordinary chats**: judged on the first message. A chat already under way keeps the model it had (kv `model.auto.from:`).
- **Picked once** (kv `model.auto.pick:`, main-owned). Each model has its own prompt cache; our logs, 8-22 Dec: the call after a
  mid-conversation switch read 12% from cache and cost $0.60 (median, 263 switches), on the same model 99% and $0.04. So it
  never moves down, and moves up one step between turns after two "still broken" messages or a failed review
  (`autoAfterMessage`), with one line in the chat.
- **Another agent and back**: `swapAgentSession` writes the model straight, never through `setChatModel` (a pick by hand, which
  forgets Auto), so the pick waits while Codex has the chat; `copyChatModel` gives a duplicate the same pick. A remembered model
  that is not Claude's is ignored (`autoCanRun`; 2.1.37-beta.18 could keep "gpt-5.6-codex") and the task is judged again.
- **Shown** as "Auto · Sonnet 5.6" on the Model control, the reason in the menu's Auto row. Codex and Antigravity have no
  Auto: their lists do not say which model is the small one.
- **Replay** on 725 real Claude agents (14 days, same tokens at the other price): $7,753 → $7,360 (−5%); the last 7 days
  −19%; against everything on Opus −17%. Modest because many already ran on Sonnet and 131 would go UP to Opus. The rules
  almost never say Haiku for a Conductor's brief; only the Conductor's `difficulty: easy` does. Not known: whether a
  smaller model needs more turns. Scripts and table: `.superagent/auto-model/` (`extract.py`, `run.sh`, `cost.py`).
- **The menu's list follows the CLI** (`claude/models.ts`): it was asked once per app run, so after the CLI updated itself
  (2.1.355 at 08:35, app open since 08:33) chats ran Sonnet 5.6 while the menu offered 5.5. Now it is asked again when the
  menu opens and the CLI file has changed. 2.1.355 also names families only; the version is read from the description.
- Tests: `shared/auto-model.test.ts`, `main/agent-auto-model.test.ts`, `main/auto-model-switch.test.ts` (real store), `shared/auto-model-real.test.ts` (AUTO_ROWS), real data
  `e2e/auto-model-real.spec.ts` (COVE_PERF_DATA, AUTO_SHOTS).
