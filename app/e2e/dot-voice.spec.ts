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
 * The dot's voice session: a pause sends a sentence, a second sentence while
 * the agent works goes to the same conversation, a spoken "stop" takes the Stop
 * path, and the microphone is closed after the session. The speech engine and
 * the agent are stood in for (no real audio, nothing is started); the page's
 * microphone is Chromium's fake device. SHOTS=<dir> saves pictures.
 */
function silentWav(path: string): void {
  const samples = 16000
  const b = Buffer.alloc(44 + samples * 2)
  b.write('RIFF', 0, 'ascii')
  b.writeUInt32LE(36 + samples * 2, 4)
  b.write('WAVE', 8, 'ascii')
  b.write('fmt ', 12, 'ascii')
  b.writeUInt32LE(16, 16)
  b.writeUInt16LE(1, 20)
  b.writeUInt16LE(1, 22)
  b.writeUInt32LE(16000, 24)
  b.writeUInt32LE(32000, 28)
  b.writeUInt16LE(2, 32)
  b.writeUInt16LE(16, 34)
  b.write('data', 36, 'ascii')
  b.writeUInt32LE(samples * 2, 40)
  writeFileSync(path, b)
}

let app: ElectronApplication
let dot: Page
let work: string
const SHOTS = process.env.SHOTS

async function shoot(name: string): Promise<void> {
  if (!SHOTS) return
  mkdirSync(SHOTS, { recursive: true })
  await dot.waitForTimeout(400)
  await dot.screenshot({ path: join(SHOTS, `${name}.png`), omitBackground: true })
}

/** What the stand-in engine "hears": partial words, as the helper would send them. */
const hear = (text: string): Promise<void> =>
  app.evaluate(({ BrowserWindow }, text) => {
    const g = globalThis as unknown as { id: number }
    for (const w of BrowserWindow.getAllWindows())
      w.webContents.send('dictation:partial', { id: g.id, text })
  }, text)

const log = (): Promise<{
  asked: { text: string; into: string | null }[]
  stopped: string[]
  computerStops: number
  started: number
  cancelled: number
}> =>
  app.evaluate(
    () =>
      (globalThis as unknown as { v: never }).v as unknown as {
        asked: { text: string; into: string | null }[]
        stopped: string[]
        computerStops: number
        started: number
        cancelled: number
      }
  )

test.beforeAll(async () => {
  work = mkdtempSync(join(tmpdir(), 'cove-dotvoice-'))
  const proj = join(work, 'proj')
  mkdirSync(proj)
  writeFileSync(join(proj, 'README.md'), '# x\n')
  const wav = join(work, 'silence.wav')
  silentWav(wav)
  app = await electron.launch({
    args: [join(__dirname, '..', 'out', 'main', 'index.js')],
    env: {
      ...process.env,
      COVE_USER_DATA: join(work, 'data'),
      COVE_E2E_PROJECT: proj,
      COVE_E2E_DOT: '1',
      COVE_E2E_FAKE_AUDIO: wav,
      NODE_ENV: 'production'
    }
  })
  await expect.poll(() => app.windows().length, { timeout: 20_000 }).toBeGreaterThanOrEqual(2)
  dot = app.windows().find((p) => p.url().endsWith('#dot'))!
  await dot.waitForSelector('.dot-tile', { timeout: 20_000 })
  await app.evaluate(({ ipcMain }) => {
    const g = globalThis as unknown as { v: object; id: number }
    g.v = { asked: [], stopped: [], computerStops: 0, started: 0, cancelled: 0 }
    const v = g.v as {
      asked: { text: string; into: string | null }[]
      stopped: string[]
      computerStops: number
      started: number
      cancelled: number
    }
    const swap = (ch: string, fn: (...a: never[]) => unknown, on = false): void => {
      if (on) {
        ipcMain.removeAllListeners(ch)
        ipcMain.on(ch, fn as never)
      } else {
        ipcMain.removeHandler(ch)
        ipcMain.handle(ch, fn as never)
      }
    }
    swap('mic:access', (() => 'granted') as never)
    swap('dictation:prepare', (() => ({ ok: true })) as never)
    swap('dictation:start', ((_e: unknown, id: number) => {
      g.id = id
      v.started++
      return { ok: true }
    }) as never)
    // Ending a segment gives back what the stand-in last "heard" is not tracked: the page's partial wins.
    swap('dictation:end', ((_e: unknown, id: number) => ({
      text: (globalThis as unknown as { last?: string }).last ?? '',
      ms: 5,
      id
    })) as never)
    swap('dictation:cancel', (() => {
      v.cancelled++
    }) as never, true)
    swap('computer:stop', (() => {
      v.computerStops++
      return []
    }) as never)
    swap('dot:ask', ((_e: unknown, workspaceId: string, text: string, into?: string) => {
      v.asked.push({ text, into: into ?? null })
      return { ok: true, chatId: 'chat-1', workspaceId, saw: false }
    }) as never)
    swap('dot:stop', ((_e: unknown, chatId: string) => {
      v.stopped.push(chatId)
      return true
    }) as never)
  })
})

test.afterAll(async () => {
  await app?.close()
  if (work) rmSync(work, { recursive: true, force: true })
})

