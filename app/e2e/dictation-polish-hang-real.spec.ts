import { test, expect, _electron as electron } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/**
 * A cleanup that never answers (opt-in, real app): the "polishing" shimmer must end by itself after
 * POLISH_DEADLINE_MS (10 s) and the words as heard stay in the box, editable.
 *
 *   HANG_SAMPLES=<samples dir>   samples.json + <id>.wav (16 kHz mono; .superagent/dictation/samples)
 *   HANG_SAMPLE=s1-wisprflow     the sample to say (default: the first)
 *   COVE_PERF_DATA=<dir>         copies of cove.db + transcripts.sqlite (cloned; dictates into the
 *                                Conductor of HANG_PROJECT, default wepush)
 *   HANG_SHOTS=<dir>             pictures: polishing (light), after the deadline (light, dark)
 *   COVE_APP_OUT=<out dir>       another build (an old one keeps the shimmer: the check fails)
 *
 * Main's `dictation:cleanup` handler is swapped for one that never resolves, as a cleanup call that
 * hangs (a stalled network, a stuck helper) does.
 */
const SAMPLES = process.env.HANG_SAMPLES
const DATA = process.env.COVE_PERF_DATA
const SHOTS = process.env.HANG_SHOTS
const PROJECT = process.env.HANG_PROJECT ?? 'wepush'
const APP_OUT = process.env.COVE_APP_OUT ?? join(__dirname, '..', 'out')

test.skip(!SAMPLES || !DATA, 'set HANG_SAMPLES and COVE_PERF_DATA')

const FAKE = `#!${process.execPath}
const [cmd, sub] = process.argv.slice(2)
if (cmd === '--version') { console.log('2.1.314 (Claude Code)'); process.exit(0) }
if (cmd === 'auth' && sub === 'status') { console.log(JSON.stringify({ loggedIn: true, email: 'e2e@example.com', subscriptionType: 'max' })); process.exit(0) }
if (cmd === 'mcp' || cmd === 'update') process.exit(0)
process.stdout.write(JSON.stringify({ type: 'system', subtype: 'init', session_id: 's-w', model: 'claude-opus-5-5', tools: [] }) + '\\n')
process.stdin.on('data', () => {})
setInterval(() => {}, 1000)
`

/** The sample as Chromium's file microphone reads it: a plain header, then 2 s of silence. */
function micFile(src: string, dest: string): number {
  const buf = readFileSync(src)
  let fmt: Buffer | null = null
  let data: Buffer | null = null
  for (let at = 12; at + 8 <= buf.length; ) {
    const id = buf.toString('ascii', at, at + 4)
    const size = buf.readUInt32LE(at + 4)
    if (id === 'fmt ') fmt = buf.subarray(at + 8, at + 8 + size)
    if (id === 'data') data = buf.subarray(at + 8, at + 8 + size)
    at += 8 + size + (size % 2)
  }
  const pcm = Buffer.concat([data!, Buffer.alloc(16000 * 2 * 2)])
  const head = Buffer.alloc(12)
  head.write('RIFF', 0, 'ascii')
  head.writeUInt32LE(4 + 8 + fmt!.length + 8 + pcm.length, 4)
  head.write('WAVE', 8, 'ascii')
  const chunk = (id: string, body: Buffer): Buffer => {
    const h = Buffer.alloc(8)
    h.write(id, 0, 'ascii')
    h.writeUInt32LE(body.length, 4)
    return Buffer.concat([h, body])
  }
  writeFileSync(dest, Buffer.concat([head, chunk('fmt ', fmt!), chunk('data', pcm)]))
  return data!.length / 2 / 16000
}

