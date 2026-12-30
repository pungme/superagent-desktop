import type { Page } from '@playwright/test'

/** Shared by the scroll specs: a steady wheel through Chromium's own input path, and where every row
 *  was on screen after each frame. */

export type ScrollFrame = {
  t: number
  /** What the wheel asked for since the frame before, px. */
  wheel: number
  /** How many rows the whole list has. */
  count: number
  top: number
  height: number
  view: number
  /** row → [top on screen, height], the rows in and near the view. A row is its element (one per
   *  message while mounted): indexes shift when older history arrives. */
  rows: Record<string, [number, number]>
  /** Pixels of the view no row covers. */
  blank: number
}

export async function startScrollSampling(page: Page, sel: string): Promise<void> {
  await page.evaluate((s) => {
    const w = window as unknown as { __sc: ScrollFrame[]; __scOn: boolean }
    w.__sc = []
    w.__scOn = true
    const el = document.querySelector<HTMLElement>(s)!
    const ids = new WeakMap<Element, string>()
    let next = 0
    let wheel = 0
    const onWheel = (e: WheelEvent): void => {
      if (!w.__scOn) return el.removeEventListener('wheel', onWheel)
      wheel += e.deltaY
    }
    el.addEventListener('wheel', onWheel, { passive: true })
    const chan = new MessageChannel()
    // Right after the frame was drawn: what is on screen, not what is being prepared.
    chan.port1.onmessage = (e: MessageEvent<number>): void => {
      const box = el.getBoundingClientRect()
      const rows: Record<string, [number, number]> = {}
      const spans: [number, number][] = []
      for (const r of el.querySelectorAll<HTMLElement>('.easy-virt > [data-index]')) {
        const b = r.getBoundingClientRect()
        let id = ids.get(r)
        if (!id) ids.set(r, (id = `r${next++}`))
        rows[id] = [Math.round((b.top - box.top) * 10) / 10, Math.round(b.height * 10) / 10]
        if (b.bottom > box.top && b.top < box.bottom) spans.push([Math.max(b.top, box.top), Math.min(b.bottom, box.bottom)])
      }
      spans.sort((a, b) => a[0] - b[0])
      let at = box.top
      let blank = 0
      for (const [a, b] of spans) {
        if (a - at > 40) blank += a - at
        at = Math.max(at, b)
      }
      const asked = wheel
      wheel = 0
      w.__sc.push({ t: e.data, wheel: asked, count: Number(el.querySelector<HTMLElement>('.easy-virt')?.dataset.count ?? 0), top: el.scrollTop, height: el.scrollHeight, view: el.clientHeight, rows, blank: Math.round(blank) })
    }
    const frame = (t: number): void => {
      if (!w.__scOn) return
      chan.port2.postMessage(t)
      requestAnimationFrame(frame)
    }
    requestAnimationFrame(frame)
  }, sel)
}

export async function stopScrollSampling(page: Page): Promise<ScrollFrame[]> {
  return page.evaluate(() => {
    const w = window as unknown as { __sc: ScrollFrame[]; __scOn: boolean }
    w.__scOn = false
    return w.__sc
  })
}

export const WHEEL_STEP = 60

/** A wheel of `dy` px (negative = up) in steps of 60 px, each sent when the last one was taken. */
export async function wheelScroll(page: Page, sel: string, dy: number): Promise<void> {
  const box = (await page.locator(sel).boundingBox())!
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
  for (let i = 0; i < Math.abs(dy) / WHEEL_STEP; i++) {
    await page.mouse.wheel(0, Math.sign(dy) * WHEEL_STEP)
    await page.waitForTimeout(8)
  }
  await page.waitForTimeout(300)
}

export type ScrollVerdict = {
  frames: number
  over16: number
  over8: number
  maxGap: number
  /** What the wheel asked for and how far the text went, px. */
  asked: number
  moved: number
  /** The largest move of the text in one frame that the wheel did not ask for, and how many over 20 px. */
  wrong: number
  jumps: { t: number; text: number; asked: number; top: number; grew: string }[]
  /** Frames with more than 40 px of the view empty. */
  blank: number
}

