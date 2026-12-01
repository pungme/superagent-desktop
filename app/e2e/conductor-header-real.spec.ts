import { test, expect, _electron as electron, type Page } from '@playwright/test'
import { join } from 'path'
import { mkdirSync, mkdtempSync, writeFileSync, chmodSync } from 'fs'
import { tmpdir } from 'os'

/**
 * The Conductor's header on a COPY of the user's real stores (COVE_PERF_DATA = a folder holding
 * copies of cove.db and transcripts.sqlite). The plain chat's ⋯ menu (New chat, Images) and the
 * "move the chat below the page" toggle did nothing useful in the Conductor view, so they are not
 * shown there; a normal chat of the same project keeps its ⋯. HEADER_SHOTS=<folder> saves light
 * and dark at normal and narrow width (HEADER_TAG names them, e.g. before / after); HEADER_BEFORE=1
 * only takes the pictures. HEADER_CHAT=<workspaceId>:<chatId> names a plain chat to check keeps its ⋯. Read-only for the real data: the app runs on the copy, spawns nothing.
 */
const DATA = process.env.COVE_PERF_DATA
const OUT = process.env.HEADER_SHOTS
const TAG = process.env.HEADER_TAG ?? 'after'
const BEFORE = process.env.HEADER_BEFORE === '1'
const PROJECT = process.env.HEADER_PROJECT ?? 'wepush'
const PLAIN = process.env.HEADER_CHAT
  ? { ws: process.env.HEADER_CHAT.split(':')[0], chat: process.env.HEADER_CHAT.split(':')[1] }
  : null

const FAKE = `#!${process.execPath}
const args = process.argv.slice(2)
const [cmd, sub] = args
if (cmd === '--version') { console.log('2.1.314 (Claude Code)'); process.exit(0) }
if (cmd === 'auth' && sub === 'status') { console.log(JSON.stringify({ loggedIn: true, email: 'e2e@example.com', subscriptionType: 'max' })); process.exit(0) }
process.exit(0)
`

test.skip(!DATA, 'set COVE_PERF_DATA')

/** Where the header's pieces sit, to check nothing shifted or left a gap. */
async function header(page: Page): Promise<Record<string, unknown>> {
  return page.evaluate(() => {
    const bar = [...document.querySelectorAll<HTMLElement>('.workspace-toolbar')].find(
      (b) => b.offsetParent !== null
    )!
    const r = (sel: string): { x: number; y: number; w: number; h: number } | null => {
      const el = bar.querySelector<HTMLElement>(sel)
      if (!el || el.offsetParent === null) return null
      const b = el.getBoundingClientRect()
      return { x: Math.round(b.x), y: Math.round(b.y), w: Math.round(b.width), h: Math.round(b.height) }
    }
    const kids = [...bar.children]
      .filter((c) => (c as HTMLElement).offsetParent !== null && c.getBoundingClientRect().width > 0)
      .map((c) => {
        const b = c.getBoundingClientRect()
        return `${(c as HTMLElement).className.split(' ')[0]}@${Math.round(b.x)}+${Math.round(b.width)}`
      })
    const bb = bar.getBoundingClientRect()
    return {
      bar: { x: Math.round(bb.x), w: Math.round(bb.width), h: Math.round(bb.height) },
      title: r('.workspace-title'),
      conductor: r('.workspace-conductor'),
      more: r('.easy-more-btn'),
      layout: r('.tile-layout-toggle'),
      kids
    }
  })
}

test('real data: the Conductor header has no ⋯ and no layout toggle', async () => {
  test.setTimeout(240_000)
  const fake = mkdtempSync(join(tmpdir(), 'cove-hd-fake-'))
  writeFileSync(join(fake, 'claude'), FAKE)
  chmodSync(join(fake, 'claude'), 0o755)
  const app = await electron.launch({
    args: [join(__dirname, '..', 'out', 'main', 'index.js')],
    env: {
      ...process.env,
      COVE_USER_DATA: DATA!,
      COVE_E2E_CLAUDE_BIN: join(fake, 'claude'),
      NODE_ENV: 'production'
    }
  })
  try {
    const page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    await page.evaluate(() => {
      localStorage.setItem('cove.onboarded', '1')
      localStorage.setItem('cove.connectionsOffered', '1')
    })
    const size = (w: number, h: number): Promise<void> =>
      app.evaluate(({ BrowserWindow }, [w, h]) => BrowserWindow.getAllWindows()[0].setSize(w, h), [
        w,
        h
      ])
    await size(1440, 900)
    await page.reload()
    await page.waitForSelector('.sidebar', { timeout: 60_000 })

    const rows = page.getByTestId('sidebar-conductor-row')
    await expect(rows.first()).toBeVisible({ timeout: 30_000 })
    await rows.filter({ hasText: PROJECT }).first().locator('.sidebar-conductor-name').click()
    await expect(page.locator('[data-testid=conductor-panel]:visible')).toHaveCount(1, {
      timeout: 30_000
    })
    await expect(page.locator('[data-testid=crumb-conductor]:visible')).toHaveCount(1)
    await page.waitForTimeout(1500)

    const theme = (dark: boolean): Promise<void> =>
      page.evaluate(
        (d) => document.documentElement.setAttribute('data-theme', d ? 'dark' : 'light'),
        dark
      )
    const shoot = async (name: string): Promise<void> => {
      if (!OUT) return
      mkdirSync(OUT, { recursive: true })
      for (const dark of [false, true]) {
        await theme(dark)
        await page.waitForTimeout(350)
        await page.screenshot({ path: join(OUT, `${name}-${dark ? 'dark' : 'light'}.png`) })
      }
      await theme(false)
    }

    for (const [label, w] of [
      ['normal', 1440],
      ['narrow', 980]
    ] as const) {
      await size(w, 900)
      await page.waitForTimeout(700)
      const h = await header(page)
      console.log(`HEADER ${TAG} ${label}`, JSON.stringify(h))
      if (!BEFORE) {
        expect(h.more, `⋯ in the Conductor (${label})`).toBeNull()
        expect(h.layout, `layout toggle in the Conductor (${label})`).toBeNull()
        // The title is still there; the Conductor's name and menu moved onto its chat card's
        // header (conductor-mainhead-real.spec.ts), so the toolbar does not say it twice.
        expect(h.title).not.toBeNull()
        expect(h.conductor).toBeNull()
        await expect(page.locator('[data-testid=conductor-mainhead] [data-testid=crumb-conductor]:visible')).toHaveCount(1)
      }
      await shoot(`conductor-header-${TAG}-${label}`)
    }
    await size(1440, 900)

    // A plain chat (HEADER_CHAT, one with messages, not under a Conductor) keeps its ⋯.
    if (!BEFORE && PLAIN) {
      await app.evaluate(
        ({ BrowserWindow }, id) =>
          BrowserWindow.getAllWindows()[0].webContents.send('dot:open-chat', {
            workspaceId: id.ws,
            chatId: id.chat
          }),
        PLAIN
      )
      await page.waitForTimeout(2500)
      const h = await header(page)
      console.log('HEADER normal-chat', JSON.stringify(h))
      expect(h.conductor, 'a plain chat, not a Conductor').toBeNull()
      expect(h.more, 'a normal chat keeps its ⋯').not.toBeNull()
      if (OUT) await page.screenshot({ path: join(OUT, `normal-chat-header-${TAG}.png`) })
    }
  } finally {
    await app.close()
  }
})
