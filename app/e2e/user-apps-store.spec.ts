import { test, expect } from '@playwright/test'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { inApp, pressToPage, rig, shoot } from './_user-apps'

/**
 * Get apps, and sending one to a person. Every input goes to the hidden test copy's own pages, and
 * its agent is a stand-in. SHOTS=<folder> also takes the pictures.
 */
const SHOTS = process.env.SHOTS

// Types into the first form with something to type in, the way a person would, and submits it.
const USE: Record<string, string[]> = {
  // These take what is new in the box above them only.
  'follow-ups': ['Ana Ruiz, Kontor 9, offer sent', 'Emre Aksoy'],
  'bug-triage': [],
  'monday-report': [],
  bills: ['Figma 45 EUR monthly', 'Studio Kern 1850']
}
const NAMES: Record<string, string> = { 'follow-ups': 'Follow-ups', 'bug-triage': 'Bug triage', 'monday-report': 'Monday report', bills: 'Bills' }
const fill = (words: string[]): string => `(async () => {
  document.querySelectorAll('details.byhand').forEach((d) => (d.open = true))
  for (const w of ${JSON.stringify(words)}) {
    const el = [...document.querySelectorAll('form textarea, form input')].find((e) => e.offsetParent)
    if (!el) return 'no form'
    el.focus()
    el.value = w
    el.dispatchEvent(new Event('input', { bubbles: true }))
    el.form.requestSubmit()
    await new Promise((r) => setTimeout(r, 300))
  }
  return document.body.innerText
})()`

