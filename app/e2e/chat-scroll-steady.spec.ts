import { test, expect, _electron as electron, type ElectronApplication, type Page } from '@playwright/test'
import { execFileSync } from 'child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { deflateSync, crc32 } from 'zlib'
import { ev } from './perf/_replay'
import { judgeScroll, measuredArgs, windowsOnScreen, startScrollSampling, stopScrollSampling, wheelScroll } from './_scroll'

/**
 * A chat scrolls by what the wheel asked for (2026-12-30, "why does the scrolling so bad?????"):
 * - a reply with pictures that comes back near the view does not throw the text (it did, 472 px), nor does a
 *   question whose pictures are gone (173 px, each time it came back);
 * - pictures that decode slowly have their room before they are in view;
 * - older history landing while the person is scrolled up leaves the text where it is;
 * - a gentle scroll up leaves the end while the agent writes (each word pulled it back);
 * - words arriving in a long chat do not hold the window (every one re-read the whole chat).
 * Drawn offscreen, no window (offscreen.cjs). The measure has its own test: src/shared/scroll-judge.test.ts.
 * Made-up data, no agent. PERF_APP_MAIN runs another build. The real-data twin: perf/scroll-perf.spec.ts.
 */
const MAIN = process.env.PERF_APP_MAIN || join(__dirname, '..', 'out', 'main', 'index.js')

/** A plain picture, so the spec needs no file of the repo. */
function png(w: number, h: number, rgb: [number, number, number]): Buffer {
  const chunk = (type: string, data: Buffer): Buffer => {
    const body = Buffer.concat([Buffer.from(type), data])
    const out = Buffer.alloc(body.length + 8)
    out.writeUInt32BE(data.length, 0)
    body.copy(out, 4)
    out.writeUInt32BE(crc32(body), body.length + 4)
    return out
  }
  const head = Buffer.alloc(13)
  head.writeUInt32BE(w, 0)
  head.writeUInt32BE(h, 4)
  head.set([8, 2, 0, 0, 0], 8)
  const line = Buffer.alloc(1 + w * 3)
  for (let x = 0; x < w; x++) line.set(rgb, 1 + x * 3)
  const rows = Buffer.concat(Array.from({ length: h }, () => line))
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', head),
    chunk('IDAT', deflateSync(rows)),
    chunk('IEND', Buffer.alloc(0))
  ])
}

type Item = { kind: 'msg'; msg: { id: string; role: string; text: string; at: number; source?: string; tokens?: number } }

function history(turns: number, pictures: string[]): Item[] {
  const out: Item[] = []
  const say = (role: string, text: string, more = {}): void =>
    void out.push({ kind: 'msg', msg: { id: `h${out.length}`, role, text, at: 1_790_000_000_000 + out.length * 60_000, ...more } })
  for (let i = 0; i < turns; i++) {
    say('user', `Question ${i}: what changed in part ${i}?`)
    if (i % 3 === 1) {
      say('user', '[Superagent] heartbeat: nothing happened for 10 min. Check what the agents wait on.', { source: 'superagent' })
      say('assistant', '[quiet]', { tokens: 5 })
    }
    if (i % 2) {
      say('user', `[Superagent] "Job ${i}" (#${i}) finished and is ready to land: 2 commits.`, { source: 'superagent' })
      say('assistant', `Looked at job ${i}.`, { tokens: 5 })
    }
    say('assistant', `Part ${i} is done. ${'It reads the list once and draws it once. '.repeat(1 + (i % 6))}\n\n- first point\n- second point`, { tokens: 9 })
  }
  // The reply with pictures, far enough from the end that it leaves the page there.
  const at = out.findLastIndex((x, i) => i < out.length - 44 && x.msg.role === 'assistant' && x.msg.text.startsWith('Part'))
  const it = out[at]
  // Further up, a question whose pictures are no longer on disk: they drop out, once.
  const older = out.findLastIndex((x, i) => i < at - 6 && x.msg.role === 'assistant' && x.msg.text.startsWith('Part'))
  out[older].msg.text = `${pictures.map((p, i) => `![Look ${i}](${p}.gone.png)`).join('\n\n')}\n\n\`\`\`ask\n{"question":"Which look do you want?","options":${JSON.stringify([1, 2, 3, 4].map((n) => ({ label: `Look ${n}`, hint: 'With the wide header and the quiet list below it. '.repeat(4) })))}}\n\`\`\``
  it.msg.text = `Here it is.\n\n${pictures.map((p, i) => `![shot ${i}](${p})`).join('\n\n')}\n\nThree pictures.`
  return out
}

