# Leftover simulator apps go by themselves

The person, 2026-12-30: "superagent should automatcally remove all leftover apps" (the shared iPad's home screen was
full of agents' builds and test runners). No setting and no question. Runs at startup and every 15 seconds, and between
two agents. It never boots a device for it.

## Which devices

Booted pool devices (the three names of `shared/sim-pool.ts`, each name only once) that **Superagent made itself**:
`madeSims()` in `main/sim-created.ts`, kv `sim.made`. `sim.created` is not enough: it also holds devices the pool
adopted and renamed, which may have been the person's. An adopted device is never cleaned.

`sim.made` is written from 2026-12-31 on. Two older devices are listed in `PROVEN_MADE`, each on evidence, and count only
while `sim.created` holds them too:

| Device | UDID starts | Folder made | Proof |
| --- | --- | --- | --- |
| iPad Pro 11-inch (M5) | D3ACAEA0 | 2026-12-07 14:14 | our own tool's answer to an agent at 14:16: "newly created, so nothing is installed on it yet" |
| iPhone 17 | D1FB28F1 | 2026-12-07 14:19 | the same answer at 14:22 |

(Both have another device type than their name says, because `chooseSimulator` creates with the type of the device that
was taken. That alone proves nothing: a renamed device looks the same.)

**The iPhone Duo (426F0C68) is not cleaned**: made 2026-09-29, in neither record. Only the person can say that it is
shared; the question is open. Never add a device on its name, its owner or its waiting line.

## Which apps

- Only `ApplicationType = User` with a matching bundle id, never `com.apple.*`. Anything unclear stays.
- **On a device nobody uses, shows or waits for**: test runners (`*.xctrunner`) at once; other apps when both the device
  has been quiet and the app itself has been there for five minutes. An app without a known container stays.
- **Between two agents** (`afterRelease`): at most one app. Another agent's app must have been there five minutes. A real
  app whose agent is not known for certain waits for a quiet device. While a pane still shows the device, runners only.
- **In both cases an app stays while any agent it may belong to is next, in line, or active** (`appOwnerActive` in
  `sim-cleanup.ts`): in a turn, a tool or background work running, in any simulator's line, or its saved state is
  `waiting`, `needs-you` or `ready`. An ordinary chat saves no state, and an `idle` or `later` agent may have stopped on a
  question: they count for a day after their last turn. Not known, or Superagent started less than five minutes ago
  (agents are being resumed): active. `done`, closed and deleted never count.
- Whose an app is: `SimAppCleanup.tenants` collects everyone who claimed the device since the last look; an app that was
  not there at that look is theirs (`sure`). On the very first look, when nobody claimed the device, or when its saved entry
  is broken, it may be of anyone who had it, is in line, or is active at all at that moment (`activeAppOwners`),
  **and could have installed it** (`couldInstall`): it began before the app's folder was made and had a turn since, with an
  hour to spare on both sides. A chat's start is the earlier of its first message and its first row in
  `chat_events` (`appOwnerSpans`: an edited first message gets a new time); not known, so it counts, without both, for a
  cleared chat and one that seems to begin after a chat made later. Whoever is in a turn, wants a simulator or is on record as having had the device since the
  last look always counts. "Began before" is held against the folder's last change, not its making: a newer build may have
  been put into the same folder. When who is active
  cannot be told, the look decides and saves nothing. Kept in kv `sim.appOwners`, so a restart of Superagent forgets nothing;
  who had the device stays in the record until a look has its answer.
- The very first look at a handover takes no runner while somebody else waits.

So what was there before this version stays until all its possible owners are done, closed or silent for a day at the same
moment. Measured on the data of 2026-12-31 00:02 with 132 active agents: 21 to 23 possible owners for an app installed on 21
December, 28 to 32 for 26 and 27 December, 28 to 52 for 28 and 29 December, 42 to 74 for 30 December. A chat used every day can
be one of them, so there is no date by which the old ones are gone. After that old runners go one per handover and real apps at the first five quiet minutes. Replay of the real iPad's list (29 user apps, 39
system apps, no agent active): 15 runners at handovers, the 14 builds when quiet, no system app touched.

## In use

`unused` in `sim-cleanup.ts`: device list, Simulator.app, Device Hub, `xctest`, and last the running processes, so a job
that started meanwhile is seen. `xcodeMayUse` judges an Xcode job by the device it names; one that names none, or gives a
name, counts for every device. A running UI test runner is `…/CoreSimulator/Devices/<UDID>/…/XUITests-Runner.app/…`:
only the bundle id ends in `.xctrunner`, the folder does not. Any look that fails counts as in use.

## Handing over

- The device is held for the first in line while the app goes (`granting` in `sim-handoff.ts`). `waitForSimulator` gives
  up the place in line only once the device is really that agent's.
- `grant` is the hand-over itself; `afterRelease` only puts the clean-up in front of it.
- **Joining with the joined test runs (#810, checked against `db1ee847`)**: git merges the two without a conflict, but
  one line is needed. Covered agents leave the line until the results are in, and their apps must stay, so `simWants` in
  `sim-handoff.ts` must also list `runs` (sim-joined.ts, which #810 keeps until the run is reported or given up):
  `...runs.all().flatMap((r) => [r.by, ...r.covers.map((c) => c.chatId)].map((chatId) => ({ udid: r.udid, chatId })))`.
  `sim-app-joined.test.ts` sleeps until `sim-joined.ts` exists and then fails without that line. Delete this item then.
- 15 seconds of looking at most (`HANDOFF_LOOK_MS`), then the device goes on and nothing more is sent. An uninstall that
  was sent is awaited: 10 seconds, plus 5 to see whether the app is gone.
- An uninstall that failed or timed out may still finish later. Unless the app is confirmed gone, the device is fenced
  (kv `sim.appCleanupUncertain`, saved before each uninstall): installs, launches and tests there are refused
  (`deviceCommand`: also behind `timeout`, `nice`, `xcrun --sdk`, `bundle exec`; reading files, git, unit tests, plain
  builds, screenshots and a UDID in a text go on). A script or runner that does not say what it does (`./ios-run.sh`,
  `npx expo run:ios`, `flutter run`, `npm run ios`, `yarn detox test`) is refused once per command with the reason, then
  let through; so is one that only gets a file named after the UDID (`shasum <UDID>.zip`). Not seen: a script whose name does not say it (`./run`, `just ios`, `python3 tools/run_app.py`). The way out is one call, **`sim_boot` with the
  UDID, without `share`: Superagent restarts the device itself**. With `share` it restarts only when no other agent has
  the device, and says so otherwise. A restart from a shell alone does not lift the fence.

## Tests

`sim-app-cleanup-core`, `sim-app-busy`, `sim-app-queue`, `sim-app-handoff`, `sim-app-command`,
`sim-app-active`, `sim-app-owners`, `sim-guard-fenced`, `sim-app-joined`, `sim-created` (main) and
`shared/sim-commands.test.ts`. All use a fake simctl. The replay is opt-in: `SIM_APP_REPLAY=<folder with ipad-apps.json>`.
Not proven anywhere: a real uninstall, how long it takes, and what CoreSimulator does after a timeout.
