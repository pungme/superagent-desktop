# Electron 45 (from 39, December 2026)

- **The clipboard is asynchronous.** `readText`, `writeText` and `has` return promises: await them. A raw macOS type answers only under its wrapped name (`osType()` in `shared/remote-control.ts`); the bare name says "not there" without an error, which would have let a password manager's secret be pasted from the phone.
- **macOS 13 is the oldest that opens it.** `scripts/release.mjs` writes `MIN_DARWIN` into the update feed, so a macOS 12 Mac is not offered a version it cannot start.
- **`npm install` does not fetch the engine by itself.** The postinstall in `package.json` runs `install-electron` first.
- **Back within ~50 ms of a page waking kills that page, only under Playwright.** It takes a debugger on a remote port that pauses every new page (`waitForDebuggerOnStart`) plus page commands. Without the pause, without a debugger, or with Electron's own debugger (what agents use) it is fine. `e2e/pane-sleep.spec.ts` waits for the page to load first.
- **The network process recovers by itself** after a crash; `e2e/update-network-recovery.spec.ts` expects that and so fails on 39.
- **Electron 46 removes the synchronous `safeStorage` calls**, which we use: move them before the next engine update.
- To run the same build on another engine set `ELECTRON_OVERRIDE_DIST_PATH`. It is read once per process: a script that starts two engines must pass `executablePath`, and should print `process.versions.electron`.
