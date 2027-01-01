import { execFileSync } from 'child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync } from 'fs'
import { createRequire } from 'module'
import { homedir } from 'os'
import { dirname, join } from 'path'

/**
 * The Electron a quiet test run starts on a Mac: a copy marked as a background app (LSUIElement).
 *
 * macOS puts an app in the Dock by its Info.plist, before any of its code runs. Our own `app.dock.hide()`
 * (main/quiet.ts) comes once Electron is ready: 0.5 to 4 s later on a busy Mac, for every start of every
 * agent's test ("what is hapeening", 2026-12-31). Nothing in the app can be early enough, so the app
 * bundle has to say it.
 *
 * Electron's own index.js takes its folder from ELECTRON_OVERRIDE_DIST_PATH, and Playwright asks it: set
 * in playwright.config.ts, every spec gets the copy with nothing to do. node_modules is not touched, so
 * `npm run dev` and the shipped app stay as they are, and COVE_E2E_QUIET=0 (watching a run) uses the real one.
 *
 * Made once per Electron version and kept for every checkout: a clone, which takes no disk space on APFS.
 */
const VARIANT = 'background-1'

/** Kept apart from any checkout. The end is what Superagent knows test copies by (shared/untracked-heavy.ts). */
export function quietDist(version: string, home = homedir()): string {
  return join(home, 'Library/Caches/superagent-test-electron', `${version}-${process.arch}-${VARIANT}`, 'node_modules/electron/dist')
}

/** Makes the copy unless it is there; its folder. Several runs may do it at once: the first one to finish wins. */
export function makeQuietElectron(from: string, to: string): string {
  if (existsSync(to)) return to
  mkdirSync(dirname(to), { recursive: true })
  const tmp = mkdtempSync(join(dirname(to), 'making-'))
  try {
    const dist = join(tmp, 'dist')
    // -c: a clone; cp itself copies when the disk cannot.
    execFileSync('/bin/cp', ['-cR', from, dist])
    const plist = join(dist, 'Electron.app/Contents/Info.plist')
    execFileSync('/usr/bin/plutil', ['-replace', 'LSUIElement', '-bool', 'YES', plist])
    try {
      renameSync(dist, to)
    } catch (e) {
      if (!existsSync(to)) throw e
    }
  } finally {
    rmSync(tmp, { recursive: true, force: true })
  }
  return to
}

/**
 * Points Electron at the copy, for this process and what it starts. An error stops the run: a test that
 * shows on the person's screen is worse than one that does not start.
 */
export function useQuietElectron(): void {
  if (process.platform !== 'darwin' || process.env.COVE_E2E_QUIET === '0') return
  const root = dirname(createRequire(join(process.cwd(), 'package.json')).resolve('electron/package.json'))
  const version = (JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as { version: string }).version
  process.env.ELECTRON_OVERRIDE_DIST_PATH = makeQuietElectron(join(root, 'dist'), quietDist(version))
}
