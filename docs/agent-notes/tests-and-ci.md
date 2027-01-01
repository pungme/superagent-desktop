# Tests and CI (2026-12-25, "improve things by 10x")

- **What runs where.** `.github/workflows/windows.yml`: every push to main, parts side by side (typecheck on Linux, 3 unit shards, e2e,
  installer); `SuperAgent-Setup` is only there to download when all of them passed. `mac-tests.yml`: the unit tests on a
  Mac, newest push only. `release.yml` runs only when `app/package.json` changes, and checks everything itself.
- **A release** (2026-12-29, "is there a way to make CI pipeline faster?"): checks, Mac build and Windows side by side,
  files in a draft release (never an artifact: anyone signed in can download those), public in one call by the `publish`
  job, whose `needs` are the gate: never give it an `if` with `always()` / `failure()`, and add a new check to its `needs` and
  `discard`'s. Parts: `scripts/release.mjs <part>`; GitHub side: `scripts/release-github.mjs`. Tests: `release-github.test.ts`.
- **Real git in tests.** `src/test/git-fast.ts` puts the real git before Apple's / Windows' launcher (half the cost of a
  call) and turns maintenance and fsync off. Do not empty `init.templateDir`: repos then have no `.git/info`, which the app
  writes to.
- **Timeouts are 30 s** (`vitest.config.ts`): a guard against a hang, not a speed check.
- **Wait for the thing, not for a time.** `sweepTwice` waits until the git readings are in (`shipsBeingRead`); the login
  card is waited for together with the agent's answer (`allowOnce`). A pause that is too short makes a "stays open" test
  pass without having checked anything.
- **Remove a temp folder git worked in** with `maxRetries: 10, retryDelay: 100`: on Windows a git just ending holds it (EBUSY).
- **A long file is one worker's work.** close-paths and sign-ins are three files each, sharing `src/test/close-paths-project.ts`
  and `src/test/sign-ins-brave.ts`; two sign-in tests wait 30 s for Brave to save its cookies, side by side.
- **Windows failures.** The unit tests do not gate there. `scripts/ci-new-failures.mjs` compares them with
  `scripts/windows-known-failures.txt` and warns about a new one (`--gate` would fail the job). A test made
  Windows-clean comes off the list.
- **The modules cache** (`.github/actions/app-deps`) is keyed by `scripts/deps-key.mjs`: the lockfile without the app's
  version, package.json's postinstall line, fix-node-pty.mjs. The typecheck jobs always run `npm ci --ignore-scripts`,
  which fails when package.json and the lockfile disagree; the install scripts run only when the cache has nothing for
  the key. The Mac app that gets signed never uses it: that job runs a full `npm ci`.
- **Never in the Dock** (2026-12-31, "what is hapeening"). macOS puts an app in the Dock by its Info.plist, before its code runs; `app.dock.hide()`
  comes 0.5 to 4 s later, for every start of a test copy. A quiet run on a Mac therefore starts a copy of Electron marked `LSUIElement`
  (`src/test/quiet-electron.ts`, set in `playwright.config.ts` through Electron's own `ELECTRON_OVERRIDE_DIST_PATH`), made once per version in
  `~/Library/Caches/superagent-test-electron`; node_modules is not touched. Raise `VARIANT` when the copy has to be made differently. A test that
  starts Electron outside Playwright calls `useQuietElectron()` first. `e2e/quiet-dock.spec.ts` reads macOS's list of apps, not the screen.
- **Brave in the Dock** is something else: `external-browser.ts` runs the installed Brave as a second process with a profile of its own, and the
  Dock gives each process of an app its own icon and keeps ended ones under recent apps. One runs at a time; a sign-in without the agent
  is two more starts. Left so on purpose: a changed copy of Brave would lose its signature (keychain, updates), a headless one cannot be shown.

Tests: `ci-new-failures.test.ts`, `quiet-electron.test.ts`.
- **A test that speaks to a hook must know whose it is.** An agent's shell carries `COVE_HOOK_URL` and `COVE_MCP_URL` of
  the person's RUNNING app, and `env: {...process.env}` hands them on to stand-in agents: on 2026-12-30 a spec's made-up
  requests showed as real cards. `playwright.config.ts` takes them out for every spec (`keepRunningAppOut`);
  what posts to a hook goes through `ownHook` (a spec) or `OWN_HOOK_JS` (a stand-in agent), `src/test/own-app.ts`.
