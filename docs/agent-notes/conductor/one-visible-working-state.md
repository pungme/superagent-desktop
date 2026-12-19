# Conductor (experimental, 2.1.3-beta.47): One visible working state

- **One visible working state** (2026-11-30): `EasyChat`'s live timer and floating chat read the
  published Conductor session, like the card/header/fleet/sidebar/relay. Local generating/thinking
  flags still assemble the stream and drive retries; they do not decide a Conductor status.
  `stateLabel` retains Working reasons. `companion/reaper.ts` tracks live task IDs (full lists
  replace, finish notifications remove), broadcasts activity changes, and never infers activity
  from a `WAITING ON` report. Targeted real-store check: `e2e/conductor-working-real.spec.ts`
  (`COVE_PERF_DATA`, `WORKING_SHOTS`), including parent-running → children-running → children-finished.