test('a cleanup that never answers: the shimmer ends and the words stay', async () => {
  test.setTimeout(10 * 60_000)
  const list = JSON.parse(readFileSync(join(SAMPLES!, 'samples.json'), 'utf8')) as {
    id: string
    said: string
  }[]
  const s = list.find((x) => x.id === process.env.HANG_SAMPLE) ?? list[0]
  const work = mkdtempSync(join(tmpdir(), 'cove-dicthang-'))
  const data = join(work, 'data')
  mkdirSync(data, { recursive: true })
  for (const f of ['cove.db', 'transcripts.sqlite'])
    execFileSync('cp', ['-c', join(DATA!, f), join(data, f)])
  const wav = join(work, 'mic.wav')
  const seconds = micFile(join(SAMPLES!, `${s.id}.wav`), wav)
  writeFileSync(join(work, 'claude'), FAKE)
  chmodSync(join(work, 'claude'), 0o755)
  if (SHOTS) mkdirSync(SHOTS, { recursive: true })
  const app = await electron.launch({
    args: [join(APP_OUT, 'main', 'index.js'), '--use-mock-keychain', '--password-store=basic'],
    env: {
      ...(process.env as Record<string, string>),
      COVE_USER_DATA: data,
      COVE_E2E_FAKE_AUDIO: wav,
      COVE_E2E_CLAUDE_BIN: join(work, 'claude'),
      COVE_NO_GIT_FETCH: '1',
      NODE_ENV: 'production'
    }
  })
  try {
    const page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    await page.evaluate(() => {
      localStorage.setItem('cove.onboarded', '1')
      localStorage.setItem('cove.connectionsOffered', '1')
      localStorage.setItem('cove.whatsNewSeen', JSON.stringify(['*']))
    })
    await app.evaluate(({ BrowserWindow }) => {
      const w = BrowserWindow.getAllWindows()[0]
      w.setSize(1440, 900)
      w.webContents.setBackgroundThrottling(false)
    })
    await page.reload()
    await page.waitForSelector('.sidebar', { timeout: 90_000 })
    await app.evaluate(({ ipcMain }) => {
      ipcMain.removeHandler('mic:access')
      ipcMain.handle('mic:access', () => 'granted')
      // The cleanup call hangs: it never answers and never fails.
      ipcMain.removeHandler('dictation:cleanup')
      ipcMain.handle('dictation:cleanup', () => new Promise(() => {}))
    })
    const rows = page.getByTestId('sidebar-conductor-row')
    await expect(rows.first()).toBeVisible({ timeout: 60_000 })
    await rows.filter({ hasText: PROJECT }).first().locator('.sidebar-conductor-name').click()
    const box = page.locator('[data-conductor-main] textarea.easy-input').filter({ visible: true })
    await expect(box).toBeVisible({ timeout: 30_000 })
    await box.fill('')
    await box.focus()
    const mic = page.locator('.easy-mic').filter({ visible: true }).last()
    await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'light'))
    await mic.dispatchEvent('pointerdown')
    await expect(mic).toHaveClass(/recording/, { timeout: 60_000 })
    await page.waitForTimeout(seconds * 1000 + 800)
    await mic.dispatchEvent('pointerup')
    // The words as heard, shimmering while the (hanging) cleanup runs.
    await expect(box).toHaveClass(/dictation-polishing/, { timeout: 120_000 })
    const polishingAt = Date.now()
    const heard = await box.inputValue()
    console.log('HANG heard', JSON.stringify(heard))
    await page.waitForTimeout(1500)
    if (SHOTS) await page.screenshot({ path: join(SHOTS, 'polishing-light.png') })
    // It gives up by itself: 10 s after it began, with some room for a busy Mac.
    await expect(box).not.toHaveClass(/dictation-polishing/, { timeout: 15_000 })
    const endedAfter = Date.now() - polishingAt
    await expect(box).not.toHaveAttribute('readonly', '', { timeout: 5_000 })
    const kept = await box.inputValue()
    console.log('HANG ended after', endedAfter, 'ms; kept', JSON.stringify(kept))
    expect(kept.trim().length).toBeGreaterThan(0)
    expect(kept.trim()).toBe(heard.trim())
    expect(endedAfter).toBeGreaterThan(7_000)
    // Still a working box: typing goes in after the words.
    await box.focus()
    await page.keyboard.type(' ok')
    await expect(box).toHaveValue(/ ok$/)
    if (SHOTS) {
      await page.screenshot({ path: join(SHOTS, 'after-deadline-light.png') })
      await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'dark'))
      await page.waitForTimeout(300)
      await page.screenshot({ path: join(SHOTS, 'after-deadline-dark.png') })
    }
  } finally {
    await app.close()
    rmSync(work, { recursive: true, force: true })
  }
})
