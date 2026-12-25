import { test, expect, _electron as electron, type Page } from '@playwright/test'
import { join } from 'path'
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, writeFileSync } from 'fs'
import { execFileSync } from 'child_process'
import { tmpdir } from 'os'

/**
 * The view the question came with ("why is it not asking to do password autofill?"):
 * Apple's own public App Store Connect sign-in page in the built-in browser, in a
 * project of the person's real data. Made-up logins; the page is only looked at,
 * nothing is filled or sent. COVE_PERF_DATA = a copy of the stores (cloned here),
 * HAND_SHOTS = where pictures go. Every agent CLI is a stand-in and HOME is empty.
 */
const DATA = process.env.COVE_PERF_DATA
const OUT = process.env.HAND_SHOTS
const PROJECT = process.env.LOGINS_PROJECT ?? 'superagent'
const APPLE = 'https://appstoreconnect.apple.com/login'
const FAKE = `#!${process.execPath}
if (process.argv[2] === '--version') { console.log('2.1.332 (Claude Code)'); process.exit(0) }
process.stdin.on('data', () => {})
setInterval(() => {}, 1000)
`

test.skip(!DATA || !OUT, 'set COVE_PERF_DATA and HAND_SHOTS')

test("real data, Apple's real sign-in page: the key, then the accounts", async () => {
  test.setTimeout(240_000)
  const home = mkdtempSync(join(tmpdir(), 'cove-hand-real-'))
  const fake = join(home, '.local', 'bin')
  const data = join(home, 'data')
  mkdirSync(fake, { recursive: true })
  mkdirSync(data)
  mkdirSync(OUT!, { recursive: true })
  for (const f of ['cove.db', 'transcripts.sqlite'])
    execFileSync('cp', ['-c', join(DATA!, f), join(data, f)])
  for (const bin of ['claude', 'codex', 'agy', 'gemini']) {
    writeFileSync(join(fake, bin), FAKE)
    chmodSync(join(fake, bin), 0o755)
  }
  const entry = join(__dirname, '..', 'out', 'main', 'quiet-launch.cjs')
  copyFileSync(join(__dirname, 'quiet-launch.cjs'), entry)
  const app = await electron.launch({
    args: [entry, '--use-mock-keychain', '--password-store=basic'],
    env: {
      ...process.env,
      HOME: home,
      PATH: `${fake}:${process.env.PATH}`,
      COVE_E2E_QUIET: '1',
      COVE_USER_DATA: data,
      COVE_E2E_CLAUDE_BIN: join(fake, 'claude'),
      COVE_E2E_AGY_BIN: join(fake, 'agy'),
      NODE_ENV: 'production'
    }
  })
  try {
    const win: Page = await app.firstWindow()
    await win.waitForLoadState('domcontentloaded')
    await win.evaluate(() => {
      for (const k of ['cove.onboarded', 'cove.connectionsOffered', 'cove.e2e'])
        localStorage.setItem(k, '1')
    })
    await app.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows()[0].setContentSize(1680, 1000)
    )
    await win.reload()
    await win.waitForSelector('.sidebar', { state: 'attached', timeout: 60_000 })
    await win.waitForTimeout(1500)
    const [ws, chat, projects] = await win.evaluate(async (name) => {
      const all = (await window.cove.storeTree()).flatMap((g) => g.workspaces)
      const w = all.find((x) => x.name === name) ?? all[0]
      return [w.id, await window.cove.chatCreate(w.id), all.length] as const
    }, PROJECT)
    console.log(`${projects} projects in the copy`)
    const showChat = (): Promise<boolean> =>
      win.evaluate(
        ([w, c]) => {
          const s = (
            window as unknown as {
              __store: {
                getState(): {
                  activeWorkspaceId: string | null
                  activeChatId: Record<string, string>
                  selectChat(w: string, c: string): void
                  setActive(w: string): void
                }
              }
            }
          ).__store.getState()
          if (s.activeWorkspaceId === w && s.activeChatId[w] === c) return true
          s.setActive(w)
          s.selectChat(w, c)
          return false
        },
        [ws, chat] as const
      )
    await expect.poll(showChat, { timeout: 15_000 }).toBe(true)
    await win.click('.workspace-toolbar:visible .toolbar-btn:has-text("Browser")')
    await expect(win.locator('.browser-address:visible')).toBeVisible({ timeout: 10_000 })
    await win.evaluate(([id, u]) => window.cove.browserNavigate(id, u), [`${ws}::${chat}`, APPLE])
    let page: Page | undefined
    await expect
      .poll(() => !!(page = app.windows().find((p) => p.url().startsWith(APPLE))), {
        timeout: 30_000
      })
      .toBe(true)
    const name = page!.frameLocator('#aid-auth-widget-iFrame').locator('#account_name_text_field')
    await expect(name).toBeVisible({ timeout: 40_000 })
    const offer = (): Page | undefined =>
      app.windows().find((p) => p.url().includes('Saved%20logins'))
    const has = (id: string) => async (): Promise<number> =>
      (await offer()
        ?.getByTestId(id)
        .count()
        .catch(() => 0)) ?? 0

    /** Window, page and offer are separate native views: drawn together where main has them. */
    const shoot = async (file: string): Promise<void> => {
      for (const dark of [false, true]) {
        await app.evaluate(({ nativeTheme }, d) => {
          nativeTheme.themeSource = d ? 'dark' : 'light'
        }, dark)
        await win.evaluate(
          (d) => document.documentElement.setAttribute('data-theme', d ? 'dark' : 'light'),
          dark
        )
        await offer()!.emulateMedia({ colorScheme: dark ? 'dark' : 'light' })
        await win.waitForTimeout(500)
        const at = await app.evaluate(({ BrowserWindow }) => {
          const kids = BrowserWindow.getAllWindows().flatMap(
            (w) => w.contentView.children
          ) as unknown as { webContents?: Electron.WebContents; getBounds(): Electron.Rectangle }[]
          const find = (s: string): Electron.Rectangle =>
            kids.find((v) => v.webContents?.getURL().includes(s))!.getBounds()
          return { o: find('Saved%20logins'), p: find('appstoreconnect') }
        })
        const pics = {
          w: (await win.screenshot()).toString('base64'),
          p: (await page!.screenshot()).toString('base64'),
          o: (await offer()!.screenshot({ omitBackground: true })).toString('base64')
        }
        const out = await win.evaluate(
          async ({ pics, at }) => {
            const img = (s: string): Promise<ImageBitmap> =>
              createImageBitmap(new Blob([Uint8Array.from(atob(s), (c) => c.charCodeAt(0))]))
            const [W, P, O] = [await img(pics.w), await img(pics.p), await img(pics.o)]
            const k = O.width / at.o.width
            const c = new OffscreenCanvas(innerWidth * k, innerHeight * k)
            const g = c.getContext('2d')!
            g.drawImage(W, 0, 0, c.width, c.height)
            const { x, y, width, height } = at.p
            g.drawImage(P, 0, 0, width * k, height * k, x * k, y * k, width * k, height * k)
            g.drawImage(O, at.o.x * k, at.o.y * k)
            const u = new Uint8Array(await (await c.convertToBlob()).arrayBuffer())
            let s = ''
            for (const b of u) s += String.fromCharCode(b)
            return btoa(s)
          },
          { pics, at }
        )
        writeFileSync(
          join(OUT!, `${file}-${dark ? 'dark' : 'light'}.png`),
          Buffer.from(out, 'base64')
        )
      }
    }

    // Nothing saved, as on the person's Mac.
    await name.click()
    await expect.poll(has('login-key'), { timeout: 15_000 }).toBe(1)
    await shoot('apple-key')
    await win.waitForTimeout(500)
    await offer()!.getByTestId('login-key').click()
    await expect(offer()!.getByTestId('login-list')).toContainText('idmsa.apple.com')
    await shoot('apple-nothing-saved')
    // Two made-up accounts for the frame's site, one for the outer site (never offered here).
    await win.evaluate(async () => {
      for (const [name, site, username] of [
        ['Apple (releases)', 'https://idmsa.apple.com', 'releases@example.com'],
        ['Apple (personal)', 'https://idmsa.apple.com', 'someone@example.com'],
        ['Outer', 'https://appstoreconnect.apple.com', 'outer@example.com']
      ])
        await window.cove.loginsSave({
          name,
          origins: [site],
          username,
          password: 'x-made-up-1',
          scope: 'global'
        })
    })
    await expect.poll(has('login-choice'), { timeout: 10_000 }).toBe(2)
    await expect(offer()!.getByTestId('login-list')).not.toContainText('outer@')
    await shoot('apple-accounts')
    expect(await name.inputValue()).toBe('')
  } finally {
    await app.close()
  }
})
