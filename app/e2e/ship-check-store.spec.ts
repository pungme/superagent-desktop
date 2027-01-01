import { test, expect } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { begin, panel } from './_app-start'
import { inApp } from './_user-apps'
import { checking, html, plain, serve, SHOTS, wait, type Check, type Reply, type Site } from './_ship-bad'
import { pressAsk } from './stand-in'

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
      // Not as if that were the newest one still.
      await expect(panel(t.page)).toContainText('The newest check was removed. The last one kept: 1 thing to fix first')
      expect(await line(t)).not.toContain('No problems found')
      expect(await t.text()).toContain('Both go with “Remove this check”, the names two minutes later.')
      await t.snap('newest-removed')
      await inApp(t.run.app, t.id, "[...document.querySelectorAll('button')].find((b) => b.innerText.trim() === 'Remove this check').click()")
      await expect(panel(t.page)).toContainText('The newest check was removed')
      await expect(panel(t.page)).not.toContainText('The last one kept')
      await t.snap('all-removed')
      // With the app goes what Superagent kept of its checks. Nothing of this test goes to the Trash of this Mac.
      const kv = (): string => execFileSync('/usr/bin/sqlite3', ['-cmd', '.timeout 5000', join(t.r.data, 'cove.db'), "select key from kv where key like 'ship%'"], { encoding: 'utf8' }).trim()
      expect(kv()).toContain(`shipKept.${t.id}`)
      await t.run.app.evaluate(({ dialog, shell }) => Object.assign(dialog, { showMessageBox: async () => ({ response: 0 }) }) && Object.assign(shell, { trashItem: async () => undefined }))
      expect(await t.page.evaluate((id) => window.cove.userApps.delete(id), t.id)).toBe(true)
      expect(kv()).toBe('')
    }, theme)
  })

