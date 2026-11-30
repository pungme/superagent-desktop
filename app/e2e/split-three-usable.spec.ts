import { test, expect, _electron as electron, type Locator, type Page } from '@playwright/test'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/**
 * 2026-11-30: split view looked gone. The windows were still placed side by side, but none of
 * them took a click: the stability pass (4a2c7ebf, 2026-11-27) wrapped every desk in an error
 * boundary's `display: contents` div, so `.workspace-host.in-split > .workspace-view` (which
 * gives a window `pointer-events: auto`, its card and its focus ring) matched nothing, and the
 * host's `pointer-events: none` let every click fall through. The old specs counted desks with
 * that same child selector, so they failed, but nothing checked that a window can be USED.
 *
 * This opens three chats side by side the way a person does (⌘-click in the sidebar) and, for
 * each window, checks it is on screen, beside the others, and takes a real click and real typing
 * in its own composer. Light and dark, at the default and a narrow window.
 * SHOT=<dir> saves a picture of each.
 */

const shotDir = process.env.SHOT && process.env.SHOT !== '1' ? process.env.SHOT : null

const desks = (w: Page): Locator =>
  w.locator('.workspace-host.in-split .workspace-view.in-tile:visible')
const desk = (w: Page, id: string): Locator => w.locator(`.workspace-view[data-desk="${id}"]`)
const row = (w: Page, id: string): Locator =>
  w.locator(`.sidebar [data-chat-id="${id}"], .sidebar [data-root-chat-id="${id}"]`).first()

/** A conversation shaped like a real one: a brief, steps, code, a long reply. */
function transcript(id: string, title: string): string {
  const items: unknown[] = []
  for (let i = 0; i < 12; i++) {
    items.push({
      kind: 'msg',
      msg: {
        id: `u-${id}-${i}`,
        role: 'user',
        text: `${title}: step ${i + 1}. Check the header at 900px and the footer links.`
      }
    })
    items.push({
      kind: 'msg',
      msg: {
        id: `a-${id}-${i}`,
        role: 'assistant',
        text:
          `Reply in ${title} (${i + 1}). I read \`src/components/Header.tsx\` and changed the breakpoint.\n\n` +
          '```ts\nexport const BREAKPOINT = 900\nexport function collapsed(w: number): boolean {\n  return w < BREAKPOINT\n}\n```\n\n' +
          '- typecheck passes\n- the header no longer wraps at 900px\n- light and dark checked'
      }
    })
  }
  return JSON.stringify(items)
}

