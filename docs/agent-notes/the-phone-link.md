# The phone link (companion)

`src/main/companion/` (relay client, one `ClientConn` per phone, `log.ts` events), iOS `Connection.swift`.

- **A link of ours replaced under a phone** (2026-12-01, "sometimes the iPhone doesn't connect"): sleep,
  a network change and `kick()` on wake / unlock redial the relay while it may still hold our old link;
  the relay keeps the phones and announces them (`open`) right after our `ok`. They pinned the old
  link's salt and drop every frame of the new one, so they sat on "Live" with nothing answered for up
  to a minute, while what they sent still ran here. Now: opens within `RESUMED_WINDOW_MS` (300 ms) of
  `ok` are `resumed`; one that speaks with anything but `hello` is closed at once, one silent for
  3 s too (index.ts), so the phone reconnects (old builds too). A fresh phone may send its presence
  `req` before `hello`: only resumed ones get the rule. The phone also reconnects at once on a sealed
  frame it cannot open while connected (iOS `framesFromAnotherLinkOfTheMacReconnectAtOnce`).
- **The relay throws away what comes too fast** (2026-12-24): one Mac and its phones share 100 messages a second (200
  at once) and 2 MB a second, and neither end is told. 600 events sent at once: 211 arrived. `relay-pacer.ts` keeps
  the Mac under it (80 a second, at most 60 on their way, 20 a second left for the phones); everything after `auth`
  goes through it, so never `ws.send` past it. A catch-up hands over events only while fewer than 20 wait, so an answer
  is not stuck behind it. Price: 600 events take about 6 s. Faster needs several events in one frame, which the phone
  must learn first (a hello cap). Tests: `relay-pacer.test.ts`, `relay-catch-up.test.ts` (no relay repo needed).
  Streaming text goes out joined, a chat's every 100 ms and all chats and phones together at most 30 frames a second
  (one frame per piece starved a catch-up beside it); it waits rather than being dropped, goes out before the next
  live event, and is held while its own chat is caught up. How far the relay
  is, the pacer asks with WebSocket's own numbered ping (`ws.ping`), never with `{"t":"ping"}`: that one's answer has
  no number, and the self-hosted relay throws it away like any message. Lost ones left the Mac slow until it redialled,
  and cleared ones let too much out after long stalls. Both relay hosts return the number (tried locally).
- One device row whose key will not open no longer blocks every phone (`allDeviceKeys` skips it), and
  a throw while handling a frame closes that connection instead of leaving the phone waiting.
- `<userData>/companion.log`: relay up/down and why, wake/unlock redials, phones attached, welcomed,
  refused, asked to reconnect, left. Never a token, secret or message.
- Tests: `companion/e2e.test.ts` (a stand-in Mac takes the link, ours takes it back), `devices.test.ts`.
  Real phone by hand: `e2e/phone-relink-real.spec.ts` (COVE_PERF_DATA, RELINK_DIR; a local relay and
  a proxy that keeps the Mac's old socket open as a sleeping Mac leaves it; commands wake / restart /
  cut / quit in RELINK_DIR/cmd; pair the simulator with RELINK_DIR/link.txt via `simctl pbcopy`).
- A test instance (COVE_USER_DATA) never shuts simulators down on quit: on a copy of the real stores
  it carried the live agents' simulator owners and turned their devices off (`shutDownSimulatorsOnQuit`).
- **Approving a phone** (2026-12-22): the question is "Is this the code on your phone?", the code is the biggest
  thing beside it (Settings and setting up), the button says "The codes match", and in setting up Return does not
  press it (`clickOnly`). The six digits come from the QR's secret, so every phone that read that QR shows the SAME
  code: comparing cannot tell two phones apart. So a second, different device id on one code pairs neither
  (`offerPairing`, `state().conflict`, "Two phones used that code…"); before, it silently replaced the first on
  screen. A phone whose connection goes takes its offer back. Limit: someone who read the QR and is the ONLY phone to
  answer shows the right code; the name and your own phone not pairing are the only signs.
