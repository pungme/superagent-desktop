import { test, expect } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fingerprint } from '../src/main/user-app-files'
import OLD from './_catalog-data.cjs'
import { inApp, rig, shoot } from './_user-apps'

/**
 * Our own apps (main/catalog): a copy from version 1 with what people typed into it gets the new page
 * and keeps every entry; a copy somebody edited stays as it is. In the real app, behind its real lock.
 * SHOTS=<folder> also takes pictures (the entries in them are made up), ONLY=<ids> for some of them.
 */
const SHOTS = process.env.SHOTS
type Case = { key: string; shows: string[]; change: string; added: string }

/** What must be on the screen from the old data, and one thing done to it the way a person would. */
const type = (text: string): string => `(async () => {
  const i = document.querySelector('#new'); i.focus(); i.value = ${JSON.stringify(text)}
  i.dispatchEvent(new Event('input', { bubbles: true })); i.form.requestSubmit()
  await new Promise((r) => setTimeout(r, 600))
})()`
const CASES: Record<string, Case> = {
  habits: { key: 'habits', shows: ['Walk before work', 'Read ten pages', '19 days in a row'], change: type('Floss'), added: 'Floss' },
  freezer: { key: 'items', shows: ['Chili', 'Peas', 'Vanilla ice cream', 'Minestrone'], change: type('2 bags of spinach'), added: 'Spinach' },
  'reading-list': { key: 'books', shows: ['Piranesi', 'Middlemarch', 'Emma'], change: type('Gilead by Marilynne Robinson'), added: 'Gilead' },
  'workout-log': { key: 'log', shows: ['Squat', 'Bench press', 'Pull-up'], change: type('Row 40 3x10'), added: 'Row' },
  birthdays: { key: 'people', shows: ['Noor', 'Grandma Ilse', 'Tomás'], change: type('Lena 3 May 1990'), added: 'Lena' }
}
const only = process.env.ONLY?.split(',')
const names = Object.keys(CASES).filter((c) => !only || only.includes(c))