test('split view: three chats side by side, each on screen and usable', async () => {
  test.setTimeout(180_000)
  const data = mkdtempSync(join(tmpdir(), 'cove-split3-data-'))
  const projA = mkdtempSync(join(tmpdir(), 'cove-split3-a-'))
  const projB = mkdtempSync(join(tmpdir(), 'cove-split3-b-'))
  for (const p of [projA, projB]) writeFileSync(join(p, 'README.md'), '# e2e\n')
  if (shotDir) mkdirSync(shotDir, { recursive: true })
  const app = await electron.launch({
    args: [join(__dirname, '..', 'out', 'main', 'index.js')],
    env: { ...process.env, COVE_USER_DATA: data, COVE_E2E_PROJECT: projA, NODE_ENV: 'production' }
  })
  try {
    const window = await app.firstWindow()
    await window.setViewportSize({ width: 1440, height: 900 })
    await window.evaluate(() => {
      localStorage.setItem('cove.onboarded', '1')
      localStorage.setItem('cove.connectionsOffered', '1')
      localStorage.setItem('cove.e2e', '1')
    })
    await window.reload()
    await window.waitForSelector('.sidebar', { timeout: 20_000 })
    const ids = await window.evaluate(async (projB) => {
      const tree = await window.cove.storeTree()
      const a = tree.flatMap((g) => g.workspaces).find((w) => w.name === 'e2e-project')!.id
      const b = (await window.cove.createWorkspace(tree[0].id, 'portal', projB)).workspaceId
      const make = async (ws: string, title: string): Promise<string> => {
        const id = await window.cove.chatCreate(ws)
        await window.cove.chatUpdate(id, { title })
        return id
      }
      // A few more chats than are opened, as a real sidebar has.
      const extra: string[] = []
      for (const t of ['Pricing copy', 'Login flow', 'Rerun e2e', 'Invoice PDF', 'Footer links'])
        extra.push(await make(t.length % 2 ? a : b, t))
      return {
        a,
        b,
        one: await make(a, 'Fix the header collapsing below 900px'),
        two: await make(a, 'Onboarding copy'),
        three: await make(b, 'Release notes for the portal'),
        extra
      }
    }, projB)
    await window.evaluate(
      ({ list }) => {
        for (const [id, text] of list) window.cove.chatSave(id, text)
      },
      {
        list: [
          [ids.one, transcript(ids.one, 'Fix the header')],
          [ids.two, transcript(ids.two, 'Onboarding copy')],
          [ids.three, transcript(ids.three, 'Release notes')]
        ]
      }
    )
    await window.reload()
    await window.waitForSelector('.sidebar', { timeout: 20_000 })
    await window.evaluate(({ a, one }) => {
      const st = (
        window as unknown as {
          __store: { getState: () => Record<string, (...x: unknown[]) => void> }
        }
      ).__store.getState()
      st.setActive(a)
      st.selectChat(a, one)
    }, ids)
    await expect(desk(window, ids.one).locator('.easy-assistant').first()).toContainText('Reply in')

    // ⌘-click two more in the sidebar: three windows side by side.
    await row(window, ids.two).click({ modifiers: ['Meta'] })
    await expect(desks(window)).toHaveCount(2)
    await row(window, ids.three).click({ modifiers: ['Meta'] })
    await expect(desks(window)).toHaveCount(3)

    const order = [ids.one, ids.two, ids.three]
    const check = async (label: string): Promise<void> => {
      await window.waitForTimeout(400) // the windows glide into place (0.2 s)
      const boxes = await Promise.all(order.map((id) => desk(window, id).boundingBox()))
      const vp = window.viewportSize()!
      for (const [i, b] of boxes.entries()) {
        expect(b, `${label}: window ${i + 1} has a box`).not.toBeNull()
        // On screen, a real size, inside the window.
        expect(b!.width, `${label}: window ${i + 1} width`).toBeGreaterThan(200)
        expect(b!.height, `${label}: window ${i + 1} height`).toBeGreaterThan(300)
        expect(b!.x).toBeGreaterThanOrEqual(0)
        expect(b!.x + b!.width).toBeLessThanOrEqual(vp.width + 1)
      }
      // Side by side, left to right, not on top of each other.
      for (let i = 1; i < boxes.length; i++)
        expect(boxes[i]!.x, `${label}: window ${i + 1} is right of ${i}`).toBeGreaterThanOrEqual(
          boxes[i - 1]!.x + boxes[i - 1]!.width - 1
        )

      for (const [i, id] of order.entries()) {
        const d = desk(window, id)
        // Its own conversation is drawn in it.
        await expect(d.locator('.easy-assistant').first()).toBeVisible()
        // The window takes the pointer (the host lets clicks through; each window must not).
        expect(await d.evaluate((el) => getComputedStyle(el).pointerEvents)).toBe('auto')
        const box = d.locator('textarea').first()
        await expect(box).toBeVisible()
        // Nothing covers its composer: the point under its centre is the composer itself.
        const hit = await box.evaluate((el) => {
          const r = el.getBoundingClientRect()
          const at = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)
          return !!at && (at === el || el.contains(at))
        })
        expect(hit, `${label}: window ${i + 1}'s composer is under the pointer`).toBe(true)
        // A real click focuses that window, and real typing lands in it.
        await box.click()
        await expect(d).toHaveClass(/tile-focused/)
        const text = `typed in window ${i + 1} (${label})`
        await box.fill('')
        await window.keyboard.type(text)
        await expect(box).toHaveValue(text)
      }
      // Each kept its own text: typing in one never reached another.
      for (const [i, id] of order.entries())
        await expect(desk(window, id).locator('textarea').first()).toHaveValue(
          `typed in window ${i + 1} (${label})`
        )
      if (shotDir) await window.screenshot({ path: join(shotDir, `split3-${label}.png`) })
    }

    for (const width of [1440, 1100]) {
      await window.setViewportSize({ width, height: 900 })
      for (const theme of ['light', 'dark']) {
        await window.evaluate((t) => document.documentElement.setAttribute('data-theme', t), theme)
        await check(`${width}-${theme}`)
      }
    }
  } finally {
    await app.close()
    for (const p of [data, projA, projB]) rmSync(p, { recursive: true, force: true })
  }
})
