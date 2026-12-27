import { test, expect, _electron as electron, ElectronApplication, Page } from '@playwright/test'
import { join } from 'path'
import { mkdtempSync, writeFileSync, rmSync, cpSync, mkdirSync, existsSync } from 'fs'
import { tmpdir } from 'os'
import { execFileSync } from 'child_process'

/**
 * Real page: "this thing never stop spinning..." on WePush Portal ("(46) WePush Portal",
 * 2.1.37-beta.9). Opens the signed-in portal in the browser pane the way the person does
 * (typed into the address bar, then a ticket), logs every load event of the page and every
 * state the window hears, and samples the reload button for a minute. Light and dark pictures
 * (window + the page's native view composed, since a window capture cannot see the page).
 *
 *   PORTAL_LOCAL_STORAGE=<copy of Partitions/browser/Local Storage> SPIN_SHOTS=<dir> \
 *     npx playwright test e2e/browser-spinner-portal-real.spec.ts
 *
 * Only Local Storage is copied (the portal keeps its sign-in there); cookies are encrypted with
 * the Mac's keychain and are left alone. PORTAL_URL picks the page (default ticket WD-568).
 */

const LS = process.env.PORTAL_LOCAL_STORAGE
const OUT = process.env.SPIN_SHOTS
const URL = process.env.PORTAL_URL ?? 'https://portal.wepush.com/#/product/WD-568'
test.skip(!LS || !OUT, 'set PORTAL_LOCAL_STORAGE and SPIN_SHOTS')
test.describe.configure({ mode: 'serial' })
test.setTimeout(240_000)

let app: ElectronApplication
let window: Page
let userDataDir: string
let projectDir: string

test.beforeAll(async () => {
  userDataDir = mkdtempSync(join(tmpdir(), 'cove-spin-portal-'))
  projectDir = mkdtempSync(join(tmpdir(), 'cove-spin-portal-proj-'))
  writeFileSync(join(projectDir, 'README.md'), '# portal\n')
  mkdirSync(join(userDataDir, 'Partitions', 'browser'), { recursive: true })
  cpSync(LS!, join(userDataDir, 'Partitions', 'browser', 'Local Storage'), { recursive: true })
  mkdirSync(OUT!, { recursive: true })
  const env = { ...process.env } as Record<string, string>
  delete env.ELECTRON_RUN_AS_NODE
  app = await electron.launch({
    args: [join(__dirname, '..', 'out', 'main', 'index.js')],
    env: {
      ...env,
      COVE_USER_DATA: userDataDir,
      COVE_E2E_PROJECT: projectDir,
      NODE_ENV: 'production'
    }
  })
  // Every load event of every page from here on, timed.
  await app.evaluate(({ app: a }) => {
    const g = globalThis as unknown as { __ev: string[]; __t0: number }
    g.__ev = []
    g.__t0 = Date.now()
    const log = (s: string): void => {
      g.__ev.push(`${((Date.now() - g.__t0) / 1000).toFixed(2)} ${s}`)
    }
    a.on('web-contents-created', (_e, wc) => {
      const tag = `wc${wc.id}`
      wc.on('did-start-loading', () => log(`${tag} did-start-loading`))
      wc.on('did-stop-loading', () => log(`${tag} did-stop-loading isLoading=${wc.isLoading()}`))
      wc.on('did-finish-load', () => log(`${tag} did-finish-load`))
      wc.on('dom-ready', () => log(`${tag} dom-ready`))
      wc.on('did-fail-load', (_x, code, desc, url, main) =>
        log(`${tag} did-fail-load ${code} ${desc} main=${main} ${url.slice(0, 80)}`)
      )
      wc.on('did-start-navigation', (d) =>
        log(
          `${tag} did-start-navigation main=${d.isMainFrame} same=${d.isSameDocument} ${d.url.slice(0, 90)}`
        )
      )
      wc.on('did-navigate', (_x, url) => log(`${tag} did-navigate ${url.slice(0, 90)}`))
      wc.on('did-navigate-in-page', (_x, url, main) =>
        log(`${tag} did-navigate-in-page main=${main} ${url.slice(0, 90)}`)
      )
      wc.on('did-frame-finish-load', (_x, main) => log(`${tag} did-frame-finish-load main=${main}`))
      wc.on('page-title-updated', (_x, t) => log(`${tag} title ${t}`))
      wc.on('render-process-gone', (_x, d) => log(`${tag} gone ${d.reason}`))
      wc.on('destroyed', () => log(`${tag} destroyed`))
    })
  })
  window = await app.firstWindow()
  await window.waitForLoadState('domcontentloaded')
  await window.evaluate(() => {
    localStorage.setItem('cove.onboarded', '1')
    localStorage.setItem('cove.connectionsOffered', '1')
    localStorage.setItem('cove.theme', 'light')
  })
  await window.reload()
  await window.waitForSelector('.sidebar', { timeout: 20_000 })
  await window.evaluate(async () => {
    const tree = await window.cove.storeTree()
    const ws = tree.flatMap((g) => g.workspaces).find((w) => w.name === 'e2e-project')!
    await window.cove.chatCreate(ws.id)
  })
  await window.click('.sidebar-item:has-text("e2e-project")')
  await window.click('.workspace-toolbar:visible .toolbar-btn:has-text("Browser")')
  await expect(window.locator('.browser-address:visible')).toBeVisible({ timeout: 10_000 })
})

