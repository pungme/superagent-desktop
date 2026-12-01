import { test, expect, _electron as electron } from '@playwright/test'
import { join } from 'path'
import { mkdtempSync, writeFileSync, rmSync, mkdirSync, existsSync, readFileSync } from 'fs'
import { tmpdir } from 'os'
import { deflateSync } from 'zlib'

/**
 * An agent that sent screenshots: its open card shows a strip of thumbnails under the summary (as
 * many as fit and "+N"; none on a slim row), the summary
 * line has no image syntax ("sent 2 screenshots" when nothing else is left), a click opens the
 * lightbox, a missing file hides its thumbnail, and the narrow list shows a dot and a card on hover.
 * SHOT=<folder> saves pictures in light and dark.
 */
function png(w: number, h: number, rgb: [number, number, number]): Buffer {
  const crcT = Array.from({ length: 256 }, (_, n) => {
    let c = n
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    return c >>> 0
  })
  const crc = (b: Buffer): number => {
    let c = 0xffffffff
    for (const x of b) c = crcT[(c ^ x) & 255] ^ (c >>> 8)
    return (c ^ 0xffffffff) >>> 0
  }
  const chunk = (t: string, d: Buffer): Buffer => {
    const len = Buffer.alloc(4)
    len.writeUInt32BE(d.length)
    const td = Buffer.concat([Buffer.from(t), d])
    const c = Buffer.alloc(4)
    c.writeUInt32BE(crc(td))
    return Buffer.concat([len, td, c])
  }
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(w, 0)
  ihdr.writeUInt32BE(h, 4)
  ihdr[8] = 8
  ihdr[9] = 2
  const body = Buffer.alloc(1 + w * 3)
  for (let x = 0; x < w; x++) {
    body[1 + x * 3] = rgb[0]
    body[2 + x * 3] = rgb[1]
    body[3 + x * 3] = rgb[2]
  }
  const head = Buffer.alloc(1 + w * 3, 235)
  head[0] = 0
  const raw = Buffer.concat(Array.from({ length: h }, (_, y) => (y < 30 ? head : body)))
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0))
  ])
}