- The token check is `timingSafeEqual` on the hashes; a damaged hash is no match, never a throw (`devices-token.test.ts`).
- **Rotation is half built**: the Mac side (`beginRekey` / `commitRekey`) runs only for a phone whose hello has the
  `rekey` cap, and no iOS build sends it. An unused phone stays paired until removed: the 90-day sign-out (`9b5b2938`, in stable 2.1.25 on) was switched
  off on 2026-12-22 (the person: "Switch it off for now"); do not bring it back before iOS has rotation. Before iOS sends `rekey`:
  `beginRekey` must drop `nextKeyCache` (a second offer is stored but the first one's keys stay cached, which would
  lock the phone out), and pushes are sealed with the current secret only.
- Settings → Phone on real stores: `e2e/phone-pairing-real.spec.ts` (COVE_PERF_DATA, PAIR_SHOTS).

## The same Wi-Fi (direct link, 2026-12-23)

`direct-server.ts` (the listener), `direct-crypto.ts` (the handshake, twin `DirectCrypto.swift`),
`phone-link.ts` (what a `ClientConn` needs of either way); iOS `DirectTransport.swift` and the
"same Wi-Fi" extension in `Connection.swift`. No relay change and no new pairing.

- **How a phone finds the Mac.** Hello caps include `direct` → the Mac sends `{t:'direct', v, port, hosts}`
  over the link that is up, and again when its addresses change. No Bonjour on purpose: it would announce
  the Mac to a public Wi-Fi and needs the Local Network permission on both ends. The phone tries an address
  only when it is private and inside its own `en*` subnet, so iOS asks for Local Network only there.
- **When it listens** (`directWanted`): the switch in Settings → Phone is on (`companion.direct.on`, on by
  default; its IPC is main-window only), Mac only, the relay link wanted (a phone is paired), and a paired
  phone has said the cap (`companion.direct.phones`; a hello without it takes the
  phone off again, so the iOS share sheet, which speaks as the same phone, must say it too). Private IPv4 of `en*` only (no VPN, VM bridge, public
  address, IPv6); a caller outside that subnet is hung up on. The port is kept (`companion.direct.port`).
- **Handshake**: 64 bytes each way, X25519 under a key made from the pairing secret, then the ordinary
  sealed frames behind a 4-byte length. Keys are per connection, unlike the relay path, whose fixed keys
  let whoever recorded a connection replay it. A stranger gets no byte, and neither does a played-back first
  message: its tag carries a 5-minute time step (one step off is allowed; a clock further off means the relay)
  and each is taken once (`UsedHellos`). That memory is empty after an app restart, so one recorded minutes
  before can get one 64-byte answer that opens nothing. The rest of the app hears of a caller (`open`, a log
  line, a `ClientConn`) only once a sealed frame opened and the phone is still listed with that same secret;
  `recheck()` cuts one removed between handshake and hello. Nothing goes out or is acted on
  before a right `hello` (`ClientConn.authenticated`), and it must be the first frame. `Opener(gapless)`:
  a missing frame ends it. A version bump goes in `DIRECT_VERSION` and `directVersion`: the other one
  stays on the relay.
- **Limits**: 3 s to a right hello, 16 waiting callers (4 per address), first frame 4 KB, then 2 MB.
  Somebody on the network can fill the waiting room; the phone then stays on the relay.
- **Moving** (iOS): relay → direct is tried beside the link in use and happens at the Mac's welcome; the
  relay socket stays only for the answers still owed on it. It waits while a reply streams into an open
  chat, while remote control is on (both belong to one connection) and while a sent message has no answer (the
  next would overtake it). Direct → relay is immediate, the
  usual reconnect: a cut send goes again under its id, chats catch up from their seq. A remote-control
  session does not survive that, as with any drop. Failures back off 5 s to 10 min; a refused permission
  is tried again only when the app comes to the front.
- **Removing a phone** (`revokePhone`) destroys the socket: what was still queued for it is not sent.
- A lost relay link must drop only relay phones (`relay.on('disconnected')`).
- Nothing is paced here: `PhoneLink.queued` (what `relay-pacer.ts` holds back) is always 0 on this link, so catch-ups
  and streaming text never wait on the relay's allowance.
- The remote-control `Governor` is paced for 3 MB/s there (250 kB/s through the relay).
- macOS: accepting TCP needs no Local Network permission (Apple TN3179). The application firewall, when on,
  allows signed downloaded apps by default; with "Block all incoming" the phone stays on the relay.
- Not done: IPv6-only networks, Windows, a Mac on a VPN that captures the local network (relay in each case).
- Tests: `direct-link.test.ts`, `e2e.test.ts` ("same Wi-Fi"), iOS `DirectLinkTests`; numbers:
  `scripts/phone-link-bench.mjs <relay url | direct>` (`WIFI_RTT_MS`).

