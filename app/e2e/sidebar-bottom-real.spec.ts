import { test, expect, type ElectronApplication, type Page } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { rig, type Rig } from './_user-apps'

/**
 * The two ends of the sidebar's list and its foot (2026-12-30, "design details please": PINNED was
 * sliced in half above the bar). The list fades out instead of being cut, the last row at the end is
 * whole and clear of the fade, and the fade takes no clicks.
 */
const DATA = process.env.COVE_PERF_DATA
const OUT = process.env.SIDEBAR_SHOTS
const TAG = process.env.SIDEBAR_TAG || 'after'
test.skip(!DATA || !OUT, 'set COVE_PERF_DATA and SIDEBAR_SHOTS')

type Foot = 'week' | 'unread' | 'apikey' | 'high'

async function account(app: ElectronApplication, foot: Foot): Promise<void> {
  await app.evaluate(({ ipcMain }, foot) => {
    const percent = foot === 'high' ? 93 : 26
    const a = {
      id: 'e2e',
      provider: 'claude',
      name: 'Your Claude login',
      kind: foot === 'apikey' ? 'apikey' : 'login',
      limitedUntil: null,
      detail: 'e2e@example.com · max',
      needsAuth: null,
      isDefault: true,
      usage:
        foot === 'week' || foot === 'high'
          ? { windows: [{ label: 'Weekly', percent, resetsAt: null }], at: Date.now() }
          : null
    }
    ipcMain.removeHandler('accounts:for-chat')
    ipcMain.handle('accounts:for-chat', () => a)
    ipcMain.removeHandler('accounts:list')
    ipcMain.handle('accounts:list', () => ({
      claude: [a, { ...a, id: 'second', name: 'Second account', isDefault: false }],
      codex: [],
      antigravity: []
    }))
    ipcMain.removeHandler('accounts:refresh-usage')
    ipcMain.handle('accounts:refresh-usage', () => {})
  }, foot)
}

async function prepare(page: Page, theme: string, width: number): Promise<void> {
  await page.evaluate(
    ({ theme, width }) => {
      localStorage.setItem('cove.theme', theme)
      localStorage.removeItem('cove.overlay')
      localStorage.setItem('cove.sidebarWidth', String(width))
    },
    { theme, width }
  )
  await page.reload()
  await expect(page.locator('.sidebar-footer .usage-footer-btn')).toBeVisible({ timeout: 60_000 })
  await page.mouse.move(1100, 500)
  await page.waitForTimeout(1500)
}

/** 'label' puts a section label across the list's bottom edge, the person's own picture. */
async function scrollTo(page: Page, where: 'top' | 'middle' | 'label' | 'end'): Promise<void> {
  await page.locator('.sidebar-scroll').evaluate((el, where) => {
    if (where === 'top') el.scrollTop = 0
    else if (where === 'end') el.scrollTop = el.scrollHeight
    else if (where === 'middle') el.scrollTop = (el.scrollHeight - el.clientHeight) / 2
    else {
      el.scrollTop = 0
      const label = [...el.querySelectorAll('.pinned-section-label, .sidebar-group-head')].find(
        (e) => e.getBoundingClientRect().top > el.getBoundingClientRect().bottom
      )
      if (!label) return
      const r = label.getBoundingClientRect()
      el.scrollTop = (r.top + r.bottom) / 2 - el.getBoundingClientRect().bottom
    }
  }, where)
  await page.waitForTimeout(300)
}

async function shot(page: Page, name: string, part: 'corner' | 'top' | 'whole'): Promise<void> {
  const side = (await page.locator('.sidebar').boundingBox())!
  const height = page.viewportSize()?.height ?? (await page.evaluate(() => innerHeight))
  const clip = { x: 0, y: 0, width: Math.ceil(side.width) + 16, height }
  if (part === 'corner') Object.assign(clip, { y: height - 170, height: 170 })
  if (part === 'top') Object.assign(clip, { height: 190 })
  await page.screenshot({ path: join(OUT!, `${TAG}-${name}.png`), clip, scale: 'device' })
}

