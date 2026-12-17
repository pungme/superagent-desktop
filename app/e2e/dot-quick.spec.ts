import {
  test,
  expect,
  _electron as electron,
  type ElectronApplication,
  type Page
} from '@playwright/test'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/**
 * The Dot's first words from Apple's on-device model (main/apple-model.ts, native/fm): the REAL
 * model through the real helper, while the agent is stood in for (`dot:ask` recorded). Skips
 * itself on a Mac without Apple Intelligence or without the built helper.
 * DOTQ_SHOTS=<dir> saves the panel.
 */
let app: ElectronApplication
let dot: Page
let data: string
let proj: string
const SHOTS = process.env.DOTQ_SHOTS

async function shoot(name: string): Promise<void> {
  if (!SHOTS) return
  mkdirSync(SHOTS, { recursive: true })
  await dot.waitForTimeout(300)
  await dot.screenshot({ path: join(SHOTS, `${name}.png`), omitBackground: true })
}

test.beforeAll(async () => {
  data = mkdtempSync(join(tmpdir(), 'cove-dotq-data-'))
  proj = mkdtempSync(join(tmpdir(), 'cove-dotq-proj-'))
  writeFileSync(join(proj, 'README.md'), '# x\n')
  app = await electron.launch({
    args: [join(__dirname, '..', 'out', 'main', 'index.js')],
    env: {
      ...process.env,
      COVE_USER_DATA: data,
      COVE_E2E_PROJECT: proj,
      COVE_E2E_DOT: '1',
      COVE_E2E_APPLE: '1',
      NODE_ENV: 'production'
    }
  })
  await expect.poll(() => app.windows().length, { timeout: 20_000 }).toBeGreaterThanOrEqual(2)
  dot = app.windows().find((p) => p.url().endsWith('#dot'))!
  await dot.waitForSelector('.dot-tile', { timeout: 20_000 })
  await app.evaluate(({ ipcMain }) => {
    let n = 0
    ipcMain.removeHandler('dot:ask')
    ipcMain.handle('dot:ask', (_e, workspaceId: string) => ({
      ok: true,
      chatId: `chat-${++n}`,
      workspaceId
    }))
  })
})

test.afterAll(async () => {
  await app?.close()
  for (const d of [data, proj]) if (d) rmSync(d, { recursive: true, force: true })
})

async function ask(text: string): Promise<{ panel: ReturnType<Page['getByRole']>; ms: number }> {
  await dot.reload()
  await dot.waitForSelector('.dot-tile', { timeout: 20_000 })
  await dot.locator('.dot-tile').click()
  const panel = dot.getByRole('dialog', { name: 'Ask Superagent' })
  await expect(panel).toBeVisible()
  await panel.locator('.dot-input').fill(text)
  const t0 = Date.now()
  await panel.locator('.dot-input').press('Enter')
  await expect(panel.locator('.dot-you')).toHaveText(text)
  return { panel, ms: t0 }
}

test('a simple question gets a quick answer on this Mac, a task gets what it is about to do', async () => {
  const probe = await dot.evaluate(() => window.cove.dotQuick('What is the capital of France?'))
  test.skip(!probe, 'No Apple Intelligence (or no native/fm) on this Mac')

  const a = await ask('What time zone is Berlin in?')
  await expect(a.panel.getByTestId('dot-quick')).toBeVisible({ timeout: 6000 })
  const answerMs = Date.now() - a.ms
  await expect(a.panel.getByTestId('dot-quick')).toContainText(/Central European|CET|UTC\+1/i)
  await expect(a.panel.getByTestId('dot-quick')).toContainText('Quick answer on this Mac')
  await shoot('1-quick-answer')

  const b = await ask('Fix the sidebar header that overlaps the traffic lights')
  const step = b.panel.locator('.dot-step.now span')
  await expect(step).not.toHaveText('Starting…', { timeout: 6000 })
  const doingMs = Date.now() - b.ms
  await expect(step).toHaveText(/…$/)
  await expect(b.panel.getByTestId('dot-quick')).toHaveCount(0)
  await shoot('2-quick-doing')
  console.log(
    `dot quick: answer shown after ${answerMs} ms, doing line after ${doingMs} ms; "${await step.textContent()}"`
  )
})

test('first words for ten real requests: time over IPC, and what kind', async () => {
  const probe = await dot.evaluate(() => window.cove.dotQuick('What is the capital of France?'))
  test.skip(!probe, 'No Apple Intelligence (or no native/fm) on this Mac')
  const asks = [
    'What time zone is Berlin in?',
    'How many days are in a leap year?',
    'What does HTTP 404 mean?',
    'Convert 30 degrees Celsius to Fahrenheit',
    'What is on my calendar today?',
    'Tidy my Downloads folder',
    'Why is this build failing?',
    'Open the wepush ticket WD-412 and summarise it',
    'Fix the header overlap in the sidebar',
    'Reply to the last email from Laci'
  ]
  const rows: string[] = []
  const times: number[] = []
  for (const q of asks) {
    const r = await dot.evaluate(async (text) => {
      const t0 = performance.now()
      const a = await window.cove.dotQuick(text)
      return {
        ms: Math.round(performance.now() - t0),
        kind: a?.kind ?? 'none',
        text: a?.text ?? ''
      }
    }, q)
    times.push(r.ms)
    rows.push(`${String(r.ms).padStart(5)} ms  ${r.kind.padEnd(6)}  ${q}  →  ${r.text}`)
  }
  times.sort((a, b) => a - b)
  console.log(
    rows.join('\n') +
      `\nmedian ${times[Math.floor(times.length / 2)]} ms, max ${times[times.length - 1]} ms`
  )
  // Questions about the person's own screen, files, mail or calendar are never answered by the small model.
  expect(
    rows.filter(
      (r) => /calendar|Downloads|build failing|WD-412|header|email/.test(r) && /\banswer\b/.test(r)
    )
  ).toEqual([])
})