async function withChat(turns: number, run: (app: ElectronApplication, page: Page, open: () => Promise<string>) => Promise<void>): Promise<void> {
  const tmp = mkdtempSync(join(tmpdir(), 'cove-steady-'))
  const [data, proj, home] = ['data', 'proj', 'home'].map((d) => join(tmp, d))
  for (const d of [data, proj, home]) mkdirSync(d)
  const pictures = [0, 1, 2].map((i) => join(proj, `shot-${i}.png`))
  pictures.forEach((p, i) => writeFileSync(p, png(600, 420 + i * 60, [90 + i * 40, 120, 180])))
  const launch = (): Promise<ElectronApplication> =>
    electron.launch({
      args: measuredArgs(MAIN),
      env: { ...process.env, HOME: home, COVE_USER_DATA: data, COVE_E2E_PROJECT: proj, COVE_E2E_CLAUDE_BIN: '/usr/bin/false', NODE_ENV: 'production' }
    })
  let app = await launch()
  try {
    let page = await app.firstWindow()
    const id = await page.evaluate(async () => {
      localStorage.setItem('cove.onboarded', '1')
      localStorage.setItem('cove.connectionsOffered', '1')
      const tree = await window.cove.storeTree()
      return window.cove.chatCreate(tree.flatMap((g) => g.workspaces).find((w) => w.path.endsWith('/proj'))!.id)
    })
    await app.close()
    const items = join(tmp, 'items.json')
    writeFileSync(items, JSON.stringify(history(turns, pictures)))
    execFileSync('/usr/bin/sqlite3', [join(data, 'cove.db'), `UPDATE chats SET data=CAST(readfile('${items}') AS TEXT) WHERE id='${id}'`])
    app = await launch()
    page = await app.firstWindow()
    await page.waitForSelector('.sidebar', { timeout: 30_000 })
    await app.evaluate(({ BrowserWindow, ipcMain }) => {
      ipcMain.removeHandler('agent:start')
      ipcMain.handle('agent:start', () => 'steady-agent')
      ipcMain.removeAllListeners('agent:send')
      ipcMain.on('agent:send', () => undefined)
      const w = BrowserWindow.getAllWindows()[0]
      w.setSize(1280, 800)
    })
    expect(await windowsOnScreen(app)).toBe(0)
    await run(app, page, async () => {
      await page.click('.sidebar-item:has-text("proj")')
      const sel = `.easy-chat[data-chat-view="${id}"] .easy-scroll`
      await expect(page.locator(`${sel} .easy-vrow`).last()).toBeVisible({ timeout: 30_000 })
      return sel
    })
  } finally {
    await app.close().catch(() => undefined)
    rmSync(tmp, { recursive: true, force: true })
  }
}

test('the text moves by what the wheel asked for, over a reply with pictures, up and down', async () => {
  test.setTimeout(120_000)
  await withChat(40, async (_app, page, open) => {
    const sel = await open()
    await page.waitForTimeout(1500)
    // The measure sees what it is for, on this very page: rows gone for a moment, and a leap of 300 px.
    await startScrollSampling(page, sel)
    await page.evaluate(async (q) => {
      const list = document.querySelector<HTMLElement>(`${q} .easy-virt`)!
      const wait = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))
      const rows = [...list.querySelectorAll<HTMLElement>('.easy-vrow')]
      await wait(100)
      rows.forEach((r) => (r.style.display = 'none'))
      await wait(60)
      rows.forEach((r) => (r.style.display = ''))
      await wait(100)
      list.style.translate = '0 300px'
      await wait(60)
      list.style.translate = ''
      await wait(100)
    }, sel)
    const planted = judgeScroll(await stopScrollSampling(page))
    console.log('STEADY planted', JSON.stringify(planted))
    expect(planted.maxBlank).toBeGreaterThan(400)
    expect(planted.jumps.map((j) => j.wrong)).toContain(300)
    await page.waitForTimeout(500)
    // Past the pictures and back, twice: they leap when they come BACK.
    for (const dy of [-6000, 6000, -6000, 6000]) {
      await startScrollSampling(page, sel)
      await wheelScroll(page, sel, dy)
      const v = judgeScroll(await stopScrollSampling(page))
      console.log('STEADY', dy, JSON.stringify(v))
      expect(v.jumps).toEqual([])
      expect(v.blank).toBe(0)
      expect(v.apart).toBe(0)
      expect(v.lost).toBe(0)
      expect(v.frames).toBeGreaterThan(30)
    }
    // It ends where it began, at the newest message.
    expect(await page.locator(sel).evaluate((el) => el.scrollHeight - el.clientHeight - el.scrollTop)).toBeLessThan(3)
  })
})