// The second one also adds an entry through the page's own form.
for (const adds of [false, true]) test(adds ? 'and adding to it keeps every old entry' : 'what people typed into version 1 is all there in the new pages', async () => {
  test.setTimeout(400_000)
  const r = rig()
  if (SHOTS) mkdirSync(SHOTS, { recursive: true })
  const ids: Record<string, string> = {}
  let { app, page } = await r.launch()
  const at = (id: string, ...rest: string[]): string => join(r.data, 'apps', id, ...rest)
  for (const c of names) ids[c] = (await page.evaluate((c) => window.cove.userApps.addOurs(c), c))!.id
  await app.close()

  // Back to version 1: its page, its number and its entries. One copy more was changed by its person.
  const db = (sql: string): string => execFileSync('/usr/bin/sqlite3', [join(r.data, 'cove.db'), sql], { encoding: 'utf8' })
  const edited = names.length > 1 ? names[names.length - 1] : null
  for (const c of names) {
    writeFileSync(at(ids[c], 'files', 'index.html'), '<title>version 1</title>')
    db(`update user_apps set version=1, sourceHash='${fingerprint(at(ids[c], 'files'))}' where id='${ids[c]}'`)
    writeFileSync(at(ids[c], 'data.json'), JSON.stringify(Object.fromEntries(Object.entries(OLD[c]).map(([k, v]) => [`d:${k}`, JSON.stringify(v)]))))
  }
  if (edited) writeFileSync(at(ids[edited], 'files', 'index.html'), '<title>mine</title><h1>Changed by me</h1>')

  ;({ app, page } = await r.launch())
  try {
    const kept = (c: string): Record<string, unknown>[] => JSON.parse(JSON.parse(readFileSync(at(ids[c], 'data.json'), 'utf8'))[`d:${CASES[c].key}`])
    const html = (c: string): string => readFileSync(at(ids[c], 'files', 'index.html'), 'utf8')
    for (const c of names) {
      const { shows, change, added } = CASES[c]
      const was = OLD[c][CASES[c].key] as Record<string, unknown>[]
      if (c === edited) {
        expect(html(c), 'an edited copy stays').toContain('Changed by me')
        // Taken back to ours, so its entries are looked at as well.
        writeFileSync(at(ids[c], 'files', 'index.html'), readFileSync(join(__dirname, '..', 'src', 'main', 'catalog', `${c}.html`)))
      } else await expect.poll(() => html(c).length, { timeout: 20_000 }).toBeGreaterThan(4000)
      await page.evaluate((id) => window.cove.userApps.open(id), ids[c])
      await expect.poll(() => inApp(app, ids[c], 'document.readyState'), { timeout: 30_000 }).toBe('complete')
      const text = async (): Promise<string> => String(await inApp(app, ids[c], 'document.body.innerText + [...document.querySelectorAll("[aria-label]")].map((e) => e.ariaLabel).join()'))
      await expect.poll(text, { timeout: 15_000 }).toContain(shows[0])
      for (const s of shows) expect(await text(), `${c} shows ${s}`).toContain(s)
      expect(await text()).not.toMatch(/undefined|NaN|\[object|Invalid Date|threw:/)
      // Looking changes nothing.
      expect(kept(c)).toEqual(was)
      if (!adds) continue
      expect(String(await inApp(app, ids[c], change))).not.toContain('threw')
      await expect.poll(() => kept(c).length, { timeout: 5000 }).toBe(was.length + 1)
      // Every old entry is still there, with everything it had.
      for (const w of was) expect(kept(c), `${c} keeps it`).toContainEqual(expect.objectContaining(w))
      expect(JSON.stringify(kept(c))).toContain(added)
      expect(await text()).toContain(added)
    }
  } finally {
    await app.close()
  }
})

test('pictures: the Apps page', async () => {
  test.skip(!SHOTS, 'set SHOTS')
  test.setTimeout(200_000)
  mkdirSync(SHOTS!, { recursive: true })
  for (const theme of ['light', 'dark'] as const) {
    const r = rig()
    const { app, page } = await r.launch()
    try {
      await app.evaluate(({ nativeTheme }, t) => (nativeTheme.themeSource = t), theme)
      for (const added of [false, true]) {
        if (added) for (const c of names) await page.evaluate((c) => window.cove.userApps.addOurs(c), c)
        await page.waitForTimeout(500)
        await page.evaluate((t) => { localStorage.setItem('cove.theme', t); localStorage.setItem('cove.overlay', 'apps') }, theme)
        await page.reload()
        await expect(page.getByTestId('apps-page')).toBeVisible({ timeout: 60_000 })
        await page.waitForTimeout(1200)
        await page.screenshot({ path: join(SHOTS!, `apps-page-${added ? 'all-added' : 'nothing-added'}-${theme}.png`) })
      }
    } finally {
      await app.close()
    }
  }
})

test('pictures: every app, empty and with example entries', async () => {
  test.skip(!SHOTS, 'set SHOTS')
  test.setTimeout(900_000)
  mkdirSync(SHOTS!, { recursive: true })
  // Each theme from the start: switching a hidden window's theme leaves pictures of the old one.
  for (const theme of ['light', 'dark'] as const)
    for (const fill of ['empty', 'example-entries'] as const) {
      const r = rig()
      let { app, page } = await r.launch()
      const ids: Record<string, string> = {}
      for (const c of names) ids[c] = (await page.evaluate((c) => window.cove.userApps.addOurs(c), c))!.id
      await page.evaluate((t) => localStorage.setItem('cove.theme', t), theme)
      await page.waitForTimeout(500)
      await app.close()
      if (fill !== 'empty')
        for (const c of names)
          writeFileSync(join(r.data, 'apps', ids[c], 'data.json'), JSON.stringify(Object.fromEntries(Object.entries(OLD[c]).map(([k, v]) => [`d:${k}`, JSON.stringify(v)]))))
      ;({ app, page } = await r.launch())
      await app.evaluate(({ nativeTheme }, t) => (nativeTheme.themeSource = t), theme)
      try {
        for (const c of names) {
          await page.evaluate((id) => window.cove.userApps.open(id), ids[c])
          await expect.poll(() => inApp(app, ids[c], 'document.readyState'), { timeout: 30_000 }).toBe('complete')
          await page.waitForTimeout(1200)
          await shoot(app, page, ids[c], join(SHOTS!, `${c}-${fill}-beside-chat-${theme}.png`))
          for (const [size, width] of [['narrow', 400], ['wide', 1280]] as const) {
            const png = await app.evaluate(async ({ BrowserWindow }, { id, width }) => {
              const v = BrowserWindow.getAllWindows()[0].contentView.children.find((c) => (c as Electron.WebContentsView).webContents?.getURL().startsWith(`sa-app://${id}/`)) as Electron.WebContentsView
              const was = v.getBounds()
              v.webContents.setBackgroundThrottling(false)
              v.setBounds({ x: 0, y: 0, width, height: 820 })
              await new Promise((r) => setTimeout(r, 900))
              v.webContents.invalidate()
              await new Promise((r) => setTimeout(r, 300))
              const img = await v.webContents.capturePage(undefined, { stayHidden: true })
              v.setBounds(was)
              return img.toPNG().toString('base64')
            }, { id: ids[c], width })
            writeFileSync(join(SHOTS!, `${c}-${fill}-${size}-${theme}.png`), Buffer.from(png, 'base64'))
          }
        }
      } finally {
        await app.close()
      }
    }
})
