import { test, expect, type ElectronApplication, type Page } from '@playwright/test'
import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { inApp, rig, shoot } from './_user-apps'

/**
 * A real agent makes an app from one sentence, changes it when asked, and another chat makes a
 * second one. Spends tokens, so opt-in; its own empty store, never a copy of the person's:
 *
 *   npm run build && CLAUDE_LIVE=1 APPS_LIVE_OUT=<dir> npx playwright test e2e/user-apps-live.spec.ts
 */
const OUT = process.env.APPS_LIVE_OUT
test.skip(process.env.CLAUDE_LIVE !== '1' || !OUT, 'set CLAUDE_LIVE=1 and APPS_LIVE_OUT')

const say = (o: unknown): void => console.log('LIVE', JSON.stringify(o))
const apps = (page: Page): ReturnType<typeof window.cove.userApps.list> =>
  page.evaluate(() => window.cove.userApps.list())
/** Until its agent has started and then finished; returns the seconds it took. */
async function turn(page: Page, max = 420_000): Promise<number> {
  const t = Date.now()
  const status = page.locator('.uapp-where:visible')
  await expect(status).toContainText(/Being/, { timeout: 60_000 })
  await expect(status).not.toContainText(/Being/, { timeout: max })
  return Math.round((Date.now() - t) / 1000)
}

test('a real agent makes, changes and keeps an app', async () => {
  test.setTimeout(25 * 60_000)
  mkdirSync(OUT!, { recursive: true })
  const r = rig()
  const env = { HOME: homedir(), COVE_E2E_CLAUDE_BIN: '' }
  let app: ElectronApplication
  let page: Page
  ;({ app, page } = await r.launch(env))
  const composer = (): ReturnType<Page['locator']> => page.locator('textarea.easy-input:visible').first()
  try {
    await page.getByTestId('get-apps').click()
    await page.getByTestId('make-own').click()
    const ask = page.getByTestId('new-app-sheet').locator('textarea')
    await ask.fill('Keep a list of what’s in the freezer, with dates, and tell me what to use up first.')
    await ask.press('Enter')
    await expect(page.locator('.easy-thinking:visible')).toHaveCount(1, { timeout: 20_000 })
    await page.waitForTimeout(3000)
    await shoot(app, page, (await apps(page))[0]?.id ?? null, join(OUT!, '0-building.png'))
    const built = await turn(page)
    const [a] = await apps(page)
    const source = join(r.data, 'apps', a.id, 'files', 'index.html')
    say({ step: 'made', seconds: built, name: a.name, icon: a.icon, color: a.color, bytes: readFileSync(source).length })
    expect(existsSync(source)).toBe(true)
    await app.evaluate(({ app: e }) => e.emit('browser-window-focus'))
    await page.waitForTimeout(1500)
    await shoot(app, page, a.id, join(OUT!, '1-made.png'))

    // Something the person entered, through the app's own store and its own form where there is one.
    await inApp(app, a.id, `(async()=>{
      const fire=(el,v)=>{el.focus();el.value=v;el.dispatchEvent(new Event('input',{bubbles:true}));el.dispatchEvent(new Event('change',{bubbles:true}))}
      const vis=(e)=>e.offsetParent!==null
      for(const [n,d] of [['Pea soup','2026-09-02'],['Salmon','2026-12-01']]){
        let t=[...document.querySelectorAll('input:not([type=date]):not([type=checkbox]):not([type=radio]):not([type=search]):not([type=number])')].find(vis)
        if(!t){[...document.querySelectorAll('button')].filter(vis).find(b=>/add|new/i.test(b.textContent))?.click();await new Promise(r=>setTimeout(r,300));t=[...document.querySelectorAll('input:not([type=date]):not([type=checkbox])')].find(vis)}
        if(!t)return
        fire(t,n);const dt=[...document.querySelectorAll('input[type=date]')].find(vis);if(dt)fire(dt,d)
        const f=t.closest('form');if(f)f.requestSubmit();else [...document.querySelectorAll('button')].filter(vis).find(b=>/add|save/i.test(b.textContent))?.click()
        await new Promise(r=>setTimeout(r,400))
      }})()`)
    const read = `JSON.stringify(superagent.data.keys().map(k=>[k,superagent.data.get(k)]))+' ls:'+localStorage.length+' text:'+/Pea soup/.test(document.body.innerText)`
    const kept = String(await inApp(app, a.id, read))
    say({ step: 'entered', kept: kept.slice(0, 400) })
    await shoot(app, page, a.id, join(OUT!, '2-entered.png'))
    expect(kept).toContain('Pea soup')

    await composer().fill('Also show how many things are in the freezer, big, at the top.')
    await composer().press('Enter')
    const changed = await turn(page)
    await app.evaluate(({ app: e }) => e.emit('browser-window-focus'))
    await page.waitForTimeout(1200)
    const after = readFileSync(source, 'utf8')
    say({ step: 'changed', seconds: changed, undo: (await apps(page))[0].undo, bytes: after.length })
    await shoot(app, page, a.id, join(OUT!, '3-changed.png'))
    expect(String(await inApp(app, a.id, read))).toContain('Pea soup')

    // A restart: the app, its entries and its Undo are still there.
    await app.close()
    ;({ app, page } = await r.launch(env))
    await page.locator(`.uapp-row[data-app-id="${a.id}"]`).click()
    await expect.poll(async () => String(await inApp(app, a.id, read)), { timeout: 20_000 }).toContain('Pea soup')
    say({ step: 'restarted', kept: String(await inApp(app, a.id, read)).slice(0, 400) })
    await page.getByRole('button', { name: 'Undo last change' }).click()
    await expect(page.getByTestId('app-bar')).toContainText('undone')
    expect(readFileSync(source, 'utf8')).not.toBe(after)
    await app.evaluate(({ app: e }) => e.emit('browser-window-focus'))
    await page.waitForTimeout(1200)
    expect(String(await inApp(app, a.id, read))).toContain('Pea soup')
    await shoot(app, page, a.id, join(OUT!, '4-undone.png'))
    say({ step: 'undone' })
  } finally {
    await page!.screenshot({ path: join(OUT!, 'last.png') }).catch(() => undefined)
    writeFileSync(join(OUT!, 'where.txt'), r.data)
    cpSync(join(r.data, 'apps'), join(OUT!, 'apps'), { recursive: true })
    await app!.close()
  }
})

