import { spawn, type ChildProcess } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { chromium, type Browser } from '@playwright/test'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { webSample } from '../../e2e/_ship-samples'
import { shipLook, type LookBrowser, type Looked } from './ship-look'

/** The real first round over the sample café, with bugs and without, in a plain headless browser. */
let browser: Browser
const root = mkdtempSync(join(tmpdir(), 'ship-look-'))
const running: ChildProcess[] = []
const said: string[] = []
beforeAll(async () => void (browser = await chromium.launch({ args: ['--use-mock-keychain', '--password-store=basic'] })))
afterAll(async () => {
  await browser?.close()
  for (const p of running) p.kill()
  rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
})
let made = 0
async function serve(bugs: boolean): Promise<string> {
  const p = spawn(process.execPath, ['server.mjs'], { cwd: webSample(join(root, `cafe-${++made}`), bugs), env: { ...process.env, PORT: '0' } })
  running.push(p)
  return new Promise((r) => p.stdout!.on('data', (d) => (said.push(String(d)), /http:\S+/.test(String(d)) && r(/http:\S+/.exec(String(d))![0]))))
}
async function drive(): Promise<LookBrowser> {
  const page = await (await browser.newContext({ viewport: { width: 1280, height: 800 } })).newPage()
  const net: { url: string; status?: number; ts: number }[] = []
  page.on('response', (r) => net.push({ url: r.url(), status: r.status(), ts: Date.now() }))
  return {
    open: async (url) => (await page.goto(url), page.url()),
    run: (js) => page.evaluate(js),
    picture: async () => 'data:image/jpeg;base64,' + (await page.screenshot({ type: 'jpeg', quality: 40 })).toString('base64'),
    net: (ts) => net.filter((n) => n.ts >= ts),
    errors: () => [],
    wait: (ms) => page.waitForTimeout(ms)
  }
}
const round = async (bugs: boolean, max?: number): Promise<Looked> => shipLook(await drive(), { check: 'c', start: await serve(bugs), max }, () => undefined)
const counted = (r: Looked): string[] => r.problems.filter((p) => p.seen >= 2).map((p) => p.title).sort()

it.concurrent('finds what is broken, and what went wrong once is not counted', async () => {
  const r = await round(true)
  expect(counted(r)).toEqual(['Missing pictures on “Start page”', '“Gift cards” does not open', '“Menu” is wider than the window', '“Opening hours” stays empty'])
  expect(r.problems.filter((p) => p.seen < 2).map((p) => p.title)).toEqual(['“News” does not open'])
  expect(r.problems.every((p) => p.picture)).toBe(true)
  expect(r.screens.find((s) => s.name === 'Account')).toMatchObject({ state: 'unopened', why: 'It asks for a sign-in.' })
})
it.concurrent('raises nothing on the app without bugs, and says what it could not open', async () => {
  const r = await round(false)
  expect(counted(r)).toEqual([])
  expect(r.screens.filter((s) => s.state === 'problem')).toEqual([])
  expect(r.screens.filter((s) => s.state === 'unopened').map((s) => s.name)).toEqual(['Account'])
  expect(r.screens.every((s) => s.state !== 'trying')).toBe(true)
})
it.concurrent('never follows a link that does something, and names what it did not reach', async () => {
  const r = await round(false, 2)
  expect(r.screens.filter((s) => s.why === 'Not reached in the first round.').length).toBeGreaterThan(2)
  expect(said.join('')).not.toContain('LOGOUT')
})