const measure = (page: Page): Promise<Record<string, unknown>> =>
  page.evaluate(() => {
    const box = (sel: string): number[] | null => {
      const el = document.querySelector(sel)
      if (!el || !el.getClientRects().length) return null
      const r = el.getBoundingClientRect()
      return [r.left, r.top, r.right, r.bottom].map((n) => Math.round(n * 100) / 100)
    }
    const scroll = document.querySelector('.sidebar-scroll') as HTMLElement
    const s = getComputedStyle(scroll)
    const kids = [...scroll.querySelectorAll('*')].filter((e) => e.getClientRects().length)
    return {
      dpr: devicePixelRatio,
      sidebar: box('.sidebar'),
      switcher: box('.ws-switch-btn'),
      scroll: box('.sidebar-scroll'),
      firstRow: box('.sidebar-top-nav'),
      lastBottom: Math.max(...kids.map((b) => b.getBoundingClientRect().bottom)),
      card: box('.sidebar-conductor-row'),
      dock: box('.sidebar-dock'),
      ring: box('.usage-ring'),
      logo: box('.usage-ring .provider-logo, .usage-ring > :last-child'),
      pct: box('.usage-footer-pct'),
      which: box('.usage-footer-which'),
      gear: box('.sidebar-footer > .sidebar-settings:nth-of-type(1)'),
      fold: box('.sidebar-footer > .sidebar-settings:nth-of-type(2)'),
      mask: s.maskImage,
      scrolls: scroll.scrollHeight > scroll.clientHeight,
      scrollHeight: scroll.scrollHeight,
      clientHeight: scroll.clientHeight
    }
  })

async function launch(r: Rig): ReturnType<Rig['launch']> {
  return r.launch({}, ['--force-device-scale-factor=2'])
}

test('sidebar ends: a long list on real-shaped data', async () => {
  test.setTimeout(400_000)
  const r = rig()
  mkdirSync(OUT!, { recursive: true })
  for (const f of ['cove.db', 'transcripts.sqlite'])
    execFileSync('cp', ['-c', join(DATA!, f), join(r.data, f)])
  execFileSync('/usr/bin/sqlite3', [
    join(r.data, 'cove.db'),
    `update chats set provider='claude', cwd=case when cwd is null then null else '${join(r.tmp, 'proj')}' end; update workspaces set path='${join(r.tmp, 'proj')}'`
  ])
  const { app, page } = await launch(r)
  const results: Record<string, unknown> = {}
  try {
    await page.evaluate(() => window.cove.spacesSwitch('default'))
    await account(app, 'week')
    for (const theme of ['light', 'dark']) {
      for (const width of [324, 225, 200, 460]) {
        await prepare(page, theme, width)
        for (const where of ['top', 'label', 'middle', 'end'] as const) {
          await scrollTo(page, where)
          const tag = `${theme}-${width}-${where}`
          await shot(page, `${tag}-corner`, 'corner')
          if (width === 324) {
            await shot(page, `${tag}-topedge`, 'top')
            await shot(page, `${tag}-whole`, 'whole')
          }
          const m = await measure(page)
          results[tag] = m
          expect(m.scrolls).toBe(true)
          if (TAG !== 'after') continue
          const scroll = m.scroll as number[]
          const dock = m.dock as number[]
          expect(m.mask).toContain('linear-gradient')
          // At the end everything in the list is whole and above the fade.
          if (where === 'end') expect(m.lastBottom as number).toBeLessThanOrEqual(scroll[3] - 19.5)
          // At the top the first row starts below the top fade.
          if (where === 'top')
            expect((m.firstRow as number[])[1]).toBeGreaterThanOrEqual(scroll[1] + 13.5)
          expect(scroll[3]).toBeLessThanOrEqual(dock[1])
          // The fade reaches under the workspace button, which keeps its clicks.
          const button = m.switcher as number[]
          const onButton = await page.evaluate(
            ([x, y]) => !!document.elementFromPoint(x, y)?.closest('.ws-switch-btn'),
            [(button[0] + button[2]) / 2, button[3] - 2]
          )
          expect(onButton).toBe(true)
          // The fade takes no clicks: what is under the pointer in it is the list itself.
          const owner = await page.evaluate(
            ([x, y]) => !!document.elementFromPoint(x, y)?.closest('.sidebar-scroll'),
            [(scroll[0] + scroll[2]) / 2, scroll[3] - 3]
          )
          expect(owner).toBe(true)
        }
      }
      for (const foot of ['unread', 'apikey', 'high'] as const) {
        await account(app, foot)
        for (const width of [225, 324]) {
          await prepare(page, theme, width)
          await shot(page, `${theme}-${width}-foot-${foot}`, 'corner')
        }
      }
      await account(app, 'week')
      // A word lying across the top edge, the hardest case for the short fade there.
      await prepare(page, theme, 225)
      await page.locator('.sidebar-scroll').evaluate((el) => {
        const name = el.querySelectorAll('.sidebar-item-name')[6]
        const r = name.getBoundingClientRect()
        el.scrollTop += (r.top + r.bottom) / 2 - el.getBoundingClientRect().top - 3
      })
      await page.waitForTimeout(300)
      await shot(page, `${theme}-225-word-topedge`, 'top')
      // Folded by a narrow window and shown over the content: the same foot, on a solid panel.
      await prepare(page, theme, 324)
      await page.evaluate(() =>
        document.querySelector('.app')!.classList.add('sidebar-collapsed', 'sidebar-peek')
      )
      await page.waitForTimeout(500)
      await scrollTo(page, 'label')
      await shot(page, `${theme}-peek-corner`, 'corner')
    }
  } finally {
    writeFileSync(join(OUT!, `${TAG}-measures.json`), JSON.stringify(results, null, 2))
    await app.close()
  }
})

