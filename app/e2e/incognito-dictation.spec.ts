import { test, expect, _electron as electron, type ElectronApplication, type Page } from '@playwright/test'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { NO_KEYCHAIN, standIn } from './stand-in'

/**
 * What dictating sends to Claude to be cleaned up, beside and inside an incognito chat. The window records a tone
 * from a file (no microphone), and main's speech engine and cleanup are stood in for: the first "hears" fixed words,
 * the second only keeps what it was given, so nothing leaves the Mac. Made-up words.
 */
const APP_OUT = process.env.COVE_APP_OUT ?? join(__dirname, '..', 'out')
const HEARD = 'please water the garden um tomorrow'
const CLEANED = 'Please water the garden tomorrow.'
interface Sent { raw: string; words?: string[]; before?: string; context?: string }

/** Three seconds of a quiet tone, 16 kHz mono. */
function tone(file: string): void {
  const n = 16_000 * 3
  const b = Buffer.alloc(44 + n * 2)
  b.write('RIFF', 0, 'ascii')
  b.writeUInt32LE(36 + n * 2, 4)
  b.write('WAVEfmt ', 8, 'ascii')
  b.writeUInt32LE(16, 16)
  b.writeUInt16LE(1, 20)
  b.writeUInt16LE(1, 22)
  b.writeUInt32LE(16_000, 24)
  b.writeUInt32LE(32_000, 28)
  b.writeUInt16LE(2, 32)
  b.writeUInt16LE(16, 34)
  b.write('data', 36, 'ascii')
  b.writeUInt32LE(n * 2, 40)
  for (let i = 0; i < n; i++) b.writeInt16LE(Math.round(3000 * Math.sin(i / 6)), 44 + i * 2)
  writeFileSync(file, b)
}

let work: string
let app: ElectronApplication
let page: Page
let agent: ReturnType<typeof standIn>

const box = () => page.locator('textarea.easy-input').filter({ visible: true })
const mic = () => page.locator('.easy-mic').filter({ visible: true })
const cleanups = (): Promise<Sent[]> =>
  app.evaluate(() => (globalThis as unknown as { sent: Sent[] }).sent.splice(0))

async function say(text: string): Promise<void> {
  await box().fill(text)
  await box().press('Enter')
  await expect(page.locator('.easy-msg').filter({ visible: true, hasText: text }).first()).toBeVisible({ timeout: 20_000 })
  await expect(box()).toHaveValue('')
}

/** Hold the mic, long enough for a cleanup to start at a pause, and let go. */
async function dictate(): Promise<string> {
  await mic().dispatchEvent('pointerdown')
  await expect(mic()).toHaveClass(/recording/, { timeout: 20_000 })
  await app.evaluate(({ BrowserWindow }, text) => {
    const id = (globalThis as unknown as { session: number }).session
    BrowserWindow.getAllWindows()[0].webContents.send('dictation:partial', { id, text })
  }, HEARD)
  await page.waitForTimeout(900)
  await mic().dispatchEvent('pointerup')
  await expect(box()).toHaveValue(/garden/, { timeout: 20_000 })
  // Locked while the words settle; editable again once they are the ones that stay.
  await expect(box()).toBeEditable({ timeout: 15_000 })
  return (await box().inputValue()).trim()
}

test.beforeAll(async () => {
  test.setTimeout(120_000)
  work = mkdtempSync(join(tmpdir(), 'cove-incog-dict-'))
  mkdirSync(join(work, 'proj'))
  writeFileSync(join(work, 'proj', 'README.md'), '# e2e\n')
  tone(join(work, 'mic.wav'))
  agent = standIn()
  app = await electron.launch({
    args: [...NO_KEYCHAIN, join(APP_OUT, 'main', 'index.js')],
    timeout: 60_000,
    env: {
      ...(process.env as Record<string, string>),
      ...agent.env,
      COVE_E2E_QUIET: '1',
      COVE_NO_GIT_FETCH: '1',
      COVE_USER_DATA: join(work, 'data'),
      COVE_E2E_PROJECT: join(work, 'proj'),
      COVE_E2E_FAKE_AUDIO: join(work, 'mic.wav'),
      COVE_E2E_CODEX_BIN: '/usr/bin/false',
      COVE_E2E_AGY_BIN: '/usr/bin/false',
      NODE_ENV: 'production'
    }
  })
  page = await app.firstWindow()
  await page.evaluate(() => {
    localStorage.setItem('cove.onboarded', '1')
    localStorage.setItem('cove.connectionsOffered', '1')
    localStorage.setItem('cove.whatsNewSeen', JSON.stringify(['*']))
  })
  await page.reload()
  await page.waitForSelector('.sidebar', { timeout: 30_000 })
  await app.evaluate(({ ipcMain }, { heard, cleaned }) => {
    const g = globalThis as unknown as { sent: unknown[]; session: number }
    g.sent = []
    const swap = (channel: string, fn: (...a: never[]) => unknown): void => {
      ipcMain.removeHandler(channel)
      ipcMain.handle(channel, fn as never)
    }
    swap('mic:access', () => 'granted')
    swap('dictation:prepare', () => ({ ok: true, why: null }))
    swap('dictation:start', (_e: unknown, id: number) => {
      g.session = id
      return { ok: true }
    })
    swap('dictation:end', () => ({ text: heard, ms: 1 }))
    swap('dictation:cleanup', (_e: unknown, input: unknown) => {
      g.sent.push(input)
      return { text: cleaned, cleaned: true, ms: 1 }
    })
  }, { heard: HEARD, cleaned: CLEANED })
})

test.afterAll(async () => {
  await app?.close()
  agent?.remove()
  rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
})

async function openIncognito(): Promise<void> {
  await page.getByTestId('new-incognito-chat').click()
  await expect(page.getByTestId('incognito-notice').filter({ visible: true })).toBeVisible({ timeout: 15_000 })
  await say('Wexlobrand clinic appointment')
}

test('dictating in an incognito chat sends nothing, and the words as heard go in', async () => {
  test.setTimeout(120_000)
  await openIncognito()
  const inside = await dictate()
  expect(await cleanups()).toEqual([])
  expect(inside).toBe(HEARD)
})

test('dictating in an ordinary chat is cleaned up as before, and never names the incognito one', async () => {
  test.setTimeout(120_000)
  await openIncognito()
  await page.evaluate(() => window.dispatchEvent(new CustomEvent('cove:new-chat')))
  await expect(page.getByTestId('incognito-notice').filter({ visible: true })).toHaveCount(0, { timeout: 15_000 })
  await say('Ordinarywords about tulips')
  const outside = await dictate()
  const sent = await cleanups()
  expect(outside).toBe(CLEANED)
  expect(sent.length).toBeGreaterThan(0)
  expect(sent[0].raw).toBe(HEARD)
  expect(sent[0].context).toContain('Ordinarywords about tulips')
  expect(sent[0].words).toContain('Superagent')
  expect(JSON.stringify(sent)).not.toMatch(/Wexlobrand|Incognito/i)
})
