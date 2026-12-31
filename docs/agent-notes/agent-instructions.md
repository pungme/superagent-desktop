# What agents are told (audit F1, 2026-12-25)

The standing text of every agent (`main/prompts.ts` `buildAppendedPrompt`), of a Conductor's worker (`workerProtocol` in
`main/conductor-tools.ts`) and of the Conductor (`conductorPrompt`, `judgementPrompt` in `shared/conductor.ts`). It had grown
to about 26,000 tokens for a Conductor, one paragraph per incident, with rules that contradicted each other.

- **One rule per subject.** Before you add a sentence, find the principle it belongs to and sharpen that. The story behind a rule
  goes in the notes, not in the prompt. `shared/conductor-prompt-size.test.ts` holds the size.
- The ask-first actions are one list at the top of `judgementPrompt`; `SAFETY_FLOOR` (`shared/conductor-rules.ts`) repeats it
  beside the person's own rules on purpose.
- A worker keeps its list with `agent_todos` only and is told its states once, in `STATUS_TOOL_RULE` (`shared/agent-status.ts`); the text status line is the
  fallback for a chat without the tool. `buildAppendedPrompt` leaves out its own to-do and ask rules when the Conductor's text in
  front already has them, and `NO_SELF_ANSWER_RULE` is said exactly once to every chat.
- **Headless by default** (2026-12-30, "it should always do things headless please"): `HEADLESS_RULE` (`shared/headless.ts`), once in every
  briefing and in every routine's (`ROUTINE_SYSTEM_PROMPT`); a Conductor is told not to repeat it. `computer_*` descriptions say from behind
  is the normal way. `main/screen-guard.ts` stops the usual commands that take the screen before they run (Claude's and Antigravity's hook;
  Codex only where it asks, not in full access) and answers with the headless way: a built app opened or started bare, Apple's Simulator app,
  macOS UI tests named as such, headed browser runs, AppleScript `activate`. Only what is sure from the command's words: a launch with options
  or variables may be the app's snapshot mode and runs, and so does a script or a scheme that hides UI tests. The person's own "open it":
  `SUPERAGENT_ON_SCREEN=1` in front of that one command; permission questions stay as they are. Tests `main/screen-guard.test.ts`,
  `main/screen-hook.test.ts`.
  A brief that has an agent run an app says how (`RUN_HEADLESS`, or "headless"): the reviewer's, the roles', `VERIFY_BRIEF`
  (`shared/headless.test.ts`). Never write "run it" or "open it" alone in a brief: it is more specific than the standing rule and wins.
  **Known limits, only the rule holds there:** Codex in full access (it asks Superagent nothing), and a built Mac app started with a variable or
  an option (`DEMO=1 build/N.app/Contents/MacOS/N`, `... --demo`): from the command it looks the same as the app's own snapshot run. In
  Codex the reason is steered into the running turn only (`explain` in codex/session.ts), never a new turn.
- What arrives with a message is not repeated in the standing text: `CHECK_BEFORE_REPORTING` with every Finished message,
  `READY_CHECK_HOW` with every batch to check.
- Rule by rule, old place to new: `.superagent/agent-instructions/RULE-MAP.md` (not in git). Not yet tried on a real model.
