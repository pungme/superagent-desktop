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
- What arrives with a message is not repeated in the standing text: `CHECK_BEFORE_REPORTING` with every Finished message,
  `READY_CHECK_HOW` with every batch to check.
- Rule by rule, old place to new: `.superagent/agent-instructions/RULE-MAP.md` (not in git). Not yet tried on a real model.

## Conductor delegation across providers (2026-12-29)

The person: "why does it do stuff itself and not creating agents?" A Codex Conductor in mff-landingpage
said its session instructions required an explicit delegation request. Proven in the app: Main's full
`conductorPrompt` goes through `buildAppendedPrompt` into Codex `developerInstructions` on **both**
`thread/start` and `thread/resume` (no truncation); the same requests configure the chat-scoped
`cove-browser` MCP server. `registerConductorTools` offers `conductor_spawn_session` and
`conductor_send_to_session` only for Main, without a provider filter. They are MCP tools, not Codex's
native `spawn_agent` / collaboration tools. No missing-tool or resume-prompt defect was found.

The wording gap: the old role said to delegate heavy work but did not identify this distinction or the
standing delegation request. OpenAI's current source includes an explicit-request-only native
multi-agent developer message matching the screenshot's explanation. That makes conflation the
supported diagnosis, **not a proven model-internal cause** (no real sessions or private provider
transcripts inspected). Official sources checked:
- https://learn.chatgpt.com/docs/agent-configuration/subagents
- https://learn.chatgpt.com/docs/config-file/config-reference
- https://github.com/openai/codex/blob/main/codex-rs/prompts/src/model_messages/multi_agent.rs
- https://github.com/openai/codex/blob/main/codex-rs/core/src/compact.rs

`shared/conductor-delegation.ts` now states that choosing the Conductor is a standing request to delegate
substantial work with the Superagent MCP tools; native sub-agent opt-in rules refer to different tools.
Small text changes, one-line fixes and quick answers may remain in Main. Artwork, features, builds and
investigations go to workers even if asked in one sentence. All ask-first safeguards remain in force.
The real saved small-things rule was read from a `data_copy` snapshot: it explicitly says to start an
agent for real work. It does not prohibit delegation; the regression includes its exact wording.
No Codex setting is changed: the documented native multi-agent enablement switches control native
collaboration tools, not Superagent workers; no documented MCP proactive-delegation switch was found.

One shared rule is used in the standing role and, deliberately, in **every** `buildStateBlock`, never
elided as "unchanged". This reaches an already running/resumed Conductor on its next message, including
after compaction. Codex owns compaction internally (its current source rebuilds initial context); we
cannot prove model retention with a local unit test. Antigravity's `briefed = !!resumeSessionId` skips
re-sending its initial briefing on resume, so the per-message rule also covers its old/resumed histories
without adding a duplicate full briefing. Ordinary chats and workers do not receive the Main role.

`main/conductor-delegation.test.ts` exercises the real probe, prompt builder, provider and RPC encoding
with a stub transport, plus the real tool registration: new thread, resume, and the next message after a
compaction notification. It checks the full prompt, the MCP URL, both tool names, the exact saved
small-things rule, Main-only scope, all three providers and unchanged plan-mode permissions.
The compaction case tests app delivery, not actual Codex compaction or model compliance.

Behaviour still needs a real-model smoke run (intentionally not run in this task): in a Codex Conductor,
ask "Make an Instagram post for 2027 submissions" without asking for agents. Expect a worker card and
`conductor_spawn_session`; then "Change its caption" should call `conductor_send_to_session` on that
same worker. Resume/compact and repeat a substantial task and follow-up. No publishing is needed.
