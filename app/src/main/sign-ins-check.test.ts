import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { execSync } from 'child_process'
import { haveBrave } from '../test/sign-ins-brave'
import { checkSite } from '../test/check-site'
import {
  endSignIn,
  ensureRunning,
  externalPage,
  offerWithoutAgent,
  openForPerson,
  profileDir,
  setHandOverAsk,
  showBrowserWindow,
  stopBrowser
} from './external-browser'

/** The command line of the Brave on our profile. */
const args = (): string =>
  execSync(`ps -axo args | grep -- '--user-data-dir=${profileDir('brave')}' | grep -v grep || true`)
    .toString()
    .split('\n')
    .filter((l) => !l.includes('--type='))
    .join('\n')

/** A "verify you are human" box inside a sign-in form, which fails under remote control. */
describe.skipIf(!haveBrave)("a check inside a site's sign-in form, in a real Brave", () => {
  let site: Awaited<ReturnType<typeof checkSite>>
  let asked: { pane: string; what: string; signal: AbortSignal }[]
  beforeEach(async () => {
    site = await checkSite()
    process.env.COVE_E2E_CHECK_HOST = site.checkHost
    asked = []
    setHandOverAsk((pane, _name, what, signal) => {
      asked.push({ pane, what, signal })
      return new Promise((r) => signal.addEventListener('abort', r))
    })
  })
  afterEach(async () => {
    setHandOverAsk(null)
    delete process.env.COVE_E2E_CHECK_HOST
    site.close()
    endSignIn('brave')
    await stopBrowser('brave')
    // The window without the agent quits in its own time.
    await expect.poll(args, { timeout: 15_000 }).toBe('')
  })
  const openedAlone = (url: string): Promise<void> =>
    expect
      .poll(() => args().includes(url) && !args().includes('remote-debugging'), { timeout: 30_000 })
      .toBe(true)

  it('asks the person, then reopens that page without the agent and takes the browser back', async () => {
    const page = await externalPage('ws1::check', 'brave')
    const url = `${site.url}/login?state=abc`
    await page.loadURL(url)
    await expect.poll(() => asked.length, { timeout: 15_000 }).toBe(1)
    expect(await page.executeJavaScript('document.body.innerText')).toContain("couldn't be shown")
    expect(asked[0]).toMatchObject({ pane: 'ws1::check' })
    expect(asked[0].what).toContain('Sign in to 127.0.0.1 yourself')
    // Nothing closes until they say so.
    expect(args()).toContain('remote-debugging')
    await showBrowserWindow('brave', 'ws1::check')
    await openedAlone(url)
    await expect(ensureRunning('brave')).rejects.toThrow(/signing in/)
    endSignIn('brave')
    await expect.poll(() => asked[0].signal.aborted, { timeout: 30_000 }).toBe(true)
    expect((await ensureRunning('brave')).closed).toBe(false)
  }, 90_000)

  it('a tab the person opened: asked in the chat, never closed under them; by hand opens that page', async () => {
    await externalPage('ws1::check', 'brave')
    const conn = await ensureRunning('brave')
    const url = `${site.url}/login?mine`
    await conn.send('Target.createTarget', { url })
    await expect.poll(() => asked.length, { timeout: 15_000 }).toBe(1)
    expect(conn.closed).toBe(false)
    void openForPerson('brave', 'ws1::check')
    await openedAlone(url)
  }, 90_000)

  it('stays quiet when the check passed, and on a page that is no sign-in', async () => {
    const page = await externalPage('ws1::check', 'brave')
    for (const path of ['/login?pass', '/contact']) {
      await page.loadURL(site.url + path)
      await new Promise((r) => setTimeout(r, 2500))
    }
    expect(site.asked).toEqual(['/login?pass', '/contact'])
    expect(asked).toHaveLength(0)
  }, 60_000)

  it("the agent's own ask can open the page without it, and by hand works on any page", async () => {
    const page = await externalPage('ws1::check', 'brave')
    const url = `${site.url}/contact?x`
    await page.loadURL(url)
    const conn = await ensureRunning('brave')
    offerWithoutAgent('brave', 'ws1::check')()
    await showBrowserWindow('brave', 'ws1::check')
    // Taken back: only brought forward.
    expect(conn.closed).toBe(false)
    offerWithoutAgent('brave', 'ws1::check')
    await showBrowserWindow('brave', 'ws1::check')
    await openedAlone(url)
  }, 60_000)
})
