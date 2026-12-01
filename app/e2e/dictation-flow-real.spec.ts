import {
  test,
  expect,
  _electron as electron,
  type ElectronApplication,
  type Page
} from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/**
 * Dictation end to end in the real app (opt-in): a recording plays as the
 * microphone, the mic is held for as long as it speaks and let go, and the
 * time from letting go to the raw words and to the final (cleaned) words is
 * measured in the page. Also the start / stop cues (sound + the mic's ring),
 * and that they still show with the sounds off.
 *
 *   DICTATION_FLOW=<samples dir>      samples.json + <id>.wav (16 kHz mono)
 *   DICTATION_FLOW_OUT=<file.json>    the measurements
 *   DICTATION_FLOW_SHOTS=<dir>        pictures (light while speaking, dark after)
 *   DICTATION_FLOW_IDS=s1,s4          only these samples
 *   COVE_PERF_DATA=<dir>              copies of cove.db + transcripts.sqlite: dictate into
 *                                     the real Conductor of DICTATION_FLOW_PROJECT (default
 *                                     superagent), its agents listed and one of them running
 *   COVE_E2E_CLEANUP_TOKEN_FILE       a Claude token for the cleanup pass (test runs never
 *                                     read the Keychain)
 *   COVE_APP_OUT=<out dir>            measure another build (the old one: Whisper, no cleanup)
 *
 * One app launch per sample: Chromium's file microphone is fixed when the app starts.
 */
const SAMPLES = process.env.DICTATION_FLOW
const OUT = process.env.DICTATION_FLOW_OUT
const SHOTS = process.env.DICTATION_FLOW_SHOTS
const DATA = process.env.COVE_PERF_DATA
const PROJECT = process.env.DICTATION_FLOW_PROJECT ?? 'superagent'
const APP_OUT = process.env.COVE_APP_OUT ?? join(__dirname, '..', 'out')

test.skip(!SAMPLES, 'set DICTATION_FLOW=<samples dir>')

const FAKE = `#!${process.execPath}
const [cmd, sub] = process.argv.slice(2)
if (cmd === '--version') { console.log('2.1.314 (Claude Code)'); process.exit(0) }
if (cmd === 'auth' && sub === 'status') { console.log(JSON.stringify({ loggedIn: true, email: 'e2e@example.com', subscriptionType: 'max' })); process.exit(0) }
if (cmd === 'mcp' || cmd === 'update') process.exit(0)
if (process.argv.includes('text')) { console.log('Header'); process.exit(0) }
process.stdout.write(JSON.stringify({ type: 'system', subtype: 'init', session_id: 's-w', model: 'claude-opus-5-5', tools: [] }) + '\\n')
process.stdin.on('data', () => {})
setInterval(() => {}, 1000)
`

/** The sample as Chromium's file microphone reads it: a plain 44-byte header, then 2 s of silence after the speech. */
function micFile(src: string, dest: string): number {
  const buf = readFileSync(src)
  let fmt: Buffer | null = null
  let data: Buffer | null = null
  for (let at = 12; at + 8 <= buf.length;) {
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

interface Sample {
  id: string
  said: string
  meant: string
}

async function launch(
  work: string,
  wav: string
): Promise<{ app: ElectronApplication; page: Page; data: string }> {
  // DICTATION_FLOW_DATA keeps the app's data between launches, so Whisper's
  // model (the old build) is downloaded once, not per sample.
  const data = process.env.DICTATION_FLOW_DATA ?? join(work, 'data')
  mkdirSync(data, { recursive: true })
  const env: Record<string, string> = {
    ...(process.env as Record<string, string>),
    COVE_USER_DATA: data,
    COVE_E2E_FAKE_AUDIO: wav,
    NODE_ENV: 'production'
  }
  if (DATA) {
    for (const f of ['cove.db', 'transcripts.sqlite'])
      execFileSync('cp', ['-c', join(DATA, f), join(data, f)])
    const fake = join(work, 'claude')
    writeFileSync(fake, FAKE)
    chmodSync(fake, 0o755)
    env.COVE_E2E_CLAUDE_BIN = fake
  } else {
    const proj = join(work, 'proj')
    mkdirSync(proj, { recursive: true })
    writeFileSync(join(proj, 'README.md'), '# e2e project\n')
    env.COVE_E2E_PROJECT = proj
  }
  const app = await electron.launch({ args: [join(APP_OUT, 'main', 'index.js')], env })
  const page = await app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  await page.evaluate(() => {
    localStorage.setItem('cove.onboarded', '1')
    localStorage.setItem('cove.connectionsOffered', '1')
  })
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1440, 900))
  await page.reload()
  await page.waitForSelector('.sidebar', { timeout: 90_000 })
  await app.evaluate(({ ipcMain }) => {
    ipcMain.removeHandler('mic:access')
    ipcMain.handle('mic:access', () => 'granted')
  })
  return { app, page, data }
}