test('sidebar ends: a short list is left alone', async () => {
  test.setTimeout(150_000)
  const r = rig()
  mkdirSync(OUT!, { recursive: true })
  const { app, page } = await launch(r)
  try {
    await account(app, 'week')
    for (const theme of ['light', 'dark']) {
      await prepare(page, theme, 324)
      await shot(page, `${theme}-short-whole`, 'whole')
      const m = await measure(page)
      expect(m.scrolls).toBe(false)
    }
  } finally {
    await app.close()
  }
})

/** Frame times while the list is wheeled, with the fade and with it taken off, in a window that draws. */
test('sidebar ends: the fade costs no frames', async () => {
  test.setTimeout(200_000)
  const r = rig()
  for (const f of ['cove.db', 'transcripts.sqlite'])
    execFileSync('cp', ['-c', join(DATA!, f), join(r.data, f)])
  execFileSync('/usr/bin/sqlite3', [
    join(r.data, 'cove.db'),
    `update chats set provider='claude', cwd=case when cwd is null then null else '${join(r.tmp, 'proj')}' end; update workspaces set path='${join(r.tmp, 'proj')}'`
  ])
  const { app, page } = await launch(r)
  try {
    await page.evaluate(() => window.cove.spacesSwitch('default'))
    await account(app, 'week')
    await prepare(page, 'light', 225)
    // Fully transparent and click-through (main/quiet.ts): it draws, nobody sees it.
    await app.evaluate(({ BrowserWindow }) => {
      const w = BrowserWindow.getAllWindows()[0]
      const base = Object.getPrototypeOf(BrowserWindow.prototype)
      base.showInactive.call(w)
    })
    await page.waitForTimeout(3000)
    const run = (off: boolean): Promise<{ frames: number; median: number; p95: number }> =>
      page.evaluate(async (off) => {
        const el = document.querySelector('.sidebar-scroll') as HTMLElement
        el.style.maskImage = off ? 'none' : ''
        const times: number[] = []
        let last = performance.now()
        el.scrollTop = 0
        for (let i = 0; i < 300; i++) {
          el.scrollTop += 6
          const now = await new Promise<number>((r) => requestAnimationFrame(r))
          times.push(now - last)
          last = now
        }
        times.sort((a, b) => a - b)
        return {
          frames: times.length,
          median: times[150],
          p95: times[285]
        }
      }, off)
    const results: Record<string, unknown>[] = []
    for (let i = 0; i < 3; i++)
      for (const off of [true, false]) results.push({ mask: !off, ...(await run(off)) })
    console.log(JSON.stringify(results))
    writeFileSync(join(OUT!, 'frames.json'), JSON.stringify(results, null, 2))
  } finally {
    await app.close()
  }
})
