import { test, expect } from '@playwright/test'
import { readFileSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { rig } from './_user-apps'

// Built application, empty home, real PTYs and a stand-in agent only.
test('terminal exits drain on quit, recently closed tabs and update fallback', async () => {
  test.setTimeout(240_000)
  const results: unknown[] = []
  for (const mode of ['quit', 'closed-tabs', 'update'] as const) {
    for (let run = 0; run < Number(process.env.PTY_QUIT_RUNS ?? 3); run++) {
      const r = rig()
      const { app, page } = await r.launch({
        SHELL: '/bin/sh',
        FAKE_MS: '600000',
        COVE_E2E_FAKE_STAGED: '1'
      })
      const proc = app.process()
      const ended = new Promise<{ code: number | null; signal: string | null }>((resolve) =>
        proc.once('exit', (code, signal) => resolve({ code, signal }))
      )
      try {
        await page.evaluate(
          async (cwd) => {
            const agent = await window.cove.agentStart({ provider: 'claude', cwd })
            await window.cove.agentSend(agent, 'Keep working until stopped.')
            for (let i = 0; i < 8; i++) {
              const result = await window.cove.termCreate('quit-test', cwd)
              if (!result.tab) throw new Error(JSON.stringify(result))
              window.cove.termWrite(
                result.tab.id,
                'echo READY-$$; while :; do echo output; sleep 0.02; done\r'
              )
            }
          },
          join(r.tmp, 'proj')
        )
        await expect.poll(() => readFileSync(r.log, 'utf8')).toContain('"start":true')
        await expect
          .poll(() =>
            page.evaluate(async () => {
              const tabs = await window.cove.termList('quit-test')
              return Promise.all(
                tabs.map(async (t) => /READY-\d+/.test(await window.cove.termKept(t.id)))
              )
            })
          )
          .toEqual(Array(8).fill(true))
        const shellPids = await page.evaluate(async () =>
          Promise.all(
            (await window.cove.termList('quit-test')).map(async (t) => {
              const text = await window.cove.termKept(t.id)
              return Number(/READY-(\d+)/.exec(text)?.[1])
            })
          )
        )
        const agentPids = readFileSync(r.log, 'utf8')
          .trim()
          .split('\n')
          .map((line) => JSON.parse(line))
          .filter((line) => line.start)
          .map((line) => line.pid as number)
        expect(shellPids.every((pid) => pid > 0)).toBe(true)
        if (mode === 'closed-tabs')
          await page.evaluate(async () => {
            for (const t of await window.cove.termList('quit-test')) window.cove.termClose(t.id)
          })
        const start = Date.now()
        await app
          .evaluate(({ app, ipcMain }, mode) => {
            setImmediate(() => (mode === 'update' ? ipcMain.emit('update:install') : app.quit()))
          }, mode)
          .catch(() => {})
        const result = await ended
        results.push({ mode, run, ...result, ms: Date.now() - start })
        console.log('PTY_QUIT', JSON.stringify(results.at(-1)))
        if (!process.env.PTY_BASELINE) {
          expect(result).toEqual({ code: 0, signal: null })
          await expect
            .poll(() =>
              [...shellPids, ...agentPids].filter((pid) => {
                try {
                  process.kill(pid, 0)
                  return true
                } catch {
                  return false
                }
              })
            )
            .toEqual([])
        }
      } finally {
        if (proc.exitCode === null && proc.signalCode === null) await app.close()
      }
    }
  }
  if (process.env.PTY_REPORT) {
    mkdirSync(process.env.PTY_REPORT, { recursive: true })
    writeFileSync(
      join(process.env.PTY_REPORT, process.env.PTY_BASELINE ? 'before.json' : 'after.json'),
      JSON.stringify(results, null, 2)
    )
  }
})
