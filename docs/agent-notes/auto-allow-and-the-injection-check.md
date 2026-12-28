# Auto-allow and the injection check (2026-12-16)

Auto-allow (per Conductor) answers the agents' permission prompts (`shared/auto-allow.ts`). It never answers the
prompt-injection check (a turn that read web or email content, `guardrail.ts`), computer use, saved logins, mail sends,
phone remote control or Superagent's own asks; a card that waits says why (`heldReason`, the note under the request).
Injection-check cards carry "Allow the rest of this turn" (`turnTrust`: only for that kind, resets on the next prompt).
With Auto-allow on, an ORDINARY action after a read passes without a card (`shared/injection-risk.ts`
`riskAfterRead`, wired in `judgePreTool`): an edit of a normal file inside the agent's folder, or a plain command
(a short allowlist: ls cat grep sed `s///` / `Np`, find, git status/diff/log/show/add <named files>, mkdir touch cp mv,
echo…). Everything it cannot show to be ordinary asks: network, deletion, installs, scripts, `git commit`/push, files
that run code (package.json, hooks, CI, `*.config.*`, CLAUDE.md…), anything outside the folder. The lexer allows only plain
characters outside quotes and refuses what the shell gives meaning to. Three independent bypass reviews shaped it; accepted
limits: ordinary SOURCE edited now can run in a later untainted turn, and a glob can read a symlink that already points
outside the project. `agents.log` has `approval-card`, `auto-allow-held`, `injection-quiet` lines. Tests:
`shared/injection-risk.test.ts`, `main/real-path.test.ts`; real data `e2e/held-real.spec.ts` (COVE_PERF_DATA, AA_SHOTS).

**From the phone** (2026-12-28, `packages.agents` 1, `companion/auto-allow-phone.ts`): the list is every project's
switch, nothing new behind it. Off, or "until a restart", is free. On, or keeping it after a restart, answers with a card
(`what: 'auto-allow'`) that only that phone's own approval key can sign, once, within 2 minutes (the bytes of
`secure-answer.ts`). `session.ts` refuses `agents.*` and `conductor.autoAllow` for the share sheet's send-only link.
The unsigned `conductor.autoAllow` still works for phone apps from before; drop it once those are gone.
