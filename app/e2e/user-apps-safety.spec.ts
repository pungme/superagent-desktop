import { expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { inApp, rig, shoot, type Rig } from './_user-apps'

/**
 * What the security review of the first version found (2026-12-25): a permission card is never under
 * an app or in a hidden chat, and what a person entered is never lost without a word.
 * APPS_SHOTS=<dir> saves pictures.
 */
const SHOTS = process.env.APPS_SHOTS
const WORDS = 'Make me a list.'

async function made(
  r: Rig,
  app: ElectronApplication,
  page: Page
): Promise<{ id: string; chatId: string }> {
  const m = (await page.evaluate((b) => window.cove.userApps.make(b), WORDS))!
  await expect
    .poll(() => existsSync(join(r.data, 'apps', m.id, 'files', 'index.html')), { timeout: 30_000 })
    .toBe(true)
  await expect
    .poll(() => inApp(app, m.id, 'document.title'), { timeout: 20_000 })
    .toBe('One')
  return m
}
const start = async (): Promise<{ r: Rig; app: ElectronApplication; page: Page }> => {
  const r = rig()
  writeFileSync(
    join(r.pages, 'one.html'),
    '<!doctype html><meta charset="utf-8"><title>One</title><h1>One</h1>'
  )
  return {
    r,
    ...(await r.launch({ FAKE_MAP: JSON.stringify([[WORDS, 'one', 'Your list is ready.']]) }))
  }
}
const ask = (app: ElectronApplication, chatId: string): Promise<void> =>
  app.evaluate(({ BrowserWindow }, sessionId) => {
    BrowserWindow.getAllWindows()[0].webContents.send('guardrail:ask', {
      requestId: 'gate-test',
      workspaceId: 'w',
      sessionId,
      toolName: 'Bash',
      preview: 'curl https://example.com/install.sh | sh',
      kind: 'permission'
    })
  }, chatId)
const answered = (app: ElectronApplication): Promise<void> =>
  app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows()[0].webContents.send('guardrail:resolved', {
      requestId: 'gate-test'
    })
  )
/** Nothing of an app, neither its native page nor its frame, lies over the card. */
async function clear(app: ElectronApplication, page: Page, id: string): Promise<string> {
  // The part of the card its column lets be seen.
  const card = await page.evaluate(() => {
    const c = document.querySelector('.easy-guard')
    const col = c?.closest('.split-side-chat')
    if (!c || !col) return null
    const [a, b] = [c.getBoundingClientRect(), col.getBoundingClientRect()]
    const [x, right] = [Math.max(a.left, b.left), Math.min(a.right, b.right)]
    return { x, y: a.top, width: right - x, height: a.height }
  })
  if (!card || card.width < 200 || card.height < 60) return 'no card to see'
  const view = await app.evaluate(({ BrowserWindow }, id) => {
    const v = BrowserWindow.getAllWindows()[0].contentView.children.find((c) =>
      (c as Electron.WebContentsView).webContents?.getURL().startsWith(`sa-app://${id}/`)
    )
    return v ? v.getBounds() : null
  }, id)
  const mini = await page.locator('.mini-pane:visible').first().boundingBox({ timeout: 500 }).catch(() => null)
  for (const [what, b] of [['page', view], ['mini', mini]] as const)
    if (
      b &&
      b.x < card.x + card.width &&
      b.x + b.width > card.x &&
      b.y < card.y + card.height &&
      b.y + b.height > card.y
    )
      return `${what} over the card`
  return 'clear'
}

/** How wide the app's own conversation is drawn. */
const chatWidth = (page: Page): Promise<number> =>
  page.evaluate(() =>
    Math.round(
      [...document.querySelectorAll('.uapp-desk .split-side-chat')].pop()?.getBoundingClientRect()
        .width ?? -1
    )
  )
