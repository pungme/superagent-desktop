import { expect, test } from '@playwright/test'
import { copyFileSync, cpSync, existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { rig, shoot } from './_user-apps'

/**
 * Real agents make three apps from one sentence each, which says nothing about the look: what does the
 * design text (main/user-app-design.ts) do? Spends the allowance, so opt-in, with the person's go:
 *
 *   CLAUDE_LIVE=1 DESIGN_LIVE_OUT=<dir> npx playwright test e2e/app-design-live.spec.ts --workers=3
 */
const OUT = process.env.DESIGN_LIVE_OUT
test.skip(process.env.CLAUDE_LIVE !== '1' || !OUT, 'set CLAUDE_LIVE=1 and DESIGN_LIVE_OUT')
test.describe.configure({ mode: 'parallel', retries: 0 })

const ASKED = {
  habits: 'A habit tracker for the things I want to do every day.',
  budget: 'Keep track of what I spend each month against my budget.',
  freezer: 'Keep a list of what’s in the freezer, with dates, and tell me what to use up first.'
}
for (const [name, brief] of Object.entries(ASKED))
  test(`a real agent makes: ${name}`, async () => {
    test.setTimeout(15 * 60_000)
    const to = join(OUT!, name)
    mkdirSync(to, { recursive: true })
    const r = rig()
    const { app, page } = await r.launch({ HOME: homedir(), COVE_E2E_CLAUDE_BIN: '' })
    try {
      const t = Date.now()
      const { id } = (await page.evaluate((b) => window.cove.userApps.make(b, 'claude'), brief))!
      const now = () => page.evaluate(async (id) => (await window.cove.userApps.list()).find((a) => a.id === id)!, id)
      await expect.poll(async () => (await now()).working, { timeout: 60_000 }).toBe(true)
      await expect.poll(async () => (await now()).working, { timeout: 13 * 60_000, intervals: [3000] }).toBe(false)
      const a = await now()
      writeFileSync(join(to, 'made.json'), JSON.stringify({ seconds: Math.round((Date.now() - t) / 1000), ...a }, null, 2))
      await page.waitForTimeout(1500)
      await shoot(app, page, null, join(to, 'chat.png'))
      expect(existsSync(join(r.data, 'apps', id, 'files', 'index.html'))).toBe(true)
      cpSync(join(r.data, 'apps', id, 'files'), join(to, 'files'), { recursive: true })
    } finally {
      await app.close()
      // Its own throwaway store, for what the agent did: which tools, how many looks.
      for (const f of ['cove.db', 'cove.db-wal', 'transcripts.sqlite', 'transcripts.sqlite-wal'])
        if (existsSync(join(r.data, f))) copyFileSync(join(r.data, f), join(to, f))
    }
  })
