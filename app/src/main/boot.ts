/**
 * The first code of the main process (out/main/index.js); the app itself is out/main/app.js, loaded
 * from here. Nothing else may be imported in this file: it has to run before the app's own imports
 * (better-sqlite3 and other native modules), which is why it is a separate entry and not the first
 * import of index.ts (the bundler hoists every external require above the modules' code).
 *
 * In a run started by an agent (SUPERAGENT_AGENT_RUN=1, set in every agent's shell) or by a test
 * (COVE_USER_DATA, COVE_PERF_DATA, COVE_E2E_*), an error never reaches a native dialog on the person's
 * screen: dialog.showErrorBox writes to stderr, an uncaught exception is logged and exits with 1, and
 * an app that cannot even load (an old build launched from a folder without its node_modules: "Cannot
 * find module 'better-sqlite3'", 2026-12-01, twice) logs and exits with 1 instead of Electron's "A
 * JavaScript error occurred in the main process" box. The person's own app is unchanged.
 */
import { app, dialog } from 'electron'
import { join } from 'path'
import { quietRunFromEnv } from '../shared/quiet-run'

const quiet = quietRunFromEnv(process.env)
if (quiet) {
  dialog.showErrorBox = (title: string, content: string): void => {
    console.error(`[quiet] ${title}: ${content}`)
  }
  process.on('uncaughtException', (e) => {
    console.error('[quiet] uncaught exception in main:', e)
    app.exit(1)
  })
  process.on('unhandledRejection', (e) => {
    console.error('[quiet] unhandled rejection in main:', e)
  })
}

try {
  // A path the bundler leaves alone: the app is its own entry (electron.vite.config.ts).
  require(join(__dirname, 'app.js'))
} catch (e) {
  if (!quiet) throw e
  console.error('[quiet] the app could not load:', e)
  app.exit(1)
}
