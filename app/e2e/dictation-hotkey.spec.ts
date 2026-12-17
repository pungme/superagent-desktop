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
 * ⌥Space starts dictation and types nothing. On a Mac ⌥Space is a no-break
 * space, and the key repeats of a held press used to reach the message box:
 * "I press option space and the space moves in the text box". The text and the
 * caret must stay exactly as they were, with the box focused or not.
 */

/** A second of silence as the microphone (the test only needs it to open). */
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
let window: Page
let work: string

test.beforeAll(async () => {
  work = mkdtempSync(join(tmpdir(), 'cove-dictkey-'))
  const proj = join(work, 'proj')
  mkdirSync(proj)
  writeFileSync(join(proj, 'README.md'), '# e2e project\n')
  const wav = join(work, 'silence.wav')
  silentWav(wav)
  app = await electron.launch({
    args: [join(__dirname, '..', 'out', 'main', 'index.js')],
    env: {
      ...process.env,
      COVE_USER_DATA: join(work, 'data'),
      COVE_E2E_PROJECT: proj,
      COVE_E2E_FAKE_AUDIO: wav,
      NODE_ENV: 'production'
    }
  })
  window = await app.firstWindow()
  await window.evaluate(() => {
    localStorage.setItem('cove.onboarded', '1')
    localStorage.setItem('cove.connectionsOffered', '1')
  })
  await window.reload()
  await window.waitForSelector('.sidebar', { timeout: 20_000 })
  await window.evaluate(async () => {
    const tree = await window.cove.storeTree()
    const wsId = tree.flatMap((g) => g.workspaces).find((w) => w.name === 'e2e-project')!.id
    await window.cove.chatCreate(wsId)
  })
  await window.click('.sidebar-item:has-text("e2e-project")')
  await app.evaluate(({ ipcMain }) => {
    ipcMain.removeHandler('mic:access')
    ipcMain.handle('mic:access', () => 'granted')
  })
})

test.afterAll(async () => {
  await app?.close()
  rmSync(work, { recursive: true, force: true })
})

/**
 * The keys as macOS delivers them, through Chromium's own input path (Electron's
 * webContents input events, into the test app's window only): ⌥Space is a key
 * down plus the character it types, a no-break space, and a held key repeats
 * both. Playwright's keyboard sends no text while ⌥ is held, so it could never
 * show the bug (the old code passed it).
 */
async function keys(
  events: Array<{ type: string; keyCode: string; modifiers: string[] }>
): Promise<void> {
  await app.evaluate(async ({ BrowserWindow }, evs) => {
    const w = BrowserWindow.getAllWindows()[0]
    for (const ev of evs) {
      w.webContents.sendInputEvent(ev as unknown as Electron.KeyboardInputEvent)
      await new Promise((r) => setTimeout(r, 30))
    }
  }, events)
}

const NBSP = String.fromCharCode(0xa0)
const press = [
  { type: 'keyDown', keyCode: 'Space', modifiers: ['alt'] },
  { type: 'char', keyCode: NBSP, modifiers: ['alt'] }
]
const repeat = [
  { type: 'keyDown', keyCode: 'Space', modifiers: ['alt', 'isAutoRepeat'] },
  { type: 'char', keyCode: NBSP, modifiers: ['alt', 'isAutoRepeat'] }
]

/** Hold ⌥Space with key repeats, check, then drop the recording with Esc (no transcription). */
async function holdAndCheck(page: Page, expectValue: string, caret?: number): Promise<void> {
  const input = page.locator('textarea.easy-input:visible')
  const mic = page.locator('.easy-mic:visible')
  await keys([...press, ...repeat, ...repeat, ...repeat])
  await expect(mic).toHaveClass(/recording/)
  await page.waitForTimeout(150) // the stray-space backstop runs on a timer
  expect(await input.inputValue()).toBe(expectValue)
  if (caret !== undefined)
    expect(await input.evaluate((el: HTMLTextAreaElement) => el.selectionStart)).toBe(caret)
  await input.focus()
  await page.keyboard.press('Escape')
  await keys([
    { type: 'keyUp', keyCode: 'Space', modifiers: ['alt'] },
    { type: 'keyUp', keyCode: 'Alt', modifiers: [] }
  ])
  await expect(mic).not.toHaveClass(/recording/)
  expect(await input.inputValue()).toBe(expectValue)
}

