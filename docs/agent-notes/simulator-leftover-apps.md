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
- **Between two agents** (`afterRelease`): at most one app, and never one of the next agent or of anyone in line
  (`simWaiters`), runners included. Another agent's app must have been there five minutes. A real app whose agent is not
  known waits for a quiet device; an old runner of nobody's goes. While a pane still shows the device, runners only.
- Whose an app is: `SimAppCleanup.tenants` collects everyone who claimed the device since the last look; an app that was
  not there at that look is theirs. In memory only: after a restart of Superagent what is found first is nobody's.

So on a day with agents always waiting, old runners go one per handover, and real apps from before go at the first five
quiet minutes. Replay of the real iPad's list (29 user apps, 39 system apps): 15 runners at handovers, the 14 builds
when quiet, no system app touched.

## In use

`unused` in `sim-cleanup.ts`: device list, Simulator.app, Device Hub, `xctest`, and last the running processes, so a job
that started meanwhile is seen. `xcodeMayUse` judges an Xcode job by the device it names; one that names none, or gives a
name, counts for every device. A running UI test runner is `…/CoreSimulator/Devices/<UDID>/…/XUITests-Runner.app/…`:
only the bundle id ends in `.xctrunner`, the folder does not. Any look that fails counts as in use.

## Handing over

- The device is held for the first in line while the app goes (`granting` in `sim-handoff.ts`). `waitForSimulator` gives
  up the place in line only once the device is really that agent's.
- `grant` is the hand-over itself; `afterRelease` only puts the clean-up in front of it. **When the joined test runs
  (#810, `covers`) are on main too, `simWaiters` must also return `covers` of the line and of the promise**: agents
  covered by a joined run leave the line, may come back to it, and their apps must stay.
- 15 seconds of looking at most (`HANDOFF_LOOK_MS`), then the device goes on and nothing more is sent. An uninstall that
  was sent is awaited: 10 seconds, plus 5 to see whether the app is gone.
- An uninstall that failed or timed out may still finish later. Unless the app is confirmed gone, the device is fenced
  (kv `sim.appCleanupUncertain`, saved before each uninstall): installs, launches and tests there are refused
  (`commandDrives`; reading files, git, unit tests and builds go on). The way out is one call, **`sim_boot` with the
  UDID: Superagent restarts the device itself**. A restart from a shell alone does not lift the fence.

## Tests

`sim-app-cleanup-core`, `sim-app-busy`, `sim-app-queue`, `sim-app-handoff`, `sim-app-command`, `sim-created` (main) and
`shared/sim-commands.test.ts`. All use a fake simctl. The replay is opt-in: `SIM_APP_REPLAY=<folder with ipad-apps.json>`.
Not proven anywhere: a real uninstall, how long it takes, and what CoreSimulator does after a timeout.
