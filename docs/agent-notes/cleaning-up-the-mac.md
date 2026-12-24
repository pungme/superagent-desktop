# Cleaning up the Mac: simulators, memory, caches, the clean-up agent (2026-12-24)

"is superagent aware of ram and storage and automatically find and clean them up the one that is not used anymore etc?",
"it should from time to time spin up agents to clean up stuff", "it should happen automatically or ask user first". The
sweep missed the biggest things: shared simulators (20 to 60 GB each), an emulator that ran 11 h, one app's 45 GB cache.

**Never test this against the real home or real devices.** A test run (`COVE_USER_DATA`) measures and deletes only in
`COVE_E2E_CLEAN_HOME`, which must be inside the temp folder, or nowhere (`cleanHome()`); it never looks at processes.

- **Simulators** (`shared/sim-trim.ts` rules, `main/sim-trim.ts`, `trimSimulators` in sim-cleanup.ts): a grown device holds
  rendered wallpaper previews (`PRBPosterExtensionDataStore`, `SnapshotCache.cachedb`) and system logs. Only those go,
  only from a device that is off, unclaimed, named by no process, ours, and over 8 GB (4 GB when the disk is low or Clean
  now), judged again right before. Moved to `~/Library/Caches/SuperAgent/sim-trash`, then deleted. Not yet tried on a
  real device: that iOS starts normally and renders them again.
- **Memory** (`serviceStops` in idle-sweep.ts, `shared/big-procs.ts`): Firestore-style emulators and what they started go
  after 30 quiet minutes (10 when memory is short) when nothing outside the group is connected and their agent is not
  working. Nobody on record: only from `.superagent` / `.worktrees`. A Main's session is open in the project folder for
  good, so from there only a WORKING chat keeps them (`workingFolders`). A very large process of a working agent is never
  stopped: the agent and its Conductor are told its size and what started it.
- **Biggest things left** (`shared/big-items.ts`, `main/big-caches.ts`, `main/disk-biggest.ts`, `DiskBiggest.tsx`): measured
  after Clean now or when 6 h old, shown in Settings → Advanced, named in the low-disk notice. Other apps' caches have a
  Delete; `cacheRefusal` judges again at the click (place, links, git, open files, written to in the last 10 min).
- **The clean-up agent**: `shared/cleanup-agent.ts` (when, words, prompt), `main/cleanup-agent-core.ts` (what its tools
  accept), `main/cleanup-tools.ts` (its own tool server, five tools, only while a run is open), `main/cleanup-agent.ts`
  (wiring, card, answers), `CleanupCard.tsx`. `considerCleanupAgent` runs after each sweep round and needs a reason (disk
  low, memory short, or 5 GB new), 24 h since the last run, a calm Mac for "new", and the person's mode (kv
  `cleanup.mode`: auto / ask / off; unset = the card asks which, nothing starts). Haiku through
  `runClaudeRoutine(opts, only)`: no built-in tool, no other server, no settings; a run that lists any other tool is
  killed. It names only ids of this run, never a path or pid. `may: 'clear'` comes from `provable()` (package managers'
  downloads, marked caches in agents' folders, a day unused) or the idle rules, checked again before each delete.
  Everything else becomes ONE question with the code's names and sizes. No account or a failed run: the code works the
  same tools. A skip counts 7 days unless 20 GB more.
- Left out on purpose: Xcode's shared ModuleCache (clearing part of it can break an incremental build). Not on the phone.
- Opt-in checks: `main/cleanup-agent-live.test.ts` (CLEANUP_LIVE=1, a real Haiku run on a made-up list),
  `main/cleanup-dry-run.test.ts` (CLEANUP_DRY_RUN=<clone>, read-only list for this Mac), `e2e/cleanup-agent-real.spec.ts`
  (COVE_PERF_DATA, CLEANUP_SHOTS).
