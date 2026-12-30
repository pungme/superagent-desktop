# Automatically remove leftover simulator apps

Enabled at startup and every 15 seconds, independently of the disk-cleanup setting. It never boots a
simulator just to clean it. Existing installations are covered too: a release or a later natural boot
is seen by the next pass. Queued handovers also offer a protected one-app maintenance window (below).

## Exact rule

- Only the three canonical shared pool devices: iPhone 17, iPad Pro 11-inch (M5), iPhone Duo. Their
  UDIDs must be in Superagent's persisted `sim.created` record, and each name must be unambiguous.
  A familiar name alone never establishes ownership. Unknown/ambiguous ownership is logged and kept.
- Only while already booted. No device erase/deletion, real-device commands, project files or builds.
- The ordinary idle sweep keeps everything while any chat owns or shows the device, or anyone
  queues/waits for it (including reserved handoffs). The protected handover exception below permits
  waiting agents but never an owner, active viewer or test. Also keep everything while Simulator/Device Hub, an Xcode build/test or a command
  that might use the device is detected. Failed probes count as in use.
- Only entries explicitly marked `ApplicationType = User` with a matching bundle identifier qualify.
  Always retain Apple's `com.apple.*` apps and system apps. Unknown metadata stays, with a log line.
- On an unused device, test runners ending in `.xctrunner` qualify immediately. Other user apps qualify
  after five minutes continuously observed unused. A claim/request restarts that grace period,
  preserving a returning agent's setup. Restarting Superagent also restarts the grace period.
- Different bundle IDs are separate apps: all obsolete copies qualify. There is no guess based on
  display name or filesystem path, and no need to have observed their original installation.

## Handoff and timeout

Person's decision, 2026-12-30: safety wins. An incoming agent may wait for the ONE uninstall already
in flight, never the whole sweep. The synchronous claim gate refuses ownership during that lease;
the async tool/handoff/shell paths wait for it. A queued handover also holds ownership during its
bounded fresh inventory and one-app maintenance pass. The ownership and waiting-line check is repeated
synchronously immediately before dispatch. A request stops all subsequent uninstalls.

Uninstall timeout: **10 seconds**. This is a conservative allowance, not a measured uninstall latency.
Read-only real iPad `listapps` calls on this busy Mac took 0.128–0.183 seconds. No real uninstall was
allowed for this task, so uninstall latency and actual CoreSimulator late-completion behavior remain
unmeasured. Inventory subprocesses have a 5-second limit each (simctl and in-memory plutil conversion).
On failure, the bounded reread/conversion can add up to 10 seconds to the handoff's wait.

An error/timeout is NOT cancellation. Re-read the inventory before releasing the lease. If the target
is confirmed absent, installation can resume, but no more cleanup runs until a confirmed restart.
If it is present or the read cannot settle it, the device is handed over with this note:

> Simulator app cleanup did not finish reliably. Your app may need installing again. Cleanup is paused
> until this simulator restarts; restart it before installing or testing a new build.

For an unsettled removal, managed install/test tools and shell hooks refuse new installs until a
successful new boot, so a late old uninstall cannot race a newly installed app. Inspection and restart
remain available. An "already booted" response does not clear the fence. A direct shell boot that is
not observed by the main-process boot gate conservatively leaves the fence in place; use sim_boot after
shutdown to confirm the new boot. This does not claim to control arbitrary external shell commands
that bypass Superagent's tools/hooks.

Before every uninstall, `sim.appCleanupUncertain` is persisted. A crash or restart therefore retains
the fence; persistence failure prevents dispatch. Restart resets the fence only after a successful
boot call through `starting`. No background callback can dispatch another removal after handover.

## Code and proof

- Rule/lease: `main/sim-app-cleanup-core.ts`; subprocess adapter: `main/sim-app-command.ts`.
- Wiring: `sim-cleanup.ts`, `sim-app-activity.ts`, `sim-owners.ts`, `sim-handoff.ts`, `sim-gate.ts`,
  `sim-guard.ts`, `mcp.ts` and pane ownership notification in `simulator.ts`.
- Targeted tests: core, command, handoff, replay, and existing ownership/gate/guard/line/target/trim tests.
- Real inventory replay: `SIM_APP_REPLAY=<folder> npx vitest run src/main/sim-app-replay.test.ts`.
  The folder supplies `ipad-apps.json` from read-only `simctl listapps` converted by plutil. The test
  invokes ONLY fake simctl and writes `replay-result.json`. No real mutations are possible in this test.