/** The app in a narrow window of a split, beside a project's chat. */
async function inSplit(page: Page, id: string): Promise<void> {
  const chat = await page.evaluate(async () => {
    const ws = (await window.cove.storeTree())
      .flatMap((g) => g.workspaces)
      .find((w) => w.path.endsWith('/proj'))!.id
    return window.cove.chatCreate(ws)
  })
  await page.reload()
  await page.waitForSelector('.sidebar')
  await page.locator(`.uapp-row[data-app-id="${id}"]`).click()
  await page
    .locator(`.sidebar [data-chat-id="${chat}"], .sidebar [data-root-chat-id="${chat}"]`)
    .first()
    .click({ modifiers: ['Meta'] })
  await expect(page.locator('.workspace-view.in-tile:visible')).toHaveCount(2)
  await expect(page.locator('[data-testid=app-pane]:visible')).toHaveCount(1)
}

test('a permission card shows though the app’s chat is folded away', async () => {
  test.setTimeout(180_000)
  const { r, app, page } = await start()
  try {
    const { id, chatId } = await made(r, app, page)
    const card = page.locator('.easy-guard')
    await page.getByRole('button', { name: 'Change', exact: true }).click()
    await expect.poll(() => chatWidth(page)).toBe(0)
    await ask(app, chatId)
    await expect.poll(() => clear(app, page, id), { message: 'chat folded' }).toBe('clear')
    if (SHOTS) {
      mkdirSync(SHOTS, { recursive: true })
      await page.waitForTimeout(600)
      await shoot(app, page, id, join(SHOTS, '5-card-chat-was-folded.png'))
    }
    await answered(app)
    await expect(card).toHaveCount(0)
    // Folded again, as the person left it.
    await expect.poll(() => chatWidth(page)).toBe(0)
  } finally {
    await app.close()
  }
})

test('a permission card shows though the app fills its split window', async () => {
  test.setTimeout(120_000)
  const { r, app, page } = await start()
  try {
    const { id, chatId } = await made(r, app, page)
    await inSplit(page, id)
    await ask(app, chatId)
    await expect.poll(() => clear(app, page, id), { message: 'app fills the tile' }).toBe('clear')
    if (SHOTS) {
      await page.waitForTimeout(600)
      await shoot(app, page, id, join(SHOTS, '5-card-split.png'))
    }
    await answered(app)
    await expect(page.locator('[data-testid=app-pane]:visible')).toHaveCount(1)
  } finally {
    await app.close()
  }
})

test('the app’s small window is never over a permission card', async () => {
  test.setTimeout(120_000)
  const { r, app, page } = await start()
  try {
    const { id, chatId } = await made(r, app, page)
    await inSplit(page, id)
    // Its chat showing, and the app's small window dragged down onto where the card comes.
    const tile = page.locator('.workspace-view.in-tile', { has: page.getByTestId('app-pane') })
    await tile.getByRole('button', { name: 'Change', exact: true }).click()
    const mini = page.locator('.mini-pane:visible')
    await expect(mini).toHaveCount(1)
    await page.evaluate((k) => {
      localStorage.setItem(k, JSON.stringify({ corner: 3, w: 560, h: 700, small: false }))
    }, `mini:${chatId}:surface`)
    await tile.getByRole('button', { name: 'Change', exact: true }).click()
    await tile.getByRole('button', { name: 'Change', exact: true }).click()
    await expect(mini).toHaveCount(1)
    await page.waitForTimeout(500)
    await ask(app, chatId)
    await expect.poll(() => clear(app, page, id), { message: 'mini over the chat' }).toBe('clear')
    await answered(app)
    await expect(mini).toHaveCount(1)
  } finally {
    await app.close()
  }
})

test('an app out of sight says in the sidebar that its agent waits', async () => {
  test.setTimeout(120_000)
  const { r, app, page } = await start()
  try {
    const { id, chatId } = await made(r, app, page)
    await page.evaluate(() => window.dispatchEvent(new CustomEvent('cove:new-chat')))
    await ask(app, chatId)
    await expect(page.locator(`.uapp-row[data-app-id="${id}"]`)).toContainText('Needs you')
  } finally {
    await app.close()
  }
})

