# Automatically remove leftover simulator apps

Enabled at startup and every 15 seconds, independently of the disk-cleanup setting. It never boots a
simulator just to clean it. Existing installations are covered too: a release or a later natural boot
is seen by the next pass. Continuous use may defer removal until a later unused period.

## Exact rule

- Only the three canonical shared pool devices: iPhone 17, iPad Pro 11-inch (M5), iPhone Duo. Their
  UDIDs must be in Superagent's persisted `sim.created` record, and each name must be unambiguous.
  A familiar name alone never establishes ownership. Unknown/ambiguous ownership is logged and kept.
- Only while already booted. No device erase/deletion, real-device commands, project files or builds.
- Keep everything while any chat owns or shows the device, or anyone queues/waits for it (including
  reserved handoffs). Also keep everything while Simulator/Device Hub, an Xcode build/test or a command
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
the async tool/handoff/shell paths wait for it. The ownership and waiting-line check is repeated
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
