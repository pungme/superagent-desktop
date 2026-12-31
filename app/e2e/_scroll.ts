import type { ElectronApplication, Page } from '@playwright/test'
import { join } from 'path'
import { ev } from './perf/_replay'
import type { ScrollFrame } from './_scroll-judge'

/** Shared by the scroll specs: a steady wheel through Chromium's own input path, and where every row
 *  was on screen after each frame. */

export { blankOf, judgeScroll, type ScrollFrame, type ScrollVerdict } from './_scroll-judge'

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
      const at = (x: number): number => Math.round((x - box.top) * 10) / 10
      const rows: Record<string, [number, number]> = {}
      for (const r of el.querySelectorAll<HTMLElement>('.easy-virt > [data-index]')) {
        const b = r.getBoundingClientRect()
        let id = ids.get(r)
        if (!id) ids.set(r, (id = `r${next++}`))
        rows[id] = [at(b.top), Math.round(b.height * 10) / 10]
      }
      const virt = el.querySelector<HTMLElement>('.easy-virt')
      const v = virt?.getBoundingClientRect()
      // What stands beside the list, at every level up to the scroller.
      const other: [number, number][] = []
      for (let n: Element | null = virt; n && n !== el; n = n.parentElement)
        for (const sib of n.parentElement?.children ?? []) {
          const b = sib === n ? null : sib.getBoundingClientRect()
          if (b && b.height > 0 && getComputedStyle(sib).position !== 'absolute') other.push([at(b.top), at(b.bottom)])
        }
      const asked = wheel
      wheel = 0
      w.__sc.push({ t: e.data, wheel: asked, top: el.scrollTop, height: el.scrollHeight, view: el.clientHeight, list: v ? [at(v.top), at(v.bottom)] : null, other, rows })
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

/** Electron's arguments for a run that is measured: drawn into memory, no window anywhere (offscreen.cjs),
 *  and the login keychain left alone. */
export const measuredArgs = (main: string): string[] => ['-r', join(__dirname, 'offscreen.cjs'), main, '--use-mock-keychain', '--password-store=basic']

/** Nothing of this run may be on the screen: said by the windows themselves. */
export const windowsOnScreen = (app: ElectronApplication): Promise<number> =>
  ev(app, ({ BaseWindow }) => BaseWindow.getAllWindows().filter((w) => w.isVisible()).length)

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