test('a real agent makes an app asked for in an ordinary chat', async () => {
  test.setTimeout(12 * 60_000)
  mkdirSync(OUT!, { recursive: true })
  const r = rig()
  const { app, page } = await r.launch({ HOME: homedir(), COVE_E2E_CLAUDE_BIN: '' })
  const composer = (): ReturnType<Page['locator']> => page.locator('textarea.easy-input:visible').first()
  try {
    // Asked for in an ordinary chat: made without a card, opened by itself.
    await page.evaluate(() => window.dispatchEvent(new CustomEvent('cove:new-chat')))
    await expect(page.locator('[data-testid=app-pane]:visible')).toHaveCount(0)
    await expect(composer()).toBeEnabled({ timeout: 60_000 })
    await composer().fill('Make me a little app that splits a restaurant bill with a tip.')
    await composer().press('Enter')
    await expect.poll(async () => (await apps(page)).length, { timeout: 180_000 }).toBe(1)
    await expect(page.locator('[data-testid=app-pane]:visible')).toHaveCount(1, { timeout: 30_000 })
    const second = await turn(page)
    const b = (await apps(page))[0]
    await app.evaluate(({ app: e }) => e.emit('browser-window-focus'))
    await page.waitForTimeout(1200)
    say({ step: 'from a chat', seconds: second, name: b.name, icon: b.icon, empty: b.empty })
    await shoot(app, page, b.id, join(OUT!, '5-from-a-chat.png'))
    expect(b.empty).toBe(false)
  } finally {
    await page!.screenshot({ path: join(OUT!, 'last-chat.png') }).catch(() => undefined)
    writeFileSync(join(OUT!, 'where-chat.txt'), r.data)
    cpSync(join(r.data, 'apps'), join(OUT!, 'apps-chat'), { recursive: true })
    await app!.close()
  }
})
