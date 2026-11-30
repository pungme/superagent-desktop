import { test, expect, _electron as electron, type Page } from '@playwright/test'
import { join } from 'path'
import { mkdtempSync, writeFileSync, rmSync, mkdirSync } from 'fs'
import { tmpdir } from 'os'

/**
 * The gutter between the Conductor chat and the agents list is a drag handle: drag, arrow keys,
 * Home/Enter/double-click reset, minimum widths, kept per Mac across a restart, clamped in a small
 * window, hidden beside To-dos (the narrow list is fixed width). SHOT=<folder> saves pictures.
 * (Synthetic events inside the test app's own page, like every other spec here.)
 */
const KEY = 'cove.conductor.chatWidth'

async function launch(
  data: string,
  proj: string
): Promise<{ app: Awaited<ReturnType<typeof electron.launch>>; page: Page }> {
  const app = await electron.launch({
    args: [join(__dirname, '..', 'out', 'main', 'index.js')],
    env: { ...process.env, COVE_USER_DATA: data, COVE_E2E_PROJECT: proj, NODE_ENV: 'production' }
  })
  const page = await app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  await page.evaluate(() => {
    localStorage.setItem('cove.onboarded', '1')
    localStorage.setItem('cove.connectionsOffered', '1')
  })
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.reload()
  await page.waitForSelector('.sidebar', { timeout: 20_000 })
  return { app, page }
}

const widths = (page: Page): Promise<{ chat: number; agents: number; treeGap: number }> =>
  page.evaluate(() => {
    const chat = document.querySelector('.split-side-chat')!.getBoundingClientRect()
    const desk = document.querySelector('.split-side.desk')!.getBoundingClientRect()
    const tree = document.querySelector('.cd-tree')!.getBoundingClientRect()
    return { chat: chat.width, agents: desk.width, treeGap: tree.left - chat.right }
  })

const saved = (page: Page): Promise<string | null> =>
  page.evaluate((k) => localStorage.getItem(k), KEY)

