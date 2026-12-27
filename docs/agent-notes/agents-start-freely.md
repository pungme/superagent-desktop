# Agents start freely; the Mac decides (2026-12-02, "why limit to 4 agents?")

The fixed cap of 4 working agents (`ACTIVE_MAX`) is gone: the Conductor's receipt "Queued: 4 agents are already
working" held a ticket on a Mac at load 4 of 18 cores. `shared/load-policy.ts` `agentRoom` is the one rule
(`AGENT_LIMITS`), `main/conductor-load.ts` `roomNow(active, now?)` feeds it the facts.

- An agent starts at once while the Mac has room. It is held only when (in this order): the person's **ceiling** is
  reached (Settings → Advanced → "Most agents working at once", `GovernorSettings.maxAgents`, 2–30 or No limit,
  default 12, per project, kept in the same `governor` kv as "Hold back"; applies even with Hold back off), the Mac
  is **busy** (the heavy-job gate's latch: load ≥ 2.5 × cores until < 1.5 ×; Hold back on), or **low on memory**
  (free RAM minus ~250 MB for the agent < 1 GB kept free; `freeMemMb` = Electron's `getSystemMemoryInfo().free`,
  `COVE_E2E_FREEMEM` in tests; Hold back on). `now: true` / "Start now" skips all of it.
- The reason is honest and carries the numbers: `Mac busy: load 23 on 18 cores`, `Mac low on memory: 1.1 GB free,
  an agent needs about 250 MB`, `12 agents are working, the most at once is 12 (Settings → Advanced)`. It is in
  the receipt Main gets (`capacityReceipt`, `queuedReceipt`), stored with the held brief (kv `conductor.held:<chat>`
  `why`/`short`), on the card's pill (`Queued: Mac busy | low memory | agent limit`, `ConductorSession.queuedWhy` /
  `queuedShort`) and under "Waiting to start" in the existing Mac popover (`ConductorLoad.why`; no new indicator).
  Held agents start by themselves when it clears (`createSpawnQueue` `room` = `roomNow(...).ok`, then the load check).
- Prompts say "no fixed number of agents": `WORKING_RULES_PROMPT`, `JUDGEMENT_PROMPT (b)`; the state block's "Active:"
  line is removed. Tests: `shared/load-policy.test.ts` (calm, busy, ceiling, memory, now), `main/conductor-load.test.ts`
  (`roomNow` with a fake load, a held agent starting when the load drops and when one finishes),
  `shared/heavy-jobs.test.ts` (the ceiling surviving a store round trip).