test('⌥Space in a focused message box starts dictation and leaves "hello" as it was', async () => {
  const input = window.locator('textarea.easy-input:visible')
  await expect(input).toBeVisible({ timeout: 20_000 })
  await input.fill('hello')
  await input.focus()
  await input.evaluate((el: HTMLTextAreaElement) => el.setSelectionRange(5, 5))
  await holdAndCheck(window, 'hello', 5)
})

test('⌥Space with the caret mid-text inserts nothing there either', async () => {
  const input = window.locator('textarea.easy-input:visible')
  await input.fill('hello world')
  await input.focus()
  await input.evaluate((el: HTMLTextAreaElement) => el.setSelectionRange(5, 5))
  await holdAndCheck(window, 'hello world', 5)
})

test('⌥Space with the box not focused starts dictation and the text stays', async () => {
  const input = window.locator('textarea.easy-input:visible')
  await input.fill('hello')
  await input.evaluate((el: HTMLTextAreaElement) => el.blur())
  expect(await window.evaluate(() => document.activeElement?.tagName)).not.toBe('TEXTAREA')
  await holdAndCheck(window, 'hello')
})

test('a dictation starts and stops with a cue; with the sounds off the cue is silent but still shown', async () => {
  const input = window.locator('textarea.easy-input:visible')
  const mic = window.locator('.easy-mic:visible')
  await window.evaluate(() => {
    localStorage.removeItem('cove.dictation.sounds')
    const w = window as unknown as { __cues: Array<{ kind: string; audible: boolean }> }
    w.__cues = []
    window.addEventListener('cove:dictation-cue', (e) => w.__cues.push((e as CustomEvent).detail))
  })
  const cues = (): Promise<Array<{ kind: string; audible: boolean }>> =>
    window.evaluate(
      () => (window as unknown as { __cues: Array<{ kind: string; audible: boolean }> }).__cues
    )
  await input.focus()
  await keys(press)
  await expect(mic).toHaveClass(/recording/)
  await expect(mic).toHaveClass(/cue-start/)
  await window.keyboard.press('Escape')
  await keys([{ type: 'keyUp', keyCode: 'Space', modifiers: ['alt'] }])
  await expect.poll(async () => (await cues()).map((c) => c.kind)).toEqual(['start', 'stop'])
  // Settings → Dictation sounds off: the same cues, silent, and the mic still shows them.
  await window.evaluate(() => localStorage.setItem('cove.dictation.sounds', '0'))
  await keys(press)
  await expect(mic).toHaveClass(/cue-start/)
  await window.keyboard.press('Escape')
  await keys([{ type: 'keyUp', keyCode: 'Space', modifiers: ['alt'] }])
  await expect
    .poll(async () => (await cues()).slice(2))
    .toEqual([
      { kind: 'start', audible: false },
      { kind: 'stop', audible: false }
    ])
})

test('Settings → Keyboard has the two dictation switches, on by default', async () => {
  await window.evaluate(() => {
    localStorage.removeItem('cove.dictation.sounds')
    localStorage.removeItem('cove.dictation.cleanup')
    window.dispatchEvent(new CustomEvent('cove:open-settings', { detail: { section: 'keyboard' } }))
  })
  const row = (t: string): ReturnType<Page['locator']> =>
    window.locator('.settings-row', { hasText: t }).first()
  await expect(row('Clean up what I say')).toBeVisible({ timeout: 10_000 })
  await expect(row('Dictation sounds')).toBeVisible()
  await row('Clean up what I say').scrollIntoViewIfNeeded()
  const shots = process.env.DICTATION_SETTINGS_SHOTS
  for (const theme of ['light', 'dark'])
    if (shots) {
      await window.evaluate((t) => document.documentElement.setAttribute('data-theme', t), theme)
      await window.waitForTimeout(200)
      await window.screenshot({ path: join(shots, `settings-dictation-${theme}.png`) })
    }
  await row('Clean up what I say').locator('label.switch').click()
  expect(await window.evaluate(() => localStorage.getItem('cove.dictation.cleanup'))).toBe('0')
  await expect(row('Clean up what I say')).toContainText('nothing leaves it')
})
