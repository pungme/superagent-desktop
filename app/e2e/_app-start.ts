import { expect, type Page } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { inApp, rig, type Rig } from './_user-apps'

/** A ready app opened in the hidden test copy, with a stand-in agent that follows a plan (docs/agent-notes/app-start.md). */
export type Run = Awaited<ReturnType<Rig['launch']>>
export type Step = [number, string, object]
export interface Plan { when: string; steps?: Step[]; last?: number; until?: string; say?: string; end?: 'auth' | 'limit' | 'die' | 'net' }
export const HAND = 'mcp__cove-browser__apps_hand_in'
export const told = (r: Rig): string[] =>
  readFileSync(r.log, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l).text).filter(Boolean)
export const panel = (page: Page): ReturnType<Page['locator']> => page.getByTestId('app-agent').filter({ visible: true })
export const field = (page: Page): ReturnType<Page['locator']> => panel(page).locator('.uapp-field textarea')

export async function begin(app: string, plan: Plan[], entries?: object, o: { theme?: 'light' | 'dark'; commits?: number; project?: string; env?: Record<string, string> } = {}): Promise<{ r: Rig; run: Run; id: string; page: Page; close: () => Promise<void> }> {
  const r = rig()
  const file = join(r.tmp, 'plan.json')
  writeFileSync(file, JSON.stringify(plan))
  if (o.project) rmSync(join(r.tmp, 'proj'), { recursive: true })
  if (o.commits) {
    const git = (...a: string[]): void => void execFileSync('git', ['-C', join(r.tmp, 'proj'), '-c', 'user.name=e2e', '-c', 'user.email=e2e@example.com', ...a], { stdio: 'ignore' })
    git('init', '-q')
    for (let i = 0; i < o.commits; i++) git('commit', '-q', '--allow-empty', '-m', `Change ${i}`)
  }
  const run = await r.launch({ FAKE_PLAN: file, ...(o.project ? { COVE_E2E_PROJECT: o.project } : {}), ...o.env })
  if (o.theme) {
    await run.page.evaluate((t) => localStorage.setItem('cove.theme', t), o.theme)
    await run.page.reload()
    await run.page.waitForSelector('.sidebar', { timeout: 60_000 })
  }
  // Its chat folded away, as Get leaves it.
  const id = (await run.page.evaluate((a) => window.cove.userApps.addOurs(a, false), app))!.id
  await run.page.evaluate((id) => localStorage.setItem(`appSolo:${id}`, '1'), id)
  if (entries) writeFileSync(join(r.data, 'apps', id, 'data.json'), JSON.stringify(Object.fromEntries(Object.entries(entries).map(([k, v]) => [`d:${k}`, JSON.stringify(v)]))))
  await run.page.evaluate((id) => window.cove.userApps.open(id), id)
  await expect(panel(run.page)).toBeVisible({ timeout: 30_000 })
  if (entries) await expect.poll(() => inApp(run.app, id, 'document.readyState'), { timeout: 30_000 }).toBe('complete')
  // Nothing in it: its first screen, one thing to do, and no empty page.
  else {
    await expect(run.page.getByTestId('app-first')).toBeVisible()
    await expect(run.page.getByTestId('app-pane')).toHaveCount(0)
  }
  return { r, run, id, page: run.page, close: () => run.app.close() }
}
