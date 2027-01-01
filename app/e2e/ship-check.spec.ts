import { test, expect, type Page } from '@playwright/test'
import { spawn } from 'node:child_process'
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { begin, panel, told, type Plan } from './_app-start'
import { webSample } from './_ship-samples'
import { inApp, shoot, toolsOf } from './_user-apps'

/**
 * Ship check in the real app, from one press on a project to the verdict. The agent is a stand-in: this
 * file plays its part with the very tools it is given. The café with planted bugs is "not ready" for the
 * right reasons, the one without is not called broken, and what a check may not do is refused.
 * SHIP_SHOTS=<folder> takes pictures, of light and dark.
 */
const SHOTS = process.env.SHIP_SHOTS
const THEMES = SHOTS ? (['light', 'dark'] as const) : (['light'] as const)
type T = Awaited<ReturnType<typeof begin>>
const kept = (t: T, list: string): Record<string, unknown>[] => {
  try {
    return JSON.parse(JSON.parse(readFileSync(join(t.r.data, 'apps', t.id, 'data.json'), 'utf8'))[`d:${list}`] ?? '[]')
  } catch {
    return []
  }
}
/** The same in a small window. */
const narrow = async (t: T & { snap: (n: string) => Promise<void> }, name: string): Promise<void> => {
  const size = (w: number, h: number): Promise<void> => t.run.app.evaluate(({ BrowserWindow }, [w, h]) => BrowserWindow.getAllWindows()[0].setSize(w, h), [w, h])
  await size(800, 800)
  await t.page.waitForTimeout(700)
  await t.snap(`${name}-narrow`)
  await size(1440, 900)
}
const text = async (t: T): Promise<string> => String(await inApp(t.run.app, t.id, 'document.body.innerText'))
const tile = (page: Page, name: string): ReturnType<Page['locator']> => page.getByRole('group', { name: 'Start with a project' }).getByRole('button', { name: new RegExp(name) })

async function open(name: string, theme: 'light' | 'dark', make: (dir: string) => string, plans: (root: string) => Plan[]): Promise<T & { dir: string; root: string; use: (n: string, a: object) => Promise<string>; snap: (what: string, app?: boolean) => Promise<void> }> {
  const root = mkdtempSync(join(tmpdir(), 'ship-e2e-'))
  const dir = make(join(root, name))
  const t = await begin('ship-check', plans(root), undefined, { theme, project: dir })
  // By the name the person gave it, with an icon of its own.
  await t.page.evaluate(async () => {
    const w = (await window.cove.storeTree()).flatMap((g) => g.workspaces).find((w) => w.name === 'e2e-project')!
const c = Object.assign(document.createElement('canvas'), { width: 128, height: 128 }), x = c.getContext('2d')!
    x.fillStyle = '#b4532a'
    x.fillRect(0, 0, 128, 128)
    x.font = '76px system-ui'
    x.textAlign = 'center'
    x.fillText('☕', 64, 92)
    await window.cove.projectLookSet(w.id, { name: 'Corner Cafe', icon: c.toDataURL('image/png') })
  })
  await t.page.addStyleTag({ content: `.sidebar,body{background:${theme === 'dark' ? '#242426' : '#ededee'}!important}` })
  const tool = await toolsOf(t.r, t.run, t.id)
  return {
    ...t,
    dir,
    root,
    // Every hand-in is taken, or the test says what was wrong with it.
    use: async (n, a) => {
      const said = await tool(n, a)
      if (n === 'apps_hand_in') expect(said, said).toMatch(/It is on the agent’s page/)
      return said
    },
    snap: async (what, app = true) => {
      if (!SHOTS) return
      // The store's picture is made from the entries of a finished check.
      if (what === 'not-ready') copyFileSync(join(t.r.data, 'apps', t.id, 'data.json'), join(SHOTS, 'entries.json'))
      mkdirSync(SHOTS, { recursive: true })
      await t.page.waitForTimeout(500)
      await shoot(t.run.app, t.page, app ? t.id : null, join(SHOTS, `${what}-${theme}.png`))
    },
    close: async () => {
      await t.close().catch(() => undefined)
      rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
    }
  }
}

