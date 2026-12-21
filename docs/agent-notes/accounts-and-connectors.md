# Accounts and connectors

`src/main/accounts.ts` (accounts, the default per agent, the pick rule),
`src/main/connectors.ts` (claude.ai connectors), `src/main/agent-signin.ts`
(every sign-in, in a window of ours).

- An extra Claude account is a full `claude auth login` in its own
  CLAUDE_CONFIG_DIR (kind `config`); a `claude setup-token` token (kind
  `token`) is the fallback and is inference-only: no claude.ai connectors, no
  Claude in Chrome. Read from 2.1.314: with CLAUDE_CONFIG_DIR the login is in
  the Keychain item `Claude Code-credentials-<first 8 hex of sha256(dir)>`
  (account $USER; `.credentials.json` in the dir as fallback) and the global
  config is `<dir>/.claude.json`. The dir links back to ~/.claude except
  `CLAUDE_NOT_SHARED`; MCP servers from ~/.claude.json are copied in.
- `withAccountEnv` drops CLAUDE_CODE_OAUTH_TOKEN whenever CLAUDE_CONFIG_DIR is
  set: the token would win over the folder's login.
- Each `config` account has its own persistent cookie jar; connecting a
  connector opens claude.ai's start-auth page there (claude.ai holds the
  connection, Claude Code does no local OAuth for these).
