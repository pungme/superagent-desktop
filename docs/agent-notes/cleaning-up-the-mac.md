# Cleaning up the Mac: simulators, memory, caches, the clean-up agent (2026-12-24)

"is superagent aware of ram and storage and automatically find and clean them up the one that is not used anymore etc?",
"it should from time to time spin up agents to clean up stuff", "it should happen automatically or ask user first". The
sweep missed the biggest things: shared simulators (20 to 60 GB each), an emulator that ran 11 h, one app's 45 GB cache.

**Never test this against the real home or real devices.** A test run (`COVE_USER_DATA`) measures and deletes only in
`COVE_E2E_CLEAN_HOME`, which must be inside the temp folder, or nowhere (`cleanHome()`); it never looks at processes.

- **Never cleared or offered** (review of 2026-12-24): `CACHEDIR.TAG` alone proves nothing (this repo's `.superagent` could
  carry one), so in a project a cache needs the tag AND a build folder's name (`buildFolder`: `.build`, `target`,
  `.pytest_cache`…), never `.superagent`, `.worktrees` or a worktree itself. A git repository anywhere inside refuses it
  (so a Swift `.build` with package checkouts always stays), a bare one too (HEAD, objects and refs side by side; package
  managers' own caches may hold those). **A project's build folder is never
  cleared by itself, only asked about** (2026-12-25): a file written by hand may be in it, nothing tells that from the
  build's own output, and such a file never goes without asking; the card and Settings say it goes too. Nothing in the folder of an agent that is not done or closed
  (`shared/held-folders.ts`, `main/held-folders.ts`; the project folder only while its chat works; the project's shared
  `.superagent` while any of its agents works). "Recently changed" looks
  all the way down (`lookInside`: 10 min for the person's click, 24 h for the agent).
- **lsof**: run it with `LC_ALL=en_US.UTF-8`, or "Café" comes out as `Caf\xc3\xa9` and matches no path. Characters it does not
  print even then (joined emoji, U+200B, emoji newer than its tables) come as `\xHH` and are read back (`openUnder`). Cut off, failed, or
  without our own pid in it = unknown = nothing is deleted (`openFiles`). The same for ports and connections in
  agent-reclaim.ts (`lsof`, `Judged.unknown`): nothing is stopped or offered on that look.
- **Simulators** (`shared/sim-trim.ts` rules, `main/sim-trim.ts`, `main/sim-cleanup.ts`): a grown device holds rendered
  wallpaper previews (`PRBPosterExtensionDataStore`, `SnapshotCache.cachedb`) and system logs; only those go, moved to
  `~/Library/Caches/SuperAgent/sim-trash` first. Each path must really be where it seems, so no link is
  followed out of the device. The shared ones are nearly always on, so waiting for "off" cleared nothing:
  a device of 8 GB or more is cleared right after the shutdown at the end of a turn, before its claim is let go
  (`releaseAtTurnEnd`). Only the looks and the move happen under the claim; the deleting comes after. The claim is then
  dropped only if this agent is still idle, did not use the device since, and nobody else is on it (review 2: a waiting
  agent took it during the clear and lost it again). `main/sim-gate.ts` keeps starts and the move apart: every start in the
  app goes through `starting`, an agent's `simctl boot` is announced by the hook (`aboutToStart`); **a new place that boots
  a device must use it**. A boot typed in Terminal is seen only by its process or the device's state. And one that is on with nobody holding it is a row on the card, "Switch off and clear the X
  simulator" (`simulatorsToAsk`, `switchOffAndClear`, judged again at the yes). One outside the pool's names (iPhone 17
  Pro) goes only through that row. Not yet tried on a real device: that iOS starts normally and renders them again.
- **The switch**: clearing simulators needs the mode Automatic or Ask me first (`main/cleanup-mode.ts`); Off or not chosen
  yet = none, Clean now included. With Ask me first these still go without a question; the card and Settings say so. Rules older than the clean-up agent keep their own switch.
  Idle emulators are stopped whatever the mode, no ask (the person, 2026-12-24: "Yes, always stop them").
- **Memory** (`serviceStops` in idle-sweep.ts, `shared/big-procs.ts`): Firestore-style emulators and what they started go
  after 30 quiet minutes (10 when memory is short), never at a turn end, when idle or at Done (`spare` in
  agent-reclaim-core.ts; closing the agent does take them), when nothing outside the group is connected and their agent is not
  working. Working includes waiting between turns on a background task (`ownerWorking`). Dev servers: also 30 / 10 min, and
  never while a page is open on one (a connection, or a page in our own browser: `openPorts`). Nobody on record: only from
  `.superagent` / `.worktrees`. A Main's session is open in the project folder for good, so from there only a WORKING chat
  keeps them (`workingFolders`). A very large process of a working agent is never stopped: the agent and its Conductor are
  told its size and what started it.
- **Biggest things left** (`shared/big-items.ts`, `main/big-caches.ts`, `main/disk-biggest.ts`, `DiskBiggest.tsx`): measured
  after Clean now or when 6 h old, shown in Settings → Advanced, named in the low-disk notice. Other apps' caches have a
  Delete; `cacheRefusal` judges again at the click.
- **The clean-up agent**: `shared/cleanup-agent.ts` (when, words, prompt), `main/cleanup-agent-core.ts` (what its tools
  accept), `main/cleanup-tools.ts` (its own tool server, five tools, only while a run is open), `main/cleanup-agent.ts`
  (wiring, card, answers), `CleanupCard.tsx`. `considerCleanupAgent` runs after each sweep round and needs a reason (disk
  low, memory short, or 5 GB new), 24 h since the last run, a calm Mac for every reason (only a critically low disk goes ahead anyway), and the person's mode (kv
  `cleanup.mode`: auto / ask / off; unset = the card asks which, nothing starts). Haiku through
  `runClaudeRoutine(opts, only)`: no built-in tool, no other server, no settings; a run that lists any other tool is
  killed. It names only ids of this run, never a path or pid. `may: 'clear'` comes from `provable()` (package managers'
  downloads, a day unused) or the idle rules, checked again before each delete.
  Everything else becomes ONE question with the code's names and sizes. No account or a failed run: the code works the
  same tools. A skip counts 7 days unless 20 GB more.
- Both cards are fenced from agents working this window (`data-agent-off`, `.clean-card` in lib/agent-guard.ts): the yes is
  the person's. The app test asserts it.
- Left out on purpose: Xcode's shared ModuleCache (clearing part of it can break an incremental build). The three questions are on the phones too
  (conductor/the-mac-s-questions-on-the-phone.md).
- Opt-in checks: `main/cleanup-agent-live.test.ts` (CLEANUP_LIVE=1, a real Haiku run on a made-up list),
  `main/cleanup-dry-run.test.ts` (CLEANUP_DRY_RUN=<clone>, read-only list for this Mac), `e2e/cleanup-agent-real.spec.ts`
  (COVE_PERF_DATA, CLEANUP_SHOTS).
