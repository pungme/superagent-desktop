# Dictation (2026-12-01, Wispr Flow-style)

Hold ⌥Space or the composer's mic (tap = hands-free), speak, let go. Words show while speaking,
the raw text is in ~0.2 s after letting go, and a cleaned version replaces it ~1–2 s later with
an Undo back to the raw words.

- **Engine**: Apple's on-device SpeechTranscriber in `native/dictate.swift` (built by
  `native/build.sh`, shipped as `Resources/dictate`; needs the macOS 26 SDK to build and macOS 26
  to run). One long-lived helper process (`main/dictation.ts`), model kept loaded
  (`modelRetention: .processLifetime`). Framed stdin (`shared/dictation-frames.ts`: S start JSON,
  A Float32 16 kHz audio, E end, X cancel), JSON lines out (ready / partial / final with `ms` /
  error / unavailable). The page still records the mic (permission and the level meter stay as
  they were, and it works from the dot) and streams 64 ms pieces over `dictation:audio`.
  `DICTATE_ENGINE=dictation` tries DictationTranscriber instead (it honours `contextualStrings`,
  SpeechTranscriber ignores them, but it was less accurate and dropped phrases: kept off).
- **Fallback**: no helper or older macOS → Whisper base.en in the page worker (`asr.worker.ts`),
  as before. The page decides per dictation from `dictation:start`'s answer.
- **Cleanup** (`shared/dictation-cleanup.ts`, no Electron): Claude Haiku (`claude-haiku-5-5`,
  thinking off, 4 s timeout) gets the transcript, a vocabulary (`lib/dictation-words.ts`: projects,
  chats, `#N title` agents), the text before the caret and the last 4 messages; returns only the
  text. `cleanedText` refuses an answer that is not a rewrite. Tokens: the default Claude account
  first, then the others, skipping limited / signed-out ones and moving on after 401/403/429; a
  `token` account via `accountEnv`, login/config via the Keychain (never refreshed here). The
  AUDIO never leaves the Mac; the TEXT does when "Clean up what I say" is on (Settings → General
  → Dictation, `cove.dictation.cleanup`, default on). Speculative: a cleanup starts 250 ms after
  the words settle while still speaking, and is used at the end when `sameWords` matches.
  Typing during polishing takes the raw words at once (`skipPolish`).
- **Incognito chats** (2026-12-31): no cleanup in one, and its name is never in another chat's vocabulary (`docs/agent-notes/incognito-chats.md`).
- **⌥Space** is swallowed whole in the capture phase (press, key repeats, release, beforeinput;
  `lib/dictation-key.ts`): on a Mac it types a no-break space and the repeats of a held press used
  to push the text over. `e2e/dictation-hotkey.spec.ts` sends keys like macOS does (key down +
  the NBSP char, repeats) through webContents input events; Playwright's keyboard types no text
  while ⌥ is held and cannot show the bug.
- **Cues** (`lib/dictation-sounds.ts`): Web Audio tones (rising pair start, falling pair stop,
  one low note on a failure), about -26 dB; silent when macOS's interface sounds are off
  (`dictation:system-sounds`) or Settings' "Dictation sounds" (`cove.dictation.sounds`) is off.
  Every cue fires `cove:dictation-cue`; the mic shows a ring at the same moment (`cue-*` classes).
- **The phone** (superagent-ios, same day): the same cleanup through the Mac. `dictation.cleanup`
  {raw, words?, before?, context?} → {text, cleaned} (companion `conductor: 8`,
  `main/companion/dictation-rpc.ts` + its unit test; the Mac's "Clean up what I say" switch, kv
  `cove.dictation.cleanup`, applies; text only). The phone has no Claude token. Its engine is
  SpeechTranscriber too (`SpeechRun.swift`, checked on a Mac against the recordings by
  `scripts/dictation-bench/speechrun-check.swift`: a simulator has no speech model, so its UI tests
  script the words). Pieces: iOS `Dictation.swift`, `DictationCues.swift`, `DictationWords.swift`,
  PARITY.md's Voice dictation row. The companion e2e (`companion/e2e.test.ts`) was already flaky
  here (a different handful of tests fail each run with "ikm undefined"), so the RPC is covered by
  `dictation-rpc.test.ts`, not there.
- **Measure**: `src/shared/dictation-bench-real.test.ts` (DICTATION_BENCH=<samples>,
  DICTATION_BENCH_TOKEN_FILE, DICTATION_BENCH_OUT: helper at real-time pace + cleanup, WER vs said
  and meant), `scripts/dictation-bench/whisper.mjs` (the old engine's accuracy), and
  `e2e/dictation-flow-real.spec.ts` (DICTATION_FLOW, COVE_PERF_DATA, COVE_E2E_CLEANUP_TOKEN_FILE,
  DICTATION_FLOW_DATA, COVE_APP_OUT for an old build: stop → raw and stop → final in the app).
  Samples and results: `.superagent/dictation/`.
