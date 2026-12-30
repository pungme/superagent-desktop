# Joined simulator tests and queue-aware planning

The Conductor uses a single joined test run when two or more implementation-finished features
need the same simulator. This is a standing instruction for every project, not a release permission.

`shared/conductor-simulator.ts` supplies the rule through `WORKING_RULES_PROMPT`. The coordinator
inspects readiness and compatibility, pins commits and feature acceptance checks in a manifest,
joins them in a temporary local checkout, excludes conflicting features for standalone tests,
builds once, and runs the checks together. Results name each feature and tested head. Failures
require a base check and isolated reruns/bisection before blame; interactions and unknown failures
remain explicit. Changed commits need another check. Logs survive in `.superagent`; the temporary
checkout/branch is removed even after failure. No push to main, merge, submission or release follows
from this testing permission.

This coordination belongs in instructions because branch compatibility, app targets and meaningful
acceptance checks are project-specific. It is not a new automatic git-merge engine. Existing tools
do the checkout/build/test work; these rules do not certify that an LLM actually performed it.

Code owns facts: `simHoldLines` adds `simulatorPlanLines` to the state block from the actual simulator
queue. At least two distinct waiters **on one device** prompt the Conductor to start at most one new
feature for that device at a time and prefer non-simulator work. A queue entry is not readiness.
One waiter on each of two devices does not trigger it. Advice disappears as the queue drains.
`holdLines` explicitly names who is next when several wait. These are planning instructions, not a
spawn refusal; work without a simulator has no additional gate. CPU/load thresholds, FIFO, ownership,
release/review/approval checks are unchanged. A batch cannot displace an active owner or jump the line.

The separate #794 branch (`2ab663f6`, `simulator-leftover-apps.md`) owns uninstalling leftover apps.
That draft is disabled pending safe handoff. This work neither enables nor duplicates it.

Verification: targeted shared policy/prompt tests, existing simulator handoff and FIFO tests,
Conductor capacity tests, typecheck, and an opt-in headless real-data rendering check. Fake agents
and a stand-in simulator only: no real model runs, Xcode builds, simulator installs or release.
Prompt assertions establish the instructions' presence, not successful autonomous execution of a
joined build. A real project joined-build run remains a separate integration validation.

Branch verification (2026-12-30): 28 targeted tests passed; node and renderer typechecks passed.
`e2e/conductor-simulator-plan-real.spec.ts` passed headless with 373,160 copied transcript items,
115 project agents and a running fake agent. Its light/dark screenshots show a seeded reply made
from the production queue formatter, in the same Conductor conversation view as the request's
screenshot. This verifies rendering, not a model's decision to batch. No UI layout was changed.
