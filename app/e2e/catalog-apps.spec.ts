import { test, expect } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import DATA from './_catalog-data.cjs'
import { inApp, rig, shoot, toolsOf } from './_user-apps'

/**
 * Our own apps (main/catalog) in the real app, behind its real lock: what an agent hands in arrives
 * once, and the copies people have of the first five, no longer offered, stay as they are.
 * SHOTS=<folder> also takes pictures (the entries in them are made up). Nothing here clicks or types.
 */
const SHOTS = process.env.SHOTS
const names = ['meetings', 'follow-ups', 'weekly-report', 'research', 'bills', 'release-notes', 'page-watch', 'morning-brief', 'site-check', 'bug-triage', 'paperwork']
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
  // Asked again while it is not there: a window that is still starting does not hear the first one.
  await expect(async () => {
    if ((await inApp(app, id, '1')) === '(not open)') await page.evaluate((id) => window.cove.userApps.open(id), id)
    await expect.poll(() => inApp(app, id, 'document.readyState'), { timeout: 5000 }).toBe('complete')
  }).toPass({ timeout: 40_000 })
}
const BROKEN = /undefined|NaN|\[object|Invalid Date|threw:/

test('a copy of an app no longer offered stays as it is, and nobody new gets one', async () => {
  test.setTimeout(200_000)
  const r = rig()
  let run = await r.launch()
  const ids: Record<string, string> = {}
  for (const [i, c] of names.slice(0, RETIRED.length).entries()) ids[RETIRED[i]] = await add(run.page, c)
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

test('its agent hands work in: nothing is lost, and nothing on screen is reloaded', async () => {
  test.setTimeout(200_000)
  const r = rig()
  let run = await r.launch()
  try {
    const id = await add(run.page, 'follow-ups')
    await show(run, id)
    const use = await toolsOf(r, run, id)
    expect(kept(r, id, 'people')).toEqual([])
    // In use: something half written, in a window that is not in front.
    await inApp(run.app, id, "{ window.same = true; document.querySelector('.add input').value = 'half a thought'; void 0 }")
    const one = await use('apps_hand_in', { say: 'One', put: { people: [{ name: 'Ana Ruiz' }, { company: 'No name' }] } })
    expect(one).toContain('It is in the person')
    expect(one).toContain('name missing')
    // Two at once, and a file its agent made beside the page.
    await Promise.all(['Emre Aksoy', 'Rosa Conti'].map((name) => use('apps_hand_in', { say: name, put: { people: [{ name }] } })))
    writeFileSync(at(r, id, 'files', 'invoice.txt'), 'x')
    await expect.poll(() => kept(r, id, 'people').map((p) => p.name).sort()).toEqual(['Ana Ruiz', 'Emre Aksoy', 'Rosa Conti'])
    await run.page.waitForTimeout(800)
    expect(await inApp(run.app, id, "[window.same, document.querySelector('.add input').value].join()")).toBe('true,half a thought')

    // The person typed in a letter and is not in the app any more, though its field still has the cursor.
    const ana = String(kept(r, id, 'people').find((p) => p.name === 'Ana Ruiz')!.id)
    await inApp(run.app, id, `{ picked = '${ana}'; redraw(); const e = document.querySelector('.draft'); e.focus(); e.value = 'Rough'; DB.people.find((p) => p.id === '${ana}').draft = 'Rough'; save(); if (typeof typedIn !== 'undefined') { typedIn = 'draft'; typedAt = Date.now() } else typed = true; void 0 }`)
    await expect.poll(() => kept(r, id, 'people').find((p) => p.id === ana)?.draft).toBe('Rough')
    if (SHOTS) await shoot(run.app, run.page, id, join(SHOTS, 'real-1-typed.png'))
    expect(await use('apps_hand_in', { say: 'Friendlier', put: { people: [{ id: ana, draft: 'Hello Ana' }] } })).toContain('It is in the person’s app.')
    expect(await inApp(run.app, id, "document.querySelector('.draft').value")).toBe('Hello Ana')
    await inApp(run.app, id, 'undoCame()')
    expect(await inApp(run.app, id, "document.querySelector('.draft').value")).toBe('Rough')

    // Not open: it waits. A look at a copy does not take it, or say it is there.
    // (Another app is on screen last, because a restart brings the last one back by itself.)
    await show(run, await add(run.page, 'bills'))
    await run.app.close()
    run = await r.launch()
    const again = await toolsOf(r, run, id)
    expect(await inApp(run.app, id, '1')).toBe('(not open)')
    expect(await again('apps_hand_in', { say: 'Late', put: { people: [{ name: 'Mei Tanaka' }] } })).toContain('the app is not open')
    const look = await again('apps_check', { run: "return superagent.data.get('people', []).map((p) => p.name)" })
    expect(look).toContain('still waiting')
    expect(look).toContain('Rosa Conti')
    expect(look).not.toContain('Mei Tanaka')
    expect(kept(r, id, 'people')).toHaveLength(3)
    await show(run, id)
    await expect.poll(() => kept(r, id, 'people').length).toBe(4)
    expect(await again('apps_check', { run: 'return 1' })).not.toContain('still waiting')

    // More than fits in one answer is said to be more.
    const long = await again('apps_check', { run: "return 'n'.repeat(50000)" })
    expect(long).toContain('ONLY characters 0 to 20,000')
    expect(await again('apps_check', { run: "return 'n'.repeat(50000)", from: 40000 })).toContain('the last part')
  } finally {
    await run.app.close()
  }
})

test('what the agent hands in arrives once in each app, checked, and survives a restart', async () => {
  test.setTimeout(200_000)
  const r = rig()
  let run = await r.launch()
  const HAND: Record<string, { list: string; good: object; bad: object; shows: string }> = {
    meetings: { list: 'items', good: { kind: 'todo', text: 'Send the plan', who: 'Mira', meeting: 'm1' }, bad: { kind: 'todo' }, shows: 'Send the plan' },
    'follow-ups': { list: 'people', good: { name: 'Ana Ruiz', company: 'Kontor 9', next: '2030-01-15', draft: 'Hi Ana' }, bad: { company: 'No name' }, shows: 'Ana Ruiz' },
    'weekly-report': { list: 'jots', good: { text: 'New checkout is live', kind: 'done', date: '' }, bad: { kind: 'done' }, shows: 'New checkout is live' },
    research: { list: 'topics', good: { question: 'Which country first?', answer: 'Germany.' }, bad: { answer: 'No question' }, shows: 'Which country first?' },
    bills: { list: 'bills', good: { name: 'Studio Kern', amount: 1850, cur: '€', due: '2030-01-15', paid: ['2020-01-01'] }, bad: { name: 'No amount', due: 'soon' }, shows: 'Studio Kern' },
    'release-notes': { list: 'releases', good: { project: 'p1', version: '2.4.0', new: ['Pay on one page'] }, bad: { project: 'gone', version: '1.0' }, shows: 'Pay on one page' },
    'page-watch': { list: 'looks', good: { page: 'w1', state: 'changed', title: 'The bike is cheaper', was: '90', now: '80' }, bad: { page: 'w1', state: 'changed' }, shows: 'The bike is cheaper' },
    'morning-brief': { list: 'briefs', good: { id: '2030-01-15', headline: 'The bridge opens' }, bad: { id: 'soon', headline: 'x' }, shows: 'The bridge opens' },
    'site-check': { list: 'finds', good: { site: 's1', state: 'broken', title: 'The form shows an error' }, bad: { site: 'gone', state: 'broken', title: 'x' }, shows: 'The form shows an error' },
    'bug-triage': { list: 'bugs', good: { title: 'The basket is empty', weight: 'now', fixed: '2020-01-01' }, bad: { weight: 'now' }, shows: 'The basket is empty' },
    paperwork: { list: 'papers', good: { name: 'Phone contract', file: '~/a.pdf', act: '2030-01-15', todo: 'Cancel it', done: '2020-01-01' }, bad: { name: 'No file' }, shows: 'Cancel it' }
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
      if (c === 'meetings') await inApp(run.app, id, "{ DB.meetings.push({ id: 'm1', title: 'Plan', date: today(), notes: 'x', sorted: false }); save(); void 0 }")
      if (c === 'release-notes') await inApp(run.app, id, "{ DB.projects.push({ id: 'p1', name: 'checkout', folder: '~/checkout' }); save(); void 0 }")
      if (c === 'page-watch') await inApp(run.app, id, "{ DB.pages.push({ id: 'w1', name: 'Bikes', where: 'bikes.example' }); save(); void 0 }")
      if (c === 'site-check') await inApp(run.app, id, "{ DB.sites.push({ id: 's1', name: 'Shop', where: 'shop.example' }); save(); void 0 }")
      writeFileSync(at(r, id, 'files', 'from-agent.json'), JSON.stringify([{ id: 'one', say: 'hello from the test', put: { [list]: [good, bad] } }]))
      await expect.poll(() => kept(r, id, list).length, { message: c, timeout: 15_000 }).toBe(1)
      await expect.poll(() => text(run.app, id)).toContain('From your agent: hello from the test. 1 entry left out')
      expect(await text(run.app, id), c).toContain(shows)
      expect(await text(run.app, id), c).not.toMatch(BROKEN)
    }
    // Paid is the person's to say.
    expect(kept(r, ids.bills, 'bills')[0]).toMatchObject({ paid: [], cur: 'EUR' })
    // Fixed and done are the person's too.
    expect(kept(r, ids['bug-triage'], 'bugs')[0].fixed).toBeFalsy()
    expect(kept(r, ids.paperwork, 'papers')[0].done).toBeFalsy()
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

for (const theme of ['light', 'dark'] as const)
  test(`pictures: a new draft arrives beside the chat, ${theme}`, async () => {
    test.skip(!SHOTS, 'set SHOTS')
    test.setTimeout(120_000)
    mkdirSync(SHOTS!, { recursive: true })
    const r = rig()
    let run = await r.launch()
    const id = await add(run.page, 'follow-ups')
    await run.page.evaluate((t) => localStorage.setItem('cove.theme', t), theme)
    await run.page.waitForTimeout(500)
    await run.app.close()
    const data = structuredClone(DATA['follow-ups']) as { people: { draft?: string }[] }
    data.people[0].draft = 'hanna, any news about the quote? need to know by friday because of january. tom'
    writeFileSync(at(r, id, 'data.json'), stored(data))
    run = await r.launch()
    try {
      await run.app.evaluate(({ nativeTheme }, t) => (nativeTheme.themeSource = t), theme)
      await show(run, id)
      const use = await toolsOf(r, run, id)
      await inApp(run.app, id, "{ document.querySelector('.draft').focus(); if (typeof typedIn !== 'undefined') { typedIn = 'draft'; typedAt = Date.now() } void 0 }")
      await run.page.waitForTimeout(1000)
      await shoot(run.app, run.page, id, join(SHOTS!, `follow-ups-beside-chat-1-before-${theme}.png`))
      await use('apps_hand_in', { say: 'a friendlier message to Hanna', put: { people: [{ id: 'p1', draft: 'Hi Hanna,\n\nI hope you had a good start to the week. Did you and your partner get to look at the quote for the booking site?\n\nIf you can tell me by Friday, I will keep the second week of January free for you.\n\nTom' }] } })
      await run.page.waitForTimeout(1000)
      await shoot(run.app, run.page, id, join(SHOTS!, `follow-ups-beside-chat-2-after-${theme}.png`))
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
