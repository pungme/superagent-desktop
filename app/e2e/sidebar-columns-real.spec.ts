import { test, expect, _electron as electron, type Page } from '@playwright/test'
import { join } from 'path'
import { mkdirSync, mkdtempSync, copyFileSync, existsSync } from 'fs'
import { tmpdir } from 'os'
import { execFileSync } from 'child_process'

/**
 * The sidebar's two columns ("you cant be serious with this alignment", 2026-12-15): every icon at
 * the top of the sidebar (the workspace badge, Today, Routines, each section header's mark, the
 * first rows' icons) starts at one x, and every label (workspace name, Today, Routines, RECENTS,
 * CONDUCTOR, CHATS, PROJECTS, the rows' titles) at another. Measured on a CLONE of the real stores
 * (COVE_PERF_DATA) at the person's sidebar width and a narrow one, light and dark, Recents open and
 * folded. COLS_SHOTS saves the sidebar; COLS_CHECK=0 only logs (an old build).
 */
const DATA = process.env.COVE_PERF_DATA
const OUT = process.env.COLS_SHOTS
const CHECK = process.env.COLS_CHECK !== '0'
const APP_OUT = process.env.COVE_APP_OUT ?? join(__dirname, '..', 'out')
test.skip(!DATA, 'set COVE_PERF_DATA')

type Edge = { what: string; icon?: number; label?: number; bare?: number }

/** Left x of each icon and label, relative to the sidebar. Labels are measured on their text. */
const measure = (page: Page): Promise<Edge[]> =>
  page.evaluate(() => {
    const side = document.querySelector('.sidebar')!.getBoundingClientRect().left
    const x = (el: Element | null | undefined): number | undefined => {
      if (!el) return undefined
      const r = el.getBoundingClientRect()
      return r.width ? Math.round((r.left - side) * 10) / 10 : undefined
    }
    /** Where the first visible letter of an element's own text starts. */
    const textX = (el: Element | null | undefined): number | undefined => {
      if (!el) return undefined
      const walk = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
      for (let n = walk.nextNode(); n; n = walk.nextNode()) {
        if (!n.textContent?.trim()) continue
        const range = document.createRange()
        const at = n.textContent.search(/\S/)
        range.setStart(n, at)
        range.setEnd(n, at + 1)
        const r = range.getBoundingClientRect()
        if (r.width) return Math.round((r.left - side) * 10) / 10
      }
      return undefined
    }
    const out: { what: string; icon?: number; label?: number; bare?: number }[] = []
    // The workspaces are a row of circles: the first circle starts on the icon column (the name
    // follows the circles, so it has no column of its own).
    const ws = document.querySelector('[data-testid="workspace-avatar"]')
    if (ws) out.push({ what: 'workspace', icon: x(ws) })
    for (const row of document.querySelectorAll('.sidebar-scroll > .sidebar-dash-row'))
      out.push({
        what: row.textContent!.trim().split(/\s/)[0],
        icon: x(row.querySelector('svg')),
        label: textX(row)
      })
    for (const head of document.querySelectorAll('.sidebar-scroll .sidebar-group-head')) {
      const title = head.querySelector('.sidebar-group-title')
      if (!title) continue
      const mark = head.querySelector('.sidebar-conductor-mark, .sidebar-head-mark')
      // A header with no mark has no icon to make room for: its title starts on the icon column.
      out.push({
        what: `head:${title.textContent!.trim()}`,
        icon: x(mark),
        ...(mark ? { label: textX(title) } : { bare: textX(title) })
      })
    }
    const recent = document.querySelector('[data-testid="recent-row"]')
    if (
      recent &&
      (recent as HTMLElement).offsetParent &&
      getComputedStyle(recent.closest('.recents-fold-inner')!).visibility !== 'hidden'
    )
      out.push({
        what: 'row:recent',
        icon: x(recent.querySelector('.activity-icon-stack')),
        label: textX(recent.querySelector('.activity-title'))
      })
    const conductor = document.querySelector(
      '.sidebar-conductor-row, [data-testid="conductor-row"]'
    )
    // A Conductor card's 32px tile starts on the icon column; its name sits beside the tile.
    if (conductor)
      out.push({
        what: 'row:conductor',
        icon: x(conductor.querySelector('.project-tile, .ptile, img, svg'))
      })
    for (const fav of [...document.querySelectorAll('.sidebar .fav-row .activity-row')].slice(0, 3))
      out.push({
        what: 'row:favorite',
        icon: x(fav.querySelector('.activity-icon-stack')),
        label: textX(fav.querySelector('.activity-title'))
      })
    for (const more of document.querySelectorAll(
      '.sidebar .recents-more, .sidebar .sidebar-chats-more'
    ))
      // Under rows with icons it starts at their titles, under chat rows (no icon) at the icon column.
      out.push({
        what: `more:${more.textContent!.trim()}`,
        ...(more.closest('.sidebar-favorites, .sidebar-recents')
          ? { label: textX(more) }
          : { bare: textX(more) })
      })
    for (const chat of [
      ...document.querySelectorAll('.sidebar .sidebar-chat-row:not(.sidebar-conductor-row)')
    ].slice(0, 3)) {
      out.push({
        what: 'row:chat',
        bare: textX(chat.querySelector('.sidebar-item-name'))
      })
    }
    for (const project of [
      ...document.querySelectorAll('.sidebar .sidebar-item:not(.sidebar-chat-row)')
    ].slice(0, 6))
      out.push({
        what: `row:project:${project.querySelector('.sidebar-item-name')?.textContent?.trim()}`,
        icon: x(project.querySelector('.sidebar-item-kind')),
        label: textX(project.querySelector('.sidebar-item-name'))
      })
    return out
  })

