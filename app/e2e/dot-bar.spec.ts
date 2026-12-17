import {
  test,
  expect,
  _electron as electron,
  type ElectronApplication,
  type Page
} from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { GLYPH_SIZE, trayGlyph, type TrayState } from '../src/main/tray-glyph'

/**
 * Show Superagent Control in the menu bar: the icon's four states, a click that opens the panel,
 * hold-to-talk on the icon, spoken replies (only for a spoken request, never when
 * muted, the microphone off while it speaks), and the stream exclusion. The agent,
 * the speech engine and the microphone are stood in for; the icon is driven by the
 * tray's own events through a test hook (`trayTest`, never in a packaged app).
 * DOTBAR_DATA=<folder with cove.db> runs on a clone of real stores (cp -c).
 * SHOTS=<dir> saves pictures: the icon states on a light and a dark menu bar, the
 * panel, and the Settings group in light and dark.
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
let main: Page
let work: string
let sayLog: string
const SHOTS = process.env.SHOTS

const said = (): string[] =>
  existsSync(sayLog) ? readFileSync(sayLog, 'utf8').split('\n').filter(Boolean) : []
const barPage = (): Page | undefined => app.windows().find((p) => p.url().endsWith('#dot-bar'))
const floatPage = (): Page | undefined => app.windows().find((p) => p.url().endsWith('#dot'))
const tray = (ev: string): Promise<void> =>
  app.evaluate((_x, ev) => {
    ;(globalThis as unknown as { trayTest: { emit: (e: string) => void } }).trayTest.emit(ev)
  }, ev)
const trayState = (): Promise<string> =>
  app.evaluate(() => (globalThis as unknown as { trayTest: { state: () => string } }).trayTest.state())
const hear = (text: string): Promise<void> =>
  app.evaluate(({ BrowserWindow }, text) => {
    const g = globalThis as unknown as { id: number }
    for (const w of BrowserWindow.getAllWindows())
      w.webContents.send('dictation:partial', { id: g.id, text })
  }, text)
const toDot = (channel: string, payload?: unknown): Promise<void> =>
  app.evaluate(
    ({ BrowserWindow }, p) => {
      for (const w of BrowserWindow.getAllWindows()) w.webContents.send(p.channel, p.payload)
    },
    { channel, payload }
  )
const chatEvent = (data: Record<string, unknown>): Promise<void> =>
  toDot('dot:event', { chatId: 'chat-1', data })
const v = (): Promise<{
  asked: { text: string; into: string | null }[]
  stopped: string[]
  speakStops: number
  cancelled: number
  started: number
}> => app.evaluate(() => (globalThis as unknown as { v: never }).v)

test.beforeAll(async () => {
  work = mkdtempSync(join(tmpdir(), 'cove-dotbar-'))
  sayLog = join(work, 'say.log')
  const proj = join(work, 'proj')
  mkdirSync(proj)
  writeFileSync(join(proj, 'README.md'), '# x\n')
  const wav = join(work, 'silence.wav')
  silentWav(wav)
  const data = join(work, 'data')
  mkdirSync(data)
  if (process.env.DOTBAR_DATA)
    for (const f of ['cove.db', 'transcripts.sqlite'])
      execFileSync('cp', ['-c', join(process.env.DOTBAR_DATA, f), join(data, f)])
  app = await electron.launch({
    args: [join(__dirname, '..', 'out', 'main', 'index.js')],
    env: {
      ...process.env,
      COVE_USER_DATA: data,
      COVE_E2E_PROJECT: proj,
      COVE_E2E_DOT: '1',
      COVE_E2E_WARM_BAR: '1',
      COVE_E2E_FAKE_AUDIO: wav,
      COVE_E2E_SAY_LOG: sayLog,
      NODE_ENV: 'production'
    }
  })
  await expect.poll(() => app.windows().length, { timeout: 30_000 }).toBeGreaterThanOrEqual(2)
  main = app.windows().find((p) => !p.url().endsWith('#dot'))!
  await app.evaluate(({ ipcMain }) => {
    const g = globalThis as unknown as { v: object; id: number }
    g.v = { asked: [], stopped: [], speakStops: 0, cancelled: 0, started: 0 }
    const v = g.v as {
      asked: { text: string; into: string | null }[]
      stopped: string[]
      speakStops: number
      cancelled: number
      started: number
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
    swap('dictation:end', ((_e: unknown, id: number) => ({
      text: (globalThis as unknown as { last?: string }).last ?? '',
      ms: 5,
      id
    })) as never)
    swap('dictation:cancel', (() => {
      v.cancelled++
    }) as never, true)
    swap('computer:stop', (() => []) as never)
    swap('dot:ask', ((_e: unknown, workspaceId: string, text: string, into?: string) => {
      v.asked.push({ text, into: into ?? null })
      return { ok: true, chatId: 'chat-1', workspaceId, saw: false }
    }) as never)
    swap('dot:stop', ((_e: unknown, chatId: string) => {
      v.stopped.push(chatId)
      return true
    }) as never)
    swap('dot:speak-stop', (() => {
      v.speakStops++
    }) as never, true)
  })
  // The menu bar is the home: no corner tile unless asked for.
  await main.evaluate(() => window.cove.setDotFloat(false))
})

test.afterAll(async () => {
  await app?.close()
  if (work) rmSync(work, { recursive: true, force: true })
})

test('the corner tile is optional: off, only the menu-bar icon exists', async () => {
  await expect.poll(() => floatPage(), { timeout: 3000 }).toBeUndefined()
  expect(await main.evaluate(() => window.cove.dotFloat())).toBe(false)
  expect(await trayState()).toMatch(/^idle/)
})

test('a click opens the panel under the icon, a second click puts it away', async () => {
  await tray('click')
  await expect.poll(() => !!barPage(), { timeout: 10_000 }).toBe(true)
  const bar = barPage()!
  await expect(bar.locator('.dot-panel')).toBeVisible()
  await expect(bar.locator('.dot-tile')).toHaveCount(0)
  if (SHOTS) {
    mkdirSync(SHOTS, { recursive: true })
    await bar.waitForTimeout(500)
    await bar.screenshot({ path: join(SHOTS, 'panel.png'), omitBackground: true })
  }
  await tray('click')
  await expect(bar.locator('.dot-panel')).toHaveCount(0)
  // A click right after a blur-close is the click that closed it, not a new one.
  await bar.waitForTimeout(400)
})

test('the icon shows idle, listening, working and needs you', async () => {
  await tray('click')
  await expect.poll(() => !!barPage(), { timeout: 10_000 }).toBe(true)
  const bar = barPage()!
  await expect(bar.locator('.dot-panel')).toBeVisible()
  const set = (f: Partial<Record<'listening' | 'working' | 'needsYou' | 'usingMac', boolean>>) =>
    bar.evaluate(
      (f) =>
        window.cove.dotState({
          listening: false,
          working: false,
          needsYou: false,
          usingMac: false,
          ...f
        }),
      f
    )
  await set({ listening: true })
  await expect.poll(trayState).toMatch(/^listening/)
  await set({ working: true })
  await expect.poll(trayState).toMatch(/^working/)
  await set({ usingMac: true })
  await expect.poll(trayState).toMatch(/^working/)
  await set({ needsYou: true, working: true })
  await expect.poll(trayState).toMatch(/^needs-you/)
  await set({})
  await expect.poll(trayState).toMatch(/^idle/)
  // The panel stays up for the next tests.
})

test('hold on the icon talks, release sends it as a spoken request', async () => {
  await app.evaluate(() => ((globalThis as unknown as { last: string }).last = 'what is on my calendar'))
  await tray('mouse-down')
  await expect.poll(() => !!barPage(), { timeout: 10_000 }).toBe(true)
  const bar = barPage()!
  // A press that lasts becomes hold-to-talk: the panel is up and listening.
  await expect(bar.locator('.dot-ask.listening')).toBeVisible({ timeout: 8000 })
  await expect.poll(async () => (await v()).started, { timeout: 5000 }).toBeGreaterThan(0)
  await hear('what is on my')
  await hear('what is on my calendar')
  // macOS sends the click right behind the release; it is not a click, the panel stays up.
  await app.evaluate(() => {
    const t = (globalThis as unknown as { trayTest: { emit: (e: string) => void } }).trayTest
    t.emit('mouse-up')
    t.emit('click')
  })
  await expect.poll(async () => (await v()).asked.length, { timeout: 8000 }).toBe(1)
  expect((await v()).asked[0].text).toBe('what is on my calendar')
  await expect(bar.locator('.dot-panel')).toBeVisible()
  // Its answer is read aloud, since the request was spoken.
  await chatEvent({ kind: 'assistant', id: 'a1', text: 'You have **two** meetings: standup at nine.' })
  await chatEvent({ kind: 'turn_end', ok: true, subtype: 'success' })
  await expect.poll(said, { timeout: 5000 }).toEqual(['You have two meetings: standup at nine.'])
})

test('a typed request gets a silent answer; muted stays silent for a spoken one', async () => {
  const bar = barPage()!
  const before = said().length
  await bar.locator('.dot-input').fill('how many files are here')
  await bar.locator('.dot-input').press('Enter')
  await expect.poll(async () => (await v()).asked.length, { timeout: 5000 }).toBe(2)
  await chatEvent({ kind: 'assistant', id: 'a2', text: 'Twelve files.' })
  await chatEvent({ kind: 'turn_end', ok: true, subtype: 'success' })
  await bar.waitForTimeout(800)
  expect(said().length).toBe(before)

  // Muted: a spoken request is answered in silence too.
  await main.evaluate(() => window.cove.setDotMuted(true))
  await expect.poll(() => bar.evaluate(() => window.cove.dotMuted())).toBe(true)
  await app.evaluate(() => ((globalThis as unknown as { last: string }).last = 'and tomorrow'))
  await tray('mouse-down')
  await expect(bar.locator('.dot-ask.listening')).toBeVisible({ timeout: 8000 })
  await hear('and tomorrow')
  await tray('mouse-up')
  await expect.poll(async () => (await v()).asked.length, { timeout: 8000 }).toBe(3)
  await chatEvent({ kind: 'assistant', id: 'a3', text: 'Nothing tomorrow.' })
  await chatEvent({ kind: 'turn_end', ok: true, subtype: 'success' })
  await bar.waitForTimeout(800)
  expect(said().length).toBe(before)
  await main.evaluate(() => window.cove.setDotMuted(false))
})

test('while it speaks the microphone is off, and Stop or Esc cuts the voice off', async () => {
  const bar = barPage()!
  await toDot('dot:speaking', true)
  await expect(bar.locator('.dot-speaking')).toBeVisible()
  if (SHOTS) await bar.screenshot({ path: join(SHOTS, 'panel-speaking.png'), omitBackground: true })
  await bar.locator('[data-testid=dot-speak-stop]').click()
  await expect.poll(async () => (await v()).speakStops, { timeout: 3000 }).toBe(1)
  await bar.locator('.dot-root').press('Escape')
  await expect.poll(async () => (await v()).speakStops, { timeout: 3000 }).toBe(2)
  await toDot('dot:speaking', false)
  await expect(bar.locator('.dot-speaking')).toHaveCount(0)
})

test('right-click menu: the Dot's use-this-Mac switch, mute, Stop, Settings', async () => {
  const items = await app.evaluate(() =>
    (
      globalThis as unknown as { trayTest: { menu: () => { label?: string }[] } }
    ).trayTest.menu()
  )
  const labels = items.map((i) => i.label)
  for (const l of ['Let Superagent Control use this Mac', 'Mute spoken replies', 'Stop', 'Settings…'])
    expect(labels).toContain(l)
  expect(labels.some((l) => /phone|Open Superagent/i.test(l ?? ''))).toBe(true)
})

test('the screen stream and screenshots leave out the panel as well as the tile', async () => {
  const nums = await app.evaluate(({ BrowserWindow }) => {
    return BrowserWindow.getAllWindows().map((w) => ({
      url: w.webContents.getURL().split('#')[1] ?? 'main',
      id: Number(w.getMediaSourceId().split(':')[1])
    }))
  })
  const bar = nums.find((n) => n.url === 'dot-bar')!
  expect(bar.id).toBeGreaterThan(0)
  // dotWindowNumbers() lists every Dot window: with the tile off, the panel is the one.
  const listed = await app.evaluate(() => {
    const g = globalThis as unknown as { dotNumbers?: () => number[] }
    return g.dotNumbers ? g.dotNumbers() : null
  })
  expect(listed).toContain(bar.id)
})

test('latency: click to panel, hold to listening', async () => {
  // Measured from the tray event to the page showing it (an upper bound: includes Playwright polling).
  const open: number[] = []
  const talk: number[] = []
  const bar0 = barPage()!
  for (let i = 0; i < 5; i++) {
    if ((await bar0.locator('.dot-panel').count()) > 0) {
      await tray('click')
      await expect(bar0.locator('.dot-panel')).toHaveCount(0)
      await bar0.waitForTimeout(400)
    }
    const t0 = Date.now()
    await tray('click')
    await bar0.waitForSelector('.dot-panel', { state: 'visible', timeout: 5000 })
    open.push(Date.now() - t0)
    await tray('click')
    await expect(bar0.locator('.dot-panel')).toHaveCount(0)
    await bar0.waitForTimeout(400)
  }
  for (let i = 0; i < 5; i++) {
    await app.evaluate(() => ((globalThis as unknown as { last: string }).last = 'x'))
    const t0 = Date.now()
    await tray('mouse-down')
    await bar0.waitForSelector('.dot-ask.listening', { state: 'visible', timeout: 8000 })
    talk.push(Date.now() - t0)
    await tray('mouse-up')
    await bar0.waitForTimeout(900)
    if ((await bar0.locator('.dot-panel').count()) > 0) {
      await tray('click')
      await bar0.waitForTimeout(400)
    }
  }
  // Spoken reply: a spoken request, then the agent's final answer -> the voice is asked to start.
  await main.evaluate(() => window.cove.setDotMuted(false))
  await expect.poll(() => bar0.evaluate(() => window.cove.dotMuted())).toBe(false)
  const speakMs: number[] = []
  for (let i = 0; i < 3; i++) {
    await app.evaluate(() => ((globalThis as unknown as { last: string }).last = 'tell me'))
    await tray('mouse-down')
    await bar0.waitForSelector('.dot-ask.listening', { state: 'visible', timeout: 8000 })
    await hear('tell me')
    const asked0 = (await v()).asked.length
    await tray('mouse-up')
    await expect.poll(async () => (await v()).asked.length, { timeout: 8000 }).toBe(asked0 + 1)
    const n0 = said().length
    await chatEvent({ kind: 'assistant', id: `lat${i}`, text: `Answer number ${i} ${'word '.repeat(7 + i * 5)}done.` })
    const t0 = Date.now()
    await chatEvent({ kind: 'turn_end', ok: true, subtype: 'success' })
    await expect.poll(() => said().length, { timeout: 5000 }).toBeGreaterThan(n0)
    speakMs.push(Date.now() - t0)
    await bar0.waitForTimeout(500)
    if ((await bar0.locator('.dot-panel').count()) > 0) {
      await tray('click')
      await bar0.waitForTimeout(400)
    }
  }
  // Stop: the Stop button -> main stops the voice.
  const stopMs: number[] = []
  for (let i = 0; i < 3; i++) {
    if ((await bar0.locator('.dot-panel').count()) === 0) {
      await tray('click')
      await bar0.waitForSelector('.dot-panel', { state: 'visible' })
    }
    await toDot('dot:speaking', true)
    await bar0.waitForSelector('[data-testid=dot-speak-stop]', { state: 'visible' })
    const s0 = (await v()).speakStops
    const t0 = Date.now()
    await bar0.locator('[data-testid=dot-speak-stop]').click()
    await expect.poll(async () => (await v()).speakStops, { timeout: 3000 }).toBeGreaterThan(s0)
    stopMs.push(Date.now() - t0)
    await toDot('dot:speaking', false)
  }
  console.log('LATENCY turn_end→voice asked(ms)', JSON.stringify(speakMs), 'Stop click→main(ms)', JSON.stringify(stopMs))
  console.log('LATENCY open(ms)', JSON.stringify(open), 'hold→listening(ms)', JSON.stringify(talk))
})

test('pictures: the four icon states on a light and a dark menu bar, Settings in light and dark', async () => {
  test.skip(!SHOTS, 'SHOTS=<dir> to save them')
  mkdirSync(SHOTS!, { recursive: true })
  const states: TrayState[] = ['idle', 'listening', 'working', 'needs-you']
  const frames = states.map((s) => Array.from(trayGlyph(s, true)))
  const page = await app.evaluate(async () => 1).then(() => main)
  const url = await page.evaluate(
    ({ frames, size }) => {
      const c = document.createElement('canvas')
      const scale = 6
      const cell = size * scale + 40
      c.width = cell * frames.length
      c.height = (size * scale + 40) * 2 + 0
      const g = c.getContext('2d')!
      ;[
        { bg: '#e9e9ee', ink: 0 },
        { bg: '#2b2b30', ink: 255 }
      ].forEach((mode, row) => {
        g.fillStyle = mode.bg
        g.fillRect(0, row * (size * scale + 40), c.width, size * scale + 40)
        frames.forEach((f, i) => {
          const img = g.createImageData(size, size)
          for (let p = 0; p < size * size; p++) {
            img.data[p * 4] = mode.ink
            img.data[p * 4 + 1] = mode.ink
            img.data[p * 4 + 2] = mode.ink
            img.data[p * 4 + 3] = f[p * 4 + 3]
          }
          const t = document.createElement('canvas')
          t.width = t.height = size
          t.getContext('2d')!.putImageData(img, 0, 0)
          g.imageSmoothingEnabled = false
          g.drawImage(t, i * cell + 20, row * (size * scale + 40) + 20, size * scale, size * scale)
        })
      })
      return c.toDataURL('image/png')
    },
    { frames, size: GLYPH_SIZE }
  )
  writeFileSync(join(SHOTS!, 'icon-states.png'), Buffer.from(url.split(',')[1], 'base64'))

  // Settings, the Dot group, light then dark.
  await main.evaluate(() => localStorage.setItem('cove.onboarded', '1'))
  await main.reload()
  await main.waitForTimeout(2500)
  await app.evaluate(({ BrowserWindow }) => {
    for (const w of BrowserWindow.getAllWindows())
      if (!w.webContents.getURL().includes('#dot')) w.webContents.send('menu:settings:dot')
  })
  await main.waitForSelector('#settings-dot-group', { state: 'attached', timeout: 15_000 })
  for (const theme of ['light', 'dark']) {
    await main.evaluate((t) => document.documentElement.setAttribute('data-theme', t), theme)
    await main.waitForTimeout(1800)
    await main.screenshot({ path: join(SHOTS!, `settings-${theme}.png`) })
  }
})