test('pictures that take long to decode have their room before they are in view', async () => {
  test.setTimeout(120_000)
  await withChat(40, async (app, page, open) => {
    // A busy Mac: every picture is ready 6 s after it was asked for; its size is known at once.
    await app.evaluate(({ ipcMain }) => {
      type Handler = (e: unknown, path: string, opts?: { look?: boolean }) => Promise<unknown>
      const kept = (ipcMain as unknown as { _invokeHandlers: Map<string, Handler> })._invokeHandlers.get('files:thumbnail')!
      ipcMain.removeHandler('files:thumbnail')
      ipcMain.handle('files:thumbnail', async (e, path, opts) => {
        if (!opts?.look) await new Promise((r) => setTimeout(r, 6000))
        return kept(e, path, opts)
      })
    })
    const sel = await open()
    await page.waitForTimeout(1500)
    const row = page.locator(`${sel} .easy-vrow`, { hasText: 'Three pictures.' })
    const place = (): Promise<{ height: number; pictures: number } | null> =>
      page.locator(sel).evaluate((el) => {
        const box = el.getBoundingClientRect()
        const r = [...el.querySelectorAll('.easy-vrow')].find((x) => x.textContent?.includes('Three pictures.'))
        const b = r?.getBoundingClientRect()
        // Its foot is in the view, its pictures around the top edge or below it.
        return r && b && b.bottom > box.top + 200 ? { height: Math.round(b.height), pictures: r.querySelectorAll('img').length } : null
      })
    await page.locator(sel).hover()
    let before = await place()
    for (let i = 0; i < 100 && !before; i++) {
      await page.mouse.wheel(0, -120)
      await page.waitForTimeout(20)
      before = await place()
    }
    // The picture itself is not there yet, and what is read below it does not move when it comes.
    expect(before?.pictures).toBe(0)
    await expect(row.locator('img')).toHaveCount(3, { timeout: 10_000 })
    await page.waitForTimeout(300)
    const after = await place()
    console.log('STEADY slow pictures', JSON.stringify([before, after]))
    expect(after?.height).toBe(before?.height)
  })
})

test('older history that lands while scrolled up leaves the text where it is', async () => {
  test.setTimeout(120_000)
  await withChat(300, async (app, page, open) => {
    // The whole chat arrives late, as on a busy Mac; its last items are drawn at once.
    await app.evaluate(({ ipcMain }) => {
      const all = (ipcMain as unknown as { _invokeHandlers: Map<string, (...a: unknown[]) => unknown> })._invokeHandlers
      const whole = all.get('chat:load-snapshot')
      if (!whole) throw new Error(`no snapshot handler: ${[...all.keys()].filter((k) => k.startsWith('chat:')).join(' ')}`)
      all.set('chat:load-snapshot', async (...a) => {
        await new Promise((r) => setTimeout(r, 4000))
        return whole(...a)
      })
    })
    await page.reload()
    await page.waitForSelector('.sidebar', { timeout: 30_000 })
    const sel = await open()
    const count = (): Promise<number> => page.locator(`${sel} .easy-virt`).evaluate((el) => Number((el as HTMLElement).dataset.count))
    const before = await count()
    await wheelScroll(page, sel, -900)
    const look = (): Promise<{ text: string; top: number }> =>
      page.locator(sel).evaluate((el) => {
        const y = el.getBoundingClientRect().top
        const row = [...el.querySelectorAll<HTMLElement>('.easy-vrow')].find((r) => r.getBoundingClientRect().top >= y)!
        return { text: row.textContent!.slice(0, 60), top: Math.round(row.getBoundingClientRect().top - y) }
      })
    const read = await look()
    expect(await count()).toBe(before)
    const left = await page.locator(sel).evaluate((el) => Math.round(el.scrollHeight - el.clientHeight - el.scrollTop))
    console.log('STEADY scrolled up by', left)
    expect(left).toBeGreaterThan(400)
    await expect.poll(count, { timeout: 20_000 }).toBeGreaterThan(before)
    await page.waitForTimeout(700)
    const after = await look()
    console.log('STEADY history', before, await count(), JSON.stringify([read, after]))
    expect(after.text).toBe(read.text)
    expect(Math.abs(after.top - read.top)).toBeLessThan(3)
  })
})

