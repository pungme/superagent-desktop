import { defineConfig } from '@playwright/test'
import { mkdtempSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { keepRunningAppOut } from './src/test/own-app'
import { useQuietElectron } from './src/test/quiet-electron'

// Run by an agent, this process holds the addresses of the person's running app: no spec may reach it.
keepRunningAppOut(process.env)

// Run without disturbing whoever is at the Mac: the app under test stays
// hidden (no window, Dock icon, notifications or focus) and external browsers
// run headless. See src/main/quiet.ts. COVE_E2E_QUIET=0 to watch a run.
process.env.COVE_E2E_QUIET ??= '1'
// Nor in the Dock while it starts, which the app itself is too late to prevent.
useQuietElectron()

// Every spec's mkdtemp (copies of the data, fake agents, user-data folders) lands in one folder per
// run, removed by global-teardown.ts. Workers inherit TMPDIR from this process; os.tmpdir() reads it.
if (!process.env.COVE_E2E_TMP) {
  process.env.COVE_E2E_REAL_TMPDIR = tmpdir()
  process.env.COVE_E2E_TMP = mkdtempSync(join(tmpdir(), 'cove-e2e-run-'))
  process.env.TMPDIR = process.env.COVE_E2E_TMP
}

// E2E smoke suite drives the built Electron app. Run `npm run build` first.
export default defineConfig({
  testDir: './e2e',
  globalTeardown: './e2e/global-teardown.ts',
  timeout: 60_000,
  fullyParallel: false,
  workers: 1,
  reporter: [['list']],
  use: {
    trace: 'retain-on-failure'
  }
})