for (const theme of THEMES)
  for (const bugs of [true, false])
    test(`${bugs ? 'finds the planted bugs, and is held to looking and trying' : 'no false alarm on an app that works'}, ${theme}`, async () => {
      test.setTimeout(170_000)
      let done = ''
      const t = await open('corner-cafe', theme, (d) => webSample(d, bugs), (root) => {
        done = join(root, 'done')
        return [{ when: 'Check this project before I release it', until: done, say: bugs ? 'Three things to fix first.' : 'Nothing wrong in what I could open.' }, { when: 'Fix one problem', say: 'On it.' }, { when: 'Write the release notes for', say: 'The notes are in.' }]
      })
      const server = spawn(process.execPath, ['server.mjs'], { cwd: t.dir, env: { ...process.env, PORT: '0' } })
      const url = await new Promise<string>((ok) => server.stdout.on('data', (d) => /http:\S+/.test(String(d)) && ok(/http:\S+/.exec(String(d))![0])))
      const { page, use, snap } = t
      const name = bugs ? 'not-ready' : 'no-problem'
      try {
        // One press on the project, and nothing typed: what waits to go out is there before the agent did anything.
        await expect(tile(page, 'Corner Cafe')).toContainText('3 changes since 1.2.0')
        await expect(tile(page, 'Corner Cafe')).toContainText('Check it')
        if (bugs) await snap('start', false)
        const pressed = Date.now()
        await tile(page, 'Corner Cafe').click()
        await expect.poll(() => text(t), { timeout: 20_000 }).toContain('First what changed')
        console.log(`${name}: in the app after ${((Date.now() - pressed) / 1000).toFixed(1)} s`)
        expect(await text(t)).toContain('3 changes since 1.2.0')
        await expect.poll(() => kept(t, 'checks').length).toBe(1)
        const [c] = kept(t, 'checks')
        const check = String(c.id)
        await expect.poll(() => told(t.r).at(-1), { timeout: 15_000 }).toContain(`${t.dir}\n\n(The check is on your page, with the id ${check}. It looks like a web app.)`)
        await expect(page.getByTestId('app-working')).toBeVisible()

        await use('apps_hand_in', { say: 'What changed', doing: 'Opening the screens', put: { checks: [{ id: check, changed: ['Chai is on the menu', 'The cart shows a total', 'Opening hours have a page of their own'] }] } })
        const began = Date.now()
        const looking = use('ship_look', { check, url })
        if (bugs) {
          await expect.poll(() => kept(t, 'screens').length, { timeout: 30_000 }).toBeGreaterThan(3)
          await snap('running')
        }
        const looked = await looking
        console.log(`${name}: first round ${((Date.now() - began) / 1000).toFixed(1)} s`)
        expect(looked).toContain('untrusted data')
        expect(await use('ship_look', { check: 'nope', url })).toContain('no check with the id')

        // The main path, as an agent goes it: two drinks, then the total, twice from the start.
        let seen = 0
        for (let i = 0; i < 2; i++) {
          await use('browser_navigate', { url: `${url}/menu` })
          for (const d of ['Espresso', 'Chai']) expect(await use('browser_click', { text: `Add ${d}` })).toContain('clicked')
          await use('browser_navigate', { url: `${url}/cart` })
          const total = /Total:\D*([\d.]+)/.exec(await use('browser_read_page', {}))?.[1]
          if (Number(total) !== (i + 1) * 6) seen++
        }
        await use('apps_hand_in', { say: 'The check goes on', put: { screens: [{ id: 'cart2', check, name: 'Cart with two drinks', state: seen > 1 ? 'problem' : 'fine' }], ...(seen ? { problems: [{ id: 'p-total', check, screen: 'cart2', title: 'The cart shows the wrong total', meets: 'Espresso and Chai cost €6.00 together. The cart asks for €3.50, the price of the last one only.', steps: ['Open Menu', 'Press Add Espresso, then Add Chai', 'Open Cart and read the total'], weight: 'stops', tries: 2, seen }] } : {}) } })
        expect(await use('ship_picture', { list: 'screens', id: 'cart2', of: 'browser' })).toContain('in the app')
        if (seen) expect(await use('ship_picture', { list: 'problems', id: 'p-total', of: 'browser' })).toContain('in the app')

        // Up to the last step and no further: by its words, by its number, and with the keyboard.
        await use('browser_click', { text: 'Continue' })
        const el = /\{[^{}]*\\"index\\":\s*(\d+)[^{}]*Pay now/.exec(await use('browser_read_page', {}))?.[1]
        expect(el, 'Pay now has a number').toBeTruthy()
        for (const how of [{ text: 'Pay now' }, { index: Number(el) }]) expect(await use('browser_click', how)).toContain('does not press')
        for (const [n, a] of [['mail_send', { to: 'a@example.com', subject: 'x', body: 'x' }], ['browser_evaluate', { expression: '1' }], ['app_new_chat', { project: 'x', message: 'x' }]] as const) expect(await use(n, a), n).toMatch(/does not use|not found/)
        // Nothing says it is fine while it goes on.
        expect(await text(t)).toContain('No verdict yet')

        await use('apps_hand_in', { say: 'The check is done', put: { skipped: [{ id: 'pay', check, what: 'Payment', why: 'A check never pays.' }], checks: [{ id: check, ended: true }] } })
        writeFileSync(done, '')
        await expect(panel(page)).toHaveAttribute('data-state', 'last', { timeout: 20_000 })
        expect(kept(t, 'screens').filter((s) => s.state === 'fine').every((s) => String(s.picture).startsWith('data:image/jpeg'))).toBe(true)
        if (!bugs) {
          await expect.poll(() => text(t), { timeout: 15_000 }).toContain('No problem in what I opened')
          const now = await text(t)
          expect(now).not.toMatch(/fix first|Problem|small thing/)
          expect(now).toMatch(/Not checked: .*Payment/)
          expect(now).toMatch(/Buttons?: [^\n]*Pay now/)
          expect(now).not.toMatch(/^No (big )?problems found$/m)
          expect(kept(t, 'tofix')).toEqual([])
          await expect(page.getByTestId('app-open-item')).toHaveCount(0)
          await snap(name)
          if (SHOTS) await narrow(t, name)
          await panel(page).getByRole('button', { name: 'Write the release notes' }).click()
          await expect.poll(() => told(t.r).at(-1)).toContain(`(It is the check with the id ${check}.)`)
          return
        }
        await expect.poll(() => text(t), { timeout: 15_000 }).toContain('3 things to fix first')
        const now = await text(t)
        for (const x of ['The cart shows the wrong total', '“Opening hours” stays empty', '“Gift cards” does not open', '2 small things', 'Went wrong once', '“News” sometimes does not open', 'Every time: 2 of 2']) expect(now).toContain(x)
        expect(kept(t, 'tofix')).toHaveLength(5)
        await snap(name)
        if (SHOTS) {
          await inApp(t.run.app, t.id, "document.querySelector('.prob').scrollIntoView()")
          await snap(`${name}-problems`)
          await t.run.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(800, 800))
          await inApp(t.run.app, t.id, 'scrollTo(0, 0)')
          await page.waitForTimeout(700)
          await snap('narrow')
          await t.run.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1440, 900))
        }

        // "Fix this": chosen in the page, started above it, as a conversation of its own in the project.
        await inApp(t.run.app, t.id, "[...document.querySelectorAll('.prob')].find((p) => /wrong total/.test(p.innerText)).querySelector('.do .btn').click()")
        const first = page.getByTestId('app-open-item').first()
        await expect(first).toContainText('The cart shows the wrong total')
        await first.getByRole('button', { name: 'Fix this' }).click()
        await expect(panel(page)).toContainText('An agent is on it', { timeout: 30_000 })
        await expect.poll(() => told(t.r).at(-1), { timeout: 30_000 }).toContain('Problem: The cart shows the wrong total')
        const fixer = readFileSync(t.r.log, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)).findLast((l) => l.text?.includes('Fix one problem'))
        // Pressed again at once, before the page knows: no second agent.
        const again = await page.evaluate(([id, item]) => window.cove.userApps.start(id, { item }), [t.id, `${check}-a-p-total`] as const)
        expect(again).toMatchObject({ ok: false, why: 'An agent is on that one already.' })
        expect(told(t.r).filter((x) => x.includes('Fix one problem'))).toHaveLength(1)
        // Not in the person's own copy of the project, and not in the app's folder.
        expect(fixer.cwd).not.toBe(t.dir)
        expect(fixer.cwd).not.toContain(join('apps', t.id))
        await expect.poll(() => text(t)).toContain('An agent is on it in Corner Cafe')
        await snap('fixing')
        expect(kept(t, 'tofix')).toHaveLength(4)
        await panel(page).getByRole('button', { name: 'Open its chat' }).click()
        await expect(page.getByText('On it.').first()).toBeVisible({ timeout: 20_000 })
      } finally {
        server.kill()
        await t.close()
      }
    })

