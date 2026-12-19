# Finish check, judged tests, review limits (2026-12-19, after "Rethinking Claude Code best practices")

- **Review limits** (`shared/conductor-review.ts` `REVIEW_SCOPE_RULE`, `NIT_CAP` 5, `capFindings`; the reviewer role in
  `conductor-roles.ts`): every blocker / major, at most 5 minor points, each with file:line evidence, nothing CI or the tests
  already check, minor points alone are "pass with notes". `parseVerdict` enforces it on what reaches Main: minor lines
  without file:line are dropped, past 5 are cut, one line says how many. Severe findings are never capped.
- **Judged tests** (`shared/judged-tests.ts`, `main/judged-tests.ts`): `judged_tests` on `conductor_spawn_session` /
  `conductor_send_to_session` names files or folders (`dir/`) an agent is checked against; kv `judged.tests:<chat>` keeps a
  sha256 of every file under them as named (naming again never re-hashes). Enforced: Edit/Write/MultiEdit/NotebookEdit of
  one is refused in PreToolUse (`judgedEditBefore` in hooks.ts); the finish check compares hashes (catches shell edits,
  commits, deletes, new files in a judged folder); a reviewer's brief lists them and any change as a blocker. Worker rule
  `JUDGED_TESTS_RULE`.
- **Finish check** (`shared/finish-check.ts` rules, `main/finish-check.ts` script + checker): every Claude chat starts with a
  Stop hook in its `--settings` (`buildAgentArgs` `finishHook`, script `superagent-finish-check.sh` in userData; Claude Code
  adds it to the person's own hooks). The script POSTs to `$COVE_HOOK_URL/FinishCheck`; the answer's first line is the exit
  code: 0 stops, 2 sends the agent back with stderr. Fails open (no app, garbled answer = 0). Only a stop that claims DONE /
  READY TO CHECK (agent_status, else the last line; `turnClaimsDone` reads the transcript back to the last prompt, the hook's
  "Stop hook feedback" counts as one) is gated, never an ask or a wait. Sent back when a judged test changed (any agent with
  a list) or the project's `scripts/check.sh` / `.superagent/check.sh` failed (agents with Keep going until done; every
  Conductor agent when kv `finishCheck.allWorkers` = '1', no UI yet). 3 send-backs a turn (reset by UserPromptSubmit), then
  it is let stop with a chat notice and a systemMessage; each send-back leaves a quiet chat line too. The check gets 540 s
  (the hook 600 s, Claude Code's limit); a timeout lets it stop with "move slow checks to CI". Codex / Antigravity and
  routines have no Stop hook: not covered. Tests: `shared/finish-check.test.ts`, `main/finish-check.test.ts` (the real sh
  script against a local server), `main/judged-tests.test.ts`; live `FINISH_LIVE=1 npx vitest run
  src/main/finish-check-live.test.ts` (real Claude Code haiku: DONE → sent back with the check's failure → fixes → passes).
