# The row under the message box (2026-12-22)

"this is getting a lot now can we clean it up somehow", "the auto is the only one that is not a drop down": seven pills
on two lines became one line. Agent + account, model, ONE settings button, the memory meter.

- **`components/ChatSettings.tsx`** (`chat-settings.css`, state in `hooks/useChatSettings.ts`, rules in
  `lib/chat-settings.ts`): the button and its panel, the same for a chat, a Conductor's Main and an opened agent. One
  `SettingRow` per setting (`data-testid="setting-<id>"`, `data-value`): Mode, Until done, Routing and Answers (Main
  only), Browser. Choices sit side by side, one short line says what the chosen or pointed-at one does (all lines share
  one grid cell, so pointing never moves the panel; the row is as tall as the longest, so a long text goes in the
  choice's `more`, shown under the row only while it is chosen). A new setting is one more `SettingRow`, never another pill.
- **What the button names** (`notableSettings`): the mode always, "Full access" included, and every setting not at its
  default (Until done 2/50, Answers obvious, Auto routing, Brave). Nothing that gives an agent more room is only inside.
  Names are whole or counted in "+N" (`namesThatFit`), measured by a ResizeObserver, never per render.
- **Until done** was "Auto", then "Keep going" (six rounds, run by the window). Since 2026-12-27 it is the same switch
  and engine as an agent's: `conductor/keep-going-until-done.md`. `useUntilDone` carries an old `cove.auto:<chat>` opt-in
  over once. `shared/auto-mode.ts` only draws old rounds.
- Only the Mode row carries `data-agent-off`, as its pill did.
- Keys: Return on the button opens it with the keyboard inside, ←/→ move within a setting (Return picks, since a mode
  pick restarts the agent), Esc closes only the panel.
- Under 928px of chat the row still folds into the logo in the box (one line per row when opened: Agent, Model,
  Settings); folded, the logo has a dot when a setting is not at its default and its card lists them.
- The meter is a bar and a percent; its card has the tokens and the chat's total.
- Tests: `lib/chat-settings.test.ts`, `e2e/until-done.spec.ts`, `e2e/controls-fold.spec.ts`; real data
  `e2e/chat-settings-real.spec.ts` (COVE_PERF_DATA, ROW_SHOTS, ROW_PROJECT; ROW_BEFORE=1 + COVE_APP_OUT for an old build).
