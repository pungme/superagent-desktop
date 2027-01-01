import { _electron as electron, expect, test } from '@playwright/test'
import { execFile } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'

/**
 * A quiet test copy is never in the Dock, not even while it starts, and never takes the front (2026-12-31).
 * Read from macOS's own list of running apps (lsappinfo), from before the launch: nothing looks at the screen.
 */
const run = promisify(execFile)
const ls = async (...a: string[]): Promise<string> => (await run('/usr/bin/lsappinfo', a).catch(() => ({ stdout: '' }))).stdout

test('a test copy is a background app from its first moment', async () => {
  test.skip(process.platform !== 'darwin' || process.env.COVE_E2E_QUIET === '0', 'the quiet run on a Mac')
  const data = mkdtempSync(join(tmpdir(), 'quiet-dock-'))
  const seen: { at: number; pid: number; type: string; front: boolean }[] = []
  const t0 = Date.now()
  let on = true
  const watching = (async () => {
    while (on) {
      const front = /ASN:0x[0-9a-f]+-0x[0-9a-f]+/.exec(await ls('front'))?.[0]
      for (const asn of (await ls('find', 'bundleid=com.github.Electron')).match(/ASN:0x[0-9a-f]+-0x[0-9a-f]+/g) ?? []) {
        const info = await ls('info', '-only', 'pid,ApplicationType', asn)
        const pid = Number(/\bpid = (\d+)/.exec(info)?.[1])
        const type = /\btype="(\w+)"/.exec(info)?.[1]
        if (pid && type) seen.push({ at: Date.now() - t0, pid, type, front: front === asn })
      }
    }
  })()
  const app = await electron.launch({
    args: ['--use-mock-keychain', '--password-store=basic', join(__dirname, '..', 'out', 'main', 'index.js')],
    env: { ...process.env, COVE_USER_DATA: data } as Record<string, string>
  })
  try {
    await app.firstWindow()
    await new Promise((r) => setTimeout(r, 3000))
    on = false
    await watching
    // Other agents' copies are in the list too: only this one counts.
    const own = seen.filter((s) => s.pid === app.process().pid)
    console.log(`registered as: ${own.map((s) => `${s.at} ms ${s.type}${s.front ? ' FRONT' : ''}`).filter((_, i, a) => i < 3 || i === a.length - 1).join(', ')} (${own.length} looks)`)
    // A busy Mac answers slowly: a look a second is still enough to see a start.
    expect(own.length).toBeGreaterThan(2)
    expect([...new Set(own.map((s) => s.type))]).toEqual(['UIElement'])
    expect(own.some((s) => s.front)).toBe(false)
  } finally {
    on = false
    await app.close()
    rmSync(data, { recursive: true, force: true })
  }
})
