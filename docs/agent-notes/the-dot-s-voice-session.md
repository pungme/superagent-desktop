# The dot's voice session (2026-12-14, Dot plan T6)

"Talk" beside the dot's mic: a session that keeps the on-device dictation engine listening one segment at a time
(`renderer/src/dot/Dot.tsx`, rules in `shared/voice-session.ts`, no Electron). A 900 ms pause sends the sentence through
`dot:ask` (a second one while the agent works goes `into` the same chat as a follow-up, queued like any follow-up: it does
not interrupt the running turn); a whole-utterance "stop" / "wait" / "cancel" / "hold on" (never a sentence that only
contains the word) is checked on every partial and takes the Stop path (`computer:stop` + `dot:stop`). The microphone is
closed (`dictation.cancel`) when the session ends: the button, the talk shortcut, 2 idle minutes, a refused microphone
(the error line with Open System Settings stays; typing still works), or sleep, lock and fast user switching. Putting the
panel away does not end a session (the agent's own work takes the focus from it). Audio stays on the Mac. Nothing
here grants permissions; every action still goes through computer-use's gate, review pause and Stop paths.
Tests `shared/voice-session.test.ts`; e2e `e2e/dot-voice.spec.ts` (stand-in engine and agent, fake microphone, SHOTS=<dir>).

- **Computer use pauses (2026-12-15)**: the wait after an action is `pauseAfter(kind, quiet)` in computer-timing.ts (type/fill 250, plain key and scroll 300, everything that can open a window 450; quiet steps of `computer_do` less, and the batch waits the rest once before it looks); `open_app` waits for the app to be in front (`waitForFront`), not 900 ms. Numbers and the local-model / Haiku evaluation: `.superagent/computer-speed/REPORT.md`; opt-in bench `computer-bench.test.ts` (COMPUTER_BENCH=1).

**The microphone never stays on after a missed second press or release** (2026-12-22). `micOff` in dot.ts tells both Dot
pages on suspend, lock-screen and user-did-resign-active; a recording outside a session (shortcut, mic button, hold on
the icon) also ends when the panel is put away or after 2 minutes without a new word, its words left in the box unsent
(`parkMic` in Dot.tsx). `useDictation.start` checks after each wait that it was not cancelled or started again while the
microphone opened (it used to open anyway, with nothing left to close it), and answers whether it is on. A hold let go
within 60 ms of starting is never announced to the page. Tests count live tracks: `e2e/dot-mic-off.spec.ts`.
