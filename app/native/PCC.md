# Desktop Private Cloud Compute readiness — 2026-12-18

Desktop PCC **works in a separately provisioned Mac development app**: three
real answers from `PrivateCloudComputeLanguageModel`, with no fallback. The
current Developer ID distribution is still gated off; shipping eligibility is
unconfirmed. Do not describe an on-device fallback as PCC.

## Approved Mac probe result — 2026-12-18

The person approved the Mac PCC probe, including identity, capability, Mac
registration and development profile changes. Completed under TNNFV3EQZN:

- Registered `dev.superagent.app.fm` with PRIVATE_CLOUD_COMPUTE enabled.
- Registered this Mac and obtained a MAC_APP_DEVELOPMENT profile (OSX), expiring
  2027-12-17 23:44 UTC. Reused an existing Apple Development certificate.
- Built the existing `fm.swift` with the macOS 27.3 SDK and HAS_PCC, into
  `.superagent/apple-intelligence/desktop-pcc/SuperagentPCCProbe.app`.
- Verified strict code signature, profile platform/expiry, this Mac's inclusion,
  signing certificate membership, exact application/team identity, and PCC=true
  in both the executable signature and embedded profile.
- Over the same NDJSON protocol main uses: status `pcc=available`, `quota=below`;
  three nonempty answers explicitly marked `model=pcc`, with no fallback.
- Prompt: “What is the capital of France? Answer in one short sentence.”
  All three returned “The capital of France is Paris.” First text/total timings:
  1148.7/1148.8 ms, 789.3/789.3 ms, 638.4/638.7 ms. Median first text: 789.3 ms.
- One subsequent on-device request returned the same answer in 1268.0 ms to
  first text. These are small local samples, not a general performance claim.
- Probe process exited 0. No installed app replacement, iPhone installation,
  merge, release, TestFlight upload, or Developer ID signing change.

Retained evidence in project `.superagent/apple-intelligence/desktop-pcc/`:
`development-signing-proof.json`, `signed-probe-results.json`, and the separately
signed app. `build-probe.py` and `run-probe.py` reproduce the build and bounded
inference checks; `provision.py` records the account work and must not be rerun
without checking the existing resources first.

This proves development access only. The packaged Electron app still needs an
approved distribution path and separate helper-bundle signing/embedding work.
No PCC entitlement was added to Electron's global inherited entitlements.

## Baseline evidence before the approved probe

- This Mac runs macOS 27.2.1 (26B131), on Apple Silicon.
- `native/fm status`: `on-device: available  pcc: notEntitled  quota: -`.
- `native/fm ask --pcc 'Say hello in three words.'` returned
  `model: on-device`, `fallback: pcc notEntitled`, first text 886.6 ms.
  There was no PCC request past the entitlement guard and no cloud first-token measurement.
- `codesign -d --entitlements :- native/fm` exposes no PCC entitlement.
- `electron-builder.yml` uses app ID `dev.superagent.app`, the Developer ID
  signing/notarization path, and `build/entitlements.mac.plist`. Neither that
  plist nor the helper carries `com.apple.developer.private-cloud-compute`.
- The installed `/Applications/SuperAgent.app` has identity `dev.superagent.app`
  and team `TNNFV3EQZN`; it does not yet contain `Contents/Resources/fm`.
- The signed-in Apple portal's App IDs list has no `dev.superagent.app` or
  `dev.superagent.app.fm` entry. The separate iOS identifier already has PCC;
  its approval/profile does not grant a standalone Mac helper the entitlement.

Apple's published eligibility page permits App Store distribution and
TestFlight/ad hoc testing. It does not document Developer ID distribution:
https://developer.apple.com/private-cloud-compute/

The entitlement exists on macOS 27+:
https://developer.apple.com/documentation/bundleresources/entitlements/com.apple.developer.private-cloud-compute

The immediate development-signing blocker above is now resolved. The remaining
shipping blocker is a supported distribution route for the Developer ID app.
The development responses prove local access only, not shipping eligibility.
Adding an entitlement with ad hoc code signing does not establish Apple's grant.