test('drag, keys, reset, remembered across a restart, clamped, hidden when narrow list', async () => {
  test.setTimeout(120_000)
  const data = mkdtempSync(join(tmpdir(), 'cove-resize-data-'))
  const proj = mkdtempSync(join(tmpdir(), 'cove-resize-proj-'))
  writeFileSync(join(proj, 'README.md'), '# resize\n')
  let { app, page } = await launch(data, proj)
  try {
    await page.evaluate(async () => {
      const tree = await window.cove.storeTree()
      const w = tree.flatMap((g) => g.workspaces).find((x) => x.name === 'e2e-project')!
      const ids: string[] = []
      for (const n of ['Fix the header', 'Pricing page', 'Agent number 2']) {
        const id = await window.cove.chatCreate(w.id)
        await window.cove.chatUpdate(id, { title: n })
        ids.push(id)
      }
      await window.cove.conductorEnable(w.id, ids)
    })
    await page.reload()
    await page.waitForSelector('.sidebar')
    await page.getByTestId('sidebar-conductor-row').locator('.sidebar-conductor-name').click()
    const handle = page.getByTestId('conductor-split-handle')
    await expect(handle).toBeVisible({ timeout: 15_000 })
    await expect(handle).toHaveAttribute('role', 'separator')
    await page.waitForTimeout(500)

    const w0 = await widths(page)
    // The trunk starts at the chat card's edge: the list's tree begins where the chat ends.
    expect(Math.abs(w0.treeGap)).toBeLessThanOrEqual(1)
    const box = (await handle.boundingBox())!
    const cx = box.x + box.width / 2
    const cy = box.y + box.height / 2

    // Drag right by 120 px.
    await page.mouse.move(cx, cy)
    await page.mouse.down()
    await page.mouse.move(cx + 60, cy, { steps: 4 })
    await page.mouse.move(cx + 120, cy, { steps: 4 })
    if (process.env.SHOT) {
      mkdirSync(process.env.SHOT, { recursive: true })
      await page.screenshot({ path: join(process.env.SHOT, 'resize-dragging-light.png') })
    }
    await page.mouse.up()
    const w1 = await widths(page)
    expect(Math.abs(w1.chat - (w0.chat + 120))).toBeLessThanOrEqual(2)
    expect(Math.abs(w1.treeGap)).toBeLessThanOrEqual(1)
    expect(await saved(page)).toBe(String(Math.round(w1.chat)))

    // Far right: the agents keep 360. Far left: the chat keeps 320.
    const b1 = (await handle.boundingBox())!
    await page.mouse.move(b1.x + b1.width / 2, cy)
    await page.mouse.down()
    await page.mouse.move(b1.x + 2000, cy, { steps: 6 })
    await page.mouse.up()
    const wMax = await widths(page)
    expect(wMax.agents).toBeGreaterThanOrEqual(359)
    const b2 = (await handle.boundingBox())!
    await page.mouse.move(b2.x + b2.width / 2, cy)
    await page.mouse.down()
    await page.mouse.move(b2.x - 2000, cy, { steps: 6 })
    await page.mouse.up()
    const wMin = await widths(page)
    expect(wMin.chat).toBeGreaterThanOrEqual(319)
    expect(wMin.chat).toBeLessThanOrEqual(322)

    // Arrow keys move by 16; Home resets to the default share.
    await handle.focus()
    await page.keyboard.press('ArrowRight')
    const k1 = await widths(page)
    expect(Math.abs(k1.chat - (wMin.chat + 16))).toBeLessThanOrEqual(1)
    await page.keyboard.press('ArrowRight')
    await page.keyboard.press('ArrowRight')
    await page.keyboard.press('ArrowLeft')
    const k2 = await widths(page)
    expect(Math.abs(k2.chat - (k1.chat + 16))).toBeLessThanOrEqual(1)
    await page.keyboard.press('Home')
    const k3 = await widths(page)
    expect(Math.abs(k3.chat - w0.chat)).toBeLessThanOrEqual(1)
    expect(await saved(page)).toBeNull()

    // A chosen width is remembered after a restart (per Mac, not per project).
    for (let i = 0; i < 10; i++) await page.keyboard.press('ArrowRight')
    const chosen = await widths(page)
    await app.close()
    ;({ app, page } = await launch(data, proj))
    await page.getByTestId('sidebar-conductor-row').locator('.sidebar-conductor-name').click()
    await expect(page.getByTestId('conductor-split-handle')).toBeVisible({ timeout: 15_000 })
    await page.waitForTimeout(500)
    const after = await widths(page)
    expect(Math.abs(after.chat - chosen.chat)).toBeLessThanOrEqual(1)

    // A smaller window clamps it so the agents still have their minimum.
    await page.setViewportSize({ width: 900, height: 700 })
    await page.waitForTimeout(400)
    const small = await widths(page)
    // (900 px minus the sidebar cannot hold 320 + 360: the agents give way, nothing runs off.)
    expect(small.agents).toBeGreaterThanOrEqual(199)
    expect(small.chat).toBeGreaterThanOrEqual(319)
    const edge = await page.evaluate(
      () => document.querySelector('.split-side.desk')!.getBoundingClientRect().right
    )
    expect(edge).toBeLessThanOrEqual(901)
    if (process.env.SHOT)
      await page.screenshot({ path: join(process.env.SHOT, 'resize-medium-light.png') })
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.waitForTimeout(400)

    // Dark, hovered handle; then double-click resets.
    await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'dark'))
    await page.getByTestId('conductor-split-handle').hover()
    await page.waitForTimeout(250)
    if (process.env.SHOT)
      await page.screenshot({ path: join(process.env.SHOT, 'resize-hover-dark.png') })
    await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'light'))
    await page.getByTestId('conductor-split-handle').dblclick()
    const reset = await widths(page)
    expect(Math.abs(reset.chat - w0.chat)).toBeLessThanOrEqual(1)
    expect(await saved(page)).toBeNull()

    // Beside To-dos the agents are a compact column right of the chat with a handle of its own:
    // dragged wider, kept per Mac; dragged below the minimum, its cards keep tile and title.
    await page.getByRole('button', { name: 'Todo' }).click()
    await expect(page.locator('.cd-tree.compact')).toBeVisible()
    await expect(page.getByTestId('conductor-split-handle')).toHaveCount(0)
    const col = page.getByTestId('conductor-compact')
    const cHandle = page.getByTestId('conductor-compact-handle')
    const cw0 = (await col.boundingBox())!.width
    const hb = (await cHandle.boundingBox())!
    await page.mouse.move(hb.x + hb.width / 2, hb.y + 200)
    await page.mouse.down()
    await page.mouse.move(hb.x - 60, hb.y + 200, { steps: 6 })
    await page.mouse.up()
    const cw1 = (await col.boundingBox())!.width
    expect(cw1).toBeGreaterThan(cw0 + 40)
    expect(
      Number(await page.evaluate(() => localStorage.getItem('cove.conductor.compactWidth')))
    ).toBe(Math.round(cw1))
    const hb2 = (await cHandle.boundingBox())!
    await page.mouse.move(hb2.x + hb2.width / 2, hb2.y + 200)
    await page.mouse.down()
    await page.mouse.move(hb2.x + 300, hb2.y + 200, { steps: 6 })
    await page.mouse.up()
    await expect(col).toHaveClass(/slim/)
    await expect(col.locator('.cr-title').first()).toBeVisible()
    await cHandle.dblclick()
    await expect(col).not.toHaveClass(/slim/)
  } finally {
    await app.close()
    for (const d of [data, proj]) rmSync(d, { recursive: true, force: true })
  }
})
