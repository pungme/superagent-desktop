import { test, expect } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import DATA from './_catalog-data.cjs'
import { inApp, rig, shoot } from './_user-apps'

/**
 * Our own apps (main/catalog) in the real app, behind its real lock: what an agent hands in arrives
 * once, and the copies people have of the first five, no longer offered, stay as they are.
 * SHOTS=<folder> also takes pictures (the entries in them are made up). Nothing here clicks or types.
 */
const SHOTS = process.env.SHOTS
const names = ['meetings', 'follow-ups', 'weekly-report', 'research', 'bills']
const RETIRED = ['freezer', 'reading-list', 'workout-log', 'birthdays', 'habits']
type Rig = ReturnType<typeof rig>
type Launched = Awaited<ReturnType<Rig['launch']>>

const at = (r: Rig, id: string, ...rest: string[]): string => join(r.data, 'apps', id, ...rest)
const add = async (page: Launched['page'], c: string): Promise<string> =>
  (await page.evaluate((c) => window.cove.userApps.addOurs(c), c))!.id
const stored = (o: object): string =>
  JSON.stringify(Object.fromEntries(Object.entries(o).map(([k, v]) => [`d:${k}`, JSON.stringify(v)])))
const kept = (r: Rig, id: string, list: string): Record<string, unknown>[] => {
  try {
    return JSON.parse(JSON.parse(readFileSync(at(r, id, 'data.json'), 'utf8'))[`d:${list}`] ?? '[]')
  } catch {
    return []
  }
}
const text = async (app: Launched['app'], id: string): Promise<string> =>
  String(await inApp(app, id, 'document.body.innerText'))