## No message over 1 MB (2026-12-28)

`today.get` sent every open card of every board whole (808 cards, 1.2 MB). The self-hosted relay closes the Mac's link on
a message over 1,048,576 characters (1009). The Cloudflare worker takes up to 32 MiB from the Mac, but the iPhone's
`URLSessionWebSocketTask` is left at its default `maximumMessageSize` of 1 MiB and fails with "Message too long": also there
the link drops, the phone reconnects, asks again (Today asks every 15 s), and says the Mac is offline. The same-Wi-Fi link
takes 8 MB and hid it.

- `today-cards.ts`: title, project, chat; the texts empty (shipped apps need every field), at most 40 a board, and a line
  "19 more, 59 in all: see this project's Todo list" as the last card of a board that was cut (id `more:<project>`; ticking or
  handing it is refused in words).
- `board-cards.ts`: a Todo list goes whole while it fits. The list of a folder holding other projects has all their cards
  (1.5 MB): its long texts are cut, those of Done cards first, and say so. The phone saves a card's WHOLE text, and two
  phones (or two sends) can hold two cuts, so the line itself says which: a count and a code over text and cut. A save gets
  the rest of ITS send back in the line's place (words typed after the line stay after it), or is refused. Without the line
  it is refused while THAT phone holds a cut text (kv `companion.boardCuts.<device>`, ended only by sending that phone the
  whole text). An older cut copy can still be on its screen after that (two lists on an iPad, a lost answer), so the places
  its last three copies were cut stay noted: a save that has the words before one and nothing of what follows is refused. A save over `CARD_BODY_MAX` (shared/card-limits.ts) is refused too: the store
  would cut the end off without a word.
- `fit-frame.ts`, called for every frame in `ClientConn.write`: over 1,000,000 sealed characters (8 MB on the same Wi-Fi)
  an answer becomes an error in words, an event's texts are cut (its number must arrive), streaming text is split, a chat
  list loses its previews and then its oldest chats (`fitChats`, called before the session notes what the phone holds, or a
  chat left out would never arrive), anything else is not sent. Each is a line in `companion.log`.
  `RelayClient.send` refuses what still gets past it.
- Growing, not over yet (real data, sealed): chat list and welcome 398 KB, Conductor memory 428 KB, one Conductor 364 KB.
- Tests: `fit-frame.test.ts`, `today-cards.test.ts`, `board-cards.test.ts`, `e2e.test.ts` ("thousands of long cards"); every
  answer's size on real data: `e2e/phone-frame-sizes-real.spec.ts` (COVE_PERF_DATA, SIZES_OUT).

## The relay is closed for the day (2026-12-25)

Close code 4413 (`CLOSE_QUOTA` in relay-client.ts): the Mac waits instead of redialling every 30 s. `quotaWaitMs`: right after midnight UTC, or a look every half hour (a plan bought elsewhere, a clock that differs), every minute for 20 minutes after Plus checkout opens. Wake and unlock (`kick()`) do not cut it short; Reconnect in Settings (`kick(true)`) does. Tests: `companion/relay-quota.test.ts` (a stand-in socket).

## Deleting a chat with changes that were not kept (2026-12-26)