test('an agent that sent screenshots shows them in its row', async () => {
  test.setTimeout(120_000)
  const data = mkdtempSync(join(tmpdir(), 'cove-img-data-'))
  const proj = mkdtempSync(join(tmpdir(), 'cove-img-proj-'))
  const shots = mkdtempSync('/tmp/ci-') // short: the summary is capped at 400 characters
  writeFileSync(join(proj, 'README.md'), '# img\n')
  const colors: [number, number, number][] = [
    [91, 141, 239],
    [120, 190, 140],
    [230, 170, 90],
    [200, 110, 150],
    [140, 120, 220]
  ]
  const files = colors.map((c, i) => {
    const f = join(shots, `shot-${i + 1}.png`)
    writeFileSync(f, png(320, 200, c))
    return f
  })
  const urlFile = join(data, 'mcp-url.txt')
  const app = await electron.launch({
    args: [join(__dirname, '..', 'out', 'main', 'index.js')],
    env: {
      ...process.env,
      COVE_USER_DATA: data,
      COVE_E2E_PROJECT: proj,
      COVE_E2E_MCP_URL_FILE: urlFile,
      NODE_ENV: 'production'
    }
  })
  try {
    const page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    await page.evaluate(() => localStorage.setItem('cove.onboarded', '1'))
    await page.setViewportSize({ width: 1440, height: 900 })
    await expect.poll(() => existsSync(urlFile)).toBe(true)
    const mcp = readFileSync(urlFile, 'utf8')
    const made = await page.evaluate(
      async (names) => {
        const tree = await window.cove.storeTree()
        const w = tree.flatMap((g) => g.workspaces).find((x) => x.name === 'e2e-project')!
        const ids: string[] = []
        for (const n of names) {
          const id = await window.cove.chatCreate(w.id)
          await window.cove.chatUpdate(id, { title: n })
          ids.push(id)
        }
        const st = await window.cove.conductorEnable(w.id, ids)
        return { ws: w.id, ids, main: st!.chatId }
      },
      ['WD-440 Revert the dashboard', 'WD-441 Landing shots', 'WD-442 Gone file', 'WD-443 Plain']
    )
    const note = async (ticket: number, summary: string): Promise<void> => {
      const res = await fetch(`${mcp}?ws=${made.ws}&chat=${made.main}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json, text/event-stream'
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'tools/call',
          params: { name: 'conductor_note_session', arguments: { ticket, summary } }
        })
      })
      await res.text()
    }
    await note(101, `Reverted it. ![The live dashboard after the revert](${files[0]})`)
    await note(
      102,
      files
        .slice(0, 2)
        .map((f, i) => `![shot ${i}](${f})`)
        .join(' ')
    )
    await note(
      103,
      `Saved ${join(shots, 'deleted.png')} and ![x](${files[2]}) ![y](${files[3]}) ![z](${files[4]}) ![w](${files[0]})`
    )
    await note(104, 'Nothing to show, only words.')
    await page.reload()
    await page.waitForSelector('.sidebar', { timeout: 20_000 })
    await page.getByTestId('sidebar-conductor-row').locator('.sidebar-conductor-name').click()
    await expect(page.getByTestId('conductor-session')).toHaveCount(4, { timeout: 15_000 })
    const row = (t: string) => page.locator('.cr', { hasText: t })
    // The line is plain words, never image syntax.
    await expect(row('Revert the dashboard').locator('.cr-line')).toHaveText('Reverted it.')
    await expect(row('Landing shots').locator('.cr-line')).toHaveText('sent 2 screenshots')
    await expect(page.locator('.cr-line', { hasText: '![' })).toHaveCount(0)
    // A slim (one-line) row shows no pictures at all.
    await expect(page.getByTestId('agent-thumb')).toHaveCount(0)
    // Opened, each card has its own strip row under the summary, never in the meta line.
    for (const t of ['Revert the dashboard', 'Landing shots', 'Gone file', 'Plain'])
      await row(t).getByRole('button', { name: 'Show details' }).click()
    await expect(page.locator('.cr-when .at-thumb')).toHaveCount(0)
    await expect(row('Revert the dashboard').getByTestId('agent-thumb')).toHaveCount(1)
    await expect(row('Landing shots').getByTestId('agent-thumb')).toHaveCount(2)
    // Five named, one file deleted: the strip settles on the four that exist (tiles + "+N").
    await expect
      .poll(async () => {
        const n = await row('Gone file').getByTestId('agent-thumb').count()
        const more = row('Gone file').getByTestId('agent-thumbs-more')
        const m = (await more.count()) ? Number((await more.innerText()).slice(1)) : 0
        return n + m
      })
      .toBe(4)
    await expect(row('Plain').getByTestId('agent-thumbs')).toHaveCount(0)
    // Every tile is the same size and the strip is one row.
    const sizes = await row('Gone file')
      .locator('.at-thumb, .at-more')
      .evaluateAll((els) => els.map((e) => `${e.clientWidth}x${e.clientHeight}@${e.getBoundingClientRect().top}`))
    expect(new Set(sizes).size).toBe(1)
    await expect(row('Revert the dashboard').locator('.at-thumb img')).toBeVisible()
    // Hover shows a bigger one.
    await row('Revert the dashboard').getByTestId('agent-thumb').hover()
    await expect(page.getByTestId('agent-thumb-big')).toBeVisible()
    if (process.env.SHOT) {
      mkdirSync(process.env.SHOT, { recursive: true })
      for (const theme of ['light', 'dark']) {
        await page.evaluate((t) => document.documentElement.setAttribute('data-theme', t), theme)
        // Off the thumbnails, away from the gutter's drag handle.
        await page.locator('.cd-h2').hover()
        await page.waitForTimeout(500)
        await page.getByTestId('conductor-panel').screenshot({
          path: join(process.env.SHOT, `agent-images-${theme}.png`)
        })
      }
      await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'light'))
    }
    // A click opens the lightbox.
    await row('Revert the dashboard').getByTestId('agent-thumb').click()
    await expect(page.locator('.easy-lightbox')).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(page.locator('.easy-lightbox')).toHaveCount(0)
    // An agent with several: the lightbox steps through all of them, the ones behind "+N" too.
    // Five named, the last one deleted: only the pictures next to the open one are read, so the
    // gone file counts until it is reached, then it is skipped and drops out of the count.
    const first = row('Gone file').getByTestId('agent-thumb').first()
    const firstName = await first.getAttribute('title')
    await first.click()
    const lb = page.getByTestId('lightbox')
    const count = lb.getByTestId('lightbox-count')
    const name = lb.getByTestId('lightbox-name')
    // 5 while the deleted one is not yet read; 4 once its tile found it gone.
    await expect(count).toHaveText(/^1 \/ [45]$/)
    await expect(name).toHaveText(firstName!)
    const seen = [firstName]
    for (const n of [2, 3, 4]) {
      if (n === 2) await page.keyboard.press('ArrowRight')
      else await lb.getByTestId('lightbox-next').click()
      await expect(count).toHaveText(new RegExp(`^${n} / [45]$`))
      seen.push(await name.innerText())
    }
    expect([...seen].sort()).toEqual(['shot-1.png', 'shot-3.png', 'shot-4.png', 'shot-5.png'])
    await page.keyboard.press('ArrowRight')
    await expect(count).toHaveText('4 / 4')
    await expect(lb.getByTestId('lightbox-next')).toBeDisabled()
    await page.keyboard.press('Escape')
    await expect(lb).toHaveCount(0)
    // Compact column: a picture mark on the card; opening it shows the pictures.
    await page.getByRole('button', { name: 'Todo' }).click()
    await expect(page.locator('.cd-tree.compact')).toBeVisible()
    await expect(page.getByTestId('conductor-img-dot')).toHaveCount(3)
    if (process.env.SHOT)
      await page.screenshot({ path: join(process.env.SHOT, 'agent-images-mini.png') })
  } finally {
    await app.close()
    for (const d of [data, proj, shots]) rmSync(d, { recursive: true, force: true })
  }
})