/** Open where the words go: the real Conductor (with an agent running), or a fresh chat. */
async function openComposer(page: Page): Promise<ReturnType<Page['locator']>> {
  if (DATA) {
    const rows = page.getByTestId('sidebar-conductor-row')
    await expect(rows.first()).toBeVisible({ timeout: 60_000 })
    await page.evaluate(async (name) => {
      const tree = await window.cove.storeTree()
      const w = tree.flatMap((g) => g.workspaces).find((x) => x.name === name)
      if (!w) return
      const st = await window.cove.conductorGet(w.id)
      const s = st?.sessions.find((x) => x.status !== 'closed' && x.state !== 'needs-you')
      if (s) await window.cove.conductorSend(s.chatId, 'Carry on, please.')
    }, PROJECT)
    await rows.filter({ hasText: PROJECT }).first().locator('.sidebar-conductor-name').click()
    await expect(page.getByTestId('conductor-session').first()).toBeVisible({ timeout: 60_000 })
    const box = page.locator('[data-conductor-main] textarea.easy-input').filter({ visible: true })
    await expect(box).toBeVisible({ timeout: 30_000 })
    return box
  }
  await page.evaluate(async () => {
    const tree = await window.cove.storeTree()
    const wsId = tree.flatMap((g) => g.workspaces).find((w) => w.name === 'e2e-project')!.id
    await window.cove.chatCreate(wsId)
  })
  await page.click('.sidebar-item:has-text("e2e-project")')
  const box = page.locator('textarea.easy-input:visible')
  await expect(box).toBeVisible({ timeout: 20_000 })
  return box
}

/** Watch the box from inside the page, every 5 ms, so the times are the page's own. */
async function watch(page: Page): Promise<void> {
  await page.evaluate(() => {
    const w = window as unknown as {
      __dict: {
        cues: Array<{ kind: string; audible: boolean; at: number }>
        raw?: number
        fin?: number
        rel?: number
        partialAt?: number
      }
    }
    w.__dict = { cues: [] }
    window.addEventListener('cove:dictation-cue', (e) =>
      w.__dict.cues.push({ ...(e as CustomEvent).detail, at: performance.now() })
    )
    setInterval(() => {
      const d = w.__dict
      const box =
        [...document.querySelectorAll<HTMLTextAreaElement>('textarea.easy-input')].find(
          (b) => b.offsetParent !== null && b.closest('[data-conductor-main]') !== null
        ) ??
        [...document.querySelectorAll<HTMLTextAreaElement>('textarea.easy-input')].find(
          (b) => b.offsetParent !== null
        )
      if (!box) return
      if (d.rel === undefined && box.readOnly && box.value.trim() && d.partialAt === undefined)
        d.partialAt = performance.now()
      if (d.rel === undefined) return
      if (d.raw === undefined && box.classList.contains('dictation-polishing'))
        d.raw = performance.now()
      if (d.fin === undefined && !box.readOnly && box.value.trim()) d.fin = performance.now()
    }, 5)
  })
}