test('talk session: sentence on a pause, a second one follows up, "stop" stops, mic closes', async () => {
  await dot.locator('.dot-tile').click()
  await expect(dot.locator('.dot-panel')).toBeVisible()
  await shoot('1-panel-talk-button')
  await dot.locator('[data-testid=dot-talk]').click()
  await expect(dot.locator('[data-testid=dot-talk]')).toHaveText('Listening')
  await expect.poll(async () => (await log()).started, { timeout: 5000 }).toBeGreaterThan(0)

  // First sentence: the agent starts on the pause, not on a key.
  await app.evaluate(() => ((globalThis as unknown as { last: string }).last = 'open notes and write hello'))
  await hear('open notes and')
  await hear('open notes and write hello')
  await shoot('2-listening-partial')
  const t0 = Date.now()
  await expect.poll(async () => (await log()).asked.length, { timeout: 4000 }).toBe(1)
  const gap = Date.now() - t0
  expect((await log()).asked[0].text).toBe('open notes and write hello')
  expect(gap).toBeLessThan(2500)
  // The microphone goes on again for the next sentence without a press.
  await expect.poll(async () => (await log()).started, { timeout: 5000 }).toBeGreaterThan(1)

  // A second sentence while the agent works reaches the same conversation.
  await app.evaluate(({ BrowserWindow }) => {
    for (const w of BrowserWindow.getAllWindows())
      w.webContents.send('dot:event', {
        chatId: 'chat-1',
        data: { kind: 'tool', id: 't1', name: 'Bash', detail: 'open -a Notes' }
      })
  })
  await app.evaluate(() => ((globalThis as unknown as { last: string }).last = 'and make it bold'))
  await hear('and make it bold')
  await expect.poll(async () => (await log()).asked.length, { timeout: 4000 }).toBe(2)
  expect((await log()).asked[1]).toEqual({ text: 'and make it bold', into: 'chat-1' })

  // "Stop" halts at once: the Mac's pointer and keys, and the turn. Never sent as text.
  await expect.poll(async () => (await log()).started, { timeout: 5000 }).toBeGreaterThan(2)
  await hear('stop')
  await expect.poll(async () => (await log()).computerStops, { timeout: 2000 }).toBe(1)
  expect((await log()).asked.length).toBe(2)
  await shoot('3-after-stop')

  // Ending the session closes the microphone.
  const cancelledBefore = (await log()).cancelled
  await dot.locator('[data-testid=dot-talk]').click()
  await expect(dot.locator('[data-testid=dot-talk]')).toHaveText('Talk')
  await expect.poll(async () => (await log()).cancelled, { timeout: 3000 }).toBeGreaterThan(cancelledBefore)
  const started = (await log()).started
  await dot.waitForTimeout(800)
  expect((await log()).started).toBe(started)
  await shoot('4-ended')
})

/** Idle, listening and working, in both appearances: nothing cut off in the panel. */
for (const scheme of ['light', 'dark'] as const) {
  test(`panel with the Talk button, ${scheme}: idle, listening, working fit`, async () => {
    await dot.emulateMedia({ colorScheme: scheme })
    // Start from a closed panel and no session.
    const panel = dot.locator('.dot-panel')
    if (!(await panel.isVisible())) await dot.locator('.dot-tile').click()
    await expect(panel).toBeVisible()
    const fits = async (): Promise<void> => {
      const box = await panel.boundingBox()
      const vp = await dot.evaluate(() => ({ width: innerWidth, height: innerHeight }))
      expect(box!.x).toBeGreaterThanOrEqual(0)
      expect(box!.x + box!.width).toBeLessThanOrEqual(vp.width)
      expect(box!.y).toBeGreaterThanOrEqual(0)
      expect(box!.y + box!.height).toBeLessThanOrEqual(vp.height)
      const row = await dot.locator('.dot-talk').evaluate((el) => {
        const r = el.getBoundingClientRect()
        const p = el.closest('.dot-panel')!.getBoundingClientRect()
        return { l: r.left - p.left, r: p.right - r.right, clipped: el.scrollWidth > el.clientWidth }
      })
      expect(row.l).toBeGreaterThan(0)
      expect(row.r).toBeGreaterThan(0)
      expect(row.clipped).toBe(false)
    }
    await shoot(`${scheme}-1-idle`)
    await fits()
    await dot.locator('[data-testid=dot-talk]').click()
    await expect(dot.locator('[data-testid=dot-talk]')).toHaveText('Listening')
    await hear('open notes and write')
    await shoot(`${scheme}-2-listening`)
    await fits()
    // A long sentence is still held inside the box.
    await hear('open notes and write a long sentence about the weather in Berlin this week and then save it on the desktop')
    await shoot(`${scheme}-3-listening-long`)
    await fits()
    await dot.locator('[data-testid=dot-talk]').click()
    await app.evaluate(({ BrowserWindow }) => {
      for (const w of BrowserWindow.getAllWindows())
        w.webContents.send('dot:event', {
          chatId: 'chat-1',
          data: { kind: 'tool', id: 't9', name: 'computer_click', detail: 'Notes' }
        })
    })
    await shoot(`${scheme}-4-working`)
    await fits()
  })
}
