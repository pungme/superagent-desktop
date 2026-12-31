# Performance notes

- Never run git (or any child process) synchronously on the main thread in a path a window polls:
  `session-git.ts` reads a Conductor session's branch / unmerged / files in the background (cache,
  4 at a time) and `sessionsOf` answers from the cache; tools that need fresh facts use
  `sessionsOfFresh` / `freshGit`. With 22 sessions the old sync version froze the app 1–5.5 s.
- **"Unmerged" is against the up-to-date main** (`session-git.ts`, tests `session-git-base.test.ts`): origin/<default>
  when it is ahead of the local main, else the local one; rebase merges (`git cherry`) and squash merges (touched files
  equal in the base, or the same zero-context patch-id among the last 200 base commits) read 0; files are against the
  merge-base. A background `git fetch origin` per repo at most every 5 min (4 at a time, off under vitest, quiet
  offline); a remote ref older than 15 min gives `unmergedApprox` ("~N", no landing proposal). The Conductor's list shows
  "main is N behind" with a Pull the person asks for (`conductor:pull-main`, fast-forward only, never automatic).
- Project icons (`project:icon`) are kept between launches (kv `iconDetected:<path>`, a week) and
  found one at a time.
- Opt-in perf specs: `PERF=1 npx playwright test e2e/perf` (22-session Conductor, idle cost), and
  `COVE_PERF_DATA=<folder with copies of cove.db and transcripts.sqlite>` for a real-sized store.
- **The CPU budget** (`e2e/perf/budget-perf.spec.ts`, report in `.superagent/keep/perf-report.md`): idle,
  window hidden, nobody driving, all app processes < 2 % over 60 s (`PERF=1 COVE_PERF_DATA=…`; measured
  18.6 % → 1.0 % on the real store, 25 agents). The Playwright-driven test reports each state
  (Conductor focused / unfocused / hidden, git per minute, running animations); with Playwright attached
  Chromium never reports a page hidden, so it does not assert. `PERF_APP_MAIN` measures another build.
- Rules that keep it there: no frame loop that runs when nothing moves (`useAnimatedNumber` and
  `useArrivingText` each asked for a frame every frame forever: the GPU helper never slept); pollers go
  through `visiblePoll` (lib/sight.ts) and anything main can push is an event; while another app is in
  front only endless loops pause (entrances still play), hidden pauses all (`app-asleep`); main tells
  the page the window's real state on load. Git reads (session-git.ts): counts kept by commit (an
  unchanged agent costs 2 git processes), `touchGit` on an agent's tool results and turn end, max ages
  60 s working / 5 min idle / 30 min closed, `GIT_OPTIONAL_LOCKS=0`, fetch every 10 min and never on
  battery. Project icons: `force` at most every 10 min per project (it was a third of main's time with
  15 agents). The installed app's own hot-main profiles are in `<userData>/diagnostics/main-*.cpuprofile`.
- **Main under live load** (`e2e/perf/stream-perf.spec.ts`, `PERF=1 COVE_PERF_DATA=…`; budgets: 15 agents
  streaming → main < 15 % of a core and event-loop lag p95 < 50 ms; nothing streaming, window visible → main
  < 3 %). A stand-in `claude` replays real `~/.claude/projects/*.jsonl` sessions as stream-json (deltas at
  ~70 tokens/s, real tool gaps), starting just before each session's first screenshot; one agent is opened
  and sent from its docked chat so the window owns it and draws every delta. It reports main/renderer/GPU
  CPU, lag p50–max, GC, what main sends the window and invoke calls per channel, and keeps a main CPU
  profile (`STREAM_OUT`). 2026-11-29 (beta.81, main 50–98 %): 62–66 % of main's busy time was
  `files:thumbnail` decoding Retina PNGs, because Markdown's `img`/`code` renderers were inline functions
  (a new component type per render) and every streamed token re-mounted every picture in the reply.
  Rules now: Markdown's element renderers are module-level and read options from `MdContext`, never
  inline; `files:thumbnail` answers from `ThumbCache` (path + mtime + size + width, 48 MB LRU) and decodes
  the kept ≤1600 px copy instead of the original when it is current; `worktree:list` runs once per
  project at a time (`coalesce.ts`: callers during a run share one follow-up run). The browser process's
  % in `memory.log` counts every thread (V8 GC workers too); the JS profile shows the main thread only.