test('dictation, end to end in the app', async () => {
  test.setTimeout(30 * 60_000)
  const list = (
    JSON.parse(readFileSync(join(SAMPLES!, 'samples.json'), 'utf8')) as Sample[]
  ).filter(
    (s) =>
      !process.env.DICTATION_FLOW_IDS || process.env.DICTATION_FLOW_IDS.split(',').includes(s.id)
  )
  if (SHOTS) mkdirSync(SHOTS, { recursive: true })
  const rows: Array<Record<string, unknown>> = []
  for (const [i, s] of list.entries()) {
    const work = mkdtempSync(join(tmpdir(), 'cove-dictflow-'))
    const wav = join(work, 'mic.wav')
    const seconds = micFile(join(SAMPLES!, `${s.id}.wav`), wav)
    const { app, page } = await launch(work, wav)
    try {
      const box = await openComposer(page)
      await box.fill('')
      await box.focus()
      await watch(page)
      const mic = page.locator('.easy-mic').filter({ visible: true }).last()
      {
        // Every launch's first dictation also starts the engine (and, the very first time,
        // downloads Whisper's model): one throwaway dictation first, timed apart.
        const t0 = Date.now()
        await mic.dispatchEvent('pointerdown')
        await expect(mic).toHaveClass(/recording/, { timeout: 60_000 })
        await page.waitForTimeout(1200)
        await mic.dispatchEvent('pointerup')
        await expect(mic).not.toHaveClass(/recording/)
        await expect(box).not.toHaveAttribute('readonly', '', { timeout: 10 * 60_000 })
        await expect(mic).toBeEnabled({ timeout: 10 * 60_000 })
        console.log(`warm-up dictation: ${Date.now() - t0} ms`)
        await page.evaluate(() => {
          const d = (window as unknown as { __dict: { cues: unknown[] } }).__dict
          d.cues = []
        })
        await box.fill('')
        await box.focus()
      }
      await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'light'))
      await mic.dispatchEvent('pointerdown')
      await expect(mic).toHaveClass(/recording/, { timeout: 60_000 })
      // Halfway through: the words so far, in the box (the first sample's picture).
      await page.waitForTimeout((seconds * 1000) / 2 + 500)
      if (SHOTS && i === 0)
        await page.screenshot({ path: join(SHOTS, `${s.id}-speaking-light.png`) })
      await page.waitForTimeout((seconds * 1000) / 2 + 300)
      await mic.evaluate((el) => {
        ;(window as unknown as { __dict: { rel: number } }).__dict.rel = performance.now()
        el.dispatchEvent(new PointerEvent('pointerup', { bubbles: true }))
      })
      await expect(box).not.toHaveAttribute('readonly', '', { timeout: 120_000 })
      await expect(box).toHaveValue(/\S/, { timeout: 120_000 })
      const d = await page.evaluate(
        () =>
          (
            window as unknown as {
              __dict: {
                cues: Array<{ kind: string; audible: boolean }>
                raw?: number
                fin?: number
                rel: number
                partialAt?: number
              }
            }
          ).__dict
      )
      const text = await box.inputValue()
      const undo = await page.locator('.easy-dictation-undo').filter({ visible: true }).count()
      const row = {
        id: s.id,
        seconds: Math.round(seconds * 10) / 10,
        rawMs: d.raw !== undefined ? Math.round(d.raw - d.rel) : null,
        finalMs: d.fin !== undefined ? Math.round(d.fin - d.rel) : null,
        wordsWhileSpeaking: d.partialAt !== undefined,
        cues: d.cues.map((c) => `${c.kind}${c.audible ? '' : ' (silent)'}`),
        undoOffered: undo > 0,
        text
      }
      rows.push(row)
      console.log(JSON.stringify(row))
      if (SHOTS && i === 0) {
        await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'dark'))
        await page.waitForTimeout(300)
        await page.screenshot({ path: join(SHOTS, `${s.id}-done-dark.png`) })
      }
      // Sounds off in Settings: no sound, the mic's ring still shows (the last sample only).
      if (i === list.length - 1 && process.env.COVE_APP_OUT === undefined) {
        await page.evaluate(() => {
          localStorage.setItem('cove.dictation.sounds', '0')
          ;(window as unknown as { __dict: { cues: unknown[] } }).__dict.cues = []
        })
        await box.focus()
        await mic.dispatchEvent('pointerdown')
        await expect(mic).toHaveClass(/cue-start/)
        await page.keyboard.press('Escape')
        const cues = await page.evaluate(
          () =>
            (window as unknown as { __dict: { cues: Array<{ kind: string; audible: boolean }> } })
              .__dict.cues
        )
        console.log('sounds off:', JSON.stringify(cues))
        expect(cues[0]).toEqual(expect.objectContaining({ kind: 'start', audible: false }))
      }
    } finally {
      await app.close()
      rmSync(work, { recursive: true, force: true })
    }
  }
  if (OUT) writeFileSync(OUT, JSON.stringify(rows, null, 2))
  expect(rows.every((r) => typeof r.text === 'string' && (r.text as string).length > 0)).toBe(true)
})
