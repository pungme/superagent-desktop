# Meetings

Ready app `meetings`, drawn by Superagent's own window (`isMeetingsApp`), not by a page in an app's locked view: apps people
make have no microphone, and `user-app-view.ts` / `-guard.ts` / `-lock.ts` stay as they are. ChatDesk shows `MeetingsView` where
other apps show `AppPane`, with the chat folded away. The old page's entries are read in once (`main/meetings/old.ts`).

- **Recording starts only from a trusted click** in `lib/meetings.ts` (`record`). No agent tool, routine, page or phone call
  starts one, on purpose; `meetings:*` IPC answers only the app window's main frame, and `apps_check` / `apps_undo` refuse it.
  It is always visible: the page, the pill in the window, the menu bar and the Dock (`main/meetings/sign.ts`).
- **The file is the truth.** Pieces of 1/4 s go to `audio.wav` at once; `words.jsonl` is only added to; `meeting.json` is replaced
  whole. After a crash `resume()` mends the header and writes out what is missing; the minutes then wait for the person's press.
  Packed to `.m4a` by afconvert; the .wav goes only once that is whole. Folder: `<userData>/apps/<app>/meetings/<id>/`.
- **Words**: `native/dictate` with `timed` (live) or `--transcribe` (a file). Without Apple's engine, Whisper in the window takes
  pieces of 14 to 26 s (`listen` / `piece` / `said`), English only.
- **The others in a call**: `native/callsound.swift`, a Core Audio process tap (macOS 14.2+), only when the person picks "On a
  call". A refused permission is silence, never an error, so silence is what the page reports. Never run it in a test.
- **The minutes run has no tools** (`agent.ts`, `CLAUDE_BARE`, `CODEX_BARE`). The transcript is anybody's words. Its answer is only data:
  `readMinutes` drops a point without a real line or whose quote was not said, and names and days nobody said.
  Antigravity has no way to start without tools, so it is not offered.
- A renamed or deleted meeting is the person's; deleting takes sound, words, minutes and the old page's copy.

Tests: `main/meetings/engine.test.ts` (crash, dying helper, call, limit, old data, delete), `shared/meeting-minutes.test.ts`
(invented points, hostile transcript), `real-sound.test.ts` (MEETINGS_HOUR=<wav>, the real speech engine).

Files: shared/meetings.ts (shapes, words), shared/meeting-minutes.ts (the prompt, what is believed), main/meetings/engine.ts (the
steps), main/meetings/agent.ts (the run without tools), main/meetings/index.ts (IPC), lib/meetings.ts (the microphone),
components/meetings/MeetingsView.tsx, native/callsound.swift.

Not proven when it was built (2026-12-30): a click-through in the running app (the person said to leave it untested), a real
microphone, the call's sound, minutes by a real model, Windows.
