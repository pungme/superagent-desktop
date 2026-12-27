# Token savings without a quality cost (2026-12-18, "is there a way to optimise this? … without a performance trade off")

The audit is `.superagent/token-audit/REPORT.md` (section 3); the measurements are in `.superagent/token-savings/`. Built: items
1, 2, 4, 7, and 8 from round 2. Not built (they carry a quality or latency risk): 3 (cold-wake batching), 5 (earlier compaction), 6 (Main on Sonnet).

- **1. One model per warm cache** (`shared/model-fallback.ts`, `agent.ts`). A model switch re-writes the whole conversation into
  the other model's cache: real data, the first turn after a 5–60 min pause costs $0.18 on the same model and $1.09 on another.
  The Mains' 306 weekly switches came from restarts on another account, where Default is Opus on one and Sonnet on the other.
  (a) A chat on Default starts on the model its last run used while that cache is warm (`heldModel`: next start within
  `MODEL_HOLD_IDLE_MS` 60 min of its last turn, at most `MODEL_HOLD_MAX_MS` 3 h; replay 306 → 77). A picked model, or an app
  restart, ends it. (b) The CLI's own per-turn fallback (`system/model_fallback`) is held with the CLI's `set_model` control
  request (`AgentBackend.setModel`, checked on CLI 2.1.352: answered by a fresh `system/init`) for `FALLBACK_PIN_MS` 1 h, then
  set back between turns (`pinOver`, in `sendToAgent`). agents.log: `model-hold`, `model-pin`, `model-unpin`.
- **2. No heartbeat for an identical list** (`shared/conductor-watch.ts` `heartbeatSig` / `steadyWhy`, `conductor-watches.ts`).
  The 30 min / 1 h / 2 h / 4 h re-sends of an unchanged list are gone (a dead agent behind an unchanged list is supervision's,
  `shared/supervision.ts`, #243). The last heartbeat is kept in table `conductor_beats`, so neither a sleep (`woke()`, also a tick
  slowed past `wakeGapMs` on a busy Mac) nor a restart repeats it; a countdown ("wakes in ~29 min") is not a change; a heartbeat
  that did not reach Main is tried again. Real data: 308 of 1,218 heartbeats in a week repeated the one before word for word.
- **4. Read-only check agents on Sonnet** (`shared/spawn-model.ts` `spawnModelFor`, `pickSpawnModel` in conductor-tools). Reviewers
  (conductor_review, role reviewer, a brief that opens "You are an independent reviewer") and checks whose title or first line
  says check / verify / monitor / review / audit / close-out with NO change word anywhere (`CHANGE`: fix, commit, push, merge,
  release, deploy, update the…). Builders, release hands and researchers keep the usual model; only Claude, only down from
  Default / Fable / Opus. Stored as the chat's model before its first start (kv `conductor.checkModel:`); a later
  `conductor_send_to_session` with a change word lifts it back (`liftCheckModelFor`: stored pick cleared, `setLiveModel` on the
  running session, kv `conductor.checkLifted:` so a window's stale pick cannot start it on Sonnet again). Replay on 431 agents:
  153 to Sonnet, 2 of them ever committed (both reviewers); saves ~$13 a week on that data (`spawn-model-real.test.ts`,
  SPAWN_ROWS / SPAWN_OUT). Most "check" agents on Opus edited or committed (18 of 71, $2.5k): they stay.
- **7. "Continue at this cost?"** (`shared/keep-until-done.ts` `COST_ASK_USD` 200, `runCostFrom`, `costAskNotice`). A
  keep-going-until-done run (from the switch or the person's last message) that has used $200 (list price, from its `turn_end`
  `costUsd`) is not sent on: the card reads "Paused at $212 this run (over $200): continue at this cost?" and Main is told once
  per run to ask the person with an ask block (Continue / Stop here); Main's send starts a new run. Real data: the Go migration
  chat would have been asked on 16 Dec at 14:15 and 16:28 (after which it spent $62 and $835 more).
- **8. One-hour prompt cache for every agent process** (round 2, "can we optimise token usage even more?";
  `.superagent/token-savings/round2/`; `shared/cache-ttl.ts` `cacheTtlEnv`, added to the agent's env in `claude/session.ts`).
  Claude Code gives the main conversation the 1-hour cache only on a subscription within plan; an API key or usage credits
  get 5 minutes, sub-agents always 5 minutes. Agents pause longer than that all the time, and every pause re-wrote the
  whole conversation (18 Dec, mostly on the API key: 83% of cache writes were 5-minute ones). Now every agent process gets
  `CLAUDE_CODE_PROMPT_CACHE_TTL=1h` and `CLAUDE_CODE_SUBAGENT_PROMPT_CACHE_TTL=1h`, unless the person set them or
  `FORCE_PROMPT_CACHING_5M`. Not for one-shot `claude -p` runs (titles, side questions, routines): one request, cheaper on
  5m. Remote (SSH) agents keep the server's own setup. Real week replayed (`ttl2.py`, higher write price included): Mains
  −$340, workers −$387 against 5m, sub-agents −$239: ~$967 a week (13%) at the API-key mix, $281 (4%) at last week's.
  Checked on CLI 2.1.352 (`ephemeral_1h_input_tokens` for both). Cache writes are the biggest cost line ($3.5k of $7.3k a
  week), so look at misses first: `misses.py` / `warm.py` say why each one happened.
- **Round 3** (2026-12-18/19, "keep finding more area to save", then "It should be our feature!";
  `.superagent/token-savings/round3/MEASUREMENTS.md`). Measured: oversized CLAUDE.md files cost ~$200/week (wepush-backend
  $112, this repo's $71; the CLI only showed agents the first ~1,166 of its 1,588 lines). Built: **lean instruction files**
  (`shared/agent-notes.ts` `splitNotes` / `verifySplit`, `main/agent-notes.ts` `checkLeanNotes`, called from the
  Conductor timer's tidy step in conductor-tools `leanNotesPass`, once per project per 10 min). A CLAUDE.md / AGENTS.md over
  `NOTES_MAX_BYTES` (40 KB) at the project root or one folder down is split by Superagent itself into
  `<project>/.superagent/agent-notes-split/<name>/` (short index + `docs/agent-notes/<topic>.md`, word for word, every line
  checked), and Main is told once to start a builder that applies it and lands it like any change (`leanNotesNotice`). A file
  someone other than this Mac's git user edited (`editedByOthers`) is asked about first. Offered again only after it grew by
  half or two weeks passed (kv `agentNotes.offered:`). Off: Settings → Conductor → "Keep instruction files lean" (kv
  `conductor.leanNotes` = '0'; both main-owned). This repo's own file was split with it: 288 KB → 29 KB, 91 topic files, 0 lines
  lost; real `claude -p` lookups found the right topic 4 of 4. Not built: the agents-list shortening in the state block
  (~$57/week if on every message, $13 if only on notices; kept whole on purpose), more heartbeat cuts (~$110, mostly before
  2.1.32). Tests `shared/agent-notes.test.ts` (also checks this repo's split index), `main/agent-notes.test.ts`.
- Tests: `shared/cache-ttl.test.ts`, `shared/model-fallback.test.ts`, `main/agent-model-hold.test.ts`, `shared/conductor-watch.test.ts`,
  `main/conductor-watches.test.ts`, `shared/spawn-model.test.ts`, `shared/keep-until-done.test.ts`, `main/keep-until-done.test.ts`.
