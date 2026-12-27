# Apple's models for the fast jobs (2026-12-17, "why are we not supporting PCC!!!")

`native/fm.swift` (Foundation Models over stdio, built by `native/build.sh`, shipped as `fm`) and
`main/apple-model.ts` (main only; rules in `shared/apple-model.ts`). On-device `SystemLanguageModel`
(macOS 26+, Apple Silicon, Apple Intelligence on): chat titles (`suggestTitle`) and agent retitles try it
first, then the chat's CLI as before; Superagent Control's panel (`dot:quick`) shows its first words
while the agent starts: a short direct answer only for general questions (`mayAnswerDirectly`, a fixed
rule: the small model invents answers about "this build" otherwise), else a "doing" line; spoken
requests hear it too. Measured here: first words median 548 ms over IPC (10 requests), titles 462 ms
median on 30 real chats; the CLI one-shot took 7.6-8.8 s. **PCC** (`PrivateCloudComputeLanguageModel`,
macOS 27+) is compiled in when the SDK has it (`-D HAS_PCC`) but the app never touches it unless
`COVE_APPLE_PCC=1`: without Apple's managed entitlement every request fails (ModelManagerError 1046),
and iOS even ends the app. The status call skips PCC unless asked. Off: kv `apple.model` = '0',
`COVE_APPLE_MODEL=0`; test runs only with `COVE_E2E_APPLE=1`. Tests: `shared/apple-model.test.ts`,
`main/apple-model-helper.test.ts` (the real helper, skips without it), e2e `dot-quick.spec.ts`
(real model, DOTQ_SHOTS). The entitlement request: `.superagent/apple-intelligence/PCC-REQUEST.md`.

**In the model menu** (2026-12-18, "Apple Intelligence / PCC as a choosable model … honest unavailable state
elsewhere"): every chat's Model menu ends with an APPLE section, "Apple Intelligence" (`apple:on-device`) and
"Apple Private Cloud" (`apple:pcc`) (`shared/apple-chat.ts` rows and words, IPC `apple:models` asked each time
the menu opens). A row this Mac cannot use stays visible, greyed, with why (no Apple silicon / macOS 26, Apple
Intelligence off: a click opens its System Settings pane, still downloading, PCC: "Not in this build yet: Apple
has to approve…", macOS 27, allowance used up). Picked, the chat runs on `main/apple/session.ts` instead of a CLI
(dispatch in `startAgent`, any provider; `modelBelongsTo` accepts the two values): one fm request per message,
streamed as stream-json, chat only (no tools, files or pictures), the conversation kept per session id for
respawns, a lost resume gets the app's recap. The helper reports PCC `notEntitled` from its own signature
without touching PCC, so the app always asks for PCC's state now (`COVE_APPLE_PCC=0` stops that). A PCC answer
that fell back to this Mac says so in the reply. Tests `shared/apple-chat.test.ts`, `main/apple/session.test.ts`;
real data + real model `e2e/apple-models-real.spec.ts` (COVE_PERF_DATA, APPLE_SHOTS, APPLE_PROJECT). Shipped
builds have no PCC: the Developer ID profile Apple issues for `dev.superagent.app.fm` carries no PCC entitlement
(checked 2026-12-18), so it waits on Apple (`native/PCC.md`). **On a Mac registered on the team it works today**:
`python3 native/install-pcc-helper.py <development .provisionprofile>` builds fm with PCC, signs it with the profile's
Apple Development certificate and puts `SuperagentFM.app` in `<userData>/pcc/`; `localPccHelper` in apple-model.ts
uses it instead of the bundled `fm` only when `codesign` verifies it with team TNNFV3EQZN, identifier
`dev.superagent.app.fm` and the PCC entitlement (anything else there is never started). Then the PCC row is live.
Checked 2026-12-18 in the app on real data: `asked=pcc model=pcc firstMs=717` in agents.log (`apple-answer` lines;
APPLE_PCC_HELPER=<that .app> in the e2e).