// Each theme from the start: switching a hidden window's theme leaves pictures of the old one.
for (const theme of SHOTS ? (['light', 'dark'] as const) : (['light'] as const))
  test(`add ours, use each, send one, open a received one (${theme})`, async () => {
    test.setTimeout(400_000)
    const r = rig()
    const out = join(r.tmp, 'out')
    mkdirSync(out)
    if (SHOTS) mkdirSync(SHOTS, { recursive: true })
    const { app, page } = await r.launch()
    await app.evaluate(({ nativeTheme }, t) => (nativeTheme.themeSource = t), theme)
    await page.evaluate((t) => localStorage.setItem('cove.theme', t), theme)
    await page.reload()
    await page.waitForSelector('.sidebar', { timeout: 60_000 })
    const both = async (name: string, id: string | null = null): Promise<void> => {
      if (!SHOTS) return
      await page.waitForTimeout(600)
      await shoot(app, page, id, join(SHOTS, `${name}-${theme}.png`))
    }
    try {
      await app.evaluate(({ dialog }) => {
        dialog.showMessageBox = (async () => ({ response: 0, checkboxChecked: false })) as never
      })
      const sheet = page.locator('.appsp-sheet')
      await page.getByTestId('sidebar-apps').click()
      const store = page.getByTestId('apps-page')
      await expect(store).toBeVisible()
      await both('01-get-apps')
      await store.getByRole('textbox').fill('plants to water')
      await expect(store).toContainText('No agent for that yet')
      await both('02-nothing-found')
      await store.getByRole('button', { name: 'Create it' }).click()
      await expect(page.getByTestId('new-app-sheet').locator('textarea')).toHaveValue(
        'plants to water'
      )
      await page.keyboard.press('Escape')
      await expect(page.getByTestId('new-app-sheet')).toBeHidden()
      await expect(store).toBeVisible()
      await store.getByRole('textbox').fill('')
      // Nothing of their own yet: the shop comes first, with one app large at its top.
      await expect(store.locator('section').first()).toHaveAttribute('aria-label', 'Agent store')
      await expect(store.locator('.appsp-lead')).toHaveCount(1)
      await expect(store.locator('.appsp-lead')).toHaveAttribute('data-app', 'monday-report')
      await store.locator('[data-app="bills"] .appsp-open').click()
      await both('03-app-page')
      await page.keyboard.press('Escape')

      // Meetings is only added: it records, and nothing here presses anything in it.
      await page.evaluate(() => window.cove.userApps.addOurs('meetings', false))
      // Add each of ours and use it.
      const ids: Record<string, string> = {}
      for (const [catalog, words] of Object.entries(USE)) {
        await page.getByTestId('sidebar-apps').click()
        // Get adds it and becomes Open, where it is; Open opens it at its first screen.
        const get = store.getByRole('button', { name: `Get ${NAMES[catalog]}` })
        await get.scrollIntoViewIfNeeded()
        const before = await get.boundingBox()
        await get.click()
        const now = store.locator(`[data-app="${catalog}"]`).getByRole('button', { name: `Open ${NAMES[catalog]}`, exact: true })
        await expect(now).toBeVisible()
        // The button stays under the pointer.
        expect(Math.abs((await now.boundingBox())!.y - before!.y), catalog).toBeLessThan(2)
        await store.getByRole('button', { name: `Open ${NAMES[catalog]}`, exact: true }).first().click()
        await expect(page.getByTestId('app-first').filter({ visible: true })).toBeVisible()
        await expect(store).toBeHidden()
        const find = (): Promise<string | undefined> =>
          page.evaluate(
            async (c) => (await window.cove.userApps.list()).find((a) => a.catalogId === c)?.id,
            catalog
          )
        await expect.poll(find).toBeTruthy()
        const id = (ids[catalog] = (await find())!)
        await both(`1-${catalog}-first`)
        await pressToPage(app, page, id)
        await page.waitForTimeout(700)
        const text = String(await inApp(app, id, fill(words)))
        if (words[0]) expect(text, catalog).toContain(words[0].split(/[\n,]| \d/)[0])
        expect(text, catalog).not.toMatch(/undefined|NaN|\[object|Invalid Date|threw:/)
        await page.waitForTimeout(700)
        await both(`2-${catalog}-used`, id)
      }

      // The person's own are listed, and what they have says Open in the shop.
      await page.getByTestId('sidebar-apps').click()
      await expect(store.locator('.appsp-mine')).toHaveCount(5)
      await expect(store.locator('[data-app="bills"]').getByRole('button', { name: 'Open Bills' })).toBeVisible()
      // Left are those with specs of their own, and no others. (The card of "Get my invoices" begins with Get too.)
      await expect(store.locator('button.appsp-get:not(.has)')).toHaveCount(3)
      for (const name of ['Inbox', 'Get my invoices', 'Ship check']) await expect(store.getByRole('button', { name: `Get ${name}`, exact: true })).toBeVisible()
      // Theirs come first once they had some.
      await expect(store.locator('section').first()).toHaveAttribute('aria-label', 'Your agents')
      await both('04-yours')
      // Removed and got again: as it was, with everything in it.
      // An app is there to be opened: removing it is in its menu. Each tile is as high as the next, its … in the middle.
      await expect(store.locator('.appsp-mine').getByText('Remove')).toHaveCount(0)
      const tiles = await store.locator('.appsp-mine').evaluateAll((all) =>
        all.map((e) => {
          const [t, m] = [e, e.querySelector('.appsp-more')!].map((x) => x.getBoundingClientRect())
          return { high: Math.round(t.height), off: Math.round(Math.abs(t.top + t.height / 2 - m.top - m.height / 2)) }
        })
      )
      expect(new Set(tiles.map((t) => t.high)).size, JSON.stringify(tiles)).toBe(1)
      expect(tiles.every((t) => t.off === 0), JSON.stringify(tiles)).toBe(true)
      await store.getByRole('button', { name: 'More for Bills' }).click()
      await page.getByText('Remove from Your agents').click()
      await expect(store.locator('.appsp-mine')).toHaveCount(4)
      await store.getByRole('button', { name: 'Get Bills' }).click()
      await expect(store.locator('.appsp-mine')).toHaveCount(5)
      expect(readFileSync(join(r.data, 'apps', ids.bills, 'data.json'), 'utf8')).toContain('Studio Kern')
      // Sending one that has nothing of the person's in it.
      const send = async (): Promise<void> => {
        await store.getByRole('button', { name: 'More for Bills' }).click()
        await page.getByText('Send to someone…').click()
      }
      await send()
      await expect(sheet).toContainText('Goes out')
      await expect(sheet).toContainText('Anything written into those files goes too')
      await expect(sheet).toContainText('It does not find everything')
      await both('05-send')
      const file = join(out, 'Bills.superagent-app')
      await app.evaluate(({ dialog }, file) => {
        dialog.showSaveDialog = (async () => ({ canceled: false, filePath: file })) as never
      }, file)
      await sheet.getByRole('button', { name: 'Save as a file…' }).click()
      await expect(sheet).toContainText('Saved')
      await sheet.getByRole('button', { name: 'Done' }).click()
      expect(existsSync(file)).toBe(true)
      // What was typed into it never leaves.
      const sent = JSON.parse(readFileSync(file, 'utf8')) as { files: Record<string, string> }
      expect(Object.keys(sent.files)).toEqual(['index.html'])
      expect(Buffer.from(sent.files['index.html'], 'base64').toString()).not.toContain('Studio Kern')

      // One with a private line written into the page is held back, and says what.
      const own = join(r.data, 'apps', ids.bills, 'files', 'index.html')
      writeFileSync(
        own,
        readFileSync(own, 'utf8') +
          '\n<!-- ask anna.private@somewhere.org, IBAN DE89 3704 0044 0532 0130 00 -->\n'
      )
      await send()
      await expect(page.getByTestId('share-findings')).toContainText('anna.private@somewhere.org')
      await expect(sheet.getByRole('button', { name: 'Save as a file…' })).toBeHidden()
      await both('06-send-found')
      await page.keyboard.press('Escape')
      await expect(sheet).toBeHidden()
      await expect(store).toBeVisible()

      // A received file: looked at first, nothing kept until Add.
      const pack = (files: Record<string, string>): string =>
        JSON.stringify({
          superagentApp: 1,
          name: 'Plant watering',
          line: 'Which plant wants water today',
          icon: 'leaf',
          color: 'green',
          files: Object.fromEntries(
            Object.entries(files).map(([k, v]) => [k, Buffer.from(v).toString('base64')])
          )
        })
      const good = join(out, 'Plants.superagent-app')
      writeFileSync(
        good,
        pack({
          'index.html':
            '<!doctype html><meta name="color-scheme" content="light dark"><title>Plants</title><h1>Plants</h1>'
        })
      )
      const bad = join(out, 'Bad.superagent-app')
      writeFileSync(bad, pack({ 'index.html': '<h1>x</h1>', '_agents/hooks.json': '{}' }))
      const count = (): Promise<number> =>
        page.evaluate(async () => (await window.cove.userApps.list()).length)
      const open = async (path: string): Promise<void> => {
        await app.evaluate(({ dialog }, path) => {
          dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [path] })) as never
        }, path)
        await page.getByTestId('sidebar-apps').click()
        await store.getByRole('button', { name: 'Add from a file…' }).click()
      }
      await open(bad)
      await expect(sheet).toContainText('cannot be opened')
      await both('07-refused')
      await sheet.getByRole('button', { name: 'Close' }).click()
      await open(good)
      await expect(sheet).toContainText('Someone else made this')
      await both('08-received')
      expect(await count()).toBe(5)
      await sheet.getByRole('button', { name: 'Cancel' }).click()
      expect(await count()).toBe(5)
      await open(good)
      await sheet.getByRole('button', { name: 'Add' }).click()
      await expect.poll(count).toBe(6)
      await expect(page.getByTestId('app-pane')).toBeVisible()

      // Its agent is started shut into the app's folder, whatever the person's usual mode is.
      const got = await page.evaluate(async () =>
        (await window.cove.userApps.list()).find((a) => a.origin === 'received')!
      )
      await page.waitForTimeout(700)
      await both('09-received-open', got.id)
      const composer = page.locator('textarea.easy-input:visible')
      // Its chat is beside it from the start.
      await expect.poll(async () => (await composer.boundingBox())?.width ?? 0).toBeGreaterThan(200)
      await composer.fill('make the title bigger')
      await composer.press('Enter')
      const started = (): { args: string[]; cwd: string }[] =>
        readFileSync(r.log, 'utf8')
          .split('\n')
          .filter(Boolean)
          .map((l) => JSON.parse(l))
          .filter((l) => l.start && l.cwd.includes(got.id))
      await expect.poll(() => started().length, { timeout: 30_000 }).toBeGreaterThan(0)
      for (const s of started()) {
        expect(s.args).toEqual(
          expect.arrayContaining(['--restricted', '--safe-mode', '--strict-mcp-config'])
        )
        expect(s.args.slice(-2)).toEqual(['--tools', 'Read,Edit,Write,Glob,Grep'])
        expect(s.args.join(' ')).not.toMatch(/bypassPermissions|--mcp-config |--add-dir/)
        expect(s.cwd.endsWith(join('apps', got.id, 'files'))).toBe(true)
      }
      await expect(
        page.locator('p:visible', { hasText: 'It is ready, beside this chat.' })
      ).toBeVisible({
        timeout: 30_000
      })
      await page.waitForTimeout(1500)
      // Without the app's own view laid over, the chat is what shows.
      await both('10-received-chat')
    } finally {
      await app.close()
    }
  })