/** How the text moved, by the rows two frames share, against what the wheel asked for. */
export function judgeScroll(f: ScrollFrame[]): ScrollVerdict {
  const steps = f.slice(1).map((b, i) => {
    const a = f[i]
    let text = 0
    let best = 0
    // The row that fills most of the view in the earlier frame.
    for (const [k, [top, h]] of Object.entries(a.rows)) {
      const seen = Math.min(top + h, a.view) - Math.max(top, 0)
      if (b.rows[k] && seen > best) {
        best = seen
        text = top - b.rows[k][0]
        // It changed height: a part of it above or below the view did, and what is read between the
        // two edges moved with the one that moved less.
        const end = text + h - b.rows[k][1]
        if (Math.abs(end) < Math.abs(text)) text = end
      }
    }
    // At the end it follows what is written there: that is not a jump.
    const left = (x: ScrollFrame): number => x.height - x.view - x.top
    const follows = left(b) <= 2 && (left(a) < 80 || b.count > a.count || b.height > a.height)
    // The wheel is drawn by the compositor a frame or two before or after the page hears of it.
    const near = f.slice(Math.max(0, i - 4), i + 7).map((x) => x.wheel)
    const down = near.reduce((n, w) => n + Math.max(0, w), 0)
    const up = near.reduce((n, w) => n + Math.min(0, w), 0)
    const wrong = follows ? 0 : text > down ? text - down : text < up ? up - text : 0
    const grew = Object.entries(a.rows)
      .filter(([k, [, h]]) => b.rows[k] && Math.abs(b.rows[k][1] - h) > 1)
      .map(([k, [top, h]]) => `${k}@${Math.round(top)}:${h}→${b.rows[k][1]}`)
      .join(' ')
    return { t: Math.round(b.t - f[0].t), gap: Math.round((b.t - a.t) * 10) / 10, text: Math.round(text), asked: down + up, wrong: Math.round(wrong), top: Math.round(b.top), grew }
  })
  return {
    frames: f.length,
    over16: steps.filter((s) => s.gap > 17.5).length,
    over8: steps.filter((s) => s.gap > 9.2).length,
    maxGap: Math.max(0, ...steps.map((s) => s.gap)),
    asked: f.reduce((n, x) => n + x.wheel, 0),
    moved: steps.reduce((n, s) => n + s.text, 0),
    wrong: Math.max(0, ...steps.map((s) => s.wrong)),
    jumps: steps.filter((s) => s.wrong > 20).map(({ t, text, asked, top, grew }) => ({ t, text, asked, top, grew })),
    blank: f.filter((x) => x.blank > 0).length
  }
}

/** A stand-in `claude` that writes a made-up report with tables and code for ever, ~70 tokens a second. */
export const FAKE_STREAM = `#!${process.execPath}
const args = process.argv.slice(2)
const [cmd, sub] = args
if (cmd === '--version') { console.log('2.1.314 (Claude Code)'); process.exit(0) }
if (cmd === 'auth' && sub === 'status') { console.log(JSON.stringify({ loggedIn: true, email: 'e2e@example.com', subscriptionType: 'max' })); process.exit(0) }
if (cmd === 'mcp' || cmd === 'update') process.exit(0)
if (args.includes('text')) { console.log('Header'); process.exit(0) }
const sid = 's-' + process.pid
const out = (o) => process.stdout.write(JSON.stringify(o) + '\\n')
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
out({ type: 'system', subtype: 'init', session_id: sid, model: 'claude-opus-5-5', tools: ['Bash'], cwd: process.cwd() })
const PART = 'The list reads \`src/list.ts\` and draws **every row** once.\\n\\n| File | Lines | State |\\n|---|---|---|\\n| \`a.ts\` | 120 | done |\\n| \`b.ts\` | 80 | open |\\n\\n\`\`\`ts\\nexport const n = (a: number): number => a + 1\\n\`\`\`\\n\\n- one point\\n- another point\\n\\n'
let n = 0, started = false
async function run() {
  for (;;) {
    const id = 'm' + process.pid + '-' + n++
    const ev = (event) => out({ type: 'stream_event', session_id: sid, parent_tool_use_id: null, uuid: 'u' + Math.random(), event })
    ev({ type: 'message_start', message: { id, role: 'assistant', model: 'claude-opus-5-5', content: [] } })
    ev({ type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } })
    const text = PART.repeat(4)
    for (let i = 0; i < text.length; i += 12) { ev({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: text.slice(i, i + 12) } }); await sleep(40) }
    ev({ type: 'content_block_stop', index: 0 })
    out({ type: 'assistant', session_id: sid, parent_tool_use_id: null, uuid: 'a' + id, message: { id, role: 'assistant', model: 'claude-opus-5-5', content: [{ type: 'text', text }], usage: { input_tokens: 10, output_tokens: 10 } } })
    ev({ type: 'message_stop' })
  }
}
process.stdin.on('data', () => { if (!started) { started = true; void run() } })
setInterval(() => {}, 1000)
`
