import { test, expect } from '@playwright/test'
import { rmSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { panel } from './_app-start'
import { inApp } from './_user-apps'
import { checking, html, plain, serve, SHOTS, wait, type Check, type Reply, type Site } from './_ship-bad'

/** The seventh review: whatever the agent hands in, what was measured and what another check found stay as they are. */
const THEMES = SHOTS ? (['light', 'dark'] as const) : (['light'] as const)
const NOT = 'Nothing was handed in'
const line = (t: Check): Promise<string> => panel(t.page).innerText()
const put = (t: Check, put: object): Promise<string> => t.use('apps_hand_in', { say: 'x', put })
const nav = (t: Check, i: number): Promise<unknown> => inApp(t.run.app, t.id, `document.querySelectorAll('#page nav button')[${i}].click()`)
const end = async (t: Check, id = t.check): Promise<void> => {
  await put(t, { checks: [{ id, ended: true }] })
  t.over()
  await expect(panel(t.page)).toHaveAttribute('data-state', 'last', { timeout: 20_000 })
}
/** The next check begins, of `what` or of the same again. */
const next = async (t: Check, what?: string): Promise<string> => {
  const n = t.kept('checks').length
  rmSync(join(dirname(t.dir), 'done'))
  if (what) await t.page.evaluate(([id, u]) => window.cove.userApps.start(id, { words: u } as never), [t.id, what])
  else await panel(t.page).getByRole('button', { name: 'Check it again' }).click()
  await expect.poll(() => t.kept('checks').length, { timeout: 30_000 }).toBe(n + 1)
  return String(t.kept('checks')[n].id)
}
const broken = (): Promise<Site> => serve((u): Reply => (u === '/' ? html('<h1>Shop</h1><a href=/orders>Orders</a>') : u === '/orders' ? { s: 500, b: '<h1>Broken</h1>' } : plain(u)))
const quiet = (name: string): Promise<Site> => serve((u): Reply => (u === '/' ? html(`<h1>${name}</h1><p>Open daily</p>`) : plain(u)))
const cart = (title: string, weight: string): object => ({ problems: [{ id: 'cart-total', title, meets: 'Tea and cake cost 6.00 together. The cart asks for 3.50.', weight, seen: 2, tries: 2, steps: ['Open the cart'] }] })

for (const theme of THEMES)
  test(`what was measured stays, whatever the id looks like, ${theme}`, async () => {
    test.setTimeout(120_000)
    const s = await broken()
    await checking([s], s.url, async (t) => {
      await t.use('ship_look', { check: t.check, url: s.url })
      await expect.poll(() => t.kept('problems').length).toBe(1)
      await expect.poll(() => t.kept('screens').length).toBe(2)
      const before = (): string => JSON.stringify([t.kept('problems'), t.kept('screens')])
      const was = before()
      const p = String(t.kept('problems')[0].id)
      const s2 = String(t.kept('screens')[1].id)
      for (const f of [(x: string) => x, (x: string) => ` ${x}`, (x: string) => `${x} `, (x: string) => `\n${x}`, (x: string) => `\u00a0${x}`, (x: string) => `\u2003${x}\t`, (x: string) => `\ufeff${x}`]) {
        expect(await put(t, { problems: [{ id: f(p), check: t.check, weight: 'small', seen: 1, title: 'Nothing' }], screens: [{ id: f(s2), check: t.check, state: 'fine', why: '' }] })).toContain(NOT)
        expect(await put(t, { problems: [{ id: f(p), gone: 'today', goneIn: t.check }] })).toContain(NOT)
        for (const as of ['picture', 'after']) for (const [list, id] of [['problems', p], ['screens', s2]]) expect(await t.use('ship_picture', { list, id: f(id), of: 'browser', as })).not.toContain('It is in the app')
      }
      expect(await put(t, { screens: [{ id: 7, name: 'Seven', state: 'fine' }] })).toContain(NOT)
      expect(await put(t, { screens: [{ id: 'orders', name: 'Orders by hand', state: 'fine' }] })).not.toContain(NOT)
      await expect.poll(() => t.kept('screens').length).toBe(3)
      expect(JSON.stringify([t.kept('problems'), t.kept('screens').slice(0, 2)])).toBe(was)
      await end(t)
      await expect(panel(t.page)).toContainText('1 thing to fix first')
      await expect.poll(() => t.text()).toMatch(/Not measured\s+Orders by hand\s+Its agent says: fine/)
      expect(await t.text()).toMatch(/“Orders” does not open/)
      await t.snap('measured-stays')
      // Over is not taken back, which would hide what was not checked.
      expect(await put(t, { checks: [{ id: t.check, ended: false }] })).toContain(NOT)
    }, theme)
  })

for (const theme of THEMES)
  test(`the same id in the check of another app is another finding, ${theme}`, async () => {
    test.setTimeout(170_000)
    const [shop, blog] = [await quiet('Shop'), await quiet('Blog')]
    await checking([shop, blog], shop.url, async (t) => {
      await t.use('ship_look', { check: t.check, url: shop.url })
      await put(t, cart('The cart shows the wrong total', 'stops'))
      await end(t)
      const own = (id: string): unknown => t.kept('problems').filter((x) => x.check === id).map((x) => [x.title, x.weight, x.seen])
      const was = [['The cart shows the wrong total', 'stops', 2]]
      expect(own(t.check)).toEqual(was)
      const b = await next(t, blog.url)
      await t.use('ship_look', { check: b, url: blog.url })
      // Without a word about the check, by the stored id, as gone, with a picture: the shop's finding is not the blog's.
      const stored = String(t.kept('problems')[0].id)
      for (const x of [{ id: stored, weight: 'small', seen: 1 }, { id: stored, check: t.check, weight: 'small' }, { id: 'cart-total', check: t.check, weight: 'small' }, { id: stored, gone: 'today', goneIn: b }]) expect(await put(t, { problems: [x] }), JSON.stringify(x)).toContain(NOT)
      for (const as of ['picture', 'after']) expect(await t.use('ship_picture', { list: 'problems', id: stored, of: 'browser', as })).not.toContain('It is in the app')
      expect(await put(t, cart('The total has no currency', 'small'))).not.toContain(NOT)
      expect(await put(t, { problems: [{ id: 'cart-total', seen: 3, tries: 3 }] })).not.toContain(NOT)
      await end(t, b)
      expect(own(t.check)).toEqual(was)
      expect(own(b)).toEqual([['The total has no currency', 'small', 3]])
      await nav(t, 1)
      await expect.poll(() => t.text()).toMatch(/^1 thing to fix first$/m)
      expect(await t.text()).toContain('The cart shows the wrong total')
      await t.snap('finding-stays')
      // With the blog's check removed the shop's is the newest, and says what it said.
      await nav(t, 0)
      await inApp(t.run.app, t.id, "[...document.querySelectorAll('button')].find((b) => b.innerText.trim() === 'Remove this check').click()")
      await expect(panel(t.page)).toContainText('1 thing to fix first')
      expect(await line(t)).not.toContain('No problems found')
      await t.snap('blog-removed')
    }, theme)
  })

test('gone: only what an earlier check of the same app found, and that check keeps its result', async () => {
  test.setTimeout(170_000)
  const s = await quiet('Shop')
  await checking([s], s.url, async (t) => {
    await t.use('ship_look', { check: t.check, url: s.url })
    await put(t, cart('The cart shows the wrong total', 'stops'))
    const id = `${t.check}-a-cart-total`
    expect(await put(t, { problems: [{ id, gone: 'today', goneIn: t.check }] })).toContain(NOT)
    await end(t)
    const b = await next(t)
    await t.use('ship_look', { check: b, url: s.url })
    expect(await t.use('ship_picture', { list: 'problems', id, of: 'browser', as: 'after' })).toContain('Hand it in first')
    expect(await put(t, { problems: [{ id: 'cart-total', gone: 'today', goneIn: b }] })).toContain('no problem of an earlier check')
    expect(await put(t, { problems: [{ id, gone: 'today', goneIn: b }] })).not.toContain(NOT)
    expect(await t.use('ship_picture', { list: 'problems', id, of: 'browser', as: 'after' })).toContain('It is in the app')
    await end(t, b)
    await expect(panel(t.page)).toContainText('No problems found')
    await expect.poll(() => t.text()).toMatch(/Fixed since the last check\s+Its agent says:/)
    await nav(t, 1)
    await expect.poll(() => t.text()).toMatch(/^1 thing to fix first$/m)
    expect(await t.text()).toMatch(/Fixed, seen today/)
    // Whoever saw it fixed is gone too: then nobody has.
    await nav(t, 0)
    await inApp(t.run.app, t.id, "[...document.querySelectorAll('button')].find((b) => b.innerText.trim() === 'Remove this check').click()")
    await expect.poll(() => t.text()).toMatch(/^1 thing to fix first$/m)
    expect(await t.text()).not.toMatch(/Fixed, seen/)
    await expect(panel(t.page)).toContainText('1 thing to fix first')
  })
})

test('a third step that nobody came to is named', async () => {
  test.setTimeout(120_000)
  const s = await serve((u): Reply => (u === '/' ? html('<h1>Sign up</h1><div id=a></div><script>let n=0;function d(){a.innerHTML=n<3?"<p>"+["Your name","Your address","Your card"][n]+"</p><button onclick=n++,d()>Next</button>":"";if(n>2)throw Error("broken")}d()</script>') : plain(u)))
  await checking([s], s.url, async (t) => {
    await t.use('ship_look', { check: t.check, url: s.url })
    await t.use('browser_navigate', { url: s.url })
    for (let i = 0; i < 2; i++) expect(await t.use('browser_click', { text: 'Next' })).toContain('clicked')
    await end(t)
    await expect(panel(t.page)).toContainText('No problem in what I opened, 1 thing not checked')
    await expect.poll(() => t.text()).toContain('Later steps behind: “Next”')
    await t.snap('later-steps')
  })
})

test('a full app gives no good result', async () => {
  test.setTimeout(170_000)
  const s = await quiet('Shop')
  await checking([s], s.url, async (t) => {
    await t.use('ship_look', { check: t.check, url: s.url })
    // Big ones until the app is full and no more may wait, then smaller ones, down to the last letters of room.
    let i = 0
    for (const [rows, long] of [[240, 3900], [24, 3900], [3, 3900], [1, 1000], [1, 100], [1, 0]])
      for (let no = false; !no; i++) {
        expect(i, 'the room ends somewhere').toBeLessThan(60)
        no = /Too much is waiting/.test(await put(t, { problems: Array.from({ length: rows }, (_, k) => ({ id: `f-${i}-${k}`, title: 'x', weight: 'small', seen: 1, meets: 'y'.repeat(long) })) }))
      }
    expect(await put(t, { checks: [{ id: t.check, ended: true }] })).toContain('The check is not over')
    t.over()
    await expect(panel(t.page)).toHaveAttribute('data-state', 'last', { timeout: 20_000 })
    expect(await line(t)).not.toMatch(/No (big )?problem/)
    expect(await line(t)).toContain('opened so far')
  })
})
