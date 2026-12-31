# Conductor: it builds nothing itself

- **The Conductor builds nothing itself** (2026-12-31, "why sometimes conductor does this?", "dont do it yourself"). A Conductor built a feature
  while none of its agents worked: its conversation filled up, it tidied, and the work stood still. Five texts told it to do the step "yourself"
  (two principles, `cantNote`, `MAIN_ORDER_NOTE`, `delegatedOnlyNote`), against one line "do not do heavy work here". And after an order
  to merge, "dont do it yourself" counted as pushing on it ("do it"), so `MAIN_ORDER_NOTE` told it to act itself.
- **One limit, said once**: `WHO_BUILDS_RULE` (`shared/who-builds.ts`). Direct: one small edit, a quick look-up, its own checks. Anything more goes to an agent
  in the same turn; bigger halfway = stop and hand over; a held or refused spawn is said, never built. **The person's own rule wins**, looser or stricter
  (`shared/conductor-rules.ts`), so no other text may say "do it yourself" about work, nor allow a small edit without that proviso.
  Landing an agent's finished commit the person ordered is managing, not building; a conflict or a missing fix goes to the agent.
- `handOverIn` reads "dont do it yourself" / "let an agent do it" and puts `HAND_OVER_NOTE` in front of that message.
- **Reminder** (`main/main-edits.ts`): at the third file edit in one turn, the PreToolUse hook answers with `additionalContext` and no permission
  decision, so nothing is blocked. Once per turn; its own notes (`.superagent`, `.claude`, /tmp), agents and helpers inside the turn do not count.
  Claude only; edits made through the shell are not seen.
- The prompt must not grow (`conductor-prompt-size.test.ts`). How a real Conductor behaves with it is not tried.
  Tests: `shared/who-builds.test.ts`, `main/main-edits.test.ts`, `main/main-edits-hook.test.ts`, `main/quick-review-tool.test.ts`.
