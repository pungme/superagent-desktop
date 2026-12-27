# Light simulators (2026-12-27, "whenever i worked on simulator it crush the cpu so much")

- **What a boot costs.** A stock boot works in bursts: the first minute (up to 13 cores), then again one to three
  minutes later, when the device already looks ready. The late burst is PosterBoard drawing the whole lock-screen
  wallpaper gallery (Mercury, Emoji, Kaleidoscope, Pride, Unity… several copies each), on EVERY boot. A stock simulator
  that is calm costs 1 to 3 % of one core, so an idle one left on is cheap and a new boot is not.
- **What we do** (`shared/sim-light.ts` the rules, `main/sim-light.ts` the file): before every boot that goes through
  Superagent, `com.apple.PosterBoard` is switched off in that simulator's own list of disabled services,
  `/private/var/tmp/com.apple.CoreSimulator.SimDevice.<UDID>/disabled.plist` (launchd_sim runs on the Mac, reads it at
  boot and writes it on `launchctl disable`). No second boot, nothing in the device's data. The folder is emptied when
  the Mac restarts, so it is written before each boot, through `onStarting` in `main/sim-gate.ts`: `starting()` for the app's
  own boots, `aboutToStart()` for an agent's `simctl boot`. Entries that are not ours are never changed (iOS writes
  `false` ones itself); ours are in kv `sim.light.mine`. Switch: Settings → Advanced → Keep simulators light (`sim.light`),
  counts from the next boot. By hand (not tried here): `xcrun simctl spawn
  <UDID> launchctl disable|enable user/foreground/com.apple.PosterBoard`, then restart the device.
- **Only add a service no app under test can call.** Others (chronod = widgets, apsd = push, Siri, Health, Photos…)
  would save more and break what people test. Some wedge the device: nanoregistryd, sleepd, donotdisturbd, routined
  and others (list in MobAI-App/simslim `profiles_test.go`).
- **Log streams nobody reads.** A `log stream` whose reader died never notices when its filter matches nothing; one ran
  for hours on 2026-12-27. `stopUnreadLogs` in `main/agent-reclaim.ts` stops one only on proof: its parent is launchd AND its
  output pipe has no other end (`pipesNobodyReads`). One written to a file or read by anybody stays.
- **Fewer boots** (`sim-warm.ts`): two finished agents' devices may stay on (ten minutes each), the second only with
  16 GB free. On 2026-12-27 17 of 33 shutdowns were "another one was left on after it", 8 of them wanted again within
  ten minutes.
- **Tried, no help:** Reduce Motion (341 CPU-seconds in 170 s against 355 in 200 s stock on the iPhone 17, single runs).
  The gallery off: 228 by hand, 277 with the real code (38 of them another agent's app launches; no poster process ran). With 38 more services off: 171, not built in (they include things apps use).
- **Not worth changing:** a card's picture is 0.12 s of CPU every 3 s (4 % of a core), only for a card on screen.
- Measure with `.superagent/sim-cpu/sample.py <UDID> <label> <seconds>` (`ps` once a second, per program). Use at least
  230 s, or the late burst is missed. Name the UDID in the shell command itself, so the simulator guard sees it.
- Tests: `shared/sim-light.test.ts`, `main/sim-light.test.ts`.