const show = async ({ app, page }: Launched, id: string): Promise<void> => {
  await page.evaluate((id) => window.cove.userApps.open(id), id)
  await expect.poll(() => inApp(app, id, 'document.readyState'), { timeout: 30_000 }).toBe('complete')
}
const BROKEN = /undefined|NaN|\[object|Invalid Date|threw:/

test('a copy of an app no longer offered stays as it is, and nobody new gets one', async () => {
  test.setTimeout(200_000)
  const r = rig()
  let run = await r.launch()
  const ids: Record<string, string> = {}
  for (const [i, c] of names.entries()) ids[RETIRED[i]] = await add(run.page, c)
  await run.app.close()
  // Turned into what version 1 left behind: its row, its page, its entries.
  const page = (c: string): string =>
    `<!doctype html><title>${c}</title><h1>My ${c}</h1><p id=n></p><script>n.textContent=superagent.data.get('items',[]).length+' kept'</script>`
  const data = stored({ items: [{ id: 'a', name: 'Chili', qty: 2 }, { id: 'b', name: 'Peas' }] })
  for (const c of RETIRED) {
    writeFileSync(at(r, ids[c], 'files', 'index.html'), page(c))
    writeFileSync(at(r, ids[c], 'data.json'), data)
    execFileSync('/usr/bin/sqlite3', [
      join(r.data, 'cove.db'),
      `update user_apps set catalogId='${c}', name='${c}', version=1 where id='${ids[c]}'`
    ])
  }
  run = await r.launch()
  try {
    const list = await run.page.evaluate(() => window.cove.userApps.list())
    expect(list.map((a) => a.catalogId).sort()).toEqual([...RETIRED].sort())
    for (const c of RETIRED) {
      await show(run, ids[c])
      await expect.poll(() => text(run.app, ids[c])).toContain('2 kept')
      expect(readFileSync(at(r, ids[c], 'files', 'index.html'), 'utf8')).toBe(page(c))
      expect(readFileSync(at(r, ids[c], 'data.json'), 'utf8')).toBe(data)
      // Asking for one again opens the one that is there.
      expect(await add(run.page, c)).toBe(ids[c])
    }
  } finally {
    await run.app.close()
  }
  const fresh = rig()
  const f = await fresh.launch()
  try {
    expect(await f.page.evaluate(() => window.cove.userApps.addOurs('freezer'))).toBeNull()
    expect(await f.page.evaluate(() => window.cove.userApps.list())).toEqual([])
  } finally {
    await f.app.close()
  }
})

test('what the agent hands in arrives once, checked, and survives a restart', async () => {
  test.setTimeout(200_000)
  const r = rig()
  let run = await r.launch()
  const day = '2030-01-15'
  const now = new Date()
  const today = [now.getFullYear(), now.getMonth() + 1, now.getDate()].map((n) => String(n).padStart(2, '0')).join('-')
  const HAND: Record<string, { list: string; good: object; bad: object; shows: string }> = {
    meetings: { list: 'items', good: { meeting: 'm1', kind: 'todo', text: 'Send the plan', who: 'Mira', due: day }, bad: { kind: 'todo' }, shows: 'Send the plan' },
    'follow-ups': { list: 'people', good: { name: 'Ana Ruiz', company: 'Kontor 9', next: day, draft: 'Hi Ana' }, bad: { company: 'No name' }, shows: 'Ana Ruiz' },
    'weekly-report': { list: 'jots', good: { text: 'New checkout is live', kind: 'done', date: today }, bad: { kind: 'done' }, shows: 'New checkout is live' },
    research: { list: 'topics', good: { question: 'Which country first?', answer: 'Germany.' }, bad: { answer: 'No question' }, shows: 'Which country first?' },
    bills: { list: 'bills', good: { name: 'Studio Kern', amount: 1850, cur: 'EUR', due: day, paid: ['2020-01-01'] }, bad: { name: 'No amount', due: 'soon' }, shows: 'Studio Kern' }
  }
  const ids: Record<string, string> = {}
  try {
    for (const c of names) {
      const id = (ids[c] = await add(run.page, c))
      const { list, good, bad, shows } = HAND[c]
      await show(run, id)
      // Empty means empty: nothing made up is ever kept for the person.
      expect(kept(r, id, list), c).toEqual([])
      expect(await text(run.app, id), c).not.toMatch(BROKEN)
      writeFileSync(
        at(r, id, 'files', 'from-agent.json'),
        JSON.stringify({ id: 'one', say: 'hello from the test', put: { [list]: [good, bad], nonsense: [{ a: 1 }] } })
      )
      // Superagent does this itself in a window in front; the hidden test window never is.
      await inApp(run.app, id, 'void location.reload()')
      await expect.poll(() => kept(r, id, list).length, { message: c, timeout: 15_000 }).toBe(1)
      await expect
        .poll(() => text(run.app, id))
        .toContain('From your agent: hello from the test. 1 entry left out')
      expect(await text(run.app, id), c).toContain(shows)
      expect(await text(run.app, id), c).not.toMatch(BROKEN)
    }
    // Paid is the person's to say.
    expect(kept(r, ids.bills, 'bills')[0].paid).toEqual([])
    await run.app.close()
    run = await r.launch()
    for (const c of names) {
      await show(run, ids[c])
      await expect.poll(() => text(run.app, ids[c])).toContain(HAND[c].shows)
      expect(kept(r, ids[c], HAND[c].list), `${c} takes it in once`).toHaveLength(1)
    }
  } finally {
    await run.app.close()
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

// Each theme from the start: switching a hidden window's theme leaves pictures of the old one.
for (const theme of ['light', 'dark'] as const)
  for (const fill of ['empty', 'example-entries'] as const)
    test(`pictures: every app, ${fill}, ${theme}`, async () => {
      test.skip(!SHOTS, 'set SHOTS')
      test.setTimeout(300_000)
      mkdirSync(SHOTS!, { recursive: true })
      const r = rig()
      let { app, page } = await r.launch()
      const ids: Record<string, string> = {}
      for (const c of names) ids[c] = (await page.evaluate((c) => window.cove.userApps.addOurs(c), c))!.id
      await page.evaluate((t) => localStorage.setItem('cove.theme', t), theme)
      await page.waitForTimeout(500)
      await app.close()
      if (fill !== 'empty')
        for (const c of names)
          writeFileSync(join(r.data, 'apps', ids[c], 'data.json'), JSON.stringify(Object.fromEntries(Object.entries(DATA[c]).map(([k, v]) => [`d:${k}`, JSON.stringify(v)]))))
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
    })