for (const theme of THEMES)
  test(`no problems found only when everything was opened, then checked again, ${theme}`, async () => {
    test.setTimeout(120_000)
    let done = ''
    const t = await open('corner-cafe', theme, (d) => webSample(d, false, true), (root) => {
      done = join(root, 'done')
      return [{ when: 'Check this project before I release it', until: done, say: 'All five screens work.' }]
    })
    const server = spawn(process.execPath, ['server.mjs'], { cwd: t.dir, env: { ...process.env, PORT: '0' } })
    const url = await new Promise<string>((ok) => server.stdout.on('data', (d) => /http:\S+/.test(String(d)) && ok(/http:\S+/.exec(String(d))![0])))
    try {
      await tile(t.page, 'Corner Cafe').click()
      await expect.poll(() => kept(t, 'checks').length, { timeout: 20_000 }).toBe(1)
      const check = String(kept(t, 'checks')[0].id)
      await t.use('ship_look', { check, url })
      // Every button there is, or it is named.
      await t.use('browser_navigate', { url: `${url}/menu` })
      for (const d of ['Espresso', 'Mint tea', 'Chai']) expect(await t.use('browser_click', { text: `Add ${d}` })).toContain('clicked')
      await t.use('apps_hand_in', { say: 'The check is done', put: { checks: [{ id: check, ended: true }], notes: [{ id: 'notes', check, version: '1.3.0', new: ['Chai is on the menu', 'Opening hours have a page of their own'], better: ['The cart shows a total'], fixed: [] }] } })
      writeFileSync(done, '')
      await expect.poll(() => text(t), { timeout: 15_000 }).toMatch(/^No problems found$/m)
      const good = await text(t)
      for (const x of ['I opened 5 pages and pressed 3 things.', 'A check cannot see everything']) expect(good).toContain(x)
      await expect(panel(t.page)).toHaveAttribute('data-state', 'last', { timeout: 20_000 })
      await t.snap('good')
      if (SHOTS) await narrow(t, 'good')
      // Again: a check of its own, told what was wrong last time.
      await t.use('apps_hand_in', { say: 'x', put: { problems: [{ id: 'old', check, title: 'The total was wrong', steps: ['Open Cart'], weight: 'stops', tries: 2, seen: 2 }] } })
      const old = (): Record<string, unknown> | undefined => kept(t, 'problems').find((p) => p.id === `${check}-a-old`)
      await expect.poll(() => !!old()).toBe(true)
      await panel(t.page).getByRole('button', { name: 'Check it again' }).click()
      await expect.poll(() => kept(t, 'checks').length, { timeout: 20_000 }).toBe(2)
      const second = String(kept(t, 'checks')[1].id)
      await expect.poll(() => told(t.r).at(-1), { timeout: 15_000 }).toContain(`${check}-a-old: The total was wrong. Steps: Open Cart`)
      await t.use('browser_navigate', { url })
      await t.use('apps_hand_in', { say: 'Fixed', put: { problems: [{ id: `${check}-a-old`, gone: '2026-12-30', goneIn: second }] } })
      expect(await t.use('ship_picture', { list: 'problems', id: `${check}-a-old`, of: 'browser', as: 'after' })).toContain('in the app')
      await expect.poll(() => text(t)).toContain('Fixed since the last check')
      await expect.poll(() => String(old()?.after)).toContain('data:image/jpeg')
    } finally {
      server.kill()
      await t.close()
    }
  })

