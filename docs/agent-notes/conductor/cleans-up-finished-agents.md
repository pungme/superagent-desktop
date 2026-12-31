# Conductor (experimental, 2.1.3-beta.47): Cleans up finished agents

- **Cleans up finished agents** (`shared/conductor-cleanup.ts` the rules, `main/conductor-cleanup-core.ts` the work with no Electron, `main/conductor-cleanup.ts` the wiring, `components/ConductorCleanup.tsx`). Two layers, both per Mac. FAST (`conductor.folderCleanup`: off / now / 30m default / 1d): a CLOSED agent's worktree folder and branch go once safe; the agent (chat, summary, ticket) stays, its `cwd` is cleared and `markPendingBranch` set, so its next message cuts a fresh folder from main (`setChatCutProbe` → `freshFolderCut` tells Main). An open Done agent keeps its warm folder (`folderTakes`, 2026-12-01: a follow-up in a fresh copy rebuilt everything cold); only the person's Clean up now (and the slow layer) takes it, and before its next message a kept copy that is clean, on a branch and fully in the up-to-date main is fast-forwarded to it (`main/warm-copy.ts`, `fastForwardDecision`, `git merge --ff-only`, called in companion/rpc.ts `sendToChatOnce`). A moved folder keeps its conversation: before a `--resume` the transcript is cloned to the new folder's `~/.claude/projects/<key>` (`transcript-carry.ts`). SLOW (`conductor.cleanupDays`: Off/7/14/30 default/60/90): records of agents closed (or Done and idle) longer than that are deleted after one history line goes to Main's memory; the first time it asks in the Conductor view (Clean up now / Keep everything / Change days). Safety (`judgeWorktree`, every doubt refuses): never the project's folder, a link, a path outside its own project's `.worktrees`, a folder a process works in (one `lsof -d cwd` per run) or whose agent runs, uncommitted/untracked work, ignored files that are not rebuildable (`unsavedIgnored`: a `.env` stays, `node_modules`/build output may go), commits not in main/origin/main/the recorded base (ancestor or `git cherry`), a folder another chat uses. Judged again right before each removal; removal only through chat-copy's `removeCopy`. A real `.superagent` in a copy is moved to `<project>/.superagent/from-agents/<copy>/` first (`rescueSuperagent`); if that fails nothing is removed. Agents that never had a copy (project folder) are never touched and not reported. Kept ones show "kept: unsaved work / unmerged work" on the card and once in a banner (Review / Discard / Keep). "Folders" line in Settings → Agents with a dry run (the panel only shows the count, in the Mac status popover). Jobs: never at launch. Slow: looked at every 30 min from 30 min after launch, runs at most once a day (kv `conductor.cleanupLastRun`) and only when the Mac has been idle 10 min and is not busy (`scanDecision`: load over 1.5 × cores or a heavy job running). Fast: every 30 min from 10 min after launch and poked on close / turn end, skipped while busy. **Sizes are never part of a decision and never walked by a scheduled run or the Folders line** (that `du` over every worktree of every project, node_modules and all, pushed the Mac's load to 135 on 2026-11-29): only the dry runs the person opens measure, one folder at a time, `nice -n 19 du` skipping node_modules / build output / .git (`sizeCommand`), 15 s timeout, cached a day, not while busy. Children (git, lsof, du) are tracked and killed on quit (`cleanup-children.ts`). **Test instances never run it** (`cleanupMode`): COVE_PERF_DATA or any test flag (COVE_USER_DATA, COVE_E2E_*, VITEST…) turns it off entirely, every entry point and the IPC (no size, no removal, no git, no database); its own e2e (`COVE_E2E_CLEANUP`, unpackaged, never with COVE_PERF_DATA) is a sandbox that only looks at folders under the temp directory (`allowPath`). Every removal and refusal is logged with pid and mode in `<userData>/conductor-cleanup.log`. Tests for the gates: `shared/conductor-cleanup-gate.test.ts`, `main/conductor-cleanup.test.ts`, `main/cleanup-children.test.ts` (also: no `du` anywhere but `sizeCommand` and Settings → Storage's userData). `conductor-tools` reaches it through `setCleanupProbes` (no import: unit tests mock the store). Phone: optional `removesInDays` / `keptReason` / `folderGone` on sessions; removed agents just disappear. **The countdown on Closed** (2026-12-03, "in closed maybe we show auto delete in x days"): every closed card says when it goes or why it stays, from the cleanup's own rule (`cardInfo`: the same skips as `candidates`, pinned included; `deletesAt` = the moment `isDue` turns true; `cleanupRule` reads `first`, so before the person's first OK a due agent reads "waits for your OK", never "deletes soon"). Words: `deletesLabel` (calendar days: today / tomorrow / in N days / soon) and `closedRuleLine` in shared/conductor-cleanup.ts; the line on top of Closed ("Closed agents are deleted after 30 days (asks first) · Change", "Kept until you delete them · Turn on" when Off) links to Settings → Conductor and scrolls to the setting (`lib/settings-focus.ts`). Off: no word on any closed card. **Never silent while it is on** (2026-12-04: the whole Closed list read blank in 2.1.3 because a slim closed row folds row 2 away, where the word lived; the DOM held it, the spec only read the DOM): a slim closed row keeps row 2 open for the word and the meta (`.cr.slim.closed` in agent-cards.css), the spec now checks the word is really on screen, and a pinned agent, one the person kept and one working in the project folder say "kept: pinned / you chose to keep it / works in your project folder" instead of nothing (`cardInfo`). Its element is `.cr-gone` (`.cr-del` is the card's trash button). `ConductorState.cleanupDays` / `cleanupAsks` carry the rule to the window and the phone (iOS `ConductorCleanupWords.swift`, same words; its harness takes `CONDUCTOR_CLEANUP_DAYS` / `_ASKS`). Real data: `e2e/conductor-closed-countdown-real.spec.ts` (COVE_PERF_DATA on a clone, COUNTDOWN_SHOTS, COUNTDOWN_TAG, COUNTDOWN_DUMP for the iOS harness, COVE_APP_OUT for an old build). Tests: `shared/conductor-cleanup.test.ts`, `main/conductor-cleanup-core.test.ts` (real temp repos, every refusal, fake-clock schedule), `e2e/conductor-cleanup.spec.ts`.

## Automatic worktree cleanup (2026-12-22, "Superagent should have automatic worktree clean")

The disk filled up: ~150 orphan worktrees in opencrew (77 GB) and open Done agents' folders were never removed. Now:
- An open **Done** agent's folder goes once it has been idle `DONE_IDLE_MS` (24 h), or `DONE_SEEN_IDLE_MS` (6 h) when the
  person looked at it after it finished (`conductorSeenAt`); `folderTakes` / `doneIdleEnough` in shared/conductor-cleanup.ts.
  Strict verdict: clean and (on main OR every commit pushed to a remote, `isPushed`); its **branch is kept**
  (`removeCopy(..., { keepBranch: true })`). Next message cuts a fresh folder as before (`detached` → pending branch).
- The orphan sweep (folder-sweep-core) also accepts pushed work, keeps the branch, and runs `git worktree prune` in
  every repo of every project (`pruneRepos`).
- disk-sweep.ts runs `worktreeSweep` (conductor-cleanup.ts) in the daily, low-disk and Clean now sweeps; on low disk it
  does not wait for a calm Mac. Log lines in conductor-cleanup.log and `[disk-sweep] … removed N worktree folders, freed X GB`.
- What is kept for work is listed in Settings → Advanced ("N worktrees kept: unsaved work", `keptWorktrees`, `disk-kept`).
- `stub-reaper.ts`: the `cwdsInUse` probe first ends orphaned e2e stub agents (ppid 1, ≥1 h, `node <temp>/…/claude|codex|agy`).
  516 of them (2.4 GB RAM) sat in real worktrees and made every folder look "in use".
- Tests: shared/conductor-cleanup.test.ts, main/conductor-cleanup-core.test.ts, main/folder-sweep-core.test.ts,
  main/stub-reaper.test.ts; real data e2e/worktree-kept-real.spec.ts (COVE_PERF_DATA, WT_SHOTS).

## Cleanup says nothing in the Conductor chat (2026-12-22, "This message is so confusing man")

Every cleanup pass posted "Freed the folder of 1 finished agent…", "#N … got a fresh folder…", "Cleaned up N old
worktrees…" / "Kept N folders…" into the Conductor's chat (898 lines across projects; two passes two minutes apart
read as one line twice on the phone). Now `sayInMain` and `postLines` only write conductor-cleanup.log. Lines already
stored (assistant events with id `cleanup-…`, `shared/housekeeping-event.ts`) go to the phone as `{kind:'housekeeping'}`
(`clipForPhone`; the iPhone skips unknown kinds, numbering stays gap-free) and are left out of `tailChatEvents` /
`tailChatTexts`. Tests: shared/housekeeping-event.test.ts, companion/log.test.ts, e2e/conductor-cleanup.spec.ts;
real data e2e/conductor-housekeeping-real.spec.ts (COVE_PERF_DATA, HK_PROJECT, HK_SHOTS).

