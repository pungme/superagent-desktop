# Dictate anywhere (2026-12-17, "like Wispr Flow, shaped by where I write, run locally"; beta only)

Press ⌃⌥ D in any app, speak, press again: the words are shaped for the place (email, chat, code, terminal, notes,
document, search, web form) and typed into the focused field. Design, limits and next steps:
`.superagent/dictation-everywhere/DESIGN.md`. `shared/dictation-context.ts` classifies the place and builds the
rules (tests), `main/dictate-anywhere-core.ts` is the state machine (fakes, tests), `main/dictate-anywhere.ts` the
wiring, `native/focusctx.swift` reads WHERE (never the text) and inserts (AXSelectedText, else ⌘V with the
clipboard restored; refuses password fields; tied to the app's pid). The listening is the menu-bar page's mic code
(`barPageForDictation`, `dictate-anywhere:cmd` / `:reply`); the rewrite is Apple's ON-DEVICE model or plain rules:
nothing leaves the Mac, the Dot's Claude cleanup is not used. Off until Settings → Superagent Control → "Dictate
anywhere" (kv `dictate.anywhere`); beta only through `dotAvailable()`. Press/press, not hold: `globalShortcut` has no
key-up. Opt-in real model check: `FM_BIN=<fm> DICT_OUT=<file> npx vitest run src/shared/dictation-context-real.test.ts`.
The Settings row shows on any beta, with Superagent Control on or off (it listens through its own hidden page),
never on a stable: `e2e/dictate-anywhere-settings-real.spec.ts` (COVE_PERF_DATA, DICT_SHOTS; launches the build as
2.1.32 and 2.1.33-beta.1). Everything after the microphone on a real Mac: `DICT_REAL=1 [FM_BIN=native/fm] npx vitest
run src/main/dictate-anywhere-real.test.ts` with the caret in a text field (real focusctx ctx + insert). NOT verified
yet: typing into a real TextEdit / Mail / Messages / Gmail / Slack field (needs computer use on or a person), the hidden
page's microphone with a real voice, the Accessibility prompt.

**Conductor pane switches** (2026-12-18): the full agents list and the compact column both stay mounted, the one not
shown inside React's `<Activity mode="hidden">` (ChatDesk `cdPanel`, memoised; Main keeps a hidden desk when only the
file tree is open, `deskKept`), so opening or closing the Browser, To-dos or Files only shows and hides. The overlay
guard (`overlay-guard.ts`) walks each changed subtree once per mutation batch (`outermost`) and skips `display: none`
subtrees. Cards no longer redraw on Main's browser toggle (ConductorPanel reads only the agents' `browserOpen`) or on a
list shown again (BrowsingHint / RunningMini clocks change only when what they show changes). Measure:
`PERF=1 PERF_ONLY_PANES=1 COVE_PERF_DATA=… npx playwright test e2e/perf/click-perf.spec.ts` (a pane saved open is
closed first).