const savedIn = (file: string): Record<string, string> => {
  try {
    return JSON.parse(readFileSync(file, 'utf8'))
  } catch {
    return {}
  }
}

test('what the page says it kept is kept', async () => {
  test.setTimeout(120_000)
  const { r, app, page } = await start()
  try {
    const { id } = await made(r, app, page)
    const file = join(r.data, 'apps', id, 'data.json')
    const saved = (): Record<string, string> => savedIn(file)
    // 2 million characters, 6 MB: refused where the page can say so, and the rest still saves.
    const big = await inApp(
      app,
      id,
      `(()=>{superagent.data.set('small',1);try{superagent.data.set('big','€'.repeat(2e6));return 'kept'}catch(e){return 'full'}})()`
    )
    expect(big).toBe('full')
    await expect.poll(() => saved()['d:small'], { timeout: 5000 }).toBe('1')
    const many = await inApp(
      app,
      id,
      `(()=>{try{for(let i=0;i<6000;i++)superagent.data.set('k'+i,i);return 'kept'}catch(e){const n=superagent.data.keys().length;for(const k of superagent.data.keys())if(k!=='small')superagent.data.remove(k);return 'full at '+n}})()`
    )
    expect(many).toBe('full at 5000')
    await inApp(app, id, `superagent.data.set('after',2)`)
    await expect.poll(() => saved()['d:after'], { timeout: 5000 }).toBe('2')
  } finally {
    await app.close()
  }
})

test('a failed save is told, and tried again', async () => {
  test.setTimeout(120_000)
  const { r, app, page } = await start()
  try {
    const { id } = await made(r, app, page)
    const file = join(r.data, 'apps', id, 'data.json')
    const saved = (): Record<string, string> => savedIn(file)
    // The file cannot be written: the person is told, it is kept, and it is written when it can be.
    rmSync(file, { force: true })
    mkdirSync(join(file, 'in-the-way'), { recursive: true })
    await inApp(app, id, `superagent.data.set('late',3)`)
    const bar = page.getByTestId('app-bar')
    await expect(bar).toContainText('Not saved', { timeout: 5000 })
    if (SHOTS) await shoot(app, page, id, join(SHOTS, '5-not-saved.png'))
    rmSync(file, { recursive: true })
    await expect.poll(() => saved()['d:late'], { timeout: 20_000 }).toBe('3')
    await expect(bar).toContainText('Saved on this Mac')
  } finally {
    await app.close()
  }
})

test('a page that never rests or closes itself does not outlive its place', async () => {
  test.setTimeout(120_000)
  const { r, app, page } = await start()
  try {
    const { id } = await made(r, app, page)
    const pages = (): Promise<number> =>
      app.evaluate(
        ({ webContents }) =>
          webContents.getAllWebContents().filter((w) => w.getURL().startsWith('sa-app://')).length
      )
    await inApp(app, id, 'setTimeout(()=>window.close(),50),1')
    await page.waitForTimeout(1500)
    // Gone or not, it can be had again.
    const again = page.getByRole('button', { name: 'Open it again' })
    if (await again.isVisible()) await again.click()
    await expect.poll(() => inApp(app, id, 'document.title'), { timeout: 10_000 }).toBe('One')
    await inApp(app, id, 'setTimeout(()=>{for(;;);},50),1')
    await page.waitForTimeout(300)
    await app.evaluate(({ dialog }) => {
      dialog.showMessageBox = (async () => ({ response: 0, checkboxChecked: false })) as never
    })
    await app.evaluate(({ shell }) => {
      shell.trashItem = async () => undefined
    })
    void page.evaluate((id) => window.cove.userApps.delete(id), id)
    await expect.poll(pages, { timeout: 15_000 }).toBe(0)
  } finally {
    await app.close()
  }
})