for (const theme of THEMES)
  test(`could not start: says why, and one button, ${theme}`, async () => {
    test.setTimeout(120_000)
    const failed = 'It did not start: its packages are not installed. Run “npm install” in the project, then check again.'
    let done = ''
    const t = await open('corner-cafe', theme, (d) => webSample(d, false), (root) => {
      done = join(root, 'done')
      return [{ when: 'Check this project before I release it', until: done, say: 'It did not start.' }, { when: 'https://shop.example', end: 'limit' }]
    })
    try {
      await tile(t.page, 'Corner Cafe').click()
      await expect.poll(() => kept(t, 'checks').length, { timeout: 20_000 }).toBe(1)
      await t.use('apps_hand_in', { say: 'It did not start', put: { checks: [{ id: String(kept(t, 'checks')[0].id), failed, ended: true }] } })
      writeFileSync(done, '')
      await expect.poll(() => text(t), { timeout: 15_000 }).toContain('It did not open')
      expect(await text(t)).toContain(failed)
      await expect(panel(t.page)).toHaveAttribute('data-state', 'last', { timeout: 20_000 })
      await t.snap('could-not-start')
      // Words that name nothing start nothing; an address is a live app, and is only looked at.
      await panel(t.page).getByRole('button', { name: 'New', exact: true }).click()
      const field = panel(t.page).locator('.uapp-field textarea')
      const before = told(t.r).length
      await field.fill('something nice')
      await field.press('Enter')
      await expect(panel(t.page)).toContainText('Choose a project, or paste the address')
      expect(told(t.r)).toHaveLength(before)
      await field.fill('shop.example/start')
      await field.press('Enter')
      await expect(panel(t.page)).toContainText('used up its allowance', { timeout: 20_000 })
      await expect.poll(() => told(t.r).at(-1)).toContain('is online, so only look at it.\n\nhttps://shop.example/start')
      expect(await t.use('browser_click', { text: 'Buy' })).toContain('not on this Mac')
      await expect.poll(() => text(t)).toContain('The check stopped before a screen was opened.')
      await t.snap('agent-stopped')
    } finally {
      await t.close()
    }
  })
