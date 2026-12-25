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