test('real data: the sidebar keeps one icon column and one label column', async () => {
  test.setTimeout(300_000)
  const data = mkdtempSync(join(tmpdir(), 'cove-cols-'))
  for (const name of ['cove.db', 'transcripts.sqlite'])
    for (const ext of ['', '-wal', '-shm'])
      if (existsSync(join(DATA!, name + ext)))
        execFileSync('/bin/cp', ['-c', join(DATA!, name + ext), join(data, name + ext)])
  const quiet = join(APP_OUT, 'main', 'quiet-launch.cjs')
  copyFileSync(join(__dirname, 'quiet-launch.cjs'), quiet)
  if (OUT) mkdirSync(OUT, { recursive: true })
  const app = await electron.launch({
    args: ['--force-device-scale-factor=2', quiet],
    env: { ...process.env, COVE_USER_DATA: data, NODE_ENV: 'production' }
  })
  const failures: string[] = []
  try {
    const page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    await page.evaluate(() => {
      localStorage.setItem('cove.onboarded', '1')
      localStorage.setItem('cove.connectionsOffered', '1')
    })
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(2000, 1000))
    for (const theme of ['light', 'dark'])
      for (const folded of [false, true])
        for (const w of [306, 220]) {
          await page.evaluate(
            ([t, f, w]) => {
              localStorage.setItem('cove.theme', t as string)
              localStorage.setItem('sidebar.recentsCollapsed', f ? '1' : '0')
              localStorage.setItem('cove.sidebarWidth', String(w))
              localStorage.setItem('cove.sidebarCollapsed', '0')
            },
            [theme, folded, w] as const
          )
          await page.reload()
          await page.waitForSelector('[data-testid="sidebar-recents"]', { timeout: 60_000 })
          await page.waitForTimeout(400)
          // A quiet run has no window vibrancy: give a dark sidebar its backdrop.
          if (theme === 'dark')
            await page.addStyleTag({ content: '.sidebar { background: #1e1e20 !important; }' })
          const tag = `${theme}-${folded ? 'folded' : 'open'}-${w}`
          const edges = await measure(page)
          console.log(`COLS ${tag} ${JSON.stringify(edges)}`)
          if (OUT)
            await page.screenshot({
              path: join(OUT, `${tag}.png`),
              clip: { x: 0, y: 0, width: Math.min(w + 40, 560), height: 900 }
            })
          if (OUT && !folded) {
            // The project rows, further down: the state now rides the icon's corner.
            await page.locator('[data-testid="projects-head"]').scrollIntoViewIfNeeded()
            await page.screenshot({
              path: join(OUT, `${tag}-projects.png`),
              clip: { x: 0, y: 0, width: Math.min(w + 40, 560), height: 900 }
            })
          }
          const icons = edges.filter((e) => e.icon !== undefined)
          const labels = edges.filter((e) => e.label !== undefined)
          // Rows and headers with no icon start on the icon column, not out on the label column.
          const iconCol = Math.min(...icons.map((e) => e.icon!))
          for (const e of edges.filter((e) => e.bare !== undefined))
            if (Math.abs(e.bare! - iconCol) > 1)
              failures.push(
                `${tag}: ${e.what} (no icon) starts at ${e.bare}, icon column is ${iconCol}`
              )
          const spread = (xs: number[]): number => Math.max(...xs) - Math.min(...xs)
          const iconSpread = spread(icons.map((e) => e.icon!))
          const labelSpread = spread(labels.map((e) => e.label!))
          if (iconSpread > 1)
            failures.push(
              `${tag}: icons spread ${iconSpread}px ${icons.map((e) => `${e.what}=${e.icon}`).join(' ')}`
            )
          if (labelSpread > 1)
            failures.push(
              `${tag}: labels spread ${labelSpread}px ${labels.map((e) => `${e.what}=${e.label}`).join(' ')}`
            )
          for (const want of ['workspace', 'Today', 'Routines', 'head:Recents', 'head:Conductor'])
            if (
              !edges.some(
                (e) =>
                  e.what === want &&
                  e.icon !== undefined &&
                  (want === 'workspace' || e.label !== undefined)
              )
            )
              failures.push(`${tag}: ${want} not measured`)
        }
  } finally {
    await app.close().catch(() => {})
  }
  console.log(failures.join('\n'))
  if (CHECK) expect(failures).toEqual([])
})