Observed replay: 68 installed entries; 39 system and 29 user apps. While held: zero removals. After
simulated release: 15 test runners removed. After five minutes: 14 app builds removed. All 39 system
entries are unchanged; no user leftovers remain. Both light/dark proof pictures were inspected:
`.superagent/sim-app-cleanup/proof-light.png` and `proof-dark.png`. These are clearly labelled replay
reports, NOT screenshots of a cleaned real device. The real iPad/home screen remains untouched.

Not proven: physical simulator uninstalls, daemon behavior after timeout, measured uninstall latency,
or a live app deployment. No live stores, app instances or real Claude/Codex sessions were used.

## Review follow-up: recorded devices and continuous queues (2026-12-30)

A fresh `data_copy` at 22:22:53, read with SQLite `mode=ro&immutable=1`, contains:

| Device | UDID | In `sim.created` | Agents in saved waiting line |
| --- | --- | --- | --- |
| iPad Pro 11-inch (M5) | D3ACAEA0-8250-470C-AE50-432B0C6E4EE2 | Yes | 1 |
| iPhone 17 | D1FB28F1-6B22-40FD-94A5-9EFFBB98E976 | Yes | 7 |
| iPhone Duo | 426F0C68-6FB3-4DB1-A42D-1D79A3CB7D8B | **No** | 2 |

Read-only `simctl list devices --json` confirms those exact UDIDs and names still exist. Thus the
complained-about iPad and the shared iPhone pass the recorded-device check. The Duo does not and is
kept. Neither its name nor a historical agent claim proves creation ownership: no migration infers it.
Safe proposed enrollment: explicitly confirm that exact Duo UDID as Superagent's shared pool device,
validate it against simctl's simulator/runtime/device-type inventory, and persist that confirmed pool
membership. Never adopt all matching names, all owned devices, or all queued devices. No live record
was changed by this branch. Evidence: `.superagent/sim-app-cleanup/ownership-evidence.json`.

The queues confirm idle-only cleanup could be starved. The release-to-queue path now reserves a
maintenance lease synchronously **after the previous owner releases and before the next owner can
claim**. A fresh inventory identifies what already exists, all owner/mirroring/test/process checks
still apply, and at most ONE app is removed. Waiting agents are allowed only in this exclusive gap.
The next owner then gets the device; it never waits for a full sweep. Two concurrent handovers share
the lease, re-read the queue, and only its first agent is granted ownership. Claims and installs cannot
cross the lease. A cancelled queue is rechecked before granting ownership.

Runners qualify immediately. For real apps in this busy path, the same bundle installation container
must have appeared in a previous inventory at least five minutes ago. Changed/missing container
identity restarts or prevents eligibility. A returning last owner skips maintenance entirely. This
provides gradual progress on a busy day while preserving new installs and a returning agent's setup.
The ordinary idle sweep retains its existing five-minute continuously-unused rule. Both paths retain
all system/Apple apps and unknown device/app metadata. Restart forgets observations conservatively.

New checks: `sim-app-busy.test.ts`, `sim-app-queue.test.ts`, and the busy real-inventory replay in
`sim-app-replay.test.ts`. The merged gate also tests main's pre-boot lightening hook plus this branch's
cleanup wait and post-success quarantine reset. Hung ownership/process probes now have timeouts and
count as in use; the handover snapshot uses a bounded device scan. A busy handover may still be skipped
when a real test, a build, a viewer, uncertain ownership, or an unfinished regular scan makes it unsafe.

### Why the handover still almost never ran, and the fix (2026-12-30, evening)

Sampled read-only for 50 s on the busy Mac: `xcodebuild` ran in 25 of 25 samples (2 to 5 at a time), so "no Xcode job
anywhere" was never true. The jobs' destinations named their device by UDID. `xcodeMayUse` (shared/sim-commands.ts) now
judges per device: another UDID or `generic/platform=` leaves this one free; no destination, a destination by name, or
a runner whose device is unreadable still counts as in use. Device Hub, Simulator.app and `xctest` still block all.

At a takeover the previous agent's pane can still be streaming, so `isMirroring` refused that very moment. At a
handover a shown device now loses test runners only; real apps wait until no pane shows it. The idle sweep still
skips a shown device completely.

The Duo's device folder dates from 2026-09-29; the recorded iPad and iPhone from 2026-12-07. Nothing recorded says
Superagent made it, so it stays excluded until the person confirms that UDID.
