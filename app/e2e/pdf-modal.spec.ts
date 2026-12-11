import { test, expect, _electron as electron, type Page } from '@playwright/test'
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/** A real n-page PDF with a line of text on each page, built by hand. */
function pdf(pages: number, title: string): Buffer {
  const objs: string[] = ['<< /Type /Catalog /Pages 2 0 R >>']
  const kids = Array.from({ length: pages }, (_, i) => `${4 + i * 2} 0 R`).join(' ')
  objs.push(`<< /Type /Pages /Kids [${kids}] /Count ${pages} >>`)
  objs.push('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>')
  for (let i = 0; i < pages; i++) {
    const n = 4 + i * 2
    objs[n - 1] =
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents ${n + 1} 0 R >>`
    const text = `BT /F1 28 Tf 48 700 Td (${title}) Tj 0 -40 Td /F1 16 Tf (Page ${i + 1} of ${pages}) Tj ET`
    objs[n] = `<< /Length ${text.length} >>\nstream\n${text}\nendstream`
  }
  let out = '%PDF-1.4\n'
  const offs: number[] = []
  objs.forEach((o, i) => {
    offs.push(out.length)
    out += `${i + 1} 0 obj\n${o}\nendobj\n`
  })
  const xref = out.length
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`
  for (const o of offs) out += `${String(o).padStart(10, '0')} 00000 n \n`
  out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`
  return Buffer.from(out, 'latin1')
}

/** A stand-in `claude` that starts and idles: the Conductor's Main and agents need a process. */
const FAKE = `#!${process.execPath}
const args = process.argv.slice(2)
const [cmd, sub] = args
if (cmd === '--version') { console.log('2.1.314 (Claude Code)'); process.exit(0) }
if (cmd === 'auth' && sub === 'status') { console.log(JSON.stringify({ loggedIn: true, email: 'e2e@example.com', subscriptionType: 'max' })); process.exit(0) }
if (cmd === 'mcp' || cmd === 'update') process.exit(0)
if (args.includes('text')) { console.log('Header'); process.exit(0) }
process.stdout.write(JSON.stringify({ type: 'system', subtype: 'init', session_id: 's-w', model: 'claude-opus-5-5', tools: [] }) + '\\n')
process.stdin.resume()
`

const LONG =
  'Quarterly-board-report-final-v7-with-appendix-and-all-the-regional-breakdowns-2026.pdf'
const SHOTS = process.env.PDF_SHOTS

/**
 * A PDF the chat sent opens in a modal over the app, not in the browser pane: from a normal chat, from the
 * Conductor's own chat and from an agent opened inside it. A real 3-page PDF and one with a very long name;
 * Esc, the close button and a click outside close it; the pane is never given the file.
 */
test('a PDF card in a chat opens a modal viewer, not the browser pane', async () => {
  test.setTimeout(240_000)
  const data = mkdtempSync(join(tmpdir(), 'cove-pm-data-'))
  const proj = mkdtempSync(join(tmpdir(), 'cove-pm-proj-'))
  const fake = mkdtempSync(join(tmpdir(), 'cove-pm-cli-'))
  const home = mkdtempSync(join(tmpdir(), 'cove-pm-home-'))
  mkdirSync(join(home, '.claude'), { recursive: true })
  writeFileSync(join(home, '.claude', 'settings.json'), '{}')
  writeFileSync(join(home, '.claude.json'), '{}')
  writeFileSync(join(proj, 'README.md'), '# e2e\n')
  writeFileSync(join(proj, 'report.pdf'), pdf(3, 'Quarterly report'))
  writeFileSync(join(proj, LONG), pdf(2, 'Long name'))
  writeFileSync(join(fake, 'claude'), FAKE)
  chmodSync(join(fake, 'claude'), 0o755)
  const app = await electron.launch({
    args: [join(__dirname, '..', 'out', 'main', 'index.js')],
    env: {
      ...process.env,
      COVE_USER_DATA: data,
      COVE_E2E_PROJECT: proj,
      COVE_E2E_CLAUDE_BIN: join(fake, 'claude'),
      HOME: home,
      NODE_ENV: 'production'
    }
  })
  const paneFiles = (): Promise<string[]> =>
    app.evaluate(({ webContents }) =>
      webContents
        .getAllWebContents()
        .map((w) => w.getURL())
        .filter((u) => u.startsWith('file:') && u.includes('.pdf'))
    )
  const shot = async (page: Page, name: string): Promise<void> => {
    if (!SHOTS) return
    mkdirSync(SHOTS, { recursive: true })
    for (const dark of [false, true]) {
      await page.evaluate(
        (d) => document.documentElement.setAttribute('data-theme', d ? 'dark' : 'light'),
        dark
      )
      await page.waitForTimeout(800)
      // The window's own capture: Playwright's page.screenshot draws the PDF viewer's frame at a stale size.
      const real = await app.evaluate(async ({ BrowserWindow }) => {
        const w = BrowserWindow.getAllWindows()[0]
        return (await w.webContents.capturePage()).toPNG().toString('base64')
      })
      writeFileSync(
        join(SHOTS, `${name}-${dark ? 'dark' : 'light'}.png`),
        Buffer.from(real, 'base64')
      )
    }
    await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'light'))
  }
  try {
    const page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    await page.evaluate(() => {
      localStorage.setItem('cove.onboarded', '1')
      localStorage.setItem('cove.connectionsOffered', '1')
    })
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.reload()
    await page.waitForSelector('.sidebar', { timeout: 20_000 })
    const body = (who: string): string =>
      `${who}: here is the report:\n\n[Quarterly report](${join(proj, 'report.pdf')})\n\n` +
      `And one with a long name:\n\n[Board report](${join(proj, LONG)})`
    const made = await page.evaluate(
      async (texts) => {
        const tree = await window.cove.storeTree()
        const w = tree.flatMap((g) => g.workspaces).find((x) => x.name === 'e2e-project')!
        const mk = (id: string, t: string): string =>
          JSON.stringify([
            { kind: 'msg', msg: { id: 'u' + id, role: 'user', text: 'send me the report' } },
            { kind: 'msg', msg: { id: 'a' + id, role: 'assistant', text: t } }
          ])
        const plain = await window.cove.chatCreate(w.id)
        await window.cove.chatUpdate(plain, { title: 'Plain chat' })
        window.cove.chatSave(plain, mk('p', texts[0]))
        const agent = await window.cove.chatCreate(w.id)
        await window.cove.chatUpdate(agent, { title: 'WD-310 Send the report' })
        window.cove.chatSave(agent, mk('g', texts[1]))
        return { ws: w.id, plain, agent }
      },
      [body('Chat'), body('Agent')]
    )
    await page.reload()
    await page.waitForSelector('.sidebar', { timeout: 20_000 })

    const modal = page.locator('.pdf-modal')
    const open = async (scope: ReturnType<Page['locator']>, i: number): Promise<void> => {
      const card = scope.locator('.md-pdf').nth(i)
      await expect(card).toContainText('page', { timeout: 20_000 })
      await card.click()
      await expect(modal).toBeVisible({ timeout: 10_000 })
      await expect
        .poll(() => page.frames().some((f) => f.url().startsWith('cove-pdf:')), { timeout: 10_000 })
        .toBe(true)
    }
    const escCloses = async (): Promise<void> => {
      await page.keyboard.press('Escape')
      await expect(modal).toHaveCount(0)
    }

    // 1. A normal chat.
    await page.click('.sidebar-item:has-text("e2e-project")')
    await page.locator('.sidebar').getByText('Plain chat').first().click()
    await expect(page.locator('.md-pdf:visible')).toHaveCount(2, { timeout: 15_000 })
    const visible = page.locator(':is(.easy-transcript, body)').first()
    await open(visible, 0)
    await expect(modal.locator('.pdf-modal-name')).toHaveText('report.pdf')
    expect(await paneFiles()).toEqual([])
    await expect(page.locator('.workspace-doc-name')).toHaveCount(0)
    await shot(page, 'modal-plain-chat')
    await escCloses()
    // The long name: cut inside the header, whole name in the tooltip.
    await open(visible, 1)
    const nameBox = (await modal.locator('.pdf-modal-name').boundingBox())!
    const headBox = (await modal.locator('.pdf-modal-head').boundingBox())!
    expect(nameBox.x + nameBox.width).toBeLessThanOrEqual(headBox.x + headBox.width)
    await expect(modal.locator('.pdf-modal-name')).toHaveAttribute('title', new RegExp(LONG))
    // The viewer names the document after its address: the file's real name, not an id.
    expect(page.frames().some((f) => f.url().endsWith('/' + encodeURIComponent(LONG)))).toBe(true)
    await shot(page, 'modal-long-name')
    await modal.locator('.pdf-modal-close').click()
    await expect(modal).toHaveCount(0)
    await open(visible, 0)
    await modal.click({ position: { x: 6, y: 6 } })
    await expect(modal).toHaveCount(0)

    // 2. The Conductor's own chat, and an agent opened inside it.
    await page.evaluate(
      async ({ ws, agent, text }) => {
        const st = await window.cove.conductorEnable(ws, [agent])
        window.cove.chatSave(
          st!.chatId,
          JSON.stringify([{ kind: 'msg', msg: { id: 'am', role: 'assistant', text } }])
        )
      },
      { ws: made.ws, agent: made.agent, text: body('Conductor') }
    )
    await page.reload()
    await page.waitForSelector('.sidebar', { timeout: 20_000 })
    await page
      .getByTestId('sidebar-conductor-row')
      .first()
      .locator('.sidebar-conductor-name')
      .click()
    await expect(page.getByTestId('conductor-session')).toHaveCount(1, { timeout: 15_000 })
    await expect(page.locator('.md-pdf:visible')).toHaveCount(2, { timeout: 15_000 })
    await open(page.locator('.easy-transcript:visible').first(), 0)
    await expect(modal.locator('.pdf-modal-name')).toHaveText('report.pdf')
    expect(await paneFiles()).toEqual([])
    await shot(page, 'modal-conductor-chat')
    await escCloses()

    await page.locator(`.cr[data-chat="${made.agent}"] .cr-open`).click()
    const dock = page.getByTestId('agent-docked-chat')
    await expect(dock).toBeVisible({ timeout: 15_000 })
    await open(dock, 0)
    await expect(modal.locator('.pdf-modal-name')).toHaveText('report.pdf')
    expect(await paneFiles()).toEqual([])
    await shot(page, 'modal-agent-chat')
    await escCloses()
    await expect(dock).toBeVisible()
  } finally {
    await app.close()
    for (const d of [data, proj, fake, home]) rmSync(d, { recursive: true, force: true })
  }
})