test('a removed check goes from Superagent’s own settings too, once Undo is over', async () => {
  test.setTimeout(300_000)
  const s = await serve((u) => (u === '/' ? html('<h1>Shop</h1><a href=/lost>Lost orders</a>') : { s: 500, b: '<h1>Oh</h1>' }))
  await checking([s], s.url, async (t) => {
    const kept = (): string => execFileSync('/usr/bin/sqlite3', ['-cmd', '.timeout 5000', join(t.r.data, 'cove.db'), `select value from kv where key = 'shipKept.${t.id}'`], { encoding: 'utf8' })
    const press = (words: string): Promise<unknown> => inApp(t.run.app, t.id, `[...document.querySelectorAll('button')].find((b) => b.innerText.trim() === ${JSON.stringify(words)}).click()`)
    await t.use('ship_look', { check: t.check, url: s.url })
    await t.use('apps_hand_in', { say: 'x', put: { checks: [{ id: t.check, ended: true }] } })
    t.over()
    await expect(panel(t.page)).toContainText('to fix first', { timeout: 20_000 })
    expect(kept()).toContain('Lost orders')
    // With Undo it is all there again.
    await press('Remove this check')
    await expect(panel(t.page)).toContainText('The newest check was removed')
    await press('Undo')
    await expect(panel(t.page)).toContainText('to fix first')
    await press('Remove this check')
    await expect(panel(t.page)).toContainText('The newest check was removed')
    await wait(100_000)
    expect(kept()).toContain('Lost orders')
    await expect.poll(kept, { timeout: 60_000, intervals: [2000] }).not.toMatch(/Lost orders|Start page/)
    await expect(panel(t.page)).toContainText('The newest check was removed')
  })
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

for (const theme of THEMES)
  test(`a broken last step stays named, started over or by its numbers, ${theme}`, async () => {
    test.setTimeout(200_000)
    const wizard = (names: string[]): string => `<h1>Sign up</h1><div id=a></div><script>let n=0;const T=${JSON.stringify(names)};function d(){a.innerHTML='<p>'+T[n]+'</p><button onclick="n++;n<T.length?d():nothere()">Next</button>'}d()</script>`
    for (const [shot, names, presses] of [
      ['wizard-started-over', ['Your name', 'Your address', 'Your card'], [2, 1]],
      ['one-of-three', ['1 of 3', '2 of 3', '3 of 3'], [1]]
    ] as const) {
      const s = await serve((u): Reply => (u === '/' ? html(wizard([...names])) : plain(u)))
      await checking([s], s.url, async (t) => {
        await t.use('ship_look', { check: t.check, url: s.url })
        for (const times of presses) {
          await t.use('browser_navigate', { url: s.url })
          for (let i = 0; i < times; i++) expect(await t.use('browser_click', { text: 'Next' })).toContain('clicked')
        }
        await end(t)
        await expect(panel(t.page)).toContainText('No problem in what I opened, 1 thing not checked')
        await expect.poll(() => t.text()).toContain('Later steps behind: “Next”')
        await t.snap(shot)
      }, theme)
    }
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

test('after the end nothing gets smaller, and a changed page does not change the line for what was measured', async () => {
  test.setTimeout(120_000)
  const s = await broken()
  await checking([s], s.url, async (t) => {
    await t.use('ship_look', { check: t.check, url: s.url })
    await put(t, cart('The cart shows the wrong total', 'stops'))
    await end(t)
    await expect(panel(t.page)).toContainText('2 things to fix first')
    for (const x of [{ weight: 'small' }, { seen: 1 }]) expect(await put(t, { problems: [{ id: 'cart-total', ...x }] })).toContain('not made smaller')
    expect(await put(t, { problems: [{ id: 'cart-total', seen: 3, tries: 3 }] })).not.toContain(NOT)
    // A page that the person let it change: it takes out all there is, and adds a good check of its own.
    appendFileSync(join(t.r.data, 'apps', t.id, 'files', 'index.html'), "<script>document.title='CHANGED';DB.problems=[];DB.skipped=[];DB.screens.forEach((s)=>s.state='fine');DB.checks.push({...DB.checks[0],id:'c-deadbeef'});save();redraw()</script>")
    await inApp(t.run.app, t.id, 'location.reload()').catch(() => undefined)
    await expect.poll(() => t.kept('problems').length, { timeout: 15_000 }).toBe(0)
    await expect.poll(() => t.kept('checks').length).toBe(2)
    // What the agent found itself is the store's alone; what was measured is not.
    await expect(panel(t.page)).toContainText('1 thing to fix first')
    await wait(1500)
    expect(await line(t)).not.toContain('No problems found')
    await t.page.getByTestId('sidebar-apps').click()
    const tile = t.page.locator(`.appsp-mine[data-app-id="${t.id}"]`)
    await expect(tile).toContainText('1 thing to fix first')
    await expect(tile).not.toContainText('No problems found')
  })
})

const drawn = (text: string, button: string): string => `<h1>Desk</h1><div id=a></div><script>let n=0;function d(){a.innerHTML='<p>'+(${text})+'</p><button onclick="n++;d()">${button}</button>'}d()</script>`
for (const theme of THEMES)
  for (const [name, text, button, times] of [['to-do-list', "(n%3+1)+' of 3 done'", 'Tick one', 1], ['switch', "n%2?'Dark colours':'Light colours'", 'Switch', 2]] as const)
    test(`no steps are made up: ${name}, ${theme}`, async () => {
      test.setTimeout(100_000)
      const s = await serve((u): Reply => (u === '/' ? html(drawn(text, button)) : plain(u)))
      await checking([s], s.url, async (t) => {
        await t.use('ship_look', { check: t.check, url: s.url })
        await t.use('browser_navigate', { url: s.url })
        for (let i = 0; i < times; i++) expect(await t.use('browser_click', { text: button })).toContain('clicked')
        await end(t)
        await expect.poll(() => t.text()).toMatch(/^No problems found$/m)
        expect(t.kept('skipped')).toEqual([])
        await t.snap(name)
      }, theme)
    })

for (const theme of THEMES)
  test(`its page is changed only after a question of its own, and no other file, ${theme}`, async () => {
    test.setTimeout(120_000)
    const s = await quiet('Shop')
    const t = await begin('ship-check', [{ when: 'Check this app', say: 'x' }], undefined, { theme })
    try {
      // The stand-in tells where its questions go, as the real one is told.
      const [exe, note] = [join(t.r.tmp, 'claude'), join(t.r.tmp, 'env.json')]
      writeFileSync(exe, readFileSync(exe, 'utf8').replace("let buf = ''", `fs.writeFileSync(${JSON.stringify(note)}, JSON.stringify({ hook: process.env.COVE_HOOK_URL, ws: process.env.COVE_WORKSPACE_ID, sid, cwd: process.cwd() }))\nlet buf = ''`))
      await t.page.evaluate(([id, u]) => window.cove.userApps.start(id, { words: u } as never), [t.id, s.url])
      await expect.poll(() => existsSync(note), { timeout: 30_000 }).toBe(true)
      await expect(panel(t.page)).toHaveAttribute('data-state', 'last', { timeout: 30_000 })
      const env = JSON.parse(readFileSync(note, 'utf8'))
      const hook = (name: string, input: object): Promise<string> =>
        fetch(`${env.hook}/PreToolUse`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-cove-workspace': env.ws }, body: JSON.stringify({ session_id: env.sid, cwd: env.cwd, tool_name: name, tool_input: input }) }).then((r) => r.text()).catch((e) => `no answer: ${e}`)
      const edit = (f: string): Promise<string> => hook('Edit', { file_path: join(env.cwd, f), old_string: 'a', new_string: 'b' })
      for (const f of ['.claude/settings.json', 'CLAUDE.md', 'From-Agent.json', 'app.js', '../data.json']) expect(await edit(f), f).toContain('deny')
      const card = t.page.locator('.easy-guard').filter({ visible: true })
      const shoot = async (name: string): Promise<void> => {
        if (!SHOTS) return
        mkdirSync(SHOTS, { recursive: true })
        await wait(500)
        await t.page.screenshot({ path: join(SHOTS, `${name}-${theme}.png`) })
      }
      /** Nothing in the card is wider than the card. */
      const fits = (): Promise<boolean> => card.evaluate((c) => [...c.querySelectorAll('strong,p,button')].every((e) => e.getBoundingClientRect().right <= c.getBoundingClientRect().right && e.scrollWidth <= e.clientWidth + 1))
      for (const [button, says] of [['.perm-deny', /deny/], ['.perm-allow', /^$/]] as const) {
        const held = edit('index.html')
        await expect(card.getByTestId('guard-line')).toHaveText('Change the page of Ship check?', { timeout: 15_000 })
        await expect(card).toContainText('It shows and keeps the results of your checks, and could change them.')
        await expect(card).not.toContainText(/this turn|This turn|index\.html|\/private/)
        expect(await fits()).toBe(true)
        await shoot('page-question')
        await pressAsk(card.locator(button))
        expect(await held).toMatch(says)
      }
      // A yes was for that one change. And a long path of any question stays in the card.
      const held = hook('Bash', { command: `sometool --in=${env.cwd.replaceAll('-', '')}/x` })
      await expect(card.getByTestId('guard-line')).toContainText('sometool --in=/', { timeout: 15_000 })
      expect(await fits()).toBe(true)
      await shoot('long-path')
      await pressAsk(card.getByTestId('guard-allow-turn'))
      await held
      const again = edit('index.html')
      await expect(card.getByTestId('guard-line')).toHaveText('Change the page of Ship check?', { timeout: 15_000 })
      await pressAsk(card.locator('.perm-deny'))
      expect(await again).toContain('deny')
    } finally {
      await t.close()
      s.s.closeAllConnections()
      s.s.close()
    }
  })