test('words arriving in a long chat do not hold the window', async () => {
  test.setTimeout(120_000)
  // As long as the longest real ones, about 30,000 messages.
  await withChat(9000, async (app, page, open) => {
    const sel = await open()
    await expect.poll(() => page.locator(`${sel} .easy-virt`).evaluate((el) => Number((el as HTMLElement).dataset.count)), { timeout: 30_000 }).toBeGreaterThan(5000)
    const input = page.locator('textarea.easy-input:visible')
    await input.fill('go on')
    await input.press('Enter')
    await page.waitForTimeout(1500)
    const send = (e: unknown): Promise<void> =>
      ev(app, ({ BrowserWindow }, x) => BrowserWindow.getAllWindows()[0].webContents.send('agent:event:steady-agent', x), e)
    await send({ type: 'stream_event', event: { type: 'content_block_start', content_block: { type: 'text' } } })
    await page.evaluate(() => {
      const w = window as unknown as { __long: number[] }
      w.__long = []
      new PerformanceObserver((l) => l.getEntries().forEach((e) => w.__long.push(Math.round(e.duration)))).observe({ entryTypes: ['longtask'] })
    })
    for (let i = 0; i < 40; i++) {
      await send({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: `word ${i} ` } } })
      await page.waitForTimeout(60)
    }
    await expect(page.locator(sel)).toContainText('word 39')
    const long = await page.evaluate(() => (window as unknown as { __long: number[] }).__long)
    console.log('STEADY long tasks over 50 ms:', JSON.stringify(long))
    // Up by a few px at a time, as a finger on a trackpad does, while words keep coming.
    let on = true
    const more = (async () => {
      while (on) {
        await send({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'and more words here ' } } })
        await page.waitForTimeout(30)
      }
    })()
    const box = (await page.locator(sel).boundingBox())!
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
    for (let i = 0; i < 40; i++) {
      await page.mouse.wheel(0, -6)
      await page.waitForTimeout(16)
    }
    await page.waitForTimeout(700)
    const left = (): Promise<number> => page.locator(sel).evaluate((el) => Math.round(el.scrollHeight - el.clientHeight - el.scrollTop))
    const up = await left()
    console.log('STEADY left the end by', up)
    // And back to the end it holds on again.
    for (let i = 0; i < 60; i++) await page.mouse.wheel(0, 60)
    await page.waitForTimeout(700)
    // A new line is there one frame before the view follows it: never behind for two in a row.
    const back = await page.locator(sel).evaluate(
      (el) =>
        new Promise<number>((done) => {
          const seen: number[] = []
          const chan = new MessageChannel()
          chan.port1.onmessage = () => {
            seen.push(Math.round(el.scrollHeight - el.clientHeight - el.scrollTop))
            if (seen.length < 60) requestAnimationFrame(() => chan.port2.postMessage(0))
            else done(Math.max(...seen.slice(1).map((x, i) => Math.min(x, seen[i]))))
          }
          requestAnimationFrame(() => chan.port2.postMessage(0))
        })
    )
    on = false
    await more
    console.log('STEADY back at the end', back)
    expect(up).toBeGreaterThan(200)
    expect(back).toBeLessThan(3)
    // A busy Mac may stretch one or two; reading the whole chat again made nearly every one long.
    expect(long.length).toBeLessThanOrEqual(4)
  })
})
