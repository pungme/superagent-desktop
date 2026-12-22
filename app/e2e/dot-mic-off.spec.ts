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
 * Superagent Control never leaves the microphone on when the second half of a press is missed: the
 * Mac locks, the panel is put away, nobody speaks, or the release comes before the microphone is up.
 * What is counted is the page's live microphone tracks (Chromium's fake device), not the app's word.
 */
let app: ElectronApplication
let bar: Page
let work: string

/** Microphone tracks this page holds open right now. */
const live = (): Promise<number> =>
  bar.evaluate(
    () =>
      (window as unknown as { tracks: MediaStreamTrack[] }).tracks.filter(
        (t) => t.readyState === 'live'
      ).length
  )
const opened = (): Promise<number> =>
  bar.evaluate(() => (window as unknown as { tracks: MediaStreamTrack[] }).tracks.length)
const slowMic = (ms: number): Promise<void> =>
  bar.evaluate((ms) => void ((window as unknown as { micDelay: number }).micDelay = ms), ms)
const power = (ev: string): Promise<void> =>
  app.evaluate(({ powerMonitor }, ev) => void powerMonitor.emit(ev), ev)
/** What main tells the menu-bar panel's page. */
const toBar = (channel: string, payload?: unknown): Promise<void> =>
  app.evaluate(
    ({ BrowserWindow }, m) => {
      for (const w of BrowserWindow.getAllWindows())
        if (w.webContents.getURL().endsWith('#dot-bar')) w.webContents.send(m.channel, m.payload)
    },
    { channel, payload }
  )
const talk = (): Promise<void> => toBar('dot:talk')
const asked = (): Promise<string[]> =>
  app.evaluate(() => (globalThis as unknown as { asked: string[] }).asked)

test.beforeAll(async () => {
  work = mkdtempSync(join(tmpdir(), 'cove-micoff-'))
  const proj = join(work, 'proj')
  mkdirSync(proj)
  writeFileSync(join(proj, 'README.md'), '# x\n')
  app = await electron.launch({
    args: [join(__dirname, '..', 'out', 'main', 'index.js')],
    env: {
      ...process.env,
      COVE_USER_DATA: join(work, 'data'),
      COVE_E2E_PROJECT: proj,
      COVE_E2E_DOT: '1',
      COVE_E2E_WARM_BAR: '1',
      // Makes Chromium's fake microphone the device; a missing file is silence.
      COVE_E2E_FAKE_AUDIO: join(work, 'none.wav'),
      NODE_ENV: 'production'
    }
  })
  await expect
    .poll(() => app.windows().some((p) => p.url().endsWith('#dot-bar')), { timeout: 30_000 })
    .toBe(true)
  bar = app.windows().find((p) => p.url().endsWith('#dot-bar'))!
  await bar.waitForLoadState('domcontentloaded')
  await app.evaluate(({ ipcMain }) => {
    const g = globalThis as unknown as { asked: string[] }
    g.asked = []
    const swap = (ch: string, fn: (...a: never[]) => unknown): void => {
      ipcMain.removeHandler(ch)
      ipcMain.handle(ch, fn as never)
    }
    swap('mic:access', () => 'granted')
    swap('dictation:prepare', () => ({ ok: true }))
    swap('dictation:start', () => ({ ok: true }))
    swap('dictation:end', () => ({ text: 'open notes', ms: 5 }))
    swap('dictation:cleanup', ((_e: unknown, i: { raw: string }) => ({
      text: i.raw,
      cleaned: false
    })) as never)
    swap('dot:quick', () => null)
    swap('dot:ask', ((_e: unknown, workspaceId: string, text: string) => {
      g.asked.push(text)
      return { ok: true, chatId: 'chat-1', workspaceId, saw: false }
    }) as never)
  })
  await bar.evaluate(() => {
    const w = window as unknown as { tracks: MediaStreamTrack[]; micDelay: number }
    w.tracks = []
    w.micDelay = 0
    const real = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices)
    navigator.mediaDevices.getUserMedia = async (c) => {
      const s = await real(c)
      w.tracks.push(...s.getTracks())
      if (w.micDelay) await new Promise((r) => setTimeout(r, w.micDelay))
      return s
    }
  })
})

test.beforeEach(async () => {
  await power('lock-screen')
  await slowMic(0)
  await expect.poll(live).toBe(0)
})

test.afterAll(async () => {
  await app?.close()
  if (work) rmSync(work, { recursive: true, force: true })
})

for (const ev of ['lock-screen', 'suspend', 'user-did-resign-active'])
  test(`the talk shortcut, then ${ev}: the microphone goes off and nothing is sent`, async () => {
    const before = (await asked()).length
    await talk()
    await expect.poll(live).toBe(1)
    await bar.waitForTimeout(500)
    await power(ev)
    await expect.poll(live, { timeout: 1000 }).toBe(0)
    await bar.waitForTimeout(500)
    expect(await live()).toBe(0)
    expect((await asked()).length).toBe(before)
  })

test('a voice session ends on lock and does not open the microphone again', async () => {
  await toBar('dot:bar-shown')
  await bar.locator('[data-testid=dot-talk]').click()
  await expect.poll(live).toBe(1)
  await power('lock-screen')
  await expect.poll(live, { timeout: 1000 }).toBe(0)
  await bar.waitForTimeout(800)
  expect(await live()).toBe(0)
  await expect(bar.locator('[data-testid=dot-talk]')).toHaveText('Talk')
})

test('locked while the microphone is still opening: it does not stay on', async () => {
  await slowMic(700)
  const n = await opened()
  await talk()
  await expect.poll(opened).toBe(n + 1)
  await power('lock-screen')
  await bar.waitForTimeout(1200)
  expect(await live()).toBe(0)
})

test('two presses while it opens leave one microphone, and the next press closes it', async () => {
  await slowMic(500)
  const n = await opened()
  await talk()
  await talk()
  await expect.poll(opened).toBe(n + 2)
  await bar.waitForTimeout(900)
  expect(await live()).toBe(1)
  await talk()
  await expect.poll(live).toBe(0)
})

test('the panel put away: the microphone goes off, the words wait in the box, unsent', async () => {
  await talk()
  await expect.poll(live).toBe(1)
  const before = (await asked()).length
  await bar.waitForTimeout(600)
  await toBar('dot:bar-hidden')
  await expect.poll(live, { timeout: 2000 }).toBe(0)
  await toBar('dot:bar-shown')
  await expect(bar.locator('.dot-panel textarea')).toHaveValue(/open notes/)
  expect((await asked()).length).toBe(before)
})

test('a hold let go while the microphone takes too long to open leaves it off', async () => {
  await slowMic(4000)
  await toBar('dot:hold', true)
  await bar.waitForTimeout(200)
  await toBar('dot:hold', false)
  await bar.waitForTimeout(5000)
  expect(await live()).toBe(0)
})

test('nobody speaks for two minutes: the microphone goes off by itself', async () => {
  await bar.clock.install()
  await talk()
  await expect.poll(live).toBe(1)
  await bar.waitForTimeout(500)
  await bar.clock.fastForward(110_000)
  expect(await live()).toBe(1)
  await bar.clock.fastForward(15_000)
  await expect.poll(live, { timeout: 5000 }).toBe(0)
})
