import { test, expect, _electron as electron } from '@playwright/test'
import { join } from 'path'
import { mkdirSync, mkdtempSync, copyFileSync } from 'fs'
import { tmpdir } from 'os'
import { execFileSync } from 'child_process'

/**
 * The to-do meter on a card with a hand note ("Parked by …") and picture thumbnails, from the real
 * stores (COVE_PERF_DATA = a folder with copies of cove.db and transcripts.sqlite). Opt-in;
 * PARKED_SHOTS=<folder> saves the card, light and dark. It picks the first open
 * card of the copy that has a hand note, pictures and a to-do list.
 */
const DATA = process.env.COVE_PERF_DATA
const OUT = process.env.PARKED_SHOTS
test.skip(!DATA || !OUT, 'set COVE_PERF_DATA and PARKED_SHOTS')

test('real data: a parked card with pictures shows its to-do meter in the summary line', async () => {
  test.setTimeout(180_000)
  const tmp = mkdtempSync(join(tmpdir(), 'cove-parked-'))
  const data = join(tmp, 'data')
  mkdirSync(data)
  for (const f of ['cove.db', 'transcripts.sqlite']) execFileSync('cp', ['-c', join(DATA!, f), join(data, f)])
  const entry = join(__dirname, '..', 'out', 'main', 'quiet-launch.cjs')
  copyFileSync(join(__dirname, 'quiet-launch.cjs'), entry)
  const app = await electron.launch({ args: [entry], env: { ...process.env, COVE_E2E_QUIET: '1', COVE_USER_DATA: data, NODE_ENV: 'production' } })
  try {
    const page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    await page.evaluate(() => {
      localStorage.setItem('cove.onboarded', '1')
      localStorage.setItem('cove.sidebarCollapsed', '0')
      localStorage.setItem('cove.connectionsOffered', '1')
    })
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1440, 900))
    await page.reload()
    await page.waitForSelector('.sidebar', { timeout: 90_000 })
    const found = await page.evaluate(async () => {
      const tree = await window.cove.storeTree()
      const rows: { ws: string; name: string; id: string; note: string; pics: number; todos: number; status: string }[] = []
      for (const w of tree.flatMap((g) => g.workspaces)) {
        const st = await window.cove.conductorGet(w.id)
        for (const s of st?.sessions ?? [])
          if (s.hand?.note && s.status !== 'closed')
            rows.push({ ws: w.id, name: w.name, id: s.chatId, note: s.hand.note, pics: (s.images ?? []).length, todos: s.progress?.items?.length ?? 0, status: s.status })
      }
      return rows
    })
    console.log('PARKED candidates', JSON.stringify(found.map((r) => ({ ...r, note: r.note.slice(0, 40) }))))
    const pick = found.find((r) => r.pics && r.todos) ?? found.find((r) => r.pics) ?? found[0]
    expect(pick, 'a card with a hand note in the copy').toBeTruthy()
    console.log('PARKED pick', pick.name, pick.id, 'pics', pick.pics, 'todos', pick.todos)
    await page
      .getByTestId('sidebar-conductor-row')
      .filter({ has: page.locator('.sidebar-conductor-name', { hasText: pick.name }) })
      .first()
      .locator('.sidebar-conductor-name')
      .click()
    const panel = page.locator('[data-testid=conductor-panel]:visible')
    await expect(panel).toHaveCount(1, { timeout: 30_000 })
    const card = panel.locator(`.cr[data-chat="${pick.id}"]`)
    await card.scrollIntoViewIfNeeded()
    await page.waitForTimeout(1500)
    console.log('PARKED card', (await card.innerText()).replace(/\n/g, ' | '))
    mkdirSync(OUT!, { recursive: true })
    for (const dark of [false, true]) {
      await page.evaluate((d) => document.documentElement.setAttribute('data-theme', d ? 'dark' : 'light'), dark)
      await page.waitForTimeout(500)
      await card.screenshot({ path: join(OUT!, `parked-card-${dark ? 'dark' : 'light'}.png`) })
      await page.screenshot({ path: join(OUT!, `parked-page-${dark ? 'dark' : 'light'}.png`) })
    }
    if (pick.todos) await expect(card.getByTestId('card-todos')).toBeVisible()
  } finally {
    await app.close()
  }
})