test.afterAll(async () => {
  if (app) {
    const ev = await app.evaluate(() => (globalThis as unknown as { __ev: string[] }).__ev)
    writeFileSync(join(OUT!, 'events.log'), ev.join('\n') + '\n')
  }
  await app?.close()
  rmSync(userDataDir, { recursive: true, force: true })
  rmSync(projectDir, { recursive: true, force: true })
})

const spinning = (): Promise<boolean> =>
  window.evaluate(() =>
    [...document.querySelectorAll('.browser-reload-btn')].some(
      (el) => (el as HTMLElement).offsetParent !== null && el.classList.contains('loading')
    )
  )

/** The window, with each native page view drawn where it sits. */
async function shot(name: string): Promise<void> {
  const layers = await app.evaluate(async ({ BrowserWindow }) => {
    const all = BrowserWindow.getAllWindows()
    const w = all.find((b) => b.contentView.children.length > 1) ?? all[0]
    const base = (await w.webContents.capturePage()).toPNG().toString('base64')
    const views = []
    for (const v of w.contentView.children) {
      const wc = (v as Electron.WebContentsView).webContents
      if (!wc || wc.isDestroyed()) continue
      const b = v.getBounds()
      if (b.width < 50 || b.x < 0) continue
      views.push({ b, png: (await wc.capturePage()).toPNG().toString('base64') })
    }
    return { base, views, scale: w.webContents.getZoomFactor() }
  })
  const dir = join(OUT!, 'layers-' + name)
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'base.png'), Buffer.from(layers.base, 'base64'))
  const spec = layers.views.map((v, i) => {
    writeFileSync(join(dir, `v${i}.png`), Buffer.from(v.png, 'base64'))
    return { file: `v${i}.png`, ...v.b }
  })
  writeFileSync(join(dir, 'views.json'), JSON.stringify(spec))
  const py = `
import json,sys
from PIL import Image
d=sys.argv[1]; out=sys.argv[2]
base=Image.open(d+'/base.png').convert('RGBA')
win_w=${await window.evaluate(() => window.innerWidth)}
s=base.width/win_w
for v in json.load(open(d+'/views.json')):
    im=Image.open(d+'/'+v['file']).convert('RGBA').resize((round(v['width']*s),round(v['height']*s)))
    base.paste(im,(round(v['x']*s),round(v['y']*s)))
base.convert('RGB').save(out)
`
  execFileSync('python3', ['-c', py, dir, join(OUT!, `${name}.png`)])
  rmSync(dir, { recursive: true, force: true })
}

test('the signed-in portal settles and stays settled', async () => {
  const addr = window.locator('.browser-address:visible')
  await addr.click()
  await addr.fill(URL)
  await addr.press('Enter')
  await expect
    .poll(
      () =>
        window.evaluate(() => document.querySelector('.cbt-tab, .browser-tab')?.textContent ?? ''),
      {
        timeout: 30_000
      }
    )
    .toContain('WePush')
  // A minute of the page living: sample the button and what the page reports.
  const samples: string[] = []
  const t0 = Date.now()
  let spunFor = 0
  while (Date.now() - t0 < 60_000) {
    const s = await spinning()
    if (s) spunFor += 500
    samples.push(`${((Date.now() - t0) / 1000).toFixed(1)} ${s ? 'SPIN' : 'idle'}`)
    await window.waitForTimeout(500)
  }
  writeFileSync(join(OUT!, 'samples.log'), samples.join('\n') + '\n')
  console.log('PORTAL spun for', spunFor, 'ms of 60000; last', samples.slice(-3).join(' | '))
  expect(await spinning()).toBe(false)
  await shot('portal-light')
})

test('dark too, after the window reloads (the pane re-subscribes)', async () => {
  await window.evaluate(() => localStorage.setItem('cove.theme', 'dark'))
  await window.reload()
  await window.waitForSelector('.sidebar', { timeout: 20_000 })
  await window.click('.sidebar-item:has-text("e2e-project")')
  const addr = window.locator('.browser-address:visible')
  if (!(await addr.isVisible().catch(() => false)))
    await window.click('.workspace-toolbar:visible .toolbar-btn:has-text("Browser")')
  await expect(addr).toBeVisible({ timeout: 10_000 })
  await expect.poll(spinning, { timeout: 10_000 }).toBe(false)
  await window.waitForTimeout(15_000)
  expect(await spinning()).toBe(false)
  await shot('portal-dark')
  expect(existsSync(join(OUT!, 'portal-dark.png'))).toBe(true)
})