## A folder another chat works in is never removed (2026-12-28, data loss)

Deleting a chat (window, phone, `app_delete_chat`, a branch row) took its worktree with `--force` though a second chat
worked in it, unsaved files included; the clean-up only looked for the same spelling, and not at agents going in the same run.
- **One check, `folderUse` (`main/folder-use.ts`)**: any other chat (open, closed, archived, incognito) in the folder, inside
  it or above it; paths as the disk spells them (links, slashes, capitals). A chat in the project's own folder does not
  hold its `.worktrees`. Anything it cannot read = `unknown` = the folder stays.
- **One way to remove**: `removeCopy` (chat-copy.ts) asks it again right before each git call; `removeWorktree` demands `mayGo`.
  Name the chats that go in `leaving`: left out, they all hold the folder. Never call `git worktree remove` elsewhere
  (`shrinkCopy`, which swaps an untouched worktree for a link, asks `folderUse` itself, last).
- **Words** (`shared/folder-stays.ts`): say `stays` / `copyStays` before and after a delete. A shared copy asks no Keep /
  Throw away, since nothing is lost; only the conversation goes. The phone's rule is in `companion/chat-delete.ts`.
- Tests: `main/shared-copy-delete.test.ts` (each way, real store and git), the last blocks of conductor-cleanup-core,
  conductor-bulk-delete-core and close-paths-picked, `e2e/shared-copy-delete.spec.ts` (SHARED_SHOTS).