- **Usage limits** (`shared/account-limits.ts` pure rules, `accounts.ts`, `agent.ts`
  `carryOnAfterLimit`, `account-move.ts`). An account is out while its mark in `limits`
  or its own usage (a non-model window at 100% until its reset, `exhaustedUntil`) says
  so; a report naming only some windows keeps the others (it used to erase the mark).
  The limit line's reset ("resets Nov 30 at 9pm (Europe/Berlin)", "resets 9:20pm") is
  parsed (`resetFromText`). Where a chat goes: the preferred (default) account while it
  has room, else the most headroom (`bestAccount`); a chat moved there stays (accountForChat
  honours `moved`; it used to walk the order again and start on another full account).
  **Never asked** (2026-11-30): `limitMode()` is always 'auto' (no Ask in Settings or
  onboarding, no limit card in the chat, no "Continue on the best account" on the Conductor's
  cards); a chat pinned by hand moves too and its one-line note says so (`switchNote`). A
  preferred account under 5 % left gives way to one with 20+ points more room (`bestAccount`).
  **Resumes where it stopped**: the same conversation (`--resume`, same agent) gets the short
  `LIMIT_CARRY_ON` (`limitCarryOn` in shared/account-limits; a message that came in mid-turn
  rides along), never the whole brief again; another agent or a message that never reached the
  CLI gets the message itself. Sent once: by main for chats no window shows (quiet notice,
  `source: 'superagent'`), by the window with `notice.carryOn` otherwise. An old process exiting
  after the swap must not clear the new run's working flag (`replacedBy` in companion/log.ts):
  it made #181-#183 read "Not finished" with the limit prompt while they worked on the other
  account. A message to a session whose account is out moves first
  (`limit-before-send`). Every account out: one `⏸` line, a timer to the earliest reset
  (`scheduleResume`), never a loop. Conductor: an agent runs on its Main chat's account while that
  has room (`followedAccount` in accountForChat, through `setFollowProbe` from conductor-tools;
  it beats the agent's own pick); when Main moves, idle agents restart on it and busy ones at
  their turn end (`followMain`, `followAccount` in agent.ts, one quiet `↻ Switched to … with the
  Conductor` line). There is no per-agent account control in the UI any more (removed
  2026-11-29); `conductor_set_account` (agent + account or "best", `all_limited`) stays for
  Main (never to ask the person; the prompt's "Usage limits are yours to handle" rule tells Main to
  call it with "best" for an agent still sitting on a limit message). Stopped or held: it moves now
  and sends the carry-on. Mid-run: never cut, the turn finishes and the agent restarts on the new
  account right after (`moveAfterTurn`, `moveAtTurnEnd` in agent.ts). Its pick beats following
  Main until Main itself moves (`announceMainMoved` drops the workers' picks). A card never names the account (the Conductor picks and
  switches it; 2026-11-30, the phone's "admin@" chip went too): it says only "Out of usage until
  <reset>" when every account is out, and that keeps its slim row open, and a 10 s keeper check after a
  worker ends on the line (`checkMovedOffLimit`) moves it if the switch missed it and counts as a
  keep-going nudge.
  e2e: `limit-switch.spec.ts` (stand-in claude per account: weekly / 5h / full / ok).
- **Extra usage (credits) and API keys** (2026-12-18, "the app should be able to use the model when in using credit and
  also should support api key"). `Usage.credits` (main/usage.ts `creditsFrom`): true when Claude says extra usage is on
  with credit left (`rate_limit_info.isUsingOverage` / `overageStatus` allowed(_warning), header
  `anthropic-ratelimit-unified-overage-status` / `-overage-in-use`, `/api/oauth/usage` `extra_usage.is_enabled` below its
  cap), false when rejected / off, kept from the last report when a report says nothing. With credits on `exhaustedUntil`
  ignores full windows, `limitFromEvent` ignores a rejection the credits carry on, and `recordUsage` drops a stale mark
  (never a `blocked` one). The person's own message (no `source`, `via` or `silent`) to an account held as out, with no
  other account to move to, is sent anyway (`limit-try-anyway` in agents.log); a refusal comes back as the usual limit.
  An `sk-ant-api…` key pasted where a setup-token goes is kind `apikey` (`ANTHROPIC_API_KEY`; `withAccountEnv` drops
  `ANTHROPIC_AUTH_TOKEN` / `CLAUDE_CODE_OAUTH_TOKEN` for it). Any non-oat `sk-ant-…` key is accepted (`sk-ant-usr-…` was
  refused in 2.1.27); `keyAuthFor` asks GET /v1/models once at add time, x-api-key then bearer (`keyAuth: 'bearer'` runs on
  ANTHROPIC_AUTH_TOKEN). **A hand pick beats the usage numbers** (`accountForChat`: only a CLI mark since the pick makes it
  give way; 2.1.27 snapped every pick back to the one account on credits), and the pre-send hold tries a hand-picked
  account (`pickedByHand`, `limitMarked` in agent.ts). Tests `main/accounts-credits.test.ts`.
- **A sign-in that expired** (2026-12-03: "Failed to authenticate: this login reached its time limit
  and cannot be renewed…", then "ended the turn without a response", then silence). `shared/auth-expired.ts`
  is the detector (`authFailureIn`, behind `authFailureFrom`: failed to authenticate, time limit / cannot be
  renewed, 401, expired / invalid OAuth token) and the words. A refused turn (`startAuthRecovery` in agent.ts,
  once per process; the window hears `accounts:auth` phase `checking` first and holds its error note back):
  (1) the same account again if its stored login works now (`credentialsWorkAgain`: renewed by another
  process or in Terminal; once per chat per 10 min), (2) another signed-in account (`moveAfterAuthFailure`),
  both resend like a limit; (3) else `main/auth-waits.ts` records the wait: the chat shows `SignInCard`
  ("<email>'s sign-in expired. Sign in again to continue." + Sign in → `accounts:sign-in` →
  `signInAccount`, per account kind), the agent's card is Needs you · sign in (`StateInput.signIn`,
  `ConductorSession.signIn`, `SignInAsk`), Main gets `authMainNotice`, the phone gets it as `ask` (answer
  "Sign in" via `conductor.send` / `asks.answer` opens the sign-in on the Mac, `phoneSignIn`), Settings says
  "Sign-in expired" with Sign in. Any success on the account (`markAuth(id, null)` → `onAuthRestored`) sends
  the waiting chats on once. The refusal is cleared by a turn that ends well, never by init. A new message
  from the person drops the wait. e2e `auth-expired.spec.ts` (SHOTS=<dir>; move / renew / sign in + resend);
  real data `auth-expired-real.spec.ts` (COVE_PERF_DATA on a fresh clone, AUTH_SHOTS, AUTH_PROJECT).
- Tests never touch the real ~/.claude or Keychain: a test instance's Keychain
  is a no-op (`liveUsage`), unit tests set HOME, and the e2e
  (`accounts-signin.spec.ts`) runs a stand-in `claude` through
  `COVE_E2E_CLAUDE_BIN` with its own HOME.

- **A model's used-up allowance is one account's** (2026-12-21, "hover and whats inside, what is actually correct?": every Claude chat picked to Fable ran Opus 5.5). A Fable limit message used to set ONE Mac-wide mark (`model:fable`, until 26 Dec), so `runModelFor` started every Fable pick on Opus, on all four accounts, each at 0% of its weekly Fable. Now `markModelLimited(family, until, accountId)` keys `model:<family>@<account>` (+ `markedAt`), `modelLimitedUntil(family, accountId)` also reads the account's own window (`Weekly Fable` at 100% = out; usage read after the mark showing room = the mark is over) and drops the old Mac-wide key; the account reaches `runModelFor` through `SessionContext.accountId` (args, live `setModel`). Antigravity's `agy:` pools keep their keys. Tests `main/accounts.test.ts` ("one model out, not the account"), `main/agent-args.test.ts`.

## One Agent control under the composer (2026-12-21, "shall we merge these 2?")

The Agent and Account pills are one control (`EasyChat.tsx`, title "Which agent and account run this chat"). The pill
shows the agent's logo and name, then `· <account>` (`data-testid="pill-account"`) only when that agent has more than
one account, then the usage % (`easy-account-used`, Credits when on extra usage). The menu (`.easy-agent-menu`) has
one `.easy-agent-group[data-provider]` per agent: the agent row (`pickProvider`: the account follows the pick rule)
and, with 2+ accounts, one `.easy-account-row` per account with ONE usage line (`accountLine`: "5h 100% · Week 21% ·
back 12:10 PM", API-key spend, signed out) and every limit with its reset in the row's tooltip; "Add API key…" sits
under Claude. Picking another agent's account (`pickAccountOf`) pins it with `accountsPick` first, then switches the
agent (IPC is ordered). A signed-out account row signs in in place (`accountsSignIn`, not Antigravity) and then picks
it. Real data: `e2e/agent-account-pill-real.spec.ts` (COVE_PERF_DATA, ACCOUNTS_JSON scrubbed copy, PILL_SHOTS).
