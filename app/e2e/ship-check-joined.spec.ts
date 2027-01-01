import { expect, test } from '@playwright/test'
import { existsSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { panel } from './_app-start'
import { checking, html, plain, serve, wait, type Reply } from './_ship-bad'

/**
 * Ship check's page is made by the same `makePane` as every other page of the browser (main/browser.ts), and none of what
 * that does for a page a person browses with may reach it: its downloads, questions, pop-ups, icons, error page and revival.
 */
const PAGE = (other: string): string =>
  `<!doctype html><head><title>Shop</title><link rel=icon href="${other}/icon.png"></head><body><h1>Shop</h1>
   <button onclick="location.href='/list.csv'">Export</button>
   <button onclick="const a=document.createElement('a');a.href='/list.csv';a.download='list.csv';document.body.append(a);a.click()">Save list</button>
   <button onclick="window.open('/more','x','width=500,height=400')">Open more</button>
   <button onclick="navigator.geolocation.getCurrentPosition(()=>{},(e)=>{document.title='no place '+e.code})">Find me</button>
   <button onclick="document.documentElement.requestFullscreen().then(()=>{document.title='full'},()=>{document.title='not full'})">Big</button></body>`

test('nothing the shared page wiring does reaches a check', async () => {
  test.setTimeout(150_000)
  const other = await serve(() => ({ h: { 'content-type': 'image/png' }, b: 'x' }))
  const s = await serve((u): Reply => (u === '/' ? { b: PAGE(other.url) } : u === '/list.csv' ? { h: { 'content-type': 'text/csv', 'content-disposition': 'attachment; filename=list.csv' }, b: 'a,b' } : plain(u)))
  await checking([s, other], s.url, async (t) => {
    const main = <T,>(js: string): Promise<T> =>
      t.run.app.evaluate(({ BrowserWindow, webContents }, [js, u]) => new Function('BrowserWindow', 'webContents', 'u', `return (${js})`)(BrowserWindow, webContents, u), [js, s.url] as const) as Promise<T>
    const windows = (): Promise<number> => main('BrowserWindow.getAllWindows().length')
    const before = await windows()
    await t.use('ship_look', { check: t.check, url: s.url })
    await t.use('browser_navigate', { url: s.url })
    for (const text of ['Export', 'Save list', 'Open more', 'Find me', 'Big']) {
      await t.use('browser_click', { text })
      await wait(700)
    }
    // No other place was asked, not even for the page's icon.
    expect(other.log).toEqual([])
    expect(await windows()).toBe(before)
    // The page has its window's size, and no question of ours came for it.
    expect(await main('webContents.getAllWebContents().find((w) => w.getURL().startsWith(u)).getTitle()')).not.toBe('full')
    expect(await t.asks()).toEqual([])
    // No row for a file, and no file kept for a yes.
    const pane = await t.page.evaluate(async () => {
      const chats = (await window.cove.userApps.list()).map((a) => a.chatId)
      return Promise.all(chats.map(async (c) => [await window.cove.browserDownloadsNow(`__desktop_chat__::${c}`), await window.cove.browserPermissionNow(`__desktop_chat__::${c}`)]))
    })
    expect(pane).toEqual([[[], null]])
    const held = readdirSync(t.r.data, { recursive: true, encoding: 'utf8' }).filter((f) => /list\.csv|\.part$/.test(f))
    expect(held).toEqual([])
    // It was held back, and the check says so.
    await t.use('apps_hand_in', { say: 'x', put: { checks: [{ id: t.check, ended: true }] } })
    await expect.poll(() => JSON.stringify(t.kept('skipped')), { timeout: 20_000 }).toMatch(/window or a question/i)
    expect(existsSync(join(t.r.data, 'apps', t.id))).toBe(true)
  })
})

test('a server that asks for a password gets none: no window for the person, and the check goes on', async () => {
  test.setTimeout(150_000)
  const shut = { s: 401, h: { 'www-authenticate': 'Basic realm="Shop"' }, b: '<h1>Members only</h1>' }
  const s = await serve((u): Reply => (u === '/' ? html('<h1>Shop</h1><a href=/staff>Staff</a>') : u === '/staff' ? shut : plain(u)))
  await checking([s], s.url, async (t) => {
    const from = Date.now()
    await t.use('ship_look', { check: t.check, url: s.url })
    await t.use('browser_navigate', { url: `${s.url}/staff` })
    // It hangs on no question: waiting for a person would take until the page is given up (PAGE_MS).
    expect(Date.now() - from).toBeLessThan(40_000)
    const said = await t.use('browser_read_page', {})
    expect(said).toContain('Members only')
    expect(said).not.toContain('sign-in')
    const pages = await t.run.app.evaluate(({ webContents }) => webContents.getAllWebContents().map((w) => w.getURL()))
    expect(pages.filter((u) => /http-auth|username/i.test(decodeURIComponent(u)))).toEqual([])
    expect(s.log.filter((x) => x === 'GET /staff').length).toBeGreaterThan(1)
  })
})

test('a page that does not answer or dies is not replaced or brought back', async () => {
  test.setTimeout(150_000)
  const s = await serve((u): Reply => (u === '/' ? html('<h1>Shop</h1><a href=/gone>Gone</a>') : u === '/gone' ? null : plain(u)))
  await checking([s], s.url, async (t) => {
    await t.use('ship_look', { check: t.check, url: s.url })
    await t.use('browser_navigate', { url: s.url })
    const own = (what: string): Promise<unknown> =>
      t.run.app.evaluate(({ webContents }, [u, what]) => {
        const w = webContents.getAllWebContents().find((w) => w.getURL().startsWith(u))
        if (!w) return 'none'
        if (what === 'crash') w.forcefullyCrashRenderer()
        return w.isCrashed()
      }, [s.url, what] as const)
    const loads = (): number => s.log.filter((x) => x === 'GET /').length
    expect(await own('look')).toBe(false)
    const was = loads()
    await own('crash')
    await wait(2500)
    expect(await own('look')).not.toBe(false)
    expect(loads()).toBe(was)
    // The next address opens in a page with the same limits.
    expect(await t.use('browser_navigate', { url: 'http://127.0.0.1:9/' })).not.toContain('Now at')
    t.over()
    await expect(panel(t.page)).toHaveAttribute('data-state', 'last', { timeout: 20_000 })
  })
})