## Routing and gate

Main process `src/main/apple-model.ts` starts the helper over NDJSON.
`COVE_APPLE_PCC=1` opts into asking its PCC status; it is not authorization.
The Swift helper verifies its own signed entitlement before constructing PCC.
macOS/SDK availability and quota checks then apply. The gate stays off by default.

PCC can answer independently of the on-device model being ready. An exhausted
quota, disabled gate or unavailable PCC routes to on-device with an explicit
fallback reason. Permanent eligibility errors stop PCC attempts for this run;
transient service errors allow a later retry. The Dot still selects on-device
for speed; long title requests select PCC only if all gates pass.

## Approved signing procedure — completed for the local probe

Under team **TNNFV3EQZN**, create the explicit Mac helper App ID
**dev.superagent.app.fm** (description **Superagent Mac PCC helper**), enable
**Access to models on Private Cloud Compute**, and obtain a Mac development
profile for that ID and this Mac, using the existing Apple Development identity.
Register this Mac only if needed. If the portal refuses PCC for this platform or
profile type, record that response and stop; do not broaden account changes.

Build a local, separate `SuperagentPCCProbe.app` inside project `.superagent/`
with bundle ID `dev.superagent.app.fm`, the existing `fm.swift` as its executable,
and the development profile at `Contents/embedded.provisionprofile`. Sign with
hardened runtime and only the profile-authorized entitlements, including:

- `com.apple.developer.private-cloud-compute = true`
- `com.apple.developer.team-identifier = TNNFV3EQZN`
- `com.apple.application-identifier = TNNFV3EQZN.dev.superagent.app.fm`

Verify the profile's platform, expiry, application identity, certificate and
PCC grant against the executable signature before running it. Run the existing
NDJSON status and PCC ask protocol from the terminal/main process. Acceptance:
a nonempty answer explicitly labeled **model=pcc**, no fallback, and recorded
firstMs/ms. Keep the existing desktop installation untouched; no iPhone install,
TestFlight upload, release, merge, or distribution certificate changes.

If that succeeds, integrate the provisioned helper bundle and its signing into
the desktop packaging only after confirming an allowed shipping route. Do not
turn the existing global Electron entitlements into PCC entitlements for every
nested process.

## Apple clarification to submit only with separate authorization

Via https://developer.apple.com/contact/ (membership/capability support):

> Team TNNFV3EQZN already has Access to models on Private Cloud Compute. We
> distribute Superagent for macOS as a notarized Developer ID Electron app,
> bundle ID dev.superagent.app. Foundation Models runs in a main-process-spawned
> Swift helper, bundle ID dev.superagent.app.fm. A properly provisioned Mac development build
> has returned three real PCC answers with no fallback. May a Developer ID
> helper bundle carry com.apple.developer.private-cloud-compute and a Developer
> ID provisioning profile? Does PCC permit inference from that distribution,
> or is Mac App Store distribution mandatory? Please confirm the supported
> nested-helper/profile arrangement for distribution under our existing grant.

This text has not been submitted. A Mac App Store conversion would be separate
scope: the existing app's CLI, browser and computer access need a sandbox review.

## Developer ID investigation — 2026-12-18, read-only follow-up

No additional profiles, certificates, account settings or submissions were made.

1. Apple's [PCC eligibility page](https://developer.apple.com/private-cloud-compute/)
   lists App Store distribution and TestFlight/ad hoc testing. It does not grant
   Developer ID distribution.
