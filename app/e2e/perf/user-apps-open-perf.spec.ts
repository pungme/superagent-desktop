import { test, expect } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { copyFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { inApp, rig } from '../_user-apps'

/**
 * What one open app costs: the same window with no app, with one on screen that nobody touches, with
 * one in constant use (a press twice a second and a page that keeps scrolling), and after leaving it.
 *
 *   PERF=1 APPS_PAGE=<html> npx playwright test e2e/perf/user-apps-open-perf.spec.ts
 *
 * Quiet: the window is not on the screen, but told to paint as if it were (setBackgroundThrottling).
 */
const PAGE = process.env.APPS_PAGE
const MS = Number(process.env.PERF_PHASE_MS || 15_000)

test('one open app', async () => {
  test.skip(process.env.PERF !== '1' || !PAGE, 'set PERF=1 and APPS_PAGE')
  test.setTimeout(6 * 60_000)
  const r = rig()
  copyFileSync(PAGE!, join(r.pages, 'one.html'))
  const words = 'Make me a spending dashboard.'
  const { app, page } = await r.launch({
    FAKE_MAP: JSON.stringify([[words, 'one', 'Your dashboard is ready.']])
  })
  const cpu = async (): Promise<Map<string, number>> => {
    const procs = await app.evaluate(({ app }) =>
      app.getAppMetrics().map((m) => ({ pid: m.pid, type: m.type }))
    )
    const s = execFileSync('ps', ['-o', 'pid=,time=', '-p', procs.map((p) => p.pid).join(',')], {
      encoding: 'utf8'
    })
    const out = new Map<string, number>()
    for (const l of s.split('\n')) {
      const m = /^\s*(\d+)\s+(?:(\d+):)?(\d+):([\d.]+)/.exec(l)
      if (!m) continue
      const type = procs.find((p) => p.pid === Number(m[1]))!.type
      out.set(`${type}:${m[1]}`, Number(m[2] ?? 0) * 3600 + Number(m[3]) * 60 + Number(m[4]))
    }
    return out
  }
  const got: Record<string, unknown>[] = []
  const phase = async (what: string): Promise<number> => {
    await page.waitForTimeout(4000)
    const a = await cpu()
    const t = Date.now()
    await page.waitForTimeout(MS)
    const b = await cpu()
    const secs = (Date.now() - t) / 1000
    const by: Record<string, number> = {}
    let sum = 0
    for (const [k, v] of b) {
      const used = ((v - (a.get(k) ?? 0)) / secs) * 100
      sum += used
      by[k.split(':')[0]] = Math.round(((by[k.split(':')[0]] ?? 0) + used) * 10) / 10
    }
    got.push({ what, cpuPct: Math.round(sum * 10) / 10, processes: b.size, by })
    return sum
  }
  const paint = (): Promise<void> =>
    app.evaluate(({ BrowserWindow, webContents }) => {
      BrowserWindow.getAllWindows()[0].webContents.setBackgroundThrottling(false)
      for (const w of webContents.getAllWebContents())
        if (w.getURL().startsWith('sa-app://')) w.setBackgroundThrottling(false)
    })
  try {
    const { id } = (await page.evaluate((b) => window.cove.userApps.make(b), words))!
    const file = join(r.data, 'apps', id, 'files', 'index.html')
    await expect.poll(() => existsSync(file), { timeout: 30_000 }).toBe(true)
    await page.evaluate(() => window.dispatchEvent(new CustomEvent('cove:new-chat')))
    await paint()
    // Start-up work out of the way first.
    await page.waitForTimeout(Number(process.env.PERF_SETTLE_MS || 45_000))
    await phase('no app on screen')
    await page.locator(`.uapp-row[data-app-id="${id}"]`).click()
    await expect.poll(() => inApp(app, id, 'document.readyState')).toBe('complete')
    await paint()
    const idle = await phase('app open, untouched')
    await inApp(
      app,
      id,
      `(()=>{let i=0,y=0,d=6;const b=[...document.querySelectorAll('button')];window.__n=0;
        window.__t=setInterval(()=>b[i++%b.length]?.click(),500);
        (function f(){if(!window.__t)return;window.__n++;const m=document.documentElement.scrollHeight-innerHeight;
          y+=d;if(y>=m||y<=0)d=-d;scrollTo(0,y);requestAnimationFrame(f)})()})()`
    )
    await phase('app in constant use')
    const frames = Number(await inApp(app, id, 'window.__n'))
    await inApp(app, id, 'clearInterval(window.__t);window.__t=0')
    await page.evaluate(() => window.dispatchEvent(new CustomEvent('cove:new-chat')))
    await phase('left the app')
    console.log('OPENAPP', JSON.stringify({ frames, got }))
    expect(frames, 'the page really drew').toBeGreaterThan(MS / 1000)
    expect(idle).toBeLessThan((got[0].cpuPct as number) + 2)
  } finally {
    await app.close()
  }
})