After the review (2026-12-29): a path whose drive or share is gone (Windows) is compared as written, it no longer keeps
every folder, unless it names a folder like this copy's (a drive letter mapped to a share: `mayBeSame`, `unknown`). A delete
dialog says the folder stays when the Mac cannot tell (`useUnknown`); an answer of `unknown` logs the chat and path once (`[folder-use]`). A chat that arrives while a copy of
several repos is going finds every repo: the ones already gone are links to the project's own again, and
`partlyGoneWords` says which. Conductor merges and closes say `ALL_ADDED` when another chat's edits came along;
`chat.delete` and `conductor.merge` answer the phone with `stays` (the iPhone does not show it yet).
Tests: `main/folder-use-windows.test.ts`, `shared-copy-delete.test.ts`, `close-paths-picked.test.ts`.

**"Its folder stays" is a promise (2026-12-31, review of e97130e3).** Two open agents in one folder, deleted together, were
both told it stays, and the second delete took it. So the words travel with the delete as `folderStays` (`BulkItem`,
`TriageItem`, `deleteChatFully`, `removeChat`, `worktree:merge`, `chat:delete`): then only the conversation goes, even if
the other chat is gone by then. The Conductor's comes from main's own plan and check (`saidToStay`, `onStays` ->
`applyBulk`'s `keepFolder`), never from a window. "Could not be read / checked" (`dirty` or `merged` null) stays too. New
words that say a folder stays must set it. A repo git refuses to remove (locked) keeps its copy of several repos.
Tests: `main/promise-folder-stays*.test.ts`, `folder-use-mac-drives.test.ts`.
- **Still there after a delete that said nothing** (review of 1fedd16b): `removeAndSay` answers `gitRefusedWords` ("Its folder
  stays: git would not remove it.") when nobody holds the folder; `applyBulk` lists such folders in `BulkResult.stays`, and the
  flow puts words on the `done` event (`note`: the toast, the phone, the Conductor's line) for whoever was not told before.
- **iPhone, still to do** (superagent-ios `Protocol/BulkDelete.swift`): the question's items now carry `hasFolder` and
  `folderStays` ('shared' | 'unknown' | 'other'), the check's items `folderStays`, the `done` event `note`. An older Mac sends
  none of them: then keep today's `intro`. With them, an agent whose plan or check item has `folderStays` counts as staying:
  one agent: "Its chat and its folder go. Anything worth keeping is saved first." or "Its chat goes. No folder is removed.";
  several: "Their chats and leftover folders go, except a folder another chat works in and one the Mac could not check.
  Anything worth keeping is saved first." (only the parts that apply: `foldersThatStay`). Show `note` after the result.