- **The click budget** (`e2e/perf/click-perf.spec.ts`, report in `.superagent/keep/click-perf/`): every
  everyday click (sidebar → Conductor, Conductor → an agent, agent → agent, back, Conductor ↔ a chat, the
  Browser / Files / To-do panes, the Closed filter) paints its new view in < 100 ms median and < 250 ms
  worst (`PERF=1 COVE_PERF_DATA=…`; 20 rounds; React commits and the components that started each
  re-render come from a devtools hook; `PERF_CLICK_PROFILE=<dir>` saves renderer and main CPU profiles,
  `PERF_CLICK_PROFILE_RUN=all` one per run). What it took (2026-11-30, opening an agent 458 → ~95 ms):
  `movedSinceSeen` parsed the whole seen-map from localStorage on every call (it runs in store selectors
  and every sidebar row); an opening chat drew nothing until its whole transcript (6-60 MB) came over
  IPC, so it draws the last 40 items first (`chat:load-tail`, read-only on main; `items` and saving
  wait for the whole one); the Conductor list and a desk's Main id are remembered per project and drawn
  at once; `ChatDesk` and `EasyChat` are memoized; the docked agent follows its slot's slide by style,
  not a store update per frame; `messageCount` counts on from the last seq instead of a COUNT over every
  agent's history; `files:list` is async and shared per folder; hot SQL in store.ts is prepared
  once (`stmt`). Keep new per-click work off main and out of render.
