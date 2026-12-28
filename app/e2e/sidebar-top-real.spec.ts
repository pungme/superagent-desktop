import { test, expect } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { rig } from './_user-apps'

const DATA = process.env.COVE_PERF_DATA
const OUT = process.env.TOP_SHOTS
const DRAFT = process.env.TOP_DRAFT === '1'
test.skip(!DATA || !OUT, 'set COVE_PERF_DATA and TOP_SHOTS')

test('sidebar top: real-data copy, themes, density and reachable controls', async () => {
  test.setTimeout(300_000)
  const r = rig()
  mkdirSync(OUT!, { recursive: true })
  for (const f of ['cove.db', 'transcripts.sqlite'])
    execFileSync('cp', ['-c', join(DATA!, f), join(r.data, f)])
  execFileSync('/usr/bin/sqlite3', [
    join(r.data, 'cove.db'),
    `update chats set provider='claude', cwd=case when cwd is null then null else '${join(r.tmp, 'proj')}' end; update workspaces set path='${join(r.tmp, 'proj')}'`
  ])
  const { app, page } = await r.launch()
  const results: object[] = []
  try {
    // The person's active workspace can change between data copies. Test the large Default one.
    await page.evaluate(() => window.cove.spacesSwitch('default'))
    await page.reload()
    await expect(page.getByTestId('sidebar-conductor-row').first()).toBeVisible({ timeout: 60000 })
    const overview = await page.evaluate(() => window.cove.conductorOverview())
    const spaces = await page.evaluate(() => window.cove.spacesList())
    const shape = await page.evaluate(async () => {
      const tree = await window.cove.storeTree()
      const chats = await window.cove.chatListAll()
      const seen = Object.fromEntries(chats.map((c) => [c.id, 0]))
      localStorage.setItem('cove.chatSeen', JSON.stringify(seen))
      return {
        projects: tree.flatMap((g) => g.workspaces).length,
        pinned: chats.filter((c) => c.pinned).length,
        workspaces: (await window.cove.spacesList()).spaces.length
      }
    })
    expect(shape.projects).toBeGreaterThan(20)
    expect(shape.pinned).toBeGreaterThan(0)
    expect(shape.workspaces).toBeGreaterThan(1)
    results.push(shape)
    const mock = async (needs: number, apps: number, oneSpace = false): Promise<void> => {
      await app.evaluate(
        ({ ipcMain }, { overview, needs, apps, spaces, oneSpace }) => {
          ipcMain.removeHandler('conductor:overview')
          ipcMain.handle('conductor:overview', () =>
            overview.map((row, i) => ({ ...row, needsYou: i === 0 ? needs : 0 }))
          )
          ipcMain.removeHandler('user-apps:list')
          ipcMain.handle('user-apps:list', () =>
            Array.from({ length: apps }, (_, i) => ({
              id: `sidebar-test-${i}`,
              name: ['Spending', 'Reading list', 'Summer in Copenhagen'][i],
              chatId: `sidebar-test-chat-${i}`,
              icon: ['chart', 'book', 'plane'][i],
              color: 'blue',
              position: i,
              createdAt: 1,
              updatedAt: 1,
              working: false,
              unsaved: false
            }))
          )
          ipcMain.removeHandler('spaces:list')
          ipcMain.handle('spaces:list', () => ({
            ...spaces,
            spaces: (oneSpace
              ? spaces.spaces.filter((s) => s.id === spaces.active)
              : spaces.spaces
            ).map((s) => ({
              ...s,
              name:
                needs === 12 && s.id === spaces.active
                  ? 'Design and engineering across all our projects'
                  : s.name
            }))
          }))
        },
        { overview, needs, apps, spaces, oneSpace }
      )
    }
    const prepare = async (theme: string, width: number, folded = true): Promise<void> => {
      await page.evaluate(
        ({ theme, width, folded }) => {
          localStorage.setItem('cove.theme', theme)
          localStorage.removeItem('cove.overlay')
          localStorage.setItem('cove.sidebarWidth', String(width))
          localStorage.setItem('sidebar.recentsCollapsed', folded ? '1' : '0')
          localStorage.setItem('sidebar.appsCollapsed', '0')
        },
        { theme, width, folded }
      )
      await page.reload()
      await expect(page.getByTestId('sidebar-conductor-row').first()).toBeVisible({
        timeout: 60000
      })
      await expect(page.getByTestId('workspace-switcher')).toBeVisible()
      await page.addStyleTag({
        content: `.sidebar { background: ${theme === 'dark' ? '#242426' : '#ededee'} !important; transition:none!important }`
      })
      await page.mouse.move(1100, 800)
      await page.waitForTimeout(400)
    }
    const shot = async (name: string): Promise<void> => {
      await page.mouse.move(1100, 800)
      await page.evaluate(() => (document.activeElement as HTMLElement)?.blur())
      const box = (await page.locator('.sidebar').boundingBox())!
      await page.screenshot({
        path: join(OUT!, `${name}.png`),
        clip: { x: box.x, y: 0, width: box.width, height: 700 }
      })
    }
    await mock(3, 0)
    if (DRAFT) {
      for (const theme of ['light', 'dark']) {
        await prepare(theme, 324)
        results.push({
          theme,
          beforeHeadingY: (await page
            .locator('.sidebar-conductor > .sidebar-group-head')
            .boundingBox())!.y
        })
        await shot(`before-${theme}`)
        for (const direction of ['compact', 'paired', 'grouped']) {
          await prepare(theme, 324)
          await page.evaluate((direction) => {
            for (const el of document.querySelectorAll(
              '.sidebar-recents,.sidebar-apps,.sidebar-conductor'
            ))
              el.classList.add('sidebar-top-section')
            if (direction !== 'compact') {
              const nav = document.createElement('div')
              nav.className = 'sidebar-top-nav'
              const rows = [
                ...document.querySelectorAll('.sidebar-scroll > .sidebar-dash-row')
              ].slice(0, 2)
              rows[0].before(nav)
              rows.forEach((row) => nav.appendChild(row))
            }
            const add = document.querySelector('.sidebar-apps .group-add')!
            add.classList.add('sidebar-apps-create')
            add.append('New app…')
            document.querySelector('.sidebar-apps .uapp-new')?.remove()
          }, direction)
          await page.addStyleTag({ content: readFileSync(join(OUT!, `${direction}.css`), 'utf8') })
          await shot(`${direction}-${theme}`)
        }
      }
      writeFileSync(join(OUT!, 'before-checks.json'), JSON.stringify(results, null, 2))
      return
    }
    for (const theme of ['light', 'dark']) {
      await mock(3, 0)
      await prepare(theme, 324)
      await shot(`after-${theme}`)
      const heading = await page.locator('.sidebar-conductor > .sidebar-group-head').boundingBox()
      results.push({ theme, conductorHeadingY: heading!.y })
      await expect(page.getByRole('button', { name: 'New app', exact: true })).toHaveCount(1)
      await page.getByRole('button', { name: 'New app', exact: true }).focus()
      await page.keyboard.press('Enter')
      await expect(page.getByTestId('new-app-sheet')).toBeVisible()
      await page.getByRole('button', { name: 'Cancel', exact: true }).click()
      const nav = page.locator('.sidebar-top-nav')
      const checkSelection = async (
        selected: 'Today' | 'Routines' | null,
        tag: string
      ): Promise<void> => {
        await page.mouse.move(1100, 800)
        await page.evaluate(() => (document.activeElement as HTMLElement)?.blur())
        for (const name of ['Today', 'Routines']) {
          const button = nav.getByRole('button', { name, exact: true })
          if (selected === name) {
            await expect(button).toHaveAttribute('aria-current', 'page')
            await expect(button).toHaveClass(/\bon\b/)
          } else {
            await expect(button).not.toHaveAttribute('aria-current', 'page')
            await expect(button).not.toHaveClass(/\bon\b/)
          }
        }
        await expect(page.locator('.today-host .today')).toHaveCount(selected === 'Today' ? 1 : 0)
        await expect(page.getByTestId('routines-overview')).toHaveCount(
          selected === 'Routines' ? 1 : 0
        )
        const fills = await nav
          .locator('button')
          .evaluateAll((els) => els.map((el) => getComputedStyle(el).backgroundColor))
        if (selected) expect(fills[0]).not.toBe(fills[1])
        else expect(fills[0]).toBe(fills[1])
        results.push({ theme, selection: tag, selected, fills })
        await shot(`selection-${theme}-${tag}`)
        await page.screenshot({ path: join(OUT!, `window-${theme}-${tag}.png`) })
      }
      await checkSelection(null, 'neither')
      for (const name of ['Today', 'Routines'] as const) {
        const button = nav.getByRole('button', { name, exact: true })
        await button.focus()
        await page.keyboard.press('Enter')
        await checkSelection(name, name.toLowerCase())
        // Reload restores the actual page; it must also restore only its highlight.
        await page.reload()
        await expect(page.getByTestId('workspace-switcher')).toBeVisible()
        await page.addStyleTag({
          content: `.sidebar { background: ${theme === 'dark' ? '#242426' : '#ededee'} !important }`
        })
        await checkSelection(name, `${name.toLowerCase()}-restored`)
      }
      await page.evaluate(() => window.dispatchEvent(new CustomEvent('cove:open-settings')))
      await expect(page.locator('.settings-page')).toBeVisible()
      await checkSelection(null, 'settings')
      await page.evaluate(() => window.dispatchEvent(new CustomEvent('cove:close-dashboard')))
      await checkSelection(null, 'closed')
      await page.getByTestId('workspace-switcher').focus()
      await page.keyboard.press('ArrowDown')
      await expect(page.locator('.ws-switch-menu')).toBeVisible()
      await page.keyboard.press('Escape')
      await expect(page.getByTestId('workspace-switcher')).toBeFocused()
      for (const width of [200, 220, 324, 460])
        for (const needs of [0, 3, 12]) {
          const apps = needs === 3 ? 0 : 3
          await mock(needs, apps, needs === 0)
          await prepare(theme, width, needs !== 12)
          await expect(page.locator('.sidebar-apps .uapp-row[data-app-id]')).toHaveCount(apps)
          await page.getByTestId('workspace-switcher').click()
          await expect(page.locator('.ws-switch-pick')).toHaveCount(
            needs === 0 ? 1 : spaces.spaces.length
          )
          await page.keyboard.press('Escape')
          const badge = page.getByTestId('sidebar-conductor-needs')
          if (needs) {
            await expect(badge).toContainText(String(needs))
            const gap = await badge.evaluate((el) => {
              const caret = el.parentElement!.querySelector('.sidebar-chats-caret')!
              return el.getBoundingClientRect().left - caret.getBoundingClientRect().right
            })
            expect(gap).toBeGreaterThanOrEqual(8)
            results.push({ theme, width, needs, disclosureToBadgeGap: gap })
          } else await expect(badge).toHaveCount(0)
          if (needs)
            await expect(
              page.getByTestId('sidebar-conductor').locator('.sidebar-chats-toggle').first()
            ).toHaveAccessibleName(`Conductor, ${needs} agents need you`)
          if (needs === 12)
            await expect(
              page.locator('.sidebar-recents .activity-dot.unread').first()
            ).toBeVisible()
          const toggle = page
            .getByTestId('sidebar-recents')
            .getByRole('button', { name: /Recents/ })
            .first()
          const expanded = await toggle.getAttribute('aria-expanded')
          await toggle.focus()
          await page.keyboard.press('Space')
          await expect(toggle).toHaveAttribute(
            'aria-expanded',
            expanded === 'true' ? 'false' : 'true'
          )
          await page.keyboard.press('Space')
          // Long name uses the actual profile layout; Windows uses the application's platform class.
          if (needs === 12)
            await page.locator('.ws-switch-name').evaluate((el) => {
              el.textContent = 'Design and engineering across all our projects'
            })
          if (needs === 0)
            await page.evaluate(() => document.documentElement.classList.add('platform-win'))
          const overflow = await page
            .locator('.sidebar-top-nav,.sidebar-top-section > .sidebar-group-head')
            .evaluateAll((els) =>
              els.filter((el) => el.scrollWidth > el.clientWidth + 1).map((el) => el.className)
            )
          expect(overflow).toEqual([])
          const navHeights = await page
            .locator('.sidebar-top-nav > button')
            .evaluateAll((els) => els.map((el) => el.getBoundingClientRect().height))
          expect(Math.max(...navHeights)).toBeLessThanOrEqual(38)
          const profile = (await page.getByTestId('workspace-switcher').boundingBox())!
          const drag = (await page.locator('.sidebar-drag-region').boundingBox())!
          expect(profile.y).toBeGreaterThanOrEqual(drag.y + drag.height)
          const icon = await page
            .getByTestId('workspace-switcher')
            .getByTestId('space-icon')
            .boundingBox()
          expect(icon!.width).toBe(30)
          await shot(`state-${theme}-${width}-${needs}-${apps}`)
          results.push({ theme, width, needs, apps, recentsOpen: needs === 12, overflow })
        }
    }
    for (const theme of ['light', 'dark']) {
      await mock(12, 3)
      await prepare(theme, 200)
      await page.evaluate(() => {
        const row = document.createElement('button')
        row.className = 'sidebar-item uapp-row uapp-new'
        row.dataset.testid = 'get-apps-layout-fixture'
        row.innerHTML =
          '<span class="uapp-plus" aria-hidden="true">+</span><span class="sidebar-item-name">Get apps…</span>'
        document.querySelector('.sidebar-apps')!.append(row)
      })
      const row = page.getByTestId('get-apps-layout-fixture')
      await expect(row).toBeVisible()
      expect(await row.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
      const bounds = (await row.boundingBox())!
      const conductorHead = (await page
        .locator('.sidebar-conductor > .sidebar-group-head')
        .boundingBox())!
      expect(conductorHead.y).toBeGreaterThanOrEqual(bounds.y + bounds.height)
      await shot(`get-apps-room-${theme}`)
      results.push({ theme, getAppsRowFits: true, width: 200 })
    }
    await prepare('dark', 460, false)
    // The pinned rows and project list still render below the redesigned area.
    await page.getByTestId('projects-head').scrollIntoViewIfNeeded()
    await shot('projects-and-pinned-dark')
    await page.locator('.sidebar-scroll').evaluate((el) => {
      el.scrollTop = 0
    })
    const appsToggle = page.getByTestId('sidebar-apps').locator('.sidebar-chats-toggle')
    await appsToggle.click()
    await expect(page.locator('.sidebar-apps [data-app-id]')).toHaveCount(0)
    await expect(page.getByTestId('new-app')).toBeVisible()
    await appsToggle.press('Enter')
    await expect(page.locator('.sidebar-apps [data-app-id]')).toHaveCount(3)
    const conductorToggle = page
      .getByTestId('sidebar-conductor')
      .locator('.sidebar-chats-toggle')
      .first()
    await conductorToggle.click()
    await expect(page.getByTestId('sidebar-conductor-row')).toHaveCount(0)
    await expect(page.getByTestId('sidebar-conductor-needs')).toContainText('12')
    await conductorToggle.press('Enter')
    const add = page.getByTestId('sidebar-conductor-add')
    await add.focus()
    await page.keyboard.press('Enter')
    await expect(page.getByRole('list', { name: 'Start a Conductor for' })).toBeVisible()
    await add.press('Enter')
    await expect(page.getByRole('list', { name: 'Start a Conductor for' })).toHaveCount(0)
    writeFileSync(join(OUT!, 'checks.json'), JSON.stringify(results, null, 2))
  } finally {
    await app.close()
  }
})