2. [Apple forum thread 842810](https://developer.apple.com/forums/thread/842810)
   asks this exact question. Staff initially said they thought the answer was no
   but were awaiting confirmation; their final recommended answer links to the
   eligibility page. This is not an explicit Developer ID exception.
3. The [macOS capabilities table](https://developer.apple.com/help/account/reference/supported-capabilities-macos)
   says availability depends on the certificate, but does not list PCC. Its
   omission does not establish a definitive prohibition or grant.
4. Apple's [Developer ID signing help](https://developer.apple.com/help/account/certificates/create-developer-id-certificates/)
   supports profiles for some advanced capabilities and checks those profiles
   at installation/launch. This generic mechanism does not prove PCC eligibility.
5. The live team API still shows PRIVATE_CLOUD_COMPUTE on the helper App ID and
   exactly one active profile: MAC_APP_DEVELOPMENT. No Developer ID profile is
   available for inspection for this helper.
6. In the portal's unsaved Developer ID profile wizard, Mac +
   `dev.superagent.app.fm` can be selected and proceeds to Developer ID Application
   certificate selection. Stopped there, without generating a profile. Merely
   reaching that screen does not prove a generated profile would contain PCC.

Conclusion: the current artifacts cannot ship PCC to unregistered Macs. The
portal has not conclusively rejected a Developer ID profile, but official
material does not establish permission. Apple clarification is necessary before
committing to that distribution route. Do not claim categorical technical
impossibility from the development-only evidence, and do not claim support from
an enabled App ID alone.

## Concrete packaging work prepared, activation pending eligibility

The new read-only `native/check_pcc.py` validates a signed helper bundle, its
profile platform/expiry/application/team, actual leaf certificate membership,
PCC entitlement on both sides, hardened runtime, and device/distribution mode.
Its default Developer ID mode rejects the existing development probe. Against
the actual signed bundle: development passes; Developer ID fails with
`Device-limited/development profile cannot ship as Developer ID`.

```sh
python3 native/check_pcc.py /path/to/SuperagentPCCProbe.app --mode development --device "$MAC_PROVISIONING_UDID"
python3 native/check_pcc.py /path/to/SuperagentFM.app --mode developer-id
python3 -m unittest discover -s native -p test_check_pcc.py
```

This preflight does not certify Apple's commercial/distribution permission or
notarization. It is not wired into the current release path, which has no PCC
helper bundle. Nine targeted tests cover invalid identities, grants, expiry,
platform, certificates, device scope and distribution/debug signing.

Once an allowed route is confirmed, the concrete packaging changes are:

- Build `SuperagentFM.app` with `Contents/MacOS/fm`, bundle ID
  `dev.superagent.app.fm`, and `Contents/embedded.provisionprofile`. Use only the
  helper's authorized PCC/team/application entitlements, never Electron's global
  `entitlementsInherit` for PCC. Profiles are build inputs, not committed files.
- Place it at `SuperAgent.app/Contents/Helpers/SuperagentFM.app`, replacing the
  current bare `Resources/fm` entry for the PCC-enabled variant. Apple
  [TN2206](https://developer.apple.com/library/archive/technotes/tn2206/_index.html)
  identifies `Contents/Helpers` as a nested-code location and requires signing
  from the inside out. Sign the helper with its own entitlements/profile, then
  the outer Electron app. Ensure electron-builder does not re-sign the helper
  with the generic Electron entitlement plist.
- Change `helperPath()` in `src/main/apple-model.ts` to resolve the nested
  executable relative to `process.resourcesPath/../Helpers`, retaining the bare
  helper for existing on-device-only builds. Add routing tests for both layouts.
- Run this preflight on the final nested helper after all signing hooks, plus
  `codesign --verify --deep --strict` on the outer app and existing notarization
  checks. Validate DMG and ZIP contents separately; both ship today.
- Exercise `appleAsk(..., {model: 'pcc'})` from the actual packaged main process
  on an eligible Mac: nonempty `model=pcc`, no fallback; then test disabled gate,
  unavailable model and exhausted quota fallback. Keep `COVE_APPLE_PCC` disabled
  in general distribution until this is proven. A development profile must never
  be carried into a general-download artifact to make that check pass.

No release configuration, application lookup, account signing or installed app
was changed during this follow-up. Those activation changes depend on Apple's
answer and the appropriate distribution profile; the preflight is ready now.