`chat.delete` took the chat's copy of the project with it and said nothing. The rule is on the Mac now
(`companion/chat-delete.ts`, `machine.conductor: 16`): `changes: 'ask'` deletes only when there is nothing to lose, else
answers `unkept`; `'keep'` runs `mergeCopy` first and deletes only when that worked (`notKept` says why not, in the
window's words, `shared/keep-words.ts`); `'throw'` deletes. Without `changes` (an older phone) such a chat is refused in words.
"Cannot tell" is not "nothing": `unkeptWork` / `worktreeUnkept` answer `unknown` when git fails, where `copyStatus` says
clean, and an unknown copy is never merged from (git would answer for the project around it and commit there).
A Mac below 16 ignores `changes` and deletes, so the phone warns before it sends anything, whatever its chat list says (`ChangesQuestion.mustWarn`).
Before the copy goes, without Throw away: the agent and all it runs has exited (`chat-stop.ts` `stopAndWait`, 7 s, else
nothing is deleted); messages for the chat are held (`whileDeleting` / `deleteSettled`) and go on if it stays; the copy is
judged again after the merge (`copyUnchanged`: HEAD is the merged commit, nothing new); ignored files are saved to
`.superagent/from-agents` as the Conductor's clean-up does, never what can be rebuilt.
That folder holds a `.gitignore` of `*` (`ignoreFromAgents`), written before anything is saved: `.git/info/exclude` can be missing.
A repo inside the copy is refused by name before any commit (`strandedRepos`, reason `nested`): git keeps a pointer, not its
files. A submodule is fine while its edits, commits and branches are on its remote; its git folder goes with the worktree.
Both are in `mergeWorktree`, so the window's Keep and the Conductor's merge have them too (`late`: it landed, more came).
Tests: `chat-stop.test.ts`, `companion/chat-delete.test.ts` (real repos), `companion/e2e.test.ts`, iOS `ChatDeleteTests`, `ChatDeleteUITests`.
Not covered: `app_delete_chat` (its approval says the changes go), and the window itself, which still uses `copyStatus`.
- **Project panels on the phone** (2026-12-27, `packages.panels` 1, `companion/panels-rpc.ts`): editing a file, contacts,
  card pictures, starting a simulator. `phone-files.ts`: a save names the version it opened (`rev`: the real
  path and the bytes, hashed) and writes nothing when the file is another by now, or the same text in another place (the
  chat's copy was cleared: the path then means the project's own file). `panels.contactSave` takes a `key` per sheet: the
  same one again (its answer got lost) makes no second contact or note (`saveAgain`, kept in kv `phone.contactSaves`); paths are resolved (links too) and must stay in the project, never `.git`.
- **A page in the person's own browser on the phone** (`main/agent-page.ts`): only a tab an agent's tool ran on, only on
  the site it was working on, never during a sealed sign-in, looked at again after the picture was taken. The pane may
  show a tab of the person's (`adoptTab`), so never take the picture from the pane. Look only: `browser.open` / `nav` /
  `input` are refused. A page on another site is the agent's only when its step opened it or the page asked for it during
  or just after its step (`agentActs`, `Page.frameRequestedNavigation`); an address the person types never is. Phones without the hello cap `agent-page` hear of no page there. `ClientConn.send` also drops `browser`
  and `simulator` frames of incognito chats, which used to go out.

## Deleting and merging from the phone (2026-12-27, review of #684)

`companion/chat-changes.ts` (Keep, Throw away, a branch's Merge and Delete) never acts on a guess: every git answer it
builds on is checked for its exit code, and a failed one is said (`unknown` + `refused`), never read as "nothing". Who
works in a folder is `companion/chat-folders.ts`: real paths (links, capitals), folders above and below each other
(`sharesFolder`), and running programs (`runsIn`, lsof). Before a folder goes: `saveIgnoredFiles`, then looked at again,
then `rescueSuperagent`. The splits (`cove.splits`) are written by the window and by main: `isSharedKey` makes the saved
value win when a window starts, and `shared/split-merge.ts` joins a change made on both sides.
Tests: `companion/chat-changes-review.test.ts` (the review's cases A to M), `shared/split-merge.test.ts`.

**Which branch may be moved** (2026-12-27, re-review: a copy whose agent had run `git checkout main` had `main` rewound).
`createWorktree` notes the branch a copy was made with and the commit it started at (`superagent-branch` in the
worktree's gitdir, `main/copy-branch.ts`; null when the branch was there before); the app's renames go along, and a
`git branch -m` is followed in git's log. Keep and Throw away ask `notItsBranch` for every part before anything else;
a copy without the note passes only when git's log says branch and copy were made together. Unsure = refused.
Nothing lands while the project folder is half way through a merge, or on a base that another folder has checked out
(`cannotLand`: moving that ref makes the other folder undo the work). A copy another chat is in too is refused, idle or
not. In a folder of repos `companion/loose-work.ts` reads what lies beside the repos file by file: a repository in it, at
any depth, stops Throw away. `ignoredOf` and `saveSuperagents` (close-guard-core.ts) go into submodules.
The phone's Keep and Merge put `.superagent/` in the project's `info/exclude` first (`keepOutOfCommit`); the Mac's own Keep
(`mergeWorktree`, `git add -A`) does not yet, and still commits one git does not ignore.
Tests: `companion/chat-changes-rereview.test.ts` (cases N to T2).

## This Mac's settings from the phone (2026-12-27, "i should be able to do everzthing from ipad or ios man")

`mac.*` (`MacSettingsMethod` in shared/companion-protocol.ts; `companion/mac-settings-rpc.ts` loads
`companion/mac-settings.ts`): notifications, calendar, routines, account order, lid and battery, busy-Mac limits, a waiting
update, statistics, skills, connections (status only: no address, token or error text). Shown by the phone at
`machine.packages.macSettings` >= 1.

- The two notification switches live in kv `notify.done` / `notify.needsYou` (`main/notify-prefs.ts`), not in the window's
  localStorage any more. A change from the phone sends `mac-settings:changed`; Settings re-reads.
- The phone never makes the Mac open a password dialog: turning the lid setting on without its sudoers rule is refused
  with `LID_AT_THE_MAC`. Turning it off removes that rule, so the phone warns first.
- An add carries the phone's `key` (a repeat adds nothing twice); an edit carries `base` (updatedAt) and is refused
  `gone` when the Mac's copy changed since.
- An event's colour from the phone is hex, or the stored one unchanged (an agent may have written "blue"). Titles and
  notes are cut like the Mac's own, never refused for length.
- `mac.update` also counts running routines and incognito chats (a number only), which a restart ends; the phone's
  question names them.
- Stand-ins for a test run (COVE_USER_DATA only): `COVE_E2E_LID=1`, `COVE_E2E_FAKE_UPDATE=<version>` (installing only
  writes `fake-install.txt` in the data folder).
- Tests: `companion/mac-settings-rpc.test.ts`; iOS `MacSettingsTests`, and `MacSettingsWalkUITests` (opt-in, against a paired test Mac).

**Looking for an update from the phone** (2026-12-30, `mac.updateCheck`, `macSettings` level 2; main/updater.ts).
One check at a time. electron-updater never gives up on a silent server under Electron (its time limit waits for a
`socket` event), so ours does: 60 s for a check, 5 min without progress for a download, then the requests are ended
(`RecoveringUpdateExecutor.abortAll`, which keeps a request past its early `close`), the download cancelled and the
library's own promise dropped. On a Mac "ready" (phone, window, forced exit) means Squirrel's native
`update-downloaded`, not electron-updater's event, which only says the file is there. One install however many confirm.

## Running a Conductor from the phone (2026-12-28, "ios should be able to do everything the desktop can do")
`companion/agents-rpc.ts`, `packages.agents` 1: `agents.details` (last report whole up to 400 KB, else `reportCut`; steps;
commits not on main), `agents.moveAccount` (one agent, or all on a used-up account; one that is working or was moved a moment ago is not stuck, so its message is
not sent twice), `agents.pullMain` (fast-forward only,
its refusal in words from `pullProblem`; never over a file git ignores, and not while a chat is mid-turn in that checkout,
`workingIn`), `agents.chats` (what a Conductor could take over), and the Auto-allow list (see
auto-allow-and-the-injection-check.md). Filters and the Queued section are worked out on the phone from `conductor.get`.
Sizes on real data: `e2e/phone-frame-sizes-real.spec.ts` (`AGENTS_DUMP` keeps what the phone got). Run it inside a
`sandbox-exec` profile that denies writes outside the clone, with `SIZES_GUARDED=1`: the copy's agents point at real folders.

## A chat on the phone, all of it (2026-12-28, `packages.history` 1, `companion/history-rpc.ts`)

- **Older messages**: `history.before {chatId, before}` hands out the log backwards, at most 400 events and 330 KB
  sealed a page (1,301 pages of a real store: the largest 323 KB; a chat of 50,110 events read to its first). Each page is
  seen through the same `PhoneQuiet` as live events, opened with the message its first events belong to, so hidden
  wake-ups stay hidden across a page's edge.
- **Pins and Edit live in the saved conversation** (`transcripts.sqlite`, `transcript-marks.ts` in the persistence
  worker), not in the event log. The two have different ids for the same message: matched by id, else by its words and
  which one of those it is counted from the end. Each change bumps the revision; `chat:marked` tells an open window,
  which applies it to its own items (`applyMarks`), or its next save would write the old ones back.
- **Edit & resend** (`history.editResend`): refuses while a turn runs, when the message is not the person's last, or
  when the saved copy has moved on. It cuts once per `localId` (kv `chatCuts:<chatId>`), logs a `cut {from, to}` event
  and sends through `sendToChat`. The Mac can send in the chat while the worker cuts, so **the cut has an end**: `to` is
  the log's end at the check. A message logged by the time the worker writes makes it refuse; a later one stays in the
  log, on the phone (`Transcript.cut`) and in the window (`shared/chat-marks.ts` ends at the next message written). The log is never renumbered: a phone hides what the cut covers, older pages come with it
  hidden, and `sentLog` leaves it out, or the removed message was "put back" as a lost one. The agent's own memory is not
  rewound, the same as Edit in the window. An Edit made in the WINDOW still logs no cut: phones keep showing the old
  messages.
- **Only the app itself may ask**: `history.*` is refused in session.ts (`isHistoryMethod`, `fullPhone`) on the share
  sheet's `send-only` link and before the hello.
- **`{t:'history', chatId}`** goes to every phone when a chat's pins or its Until done change (`chat-history-bus.ts`; the
  window says so after it saved a pin): a chat on screen asks for both again.
- iOS: `ReadBack.swift`, `TurnWindow.between`. The list only grows at its top, a turn keeps its name as its beginning
  arrives, and at most 40,000 characters' worth of rows is laid out: reading up, the NEWEST rows go.
- Tests: `history-rpc.test.ts`, `history-gate.test.ts`, `transcript-marks.test.ts`, `chat-marks.test.ts`;
  `e2e/phone-history-window.spec.ts` (an open window, both sides sending at once; `HISTORY_ROUNDS`), `e2e/phone-frame-sizes-real.spec.ts` with
  `SIZES_ONLY=history`; iOS `HistoryPackageTests`, `HistoryUITests`, `GlideUITests`.

## The Live Activity's summary (`companion/work-activity.ts`)

- `WorkFacts.more` is for the taller card: projects, questions and permissions, since when, who finished last. Only counts and
  times. `more.rows` (three at most, with agent titles) goes ONLY to a phone that registered with `titles: true`, and
  `activity.facts` says them only for the same flag. Turned off, the card is told at once. `forPhone` is the one gate.
- `WorkSpans` keeps "since" from look to look; a pause under `settleMs` is no end. It dates only what it saw: after
  `blindMs` without a look (no card up, the Mac slept, a restart) it forgets everything, and a time nobody knows is left out.
- "Finished last" is an agent that is ready or done, or an ordinary chat whose turn ended by itself (`finishedAt` in
  conductor-tools), asked `settleMs` after it left the list. Waiting for CI, put off, stopped, closed, an error or a limit is not.
- `projects` counts only where somebody works now; who waits elsewhere is not "at work" there.
- `rest` goes along only when nothing runs and nobody asks: how many agents wait, `checks` when every one of them waits for CI or a
  review (`waitsForChecks`; the reason itself never leaves the Mac), and `finished` (ms) only when the last work was seen to finish.
  The phone says "Finished" for that alone, else "Nothing running". The Conductor's own turn does not count over an agent's end.
  `finishedAt` is unchanged: it is what an older phone reads.
- `mac` is the computer itself as of `at`: `{ battery?: { percent, pluggedIn } }`, `{}` for a Mac with none. Its presence lets the card say
  "Mac online" until `until`, so the last word on a card (`end`) leaves it out: nobody corrects that card any more. One reader:
  `battery.ts`, looked at every minute while a phone is connected or shows a card; a reading older than 2.5 minutes is not sent.
- ONE list for "needs you" (2027-01-01: a card said "10 agents need you" and "5 questions"). `needsPerson` gives every open decision with its kind and
  time, `countWork` adds the prompts of ordinary chats (a key's or a login's also when its turn is over: `approvals.staying()`; never an incognito chat's), and `needsYou`, `questions`, `permissions`, `signIns` and `asked` all come from that list
  (`WorkNeed[]`). The smaller number had been only agents whose state is "needs you"; the Conductor's own questions, a second request of one agent
  and questions of agents marked Waiting or Done were in the larger one only. `questions` and `permissions` are left out when a sign-in is among them.
  `activity.needs` gives the phone the list itself when the person taps the card. `working` leaves the Conductors out, as the app's counts do,
  unless nothing else runs.
- `more.finished` `{n, from}`: who finished, each once: in the last hour while something runs, since the watch began when nothing does. Never a reason to
  push (`toldOf`), because it changes by itself. Fixture `work-activity-words.json`.
- `mac.cpu` (2027-01-01, "live activity should show cpu usage pls"): whole percent, all cores together, the average of the half minute before `at`
  (`companion/cpu.ts`, the kernel's counters through `os.cpus()`, no process; looked at every 5 s while a card is up, a start is due or an open
  app asked within 90 s). Only while something runs, sealed like the rest, and **never a reason to push**: with the app closed it is as old as the
  last push, four minutes at most while the link holds; after ten minutes the card drops it. Left out after a sleep until two looks exist, on the
  last word of a card, on a start push and when the Mac leaves. Fixture `work-activity-cpu.json`; tests `cpu.test.ts`, `work-activity.test.ts`.
- A percent never causes a push. The charger in or out, and 20 % without it (`LOW_BATTERY`, the same number as on the phone), cause one each, at
  most one a minute, at priority 5 (no budget at Apple). The level goes along with the 4-minute heartbeat anyway.
- How late a dead Mac is noticed: `freshMs`, ten minutes after its last news, when iOS turns the card to "Mac offline" by itself. Sleep and quit are said at once.
  Two heartbeats (4:00 to 4:20 apart) fit into that, so one lost push does not turn it; under nine minutes one would. Sooner would need the relay to push when the Mac's link drops.
- With `more` a blob is padded to 1 KB, so its length does not tell one agent from forty. Apple allows 4 KB in all.
- An older phone ignores `more`; an older Mac never sends it. Both then show the small card.
- `WorkFacts.by` is for the card's project icons: up to four `{ id, n, q }` (at work, waiting), who waits first, then the
  busiest, and `more` for the rest. They add up to the card's two numbers; `''` is chats outside any project. Ids and counts only, never
  a name or a picture: those are the phone's own. Of a change in it alone only the steps (`d`, `t`; `stepsOf`) are news: one push a
  minute at most, priority 5. Its CPU (`c`), and the order of the list, send nothing. Fixture `work-activity-projects.json`.
- Shared fixture: `work-activity-more.json` (superagent-ios has a copy).

### A card that starts while the app is closed (`workActivity: 2`)

- iOS lets an app start a card only while it is open. `activity.standby` {token, env, id, key, card?, hold?} gives the Mac ActivityKit's
  push-to-start token and a key the phone made beforehand; kept sealed under `companion.workActivityStart`. `startPush` sends ONE start when
  something has run for `settleMs`, no card is known, and the app is not on that phone's screen. Then `activity.register` follows as for any card.
- A start push carries the card's attributes in the clear: only the key's `id` and a time. NEVER the key, the Mac's id or a word of the work, also
  not in the alert (Apple wants one; it has no sound).
- `card`: a card may be there whose address is not known (a start nobody answered, or one the app started just before it was left). No
  other start until the phone speaks or `unheardMs` (12 h: eight until iOS ends it, four on the Lock Screen). After a force quit iOS is
  reported not to wake the app, so such a card is never followed: it says "Last seen" after ten minutes, and `mac` is left out so that it
  does not say "Mac offline".
- `hold` is the `since` of work whose card was swiped away: no push for it. The Mac does not hear of a swipe while the app is closed.
  After a restart `since` is new, so a hold from before it counts by time: `holdMs` (two hours) from when the Mac first heard of it, for any work.
- A phone that has not spoken for `standbyMs` (three days; a card it takes over counts as speaking) is dropped, token and key: it may have
  removed this Mac while the Mac was off. The price: no card by push for somebody who did not open the app for three days.
- `revokePhone` drops token and keys at once (`workActivityRevoked`); a phone that is not paired gets no place.
- A start that left up to `lostMs` before a new relay link is sent once more, after the usual gap. Never a third time.
- Times in the future (the clock was ahead and set back) are cut to now (`tidy`); a `quiet` beyond the gap is dropped.
- An end after eight hours with work still running takes the card off at once and the next start follows `againMs` later.
- Starts are `startGapMs` apart: iOS has an undocumented budget for them. The relay does not say what Apple answered, so a start is not repeated.
- `activity.forget` {all: true} (the switch is off, the Mac was removed) drops the token and the key too. Without `all` only the card.
- `startDue` is asked every 5 s and counts nothing; the count runs only when a start could go.
- Shared fixture: `work-activity-start.json`.
