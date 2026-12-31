# Meetings

Ready agent `meetings`, drawn by Superagent's own window (`isMeetingsApp`; `self` in the catalog, like Inbox: no
shared start, Send or Change; `kept` and `runs` are its own words on its store page), not by a page in an app's locked view: apps people
make have no microphone, and `user-app-view.ts` / `-guard.ts` / `-lock.ts` stay as they are. ChatDesk shows `MeetingsView` where
other apps show `AppPane`, with the chat folded away. It registers no steps (app-start.md): `runsItself` refuses the shared start
before any step would run. `main/catalog/meetings.html` stays only as the page of old copies; nobody sees it. The old page's entries are read in once (`main/meetings/old.ts`).

- **Recording starts only from a trusted click** in `lib/meetings.ts` (`record`). No agent tool, routine, page or phone call
  starts one, on purpose; `meetings:*` IPC answers only the app window's main frame, and `apps_check` / `apps_undo` refuse it.
  It is always visible: the page, the pill in the window, the menu bar and the Dock (`main/meetings/sign.ts`).
- **The file is the truth.** Pieces of 1/4 s go to `audio.wav` at once; `words.jsonl` is only added to; `meeting.json` is replaced
  whole, and what is shown changes only after that worked. After a crash `resume()` mends the header and writes out what is
  missing; the minutes then wait for the person's press. It removes only a recording without one sample; one it cannot open or
  change stays, says so and has Try again. What cannot even be saved (a full disk) is said from memory (`stuck`, `view`, `rows`).
- **When a recording ends, hearing ends first** (`shut`): the call helper, the file, then `over` to the window (microphone) and the
  signs, and only then saving. Stop, a lost window, quitting and the app going to the Trash all go that way; the Trash question says it.
- **Closed means closed.** After `close()` nothing makes a folder, writes or asks an agent (`open()` throws, the rest does nothing). While it moves
  to the Trash the engine stays in `leaving`, so a look from the window starts no second one; then `meetingsLeft`, or `meetingsBack` → `reopen()`,
  the same engine again, which goes on with what was cut off. A new method that writes or asks starts with that check.
- **A failure is never "heard".** A line that could not be written, or an error from the speech engine, ends that run: a later
  `final` does not count, `heardTo` stays, and Try again goes on after the last line on disk (`from`).
  A `words.jsonl` that is there and cannot be read throws `WordsUnread`: the page says so, and Try again only looks once more.
  Packed to `.m4a` by afconvert; the .wav goes only once that is whole. Folder: `<userData>/apps/<app>/meetings/<id>/`.
- **Words**: `native/dictate` with `timed` (live) or `--transcribe` (a file). Without Apple's engine, Whisper in the window takes
  pieces of 14 to 26 s (`listen` / `piece` / `said`), English only.
- **The others in a call**: `native/callsound.swift`, a Core Audio process tap (macOS 14.2+), only when the person picks "On a
  call". A refused permission is silence, never an error, so silence is what the page reports. Never run it in a test.
  It answers only its direct parent, and only when that is `dev.superagent.app` signed by the helper's own team
  (`native/onlyours.swift`), so not in a copy built from source: there the microphone is heard alone. `computer-guard.ts` refuses its
  name and the tap's API names in a shell and asks before a file with them is written. **What this does not stop:** macOS counts an
  agent's shell as part of Superagent, so once the person allowed the Mac's sound, a small program an agent builds itself, under
  names the guard does not see, may be able to hear it too (expected from how macOS assigns rights, not tried). What would: starting
  agents' shells so that macOS holds them responsible for themselves, not Superagent. Until then it is said beside "On a call"
  (`CALL_RIGHT`) and in macOS's own question (`NSAudioCaptureUsageDescription`): never promise there what agents' programs cannot do.
- **The minutes run has no tools** (`agent.ts`, `CLAUDE_BARE`, `CODEX_BARE`). The transcript is anybody's words. Its answer is only data:
  `readMinutes` drops a point without a real line or whose quote was not said, and names and days nobody said.
  Antigravity has no way to start without tools, so it is not offered. For Codex it is a list of names; a test compares it with the
  installed Codex's own list and fails on one it does not know.
- **The company the page named gets the words** (`Meeting.agent`, `mayWrite`): never the other one until the person presses "Use …".
  Between accounts of the same company Superagent switches as everywhere; with several, the page names the one that wrote.
- A renamed or deleted meeting is the person's; deleting takes sound, words, minutes and the old page's copy.

Tests: `main/meetings/engine.test.ts` (crash, dying helper, full disk, order on Stop, call, limit, old data, delete), `onlyours.test.ts` (whom the call helper answers), `main/meetings/delete.test.ts` (deleted while busy, looked at or a file chooser open; the Trash refuses), `shared/meeting-minutes.test.ts`
(invented points, hostile transcript), `real-sound.test.ts` (MEETINGS_HOUR=<wav>, the real speech engine).

Files: shared/meetings.ts (shapes, words), shared/meeting-minutes.ts (the prompt, what is believed), main/meetings/engine.ts (the
steps), main/meetings/agent.ts (the run without tools), main/meetings/index.ts (IPC), lib/meetings.ts (the microphone),
components/meetings/MeetingsView.tsx, native/callsound.swift, native/onlyours.swift.

**Before a release that holds Meetings:** the build log must show `dictate: built` and `callsound: built` (`native/build.sh` goes on
without one that does not compile, and Meetings then has Whisper only, or no sound of a call).

Not proven when it was built (2026-12-30): a click-through in the running app (the person said to leave it untested), a real
microphone, the call's sound (nor a signed build of its helper: that Superagent itself is answered there), minutes by a real model, Windows.
