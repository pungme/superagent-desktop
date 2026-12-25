# Tests and CI (2026-12-25, "improve things by 10x")

- **What runs where.** `.github/workflows/windows.yml`: every push to main, parts side by side (typecheck on Linux, 3 unit shards, e2e,
  installer); `SuperAgent-Setup` is only there to download when all of them passed. `mac-tests.yml`: the unit tests on a
  Mac, newest push only. `release.yml` runs only when `app/package.json` changes, and checks everything itself.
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
- **The modules cache** (`.github/actions/app-deps`) is keyed by the lockfile and package.json's postinstall
  line. The typecheck job always runs `npm ci --ignore-scripts`, which fails when package.json and the lockfile disagree;
  the install scripts run only when the cache has nothing for the key.

Tests: `ci-new-failures.test.ts`.
