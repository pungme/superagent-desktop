import { describe, expect, it } from 'vitest'
import { spawn } from 'child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'fs'
import { createRequire } from 'module'
import { tmpdir } from 'os'
import { join } from 'path'
import { quietRunFromEnv } from '../shared/quiet-run'
import { useQuietElectron } from '../test/quiet-electron'

const req = createRequire(import.meta.url)

describe('boot: errors of agent and test runs never reach a dialog', () => {
  it('knows an agent run and a test run, and leaves the person’s app alone', () => {
    expect(quietRunFromEnv({ SUPERAGENT_AGENT_RUN: '1' })).toBe(true)
    expect(quietRunFromEnv({ COVE_USER_DATA: '/x' })).toBe(true)
    expect(quietRunFromEnv({ COVE_PERF_DATA: '/x' })).toBe(true)
    expect(quietRunFromEnv({ COVE_E2E_QUIET: '1' })).toBe(true)
    expect(quietRunFromEnv({ HOME: '/Users/x' })).toBe(false)
    expect(quietRunFromEnv({ SUPERAGENT_AGENT_RUN: '0' })).toBe(false)
  })

  // The 2026-12-01 incident: an old build in /tmp with no node_modules. Electron's
  // "A JavaScript error occurred in the main process" box blocks the process, so a run that
  // exits by itself with the error in its log never showed one.
  it(
    'a build missing better-sqlite3 exits with 1 and the error in its log, no dialog',
    async () => {
      if (process.platform !== 'darwin') return
      useQuietElectron()
      const electron = req('electron') as unknown as string
      const { transformSync } = req('esbuild') as typeof import('esbuild')
      const dir = mkdtempSync(join(tmpdir(), 'sa-boot-'))
      try {
        const src = req('fs').readFileSync(join(__dirname, 'boot.ts'), 'utf8') as string
        const quietSrc = req('fs').readFileSync(join(__dirname, '../shared/quiet-run.ts'), 'utf8') as string
        const ts = (code: string): string =>
          transformSync(code, { loader: 'ts', format: 'cjs', platform: 'node' }).code
        writeFileSync(join(dir, 'index.js'), ts(src.replace("'../shared/quiet-run'", "'./quiet-run.js'")))
        writeFileSync(join(dir, 'quiet-run.js'), ts(quietSrc))
        writeFileSync(join(dir, 'app.js'), "require('better-sqlite3')\n")
        writeFileSync(join(dir, 'package.json'), '{"name":"sa-boot-test","main":"index.js"}')
        const env: NodeJS.ProcessEnv = { ...process.env, SUPERAGENT_AGENT_RUN: '1' }
        delete env.ELECTRON_RUN_AS_NODE
        const p = spawn(electron, [join(dir, 'index.js')], { env, stdio: ['ignore', 'pipe', 'pipe'] })
        let log = ''
        p.stdout.on('data', (d) => (log += d))
        p.stderr.on('data', (d) => (log += d))
        const code = await new Promise<number | null>((res) => {
          // A dialog would hold the process open: kill it then (the dialog goes with it) and fail.
          const t = setTimeout(() => {
            p.kill('SIGKILL')
            res(-999)
          }, 20_000)
          p.on('exit', (c) => {
            clearTimeout(t)
            res(c)
          })
        })
        expect(code).toBe(1)
        expect(log).toMatch(/\[quiet\] the app could not load/)
        expect(log).toMatch(/Cannot find module 'better-sqlite3'/)
      } finally {
        rmSync(dir, { recursive: true, force: true })
      }
    },
    30_000
  )
})
