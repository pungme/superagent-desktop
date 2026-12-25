import { defineConfig } from 'vitest/config'

/**
 * Test files that describe a Mac, or are written with Mac paths, and are not run on Windows
 * (the Windows CI job, .github/workflows/windows.yml). Each line says why. What the app does on
 * Windows is covered by platform-shell.test.ts, windows-paths.test.ts and e2e/windows-smoke.spec.ts;
 * making one of these OS-neutral means taking it off this list.
 */
const MAC_SHAPED = [
  // Mac-only features: Xcode, the iOS Simulator, /usr/bin/sqlite3, lsof, osascript.
  'src/main/build-cache.test.ts', // Xcode DerivedData
  'src/main/simulator.test.ts', // iOS Simulator
  'src/main/storage-compact.test.ts', // /usr/bin/sqlite3 (compaction is Mac-only)
  'src/main/store-copy-cleanup.test.ts', // lsof, .xcodeproj folders
  'src/main/external-browser.test.ts', // window count through osascript
  // Stand-in agents written as #!/bin/sh scripts, or a POSIX login shell.
  'src/main/agent-signin.test.ts',
  'src/main/antigravity/**/*.test.ts', // Antigravity has no Windows installer
  'src/main/claude-cli.test.ts', // $SHELL -lic behaviour (Windows: platform-shell.test.ts)
  'src/main/claude/routine-limit.test.ts',
  'src/main/claude/session.test.ts',
  'src/main/connectors.test.ts',
  'src/main/skills.test.ts',
  'src/main/cleanup-children.test.ts', // sleep(1) children and POSIX signals
  // Fixtures spelled as POSIX paths ('/p/app', '/c'), which resolve to D:\p\app on Windows.
  'src/main/agent-args.test.ts',
  'src/main/agent-env.test.ts', // PATH with ':' (Windows: platform-shell.test.ts joinPath)
  'src/main/agent-folders.test.ts',
  'src/main/board.test.ts',
  'src/main/files.test.ts',
  'src/main/folder-sweep-core.test.ts',
  'src/main/login-disk.test.ts',
  'src/main/shared-folder.test.ts',
  'src/main/skill-install.test.ts', // the executable bit (Windows has none)
  'src/main/temp-cleanup.test.ts' // macOS's per-user temp folder layout
]

// Unit tests only (*.test.ts). E2E specs (e2e/*.spec.ts) run under Playwright.
export default defineConfig({
  test: {
    include: ['src/**/*.test.ts'],
    exclude: [
      'e2e/**',
      'node_modules/**',
      'out/**',
      'dist/**',
      ...(process.platform === 'win32' ? MAC_SHAPED : [])
    ],
    // A guard against a test that hangs, not a speed check: with real git on a loaded Mac, 5 s was a
    // coin toss (own-commits, close-guard-core, windows-paths... each failed alone in some run).
    testTimeout: 30_000,
    hookTimeout: 30_000,
    globalSetup: ['./src/test/node-guard.ts', './src/test/git-fast.ts'],
    setupFiles: ['./src/test/setup.ts']
  }
})
