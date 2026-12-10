import { test, expect, _electron as electron } from '@playwright/test'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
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

const SHOTS = process.env.PDF_SHOTS // where to keep screenshots, when asked

test('a PDF link in a reply is a card with pages and size, and opens in the pane', async () => {
  const data = mkdtempSync(join(tmpdir(), 'cove-pdf-data-'))
  const proj = mkdtempSync(join(tmpdir(), 'cove-pdf-proj-'))
  writeFileSync(join(proj, 'README.md'), '# e2e project\n')
  writeFileSync(join(proj, 'report.pdf'), pdf(3, 'Quarterly report'))
  // 200 pages, padded past 20 MB after %%EOF: still a PDF, but a heavy one.
  writeFileSync(
    join(proj, 'archive.pdf'),
    Buffer.concat([pdf(200, 'Full archive'), Buffer.alloc(21_000_000, 0x20)])
  )
  writeFileSync(join(proj, 'notes.pdf'), 'this is just text with a pdf name')
  const app = await electron.launch({
    args: [join(__dirname, '..', 'out', 'main', 'index.js')],
    env: { ...process.env, COVE_USER_DATA: data, COVE_E2E_PROJECT: proj, NODE_ENV: 'production' }
  })
  try {
    const window = await app.firstWindow()
    await window.setViewportSize({ width: 1200, height: 800 })
    await window.evaluate(() => localStorage.setItem('cove.onboarded', '1'))
    await window.reload()
    await window.waitForSelector('.sidebar', { timeout: 20_000 })
    const text =
      `Here is the report:\n\n[Quarterly report](${join(proj, 'report.pdf')})\n\n` +
      `And the long one:\n\n![Full archive](${join(proj, 'archive.pdf')})\n\n` +
      `Two that will not open:\n\n[Notes](${join(proj, 'notes.pdf')})\n\n[Gone](${join(proj, 'gone.pdf')})`
    await window.evaluate(async (t) => {
      const tree = await window.cove.storeTree()
      const wsId = tree.flatMap((g) => g.workspaces).find((w) => w.name === 'e2e-project')!.id
      const chatId = await window.cove.chatCreate(wsId)
      window.cove.chatSave(
        chatId,
        JSON.stringify([{ kind: 'msg', msg: { id: 'a1', role: 'assistant', text: t } }])
      )
    }, text)
    await window.reload()
    await window.waitForSelector('.sidebar', { timeout: 20_000 })
    await window.click('.sidebar-item:has-text("e2e-project")')
    const cards = window.locator('.md-pdf:visible')
    await expect(cards).toHaveCount(4, { timeout: 15_000 })
    await expect(cards.nth(0)).toContainText('3 pages', { timeout: 15_000 })
    await expect(cards.nth(0).locator('img')).toBeVisible()
    await expect(cards.nth(1)).toContainText('200 pages', { timeout: 30_000 })
    await expect(cards.nth(1)).toContainText('MB')
    await expect(cards.nth(2)).toContainText('Not a readable PDF')
    await expect(cards.nth(3)).toContainText('File not found')
    await expect(cards.nth(2)).toBeDisabled()
    await expect(cards.nth(3)).toBeDisabled()
    if (SHOTS) {
      mkdirSync(SHOTS, { recursive: true })
      await window.emulateMedia({ colorScheme: 'light' })
      await window.screenshot({ path: join(SHOTS, 'mac-chat-light.png') })
      await window.emulateMedia({ colorScheme: 'dark' })
      await window.screenshot({ path: join(SHOTS, 'mac-chat-dark.png') })
    }
    // Click opens the pane on that very file.
    await cards.nth(0).click()
    await expect(window.locator('.workspace-doc-name')).toHaveText('report.pdf', {
      timeout: 10_000
    })
    await expect
      .poll(
        () =>
          app.evaluate(({ webContents }) =>
            webContents
              .getAllWebContents()
              .map((w) => w.getURL())
              .filter((u) => u.startsWith('file:'))
          ),
        { timeout: 10_000 }
      )
      .toEqual(expect.arrayContaining([expect.stringContaining('report.pdf')]))
    if (SHOTS) {
      await new Promise((r) => setTimeout(r, 1500))
      await window.screenshot({ path: join(SHOTS, 'mac-open-pane.png') })
    }
  } finally {
    await app.close()
    for (const d of [data, proj]) rmSync(d, { recursive: true, force: true })
  }
})