- **Resource governor** (`governor.ts`, `heavy-gate.ts`, `shared/heavy-jobs.ts`): an agent's heavy shell
  command (type check, build, test suite, e2e, install, xcodebuild; parsed by `shared/shell-parts.ts`,
  quoted text never counts, named test files and type checks do not wait) takes one of a few slots in the
  PreToolUse hook. **Every number is in `shared/load-policy.ts`** (`LOAD_POLICY`). No limit unless the Mac is
  busy: load ≥ 2.5 × cores until it falls below 1.5 × (a latch in `loadSample`); then "Heavy jobs at once while
  busy" (auto ≈ cores / 9, 2 on 18 cores), 1 at ≥ 4 × (load 89 on 18 cores was the meltdown). Always one Xcode
  build and one e2e run that opens windows (`opensWindow`: --headed/--ui/--debug, COVE_E2E_QUIET=0, cypress
  open) at a time (`kindCaps`; a capped job does not block the queue behind it; "Xcode" includes SwiftPM since 2026-12-02: `swift build|test|run`, `swift package plugin…`, the same through `xcrun [-sdk X]`, and the process scan's `swift-test` / `swiftpm-testing-helper`, ~78 % CPU each in a supercut agent's test run), except while the Mac is idle
  (load < 1 × cores, the gate's `idle` dep: nothing waits, one past a limit per 5 s). A wait is shown on the card
  only after 10 s (`shownWaiting`), and after 2 min the job runs anyway (`late`), 10 min while the Mac is busy
  (`maxWaitBusyMs`); a job held by a one-at-a-time cap (Xcode, e2e) waits the 10 min whenever the Mac is not idle (beta.88 on the user's Mac: five iOS agents each ran "anyway" after 2 min). **Limits that hold** (2026-12-01, popover "6 of 2 in use" at load 55, 11 agents working with a
  cap of 4): two e2e runs at once whatever the load (`kindCaps.e2e`, except idle); between idle and busy gated
  starts are paced one per `warmGapMs` (8 s) so a burst cannot outrun the 1-minute load; heavy work an agent runs
  WITHOUT a slot (a script's xcodebuild, a `node render.mjs` with headless Chrome + ffmpeg) is found in a light `ps`
  of each agent's tree (`shared/untracked-heavy.ts`, ≥ 150 % CPU per kind, every 15 s, only when not idle) and
  counts against the slots and caps; type checks are not counted as "in use" in the popover; slot waits over 10 s
  and late runs are in agents.log (`heavy-gate`). Every agent process runs at nice 5 (`agent-priority.ts`,
  `LOAD_POLICY.agentNice`; children inherit), so the window and the person's apps go first only when cores are
  short. The agent gate (`roomNow`, below) holds for sends too: `conductor_send_to_session` to an idle agent while
  there is no room holds the message like a spawn (`now: true` overrides), keep-going nudges and stall resumes wait for
  `roomFor`, and a spawn held only for room waits up to 45 min (`QUEUE_ROOM_MAX_WAIT_MS`). Released on the command's `tool_result`, turn end, exit, a
  dead hook request, or a 20 min lease;  "Run now" on the card skips; a
  permission prompt gives the slot back while the person decides. Settings → Advanced: "Hold back agents
  when the Mac is busy" and "Heavy jobs at once" (kv `governor`, applied live). The Conductor delays
  keep-going nudges while loaded (10 min at most); its CPU / load / slots numbers are in the agents
  header's Mac status popover (`MacStatus.tsx`); held spawns, Main's load lines and the busy rules are `conductor-load.ts`, which reads the gate
  through `setGateView` (wired in `startGovernor`) and the same `loadSample` (calm in a test run). Claude
  only (Codex and Antigravity get the prompt rule, `RESOURCE_PROMPT`).
- Read-only agents start without a worktree (`shared/copy-plan.ts` `spawnCopyPlan`, `main/lazy-copy.ts`, `lazyCopyBeforeWrite` in copy-on-write.ts): a Conductor spawn with icon research or test whose brief asks for no change, in a project that is one repo, is marked `lazyCopy:<chat>` = wait; its messages run in the project folder (pending-branch flag kept, so the sidebar still shows it as a new chat; Codex gets its copy at once: no hook). Its first write (Edit/Write, or a shell command `writesFiles` says writes, in the checkout) cuts its worktree through `cutChatBranch`, is held back, and the agent is told to work in the copy (absolute paths, `cd` first); after that (`cut`) writes into the shared checkout are redirected until it restarts in the copy. A folder of repos already starts as links (cutRepo on first write).
- Agent folders (`agent-folders.ts`): an install in a copy turns the linked node_modules into a
  copy-on-write clone first (never writes through the link), `npm ci` becomes advice to use install;
  holders get a Time Machine exclusion. Simulators (`sim-idle.ts`): only a conversation's own, 3 min after
  its turn, never one nobody owns or another conversation shares mid-turn, nothing while Simulator.app is open.
- Compacting the stores (`storage-compact.ts`): Settings → Advanced asks, the app restarts, and
  `runPendingCompact` VACUUMs with the system `/usr/bin/sqlite3` before anything opens the stores.
- **No scroll-driven animations** (2026-12-21, "superagent sometimes get incredibly slow": the window at 87-95 % of a
  core and 1.9 GB after 3 h, the Mac idle). Profiling the live window from outside: `sample <renderer pid>` plus
  Electron's own dSYM (`electron-v<ver>-darwin-arm64-dsym.zip`, `atos -l <framework load address>`; script in
  `.superagent/slow-renderer/symbolize.py`). The main thread was 100 % busy in frames that walked Blink's scroll
  timelines (`LocalFrame::UpdateScrollSnapshotClients`, `ScrollSnapshotTimeline::UpdateSnapshotInternal`,
  `UpdateAnimationTiming`, `NeedsAnimationTimingUpdate`). The agents list's bottom fade was `animation-timeline:
  scroll(self)` (5337f04f) and each card's wire fade `view()`; their timelines piled up as Conductors mounted and went.
  Both are now set by one scroll listener, `lib/list-fade.ts` (`--fade-b` on the list; `--wire-o` +
  `data-wire-fade` on the cards inside the band under the pinned source, applied as `filter: opacity()`);
  `list-fade.test.ts` fails on any `scroll()` / `view()` timeline, `e2e/conductor-list-fade-real.spec.ts` checks both
  fades on real data. Measured (`e2e/perf/renderer-cpu-perf.spec.ts`, `-g timelines`, PERF=1 RCPU_AB=1 RCPU_VISIBLE=1,
  COVE_PERF_DATA): after 60 Conductor switches the window 49 % → 6-18 %, a forced frame 0.71 → 0.08-0.24 ms. A quiet
  run's window never paints: RCPU_VISIBLE shows it fully transparent, click-through and on top, and tell the page it
  has focus (`app:focus`), or `lib/sight.ts` pauses loops and holds them. `pausedByUs` there now drops animations of
  removed elements (it kept 46,779 detached nodes alive while the window was behind another app).
- **A test's window is never on the person's screen, however faint** (2026-12-25, "theres a weird ghosting here?": a
  sharp, very pale second message box and another project's ask card over supercut's Conductor). Not the app: a perf
  spec's window, really shown so it draws, on top of everything at `setOpacity(0.02)` with a data copy's opencrew in it
  (the ghost darkened the picture by at most 5 of 255, and ran past the edge of the chat). `main/quiet.ts` now makes any window
  a quiet run shows fully transparent and click-through whatever the spec asks for; at 0 it still counts as on screen
  and draws. Moving it off screen does not work: macOS keeps 83 points of it. Tests `e2e/quiet-window-unseen.spec.ts`;
  `e2e/switch-leaves-nothing-real.spec.ts` (COVE_PERF_DATA) checks the app itself leaves nothing of the last chat with
  animations frozen and the Mac loaded. A build from before this still shows its window as the spec asks: use 0.
- **Work the restarts did again** (2026-12-25, "Performance is still a problem in general"): held orders
  (`conductor.held:`) were sent again to finished and closed agents after every restart since 18 Dec (one nine
  times), each a full turn. The window mirrors localStorage into `kv` and writes its copy back at start; the key
  was not in `shared/kv-owned.ts`. **Any key only main writes must be main-owned there** (all of `conductor.` is
  now). `held-orders.ts` drops a held row already sent or whose agent is closed. Test in the real app:
  `e2e/conductor-held-restart.spec.ts` (`E2E_MAIN=<build>/main/index.js` runs another build).
- **A missing conversation is not retried** (`model-recovery.ts`): "No conversation found" starts a new one
  once. Before, four agents' CLIs were started every 30 s for 41 hours; that path logs no `start` line. With
  nothing to answer, a process that dies at every start stops after five tries.
- **Simulator boots** (2026-12-25): each boot makes 22 of its programs ask fseventsd for the whole disk's
  history. On the old fseventsd (10 days up, 7 to 11 GB, a full core) that added load for minutes; on a fresh
  one five boots cost 2 to 16 % for a minute and no memory, so boots alone do not explain the 11 GB. One idle
  simulator (two with 16 GB free) stays on for the next agent for ten minutes (`main/sim-warm.ts`), with 8 GB free, outside the cap of
  one unless the Mac is busy: 108 boots in four days of real calls would have been 69.
- **Nothing synchronous over many files in main** (2026-12-25): the junk scan (`disk-sweep-rules.ts`) held it
  0.5 to 0.9 s every ten minutes; a reply's pictures 0.2 to 0.3 s (now `sips`, a process of its own,
  `shown-images.ts` `keepShownImageAside`). A chat's last messages live in `shared/tail-cache.ts` (`EventTails`):
  appended to, not thrown away and read again at each new message.
- **A loop we paused must not be revived on a hidden element (2026-12-25).** `lib/sight.ts` pauses loops when the
  window is away. If the project is switched meanwhile (`display: none`), Chromium ends them (`playState` idle), and
  `play()` then starts them on an element with no box: the whole window drew 126 frames a second for good. Skip idle
  ones; CSS starts them itself when shown. To find one: `document.getAnimations()` running with
  `checkVisibility()` false.
- **Git reads start in a worker (`main/git-read.ts`, `execGit`), 2026-12-25.** Starting a process holds the thread
  that does it; the looks at agents' copies held main 4 to 5 s out of 36 s. New read-only git calls in main use
  `execGit`; its list of read commands decides, anything that writes is started directly as before.
- **No whole-list read of agents' histories in one go.** After a start `readAheadSessions` reads them one agent at a
  time. Ask "has any" with the highest seq, never `COUNT(*)`; read a project-wide thing once per sweep, not per agent.
- **Clicks: read everything, then write, and never measure in a MutationObserver (2026-12-25, "clicks took 110-330 ms,
  one open agent to another 1.2-1.5 s").** With a Conductor's full list on screen one layout costs 20 to 60 ms, and
  each click paid for two to four: `lib/wire-snap.ts` wrote `--snap-x` and read again, `lib/list-fade.ts` alternated
  per card, `--tree-h` was set on the whole tree (every card inherits it), and `overlay-guard.ts` measured the panes in
  its observer, between React's commit and the other effects. Now reads come first, spine values sit on `.cd-spine`,
  and the guard looks in the next frame, before it is drawn. The agent-to-agent pause was `files:thumbnail`: every
  picture in the replies decoded and encoded twice in main; `main/thumbnail.ts` has `sips` do it (three at a time;
  nativeImage only as fallback). `e2e/perf/click-perf.spec.ts` with PERF_CLICK_PROFILE shows who forces a layout.
- **The opened agent's chat is moved by hand during the slide** (`SessionInspector.tsx` `useDock`): the store hears only
  the end. The half-second check compares with where the desk is drawn too, not only with the store: with no frames
  during the slide (window behind another app) it stayed 28 px beside its card. Test `e2e/dock-frames-stop.spec.ts`.
- **Reads that go through every conversation run in a thread** (2026-12-25, win hunt). Statistics (`getDashboard`),
  storage by project, the chat search and `chatsMentioning` live in `main/store-reads.ts` and are asked through
  `store-reader.ts` (`readStore`): a worker with a read-only connection, let go after a minute, the same read in
  main when it dies or was never built. They held main for 1.1 to 1.9 s (search 0.2 s), now 3 to 111 ms
  in most runs. Not a cold start: the first Statistics after one still stalls main about 0.34 s (311 to 418 ms, review), and
  a loaded Mac gave single stalls up to 0.54 s. A new read
  over all of `chat_events` or `chat_data` goes into `READS` there. `e2e/store-reads-real.spec.ts` (COVE_PERF_DATA,
  READS_OUT, COVE_APP_OUT) measures how long main stands still.
- **A background build's slot ends with the build** (`shared/bg-ends.ts`, `heavy-gate.ts` `taskEnded`): it was kept until
  the agent's turn ended or its 20 minute lease ran out, 15 minutes on average, with others waiting.
- **Kept message pictures are tidied once per 400** (`companion/attachments.ts` PRUNE_SLACK): at its cap the folder's
  4,000 files were looked up for every picture an agent saw.
- **The old transcripts are counted once** (`main/old-counts.ts`, 2026-12-25). Statistics takes only counts and times
  from `chat_data` (230 MB), kept in `chat_counts`. Triggers in the store give a transcript a new `rev` on every
  insert, change and delete; counts are kept and used only for the `rev` they were made from. Change what
  `countTranscript` counts: raise `COUNT_RULES`. Change a trigger or the table: give it a new name. The set-up is all or
  nothing and may fail (a full disk): the app opens and Statistics counts directly. Test `main/old-counts-full-disk.test.ts`.
  The thread may only read, so it hands new counts to main, which keeps them. The events are read in one walk instead of three. Tests `main/old-counts.test.ts`; times: `store-reads-real.spec.ts`
  with READS_FIRST=1.
- **A beachball names itself: `stall-trace` in memory.log** (2026-12-27, "sometimes hangs with the rainbow spinner").
  `stall main=` says only that main stood still; `main/stall-watch.ts` looks from a worker WHILE it does (V8's inspector,
  `connectToMainThread`) and writes the function main was in. Read those lines first. `COVE_STALL_TRACE_MS=150` in a test
  run catches the small ones too. macOS `sample` on the app cannot name our JavaScript, and its first run stops the
  app for seconds itself: do not count a stall that began with it.
- **What was said is indexed** (`chat_events_said`, `chat_events_words` in store.ts, 2026-12-27). One `COUNT` over a long
  chat read all its tool rows: 0.9 to 3.2 s with the file out of the Mac's cache, and every chat is counted again each
  30 to 60 minutes. A query on `kind` must repeat the index's condition word for word (`WORDS`, `SAID`), or SQLite does
  not use it; `store-words-index.test.ts` checks the plans. Measure store reads cold: on a fresh `cp -c` clone.
- **The disk sweep runs in full every ten minutes while under 15 % of the disk is free**, not once a day. Whatever it
  does on main is a hang with a rhythm: read async, and `breathe()` between looks.
- **A chat scrolls without a leap** (2026-12-30, "why does the scrolling so bad"). A reply with pictures that came back
  near the view started small and grew 471 px, and @tanstack/virtual skips its correction for a known row while
  scrolling up: the text leapt that far in one frame. And every streamed word read the whole transcript again (35 to
  437 ms on real chats, now 1 to 9). Both fixed, see CLAUDE.md "Chat scrolling". Measure with
  `e2e/perf/scroll-perf.spec.ts` (SCROLL_PROFILE=1 names what held the page and the main process) and judge by
  element, not by row index: indexes shift. The specs draw offscreen (`e2e/offscreen.cjs`, no window on the Mac, 60 frames a
  second), and the measure itself is tested (`src/shared/scroll-judge.test.ts`): it once called an empty view full. Wheel input passes through the main process, so its stalls delay scrolling.
