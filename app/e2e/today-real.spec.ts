import { test, expect, _electron as electron } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/**
 * The Today view on a COPY of the user's real stores (COVE_PERF_DATA = a folder holding copies of
 * cove.db and transcripts.sqlite; cloned again per run). TODAY_SHOTS=<folder> saves the whole
 * window, light and dark, at 1440, 1000 and 760 px wide; TODAY_TAG names them (before / after);
 * COVE_APP_OUT runs another build (placed inside app/). TODAY_LONG=1 gives three agents very long
 * titles first. One of wepush's agents is made to run against a stand-in claude that never ends.
 */
const DATA = process.env.COVE_PERF_DATA
const OUT = process.env.TODAY_SHOTS
const TAG = process.env.TODAY_TAG ?? 'after'
const APP_OUT = process.env.COVE_APP_OUT ?? join(__dirname, '..', 'out')

const FAKE = `#!${process.execPath}
const [cmd, sub] = process.argv.slice(2)
if (cmd === '--version') { console.log('2.1.314 (Claude Code)'); process.exit(0) }
if (cmd === 'auth' && sub === 'status') { console.log(JSON.stringify({ loggedIn: true, email: 'e2e@example.com', subscriptionType: 'max' })); process.exit(0) }
if (cmd === 'mcp' || cmd === 'update') process.exit(0)
if (process.argv.includes('text')) { console.log('Header'); process.exit(0) }
process.stdout.write(JSON.stringify({ type: 'system', subtype: 'init', session_id: 's-w', model: 'claude-opus-5-5', tools: [] }) + '\\n')
process.stdin.on('data', () => {})
setInterval(() => {}, 1000)
`

test.skip(!DATA || !OUT, 'set COVE_PERF_DATA and TODAY_SHOTS')

test('real data: Today', async () => {
  test.setTimeout(300_000)
  const data = mkdtempSync(join(tmpdir(), 'cove-today-data-'))
  for (const f of ['cove.db', 'transcripts.sqlite'])
    execFileSync('cp', ['-c', join(DATA!, f), join(data, f)])
  const fake = mkdtempSync(join(tmpdir(), 'cove-today-fake-'))
  writeFileSync(join(fake, 'claude'), FAKE)
  chmodSync(join(fake, 'claude'), 0o755)
  const entry = join(APP_OUT, 'main', 'quiet-launch.cjs')
  copyFileSync(join(__dirname, 'quiet-launch.cjs'), entry)
  const app = await electron.launch({
    args: [entry],
    env: {
      ...process.env,
      COVE_USER_DATA: data,
      COVE_E2E_CLAUDE_BIN: join(fake, 'claude'),
      NODE_ENV: 'production'
    }
  })
  try {
    const page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    await page.evaluate(() => {
      localStorage.setItem('cove.onboarded', '1')
      localStorage.setItem('cove.connectionsOffered', '1')
      localStorage.setItem('cove.sidebarCollapsed', '0')
    })
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1440, 900))
    await page.reload()
    await page.waitForSelector('.sidebar', { timeout: 60_000 })
    await page.waitForTimeout(4000)

    // What the copy holds, and a running agent.
    const facts = await page.evaluate(async (long) => {
      const tree = await window.cove.storeTree()
      const ws = tree.flatMap((g) => g.workspaces)
      const counts: Record<string, number> = {}
      let total = 0
      let renamed = 0
      for (const w of ws) {
        const st = await window.cove.conductorGet(w.id)
        if (!st) continue
        for (const s of st.sessions) {
          const k = s.state ?? s.status
          counts[k] = (counts[k] ?? 0) + 1
          total++
          if (long && renamed < 3 && k !== 'closed' && k !== 'done') {
            renamed++
            await window.cove.chatRename?.(
              s.chatId,
              `${s.title} — and then also the whole follow-up about the long-running migration of every project's boards, the phone parity and the release notes for the next beta`
            )
          }
        }
      }
      const w = ws.find((x) => x.name === 'wepush')
      let running: string | null = null
      if (w) {
        const st = await window.cove.conductorGet(w.id)
        const s = st?.sessions.find((x) => x.status !== 'closed' && x.state !== 'needs-you')
        if (s) {
          const r = await window.cove.conductorSend(s.chatId, 'Carry on, please.')
          if (r.ok) running = s.title
        }
      }
      return { counts, total, running, renamed }
    }, process.env.TODAY_LONG === '1')
    // The phone's harness reads real agents from a file (CONDUCTOR_STATES): wepush as its first
    // project and mff-landingpage as its second.
    if (process.env.TODAY_DUMP) {
      const dump = await page.evaluate(async () => {
        const tree = await window.cove.storeTree()
        const ws = tree.flatMap((g) => g.workspaces)
        const out: Record<string, unknown[]> = {}
        for (const [key, name] of [
          ['w-site', 'wepush'],
          ['w-api', 'mff-landingpage']
        ]) {
          const w = ws.find((x) => x.name === name)
          const st = w ? await window.cove.conductorGet(w.id) : null
          out[key] = (st?.sessions ?? []).filter(
            (s) => s.status !== 'closed' && s.state !== 'closed'
          )
        }
        return out
      })
      writeFileSync(process.env.TODAY_DUMP, JSON.stringify(dump))
    }
    console.log('FACTS', JSON.stringify(facts))
    await page.waitForTimeout(2500)

    await page.locator('.sidebar-dash-row', { hasText: 'Today' }).click()
    await expect(page.locator('.today h1')).toHaveText('Today')
    await page.waitForTimeout(3500)
    mkdirSync(OUT!, { recursive: true })

    for (const [w, h] of [
      [1440, 900],
      [1000, 800],
      [760, 800]
    ]) {
      await app.evaluate(
        ({ BrowserWindow }, [ww, hh]) => BrowserWindow.getAllWindows()[0].setSize(ww, hh),
        [w, h]
      )
      for (const dark of [false, true]) {
        await page.evaluate((d) => {
          document.documentElement.setAttribute('data-theme', d ? 'dark' : 'light')
        }, dark)
        // The sidebar is see-through (vibrancy): give it the backdrop the window has.
        await page.addStyleTag({
          content: `.sidebar{background:${dark ? '#26272e' : '#ececef'}!important}`
        })
        await page.waitForTimeout(900)
        await page.screenshot({
          path: join(OUT!, `today-${TAG}-${w}-${dark ? 'dark' : 'light'}.png`)
        })
      }
    }
    // Further down: Moving (a running agent, the long titles) and Landed today.
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1440, 900))
    for (const dark of [false, true]) {
      await page.evaluate((d) => {
        document.documentElement.setAttribute('data-theme', d ? 'dark' : 'light')
        const el = document.querySelector('[data-testid="today-moving"]')
        el?.scrollIntoView({ block: 'start' })
      }, dark)
      await page.addStyleTag({
        content: `.sidebar{background:${dark ? '#26272e' : '#ececef'}!important}`
      })
      await page.waitForTimeout(900)
      await page.screenshot({
        path: join(OUT!, `today-${TAG}-1440-moving-${dark ? 'dark' : 'light'}.png`)
      })
    }
    // The view never overflows sideways, whatever the width.
    const over = await page.evaluate(() => {
      const el = document.querySelector('.today') as HTMLElement | null
      return el ? el.scrollWidth - el.clientWidth : -1
    })
    console.log('OVERFLOW_X', over)
    expect(over).toBeLessThanOrEqual(1)
  } finally {
    await app.close()
  }
})
