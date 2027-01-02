import { test, expect, _electron as electron } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/**
 * "Delete 2 closed agents?" is on the Mac and on every phone at once (main/conductor-bulk-asks.ts): an answer given
 * somewhere else closes the Mac's dialog. The answer comes in through the app's own bridge, which ends in the same
 * place as the phone's call. A throwaway project and database, nothing real.
 */
test('answered somewhere else: the dialog closes by itself, and nothing goes on a cancel or an undo', async () => {
  test.setTimeout(90_000)
  const data = mkdtempSync(join(tmpdir(), 'cove-bulk-data-'))
  const proj = realpathSync(mkdtempSync(join(tmpdir(), 'cove-bulk-proj-')))
  const git = (...a: string[]): string =>
    execFileSync('git', ['-C', proj, ...a], { encoding: 'utf8' })
  git('init', '-q', '-b', 'main')
  writeFileSync(join(proj, 'README.md'), '# project\n')
  git('add', '.')
  git('-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '-m', 'init')
  const app = await electron.launch({
    args: ['--use-mock-keychain', '--password-store=basic', join(__dirname, '..', 'out', 'main', 'index.js')],
    env: { ...process.env, COVE_USER_DATA: data, COVE_E2E_PROJECT: proj, NODE_ENV: 'production' }
  })
  try {
    const page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    await page.evaluate(() => localStorage.setItem('cove.onboarded', '1'))
    const made = await page.evaluate(async () => {
      const tree = await window.cove.storeTree()
      const w = tree.flatMap((g) => g.workspaces).find((x) => x.name === 'e2e-project')!
      const ids: string[] = []
      for (const title of ['First closed agent', 'Second closed agent']) {
        const id = await window.cove.chatCreate(w.id)
        await window.cove.chatUpdate(id, { title })
        ids.push(id)
      }
      await window.cove.conductorEnable(w.id, ids)
      for (const id of ids) await window.cove.conductorClose(w.id, id)
      return { ws: w.id, ids }
    })
    await page.reload()
    await page.waitForLoadState('domcontentloaded')
    await page.evaluate(() => {
      const w = window as unknown as { asked: string[]; sorted: string[]; may: string[] }
      w.asked = []
      w.sorted = []
      w.may = []
      window.cove.onConductorBulkAsk((a) => w.asked.push(a.requestId))
      window.cove.onConductorTriage((e) => {
        if (e.type !== 'done') return
        w.sorted.push(e.requestId)
        w.may = e.items.map((i) => i.chatId)
      })
    })
    const dialog = page.getByTestId('bulk-confirm')
    const start = (): Promise<boolean> =>
      page.evaluate((ws) => window.cove.conductorBulkStart(ws, { kind: 'closed' }), made.ws)
    const left = (): Promise<number> =>
      page.evaluate(async (m) => {
        const all = await window.cove.chatList(m.ws)
        return all.filter((c) => m.ids.includes(c.id)).length
      }, made)

    // Cancelled on the phone.
    await start()
    await expect(dialog).toBeVisible()
    const cancelled = await page.evaluate(() => {
      const w = window as unknown as { asked: string[] }
      return window.cove.conductorBulkAnswer(w.asked[0], null)
    })
    expect(cancelled).toBe(true)
    await expect(dialog).toBeHidden()
    expect(await left()).toBe(2)

    // Confirmed on the phone, undone on the Mac.
    await start()
    await expect(dialog).toBeVisible()
    await expect(page.getByTestId('bulk-checking')).toBeHidden({ timeout: 20_000 })
    const said = await page.evaluate(async () => {
      const w = window as unknown as { asked: string[]; may: string[] }
      const first = await window.cove.conductorBulkAnswer(w.asked[1], w.may)
      return [first, await window.cove.conductorBulkAnswer(w.asked[1], null)]
    })
    // The first answer counts; the second finds it answered.
    expect(said).toEqual([true, false])
    await expect(dialog).toBeHidden()
    await expect(page.getByTestId('bulk-toast')).toContainText('Deleting 2 agents')
    await page.getByTestId('bulk-undo').click()
    await expect(page.getByTestId('bulk-toast')).toContainText('Nothing was deleted')
    expect(await left()).toBe(2)
  } finally {
    await app.close().catch(() => undefined)
    rmSync(data, { recursive: true, force: true })
    rmSync(proj, { recursive: true, force: true })
  }
})
