# Leftover simulator apps — draft, not enabled

Requested result: the three shared simulators automatically lose leftover user apps and test runners,
including multiple builds of one app with different bundle IDs. No manual uninstall, setting or prompt.

Proposed rule:
- Only a simulator in Superagent's persisted `sim.created` set, selected for one of the three pool
  slots and bearing that slot's canonical name. A familiar name alone never establishes ownership.
- Only while already booted. No boot, device erase, device deletion or project/build file removal.
- Keep everything while any chat owns or shows the simulator, including working and waiting agents.
  Also keep everything when Simulator.app is open, a command/test uses the device, or use is unknown.
- Only entries explicitly marked `ApplicationType = User` with a matching bundle identifier qualify.
  Always retain Apple's `com.apple.*` apps and system apps. Unknown metadata stays, with a log line.
- On an unused device, test runners ending in `.xctrunner` qualify immediately. Other user apps qualify
  after five minutes continuously observed unused. A claim restarts that grace period, preserving a
  returning agent's setup. Restarting Superagent also restarts the grace period.
- The same rule covers old installs; it does not depend on observing the original installation.
  Different bundle IDs are separate apps, so all six old copies can qualify.

## Blocking safety decision

The adapter and rule are implemented but **not registered with startup, timers or release events**.
Do not call `cleanLeftoverSimulatorApps` on shared devices from this branch.

A synchronous ownership recheck prevents dispatching a new uninstall after a claim. Cancelling its
child process stops further commands, but does NOT prove CoreSimulator cancelled an uninstall that
it already accepted. Consequently an agent may acquire the simulator while an uninstall is still
completing. The requirement to never affect a device in use takes priority: this draft is disabled.

Safe completion needs the incoming handoff to wait for the already-dispatched uninstall's confirmed
completion. It need not wait for the whole sweep, and the sweep must stop issuing commands as soon
as an agent asks. A timed-out uninstall remains uncertain and must not be treated as a successful
cancellation. That can delay an incoming agent, conflicting with the brief's no-delay requirement.
The alternative consistent with zero delay is retaining automatic removal as disabled.

## Verification

26 targeted tests passed: the cleanup core, bounded subprocess adapter, and existing ownership tests.
Fake simctl covers six duplicate builds, runner timing, grace reset, kept system/Apple/unknown apps,
nonshared/off-device refusal, busy/unknown use, simultaneous claims, rechecks, overlapping sweeps,
invalid inventory and command failure. A real harmless Node child proves the command timeout kills
it; plutil converts a representative listapps plist in memory. Cancellation tests establish client
cancellation only, not a CoreSimulator transaction guarantee.

Real simulator proof remains pending. `sim_list_devices` showed all three shared pool devices held
by other agents. Nothing was installed or uninstalled, no live app/store was accessed, and the user's
home-screen screenshot has not changed. Before/after screenshots cannot yet substantiate cleanup.
