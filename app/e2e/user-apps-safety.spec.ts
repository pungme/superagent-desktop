import { expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { SHOEBOX } from './_mac-apps'
import { inApp, onAppsPage, openFromPage, rig, shoot, type Rig } from './_user-apps'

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
  await openFromPage(page, id)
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
    await page.getByRole('button', { name: 'Hide the chat' }).click()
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
    await tile.getByRole('button', { name: 'Hide the chat' }).click()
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
    await expect(page.getByTestId('sidebar-apps')).toContainText('1 needs you')
    await expect(await onAppsPage(page, id)).toContainText('Needs you')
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

test('no clipboard, print window or font list; its own files still work; an empty page is left', async () => {
  test.setTimeout(120_000)
  const { r, app, page } = await start()
  try {
    const { id } = await made(r, app, page)
    // An app of several files, as an agent may write one: a module, a picture, data, a form.
    const files = join(r.data, 'apps', id, 'files')
    writeFileSync(join(files, 'b.js'), 'export const two = 2')
    writeFileSync(join(files, 'main.js'), "import { two } from './b.js'\nwindow.fromModule = two")
    writeFileSync(join(files, 'list.json'), '{"n":3}')
    writeFileSync(join(files, 'dot.svg'), '<svg xmlns="http://www.w3.org/2000/svg" width="7" height="7"/>')
    writeFileSync(join(files, 'look.css'), 'h1{color:rgb(1,2,3)}')
    writeFileSync(
      join(files, 'index.html'),
      '<!doctype html><meta charset="utf-8"><title>Two</title><link rel="stylesheet" href="look.css"><h1>Two</h1><img src="dot.svg"><form onsubmit="event.preventDefault();window.sent=1"><button>Go</button></form><p contenteditable>text</p><script type="module" src="main.js"></script>'
    )
    await page.evaluate((id) => window.cove.userApps.reload(id), id)
    await app.evaluate(async ({ webContents }, id) => {
      const w = webContents.getAllWebContents().find((x) => x.getURL().startsWith(`sa-app://${id}/`))
      w?.reload()
    }, id)
    await expect.poll(() => inApp(app, id, 'document.title'), { timeout: 10_000 }).toBe('Two')
    await expect.poll(() => inApp(app, id, 'window.fromModule')).toBe(2)
    expect
      .soft(
        await inApp(
          app,
          id,
          `(async()=>{document.querySelector('button').click();return JSON.stringify([(await (await fetch('list.json')).json()).n,getComputedStyle(document.querySelector('h1')).color,document.querySelector('img').naturalWidth,window.sent])})()`
        )
      )
      .toBe('[3,"rgb(1, 2, 3)",7,1]')
    // `inApp` counts as a press. Nothing is selected, so this writes nothing even where it is allowed:
    // the page's own "copy" listener says whether the engine began.
    expect
      .soft(
        await inApp(
          app,
          id,
          `(()=>{let began=0;addEventListener('copy',(e)=>{began++;e.stopImmediatePropagation()},true);const said=['copy','COPY','cut',{toString:()=>'copy'}].map((c)=>document.execCommand(c));return JSON.stringify([began,said])})()`
        ),
        'clipboard'
      )
      .toBe('[0,[false,false,false,false]]')
    expect
      .soft(
        await inApp(app, id, `(()=>{const p=document.querySelector('p');p.focus();getSelection().selectAllChildren(p);document.execCommand('bold');return p.innerHTML})()`),
        'a text editor still works'
      )
      .toMatch(/<b>|bold/)
    expect.soft(await inApp(app, id, 'typeof window.queryLocalFonts'), 'fonts').toBe('undefined')
    expect
      .soft(
        await inApp(app, id, `(()=>{const f=document.createElement('iframe');document.body.append(f);try{return /native code/.test(Function.prototype.toString.call(f.contentWindow.print))}catch{return false}})()`),
        'print in a blank frame'
      )
      .toBe(false)
    // To an empty page twice at once.
    for (let i = 0; i < 2; i++) {
      await inApp(app, id, `void (location.href = 'about:blank')`)
      await expect.poll(() => inApp(app, id, 'document.title'), { timeout: 6000, message: `back ${i}` }).toBe('Two')
    }
  } finally {
    await app.close()
  }
})

test('the message box beside an app keeps its words on one line, clear of the icons', async () => {
  test.setTimeout(120_000)
  const { r, app, page } = await start()
  try {
    const { id } = await made(r, app, page)
    for (const [w, t, words] of [
      [1440, 'light', 'Change this agent…'],
      [1200, 'light', /^(Change this agent|Edit)…$/],
      [1100, 'light', /^(Change this agent|Edit)…$/],
      // The narrowest with the chat beside the app, then with it under the app, as wide as the desk.
      [1040, 'light', /^(Change this agent|Edit)…$/],
      [960, 'light', 'Change this agent…'],
      [960, 'dark', 'Change this agent…']
    ] as const) {
      await app.evaluate(({ BrowserWindow }, w) => BrowserWindow.getAllWindows()[0].setSize(w, 900), w)
      await app.evaluate(({ nativeTheme }, t) => (nativeTheme.themeSource = t), t)
      await page.evaluate((t) => localStorage.setItem('cove.theme', t), t)
      await page.reload()
      await openFromPage(page, id)
      const box = page.locator('.uapp-desk textarea.easy-input:visible')
      await expect(box).toHaveAttribute('placeholder', words)
      await page.waitForTimeout(600)
      if (SHOTS && w === 960) await shoot(app, page, id, join(SHOTS, `6-960-${t}.png`))
      expect((await box.boundingBox())!.height).toBeLessThan(50)
      // No button lies over the words, whether it shares their line or sits under the box (a chat
      // under 420px puts them in a row of their own, composer-narrow.css), and none cuts them off.
      const seen = await box.evaluate((el: HTMLTextAreaElement) => {
        const cs = getComputedStyle(el)
        const c = document.createElement('canvas').getContext('2d')!
        c.font = `${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`
        const b = el.getBoundingClientRect()
        const left = b.left + parseFloat(cs.paddingLeft)
        const top = b.top + parseFloat(cs.paddingTop)
        const right = left + c.measureText(el.placeholder).width
        const bottom = top + parseFloat(cs.lineHeight)
        const buttons = [...el.closest('.easy-input-row')!.querySelectorAll('button')]
          .map((x) => ({ name: x.getAttribute('aria-label'), r: x.getBoundingClientRect() }))
          .filter((x) => x.r.width)
        return {
          buttons: buttons.length,
          under: buttons
            .filter((x) => x.r.left < right && x.r.right > left && x.r.top < bottom && x.r.bottom > top)
            .map((x) => x.name),
          cut: right > b.right - parseFloat(cs.paddingRight) + 1
        }
      })
      expect(seen.buttons, `buttons at ${w}`).toBeGreaterThan(3)
      expect(seen.under, `words under an icon at ${w}`).toEqual([])
      expect(seen.cut, `words cut off at ${w}`).toBe(false)
    }
  } finally {
    await app.close()
  }
})

test('what a page saves as it goes is kept', async () => {
  test.setTimeout(120_000)
  const { r, app, page } = await start()
  let open = true
  try {
    const { id } = await made(r, app, page)
    const disk = (): Record<string, string> => {
      const f = join(r.data, 'apps', id, 'data.json')
      return existsSync(f) ? JSON.parse(readFileSync(f, 'utf8')) : {}
    }
    const kept = (v: number): Record<string, string> => ({ 'd:last': `${v}`, 'd:pagehide': `${v}`, 'd:hidden': `${v}`, 'l:unload': `${v}` })
    const leaving = (v: number): string => `(() => {
      addEventListener('pagehide', () => superagent.data.set('pagehide', ${v}))
      document.addEventListener('visibilitychange', () => document.hidden && superagent.data.set('hidden', ${v}))
      addEventListener('unload', () => { localStorage.unload = '${v}' })
      window.old = true
      superagent.data.set('last', ${v})
    })()`
    // It opens itself again.
    await inApp(app, id, leaving(1))
    await inApp(app, id, 'location.reload()')
    await expect.poll(() => inApp(app, id, 'window.old === undefined && document.readyState')).toBe('complete')
    expect.soft(await inApp(app, id, "['last', 'pagehide', 'hidden'].map((k) => superagent.data.get(k)).join() + localStorage.unload"), 'seen by the next page').toBe('1,1,11')
    await page.waitForTimeout(1000)
    expect.soft(disk(), 'opened again').toEqual(kept(1))
    // In the very moment of a save, again and again.
    const fresh = (): Promise<unknown> => expect.poll(() => inApp(app, id, 'window.old === undefined && document.readyState')).toBe('complete')
    for (let i = 0; i < 12; i++) {
      await inApp(app, id, `window.old = 1; superagent.data.set('list', [...superagent.data.get('list', []), ${i}]); location.href = location.href; 0`)
      await fresh()
    }
    expect.soft(await inApp(app, id, "superagent.data.get('list').join()")).toBe('0,1,2,3,4,5,6,7,8,9,10,11')
    // So slow to go that the next page is there already: that one starts once more, and once only.
    await inApp(app, id, `window.old = 1; addEventListener('unload', () => { const t = Date.now(); while (Date.now() - t < 400); superagent.data.set('slow', 1) }); location.reload()`)
    await expect.poll(() => inApp(app, id, "superagent.data.get('slow')"), { timeout: 5000 }).toBe(1)
    await inApp(app, id, "['list', 'slow'].forEach((k) => superagent.data.remove(k))")
    // Superagent is quit.
    await inApp(app, id, leaving(2))
    await app.close()
    open = false
    expect.soft(disk(), 'quit').toEqual(kept(2))
  } finally {
    if (open) await app.close()
  }
})

test('an older page that is slow to go does not write over the newer one', async () => {
  test.setTimeout(120_000)
  const { r, app, page } = await start()
  try {
    const { id } = await made(r, app, page)
    const saved = (): Record<string, string> => savedIn(join(r.data, 'apps', id, 'data.json'))
    // The next page writes an entry by itself as it starts: once, not again when it starts once more.
    writeFileSync(
      join(r.data, 'apps', id, 'files', 'index.html'),
      `<!doctype html><title>Two</title><script>if (superagent.data.get('go')) { superagent.data.remove('go'); superagent.data.set('both', 'new') }</script>`
    )
    await inApp(app, id, 'location.reload()')
    await expect.poll(() => inApp(app, id, 'document.title')).toBe('Two')
    for (const ms of [250, 350, 420]) {
      await inApp(app, id, `['go', 'both', 'mine'].forEach((k) => superagent.data.remove(k)); superagent.data.set('both', 'start'); 0`)
      await page.waitForTimeout(800)
      await inApp(app, id, `superagent.data.set('go', 1); addEventListener('unload', () => { const t = Date.now(); while (Date.now() - t < ${ms});
        superagent.data.set('both', 'older'); superagent.data.set('mine', ${ms}); superagent.data.set('mine', ${ms} + 1) }); location.reload()`)
      await expect.poll(() => saved()['d:mine'], { timeout: 5000 }).toBe(`${ms + 1}`)
      await page.waitForTimeout(700)
      expect.soft(saved(), `${ms} ms`).toMatchObject({ 'd:both': '"new"', 'd:mine': `${ms + 1}` })
      expect.soft(await inApp(app, id, "superagent.data.get('mine')"), 'on the page too').toBe(ms + 1)
    }
  } finally {
    await app.close()
  }
})

test('an app made only for light can be read in the dark', async () => {
  test.setTimeout(120_000)
  const { r, app, page } = await start()
  try {
    const { id } = await made(r, app, page)
    await app.evaluate(({ nativeTheme }) => (nativeTheme.themeSource = 'dark'))
    await page.evaluate(() => localStorage.setItem('cove.theme', 'dark'))
    await page.reload()
    await openFromPage(page, id)
    /** Behind its words: the lower right corner of its page, as red, green, blue and how solid it is. */
    const ground = (): Promise<number[]> =>
      app.evaluate(async ({ webContents }, id) => {
        const wc = webContents.getAllWebContents().find((w) => w.getURL().startsWith(`sa-app://${id}/`))!
        wc.setBackgroundThrottling(false)
        wc.invalidate()
        await new Promise((r) => setTimeout(r, 400))
        const p = (await wc.capturePage(undefined, { stayHidden: true })).toBitmap().subarray(-4)
        return [p[2], p[1], p[0], p[3]]
      }, id)
    const show = async (n: number, html: string): Promise<void> => {
      writeFileSync(join(r.data, 'apps', id, 'files', 'index.html'), `<!doctype html><title>${n}</title>${html}`)
      await inApp(app, id, 'location.reload()')
      await expect.poll(() => inApp(app, id, 'document.title + document.readyState')).toBe(`${n}complete`)
    }
    await show(1, '<h1>Words in no colour</h1>')
    if (SHOTS) {
      mkdirSync(SHOTS, { recursive: true })
      await shoot(app, page, id, join(SHOTS, 'mac-no-colours-dark.png'))
    }
    await expect.poll(ground).toEqual([255, 255, 255, 255])
    // Made for both: as it was, with nothing white behind it.
    const both = ['<meta name="color-scheme" content="light dark">', '<style>:root{color-scheme:light dark}</style>', '<style>:root{color-scheme:dark}</style>',
      // Its dark look is only in a rule for it, here and in a file, or in the words themselves.
      '<style>@media (prefers-color-scheme: dark){body{color:#ccc}}</style>', '<link rel="stylesheet" href="dark.css">', '<style>body{color:#ddd}</style>']
    writeFileSync(join(r.data, 'apps', id, 'files', 'dark.css'), '@supports (color: red) { @media (prefers-color-scheme:dark) { h1 { color: #ccc } } }')
    for (const [i, says] of both.entries()) {
      await show(2 + i, `${says}<h1>Words</h1>`)
      await expect.poll(async () => (await ground())[0], { message: says }).toBeLessThan(80)
    }
    // Before its page is written: Superagent's own outline, dark by a rule of its own.
    rmSync(join(r.data, 'apps', id, 'files', 'index.html'))
    await inApp(app, id, 'location.reload()')
    await expect.poll(() => inApp(app, id, 'document.title + document.readyState')).toBe('Buildingcomplete')
    await expect.poll(async () => (await ground()).every((c, i) => Math.abs(c - [30, 31, 36, 255][i]) < 6)).toBe(true)
    // One with helpers has a stricter policy: its own ground stays, and one in no colour can be read too.
    for (const [f, body] of Object.entries(SHOEBOX)) {
      mkdirSync(dirname(join(r.data, 'apps', id, 'files', f)), { recursive: true })
      writeFileSync(join(r.data, 'apps', id, 'files', f), body)
    }
    await inApp(app, id, 'location.reload()')
    await expect.poll(() => inApp(app, id, 'document.title + document.readyState')).toBe('Shoeboxcomplete')
    await expect.poll(async () => (await ground()).every((c, i) => Math.abs(c - [33, 30, 26, 255][i]) < 6)).toBe(true)
    await show(19, '<h1>Words in no colour</h1>')
    await expect.poll(ground).toEqual([255, 255, 255, 255])
    // Its own ground is its own.
    await show(20, '<style>body{background:#102030;color:#eee}</style><h1>Words</h1>')
    // (Near enough: the picture is in the screen's own colours.)
    await expect.poll(async () => (await ground()).every((c, i) => Math.abs(c - [16, 32, 48, 255][i]) < 6)).toBe(true)
  } finally {
    await app.close()
  }
})

test('what the phone took the place of is offered, not lost', async () => {
  test.setTimeout(120_000)
  const { r, app, page } = await start()
  try {
    const { id } = await made(r, app, page)
    const older = page.getByRole('button', { name: 'Older entries' })
    await expect(older).toHaveCount(0)
    const file = join(r.data, 'apps', id, 'kept-aside.json')
    writeFileSync(file, JSON.stringify({ entries: { 'd:list': ['["soup"]', '["soup","rice"]'] }, skipped: 3 }))
    for (const t of ['light', 'dark'] as const) {
      await app.evaluate(({ nativeTheme }, t) => (nativeTheme.themeSource = t), t)
      await page.evaluate((t) => localStorage.setItem('cove.theme', t), t)
      await page.reload()
      await openFromPage(page, id)
      await expect(older).toBeVisible()
      if (SHOTS) {
        mkdirSync(SHOTS, { recursive: true })
        await page.waitForTimeout(600)
        await shoot(app, page, id, join(SHOTS, `mac-older-entries-${t}.png`))
      }
    }
    const answer = (n: number): Promise<void> =>
      app.evaluate(({ dialog, clipboard }, n) => {
        const g = globalThis as unknown as { said: string[] }
        g.said ??= []
        clipboard.writeText = (t) => void g.said.push(t)
        dialog.showMessageBox = (async (_w: unknown, o: Electron.MessageBoxOptions) => {
          g.said.push(o.detail ?? '')
          return { response: n, checkboxChecked: false }
        }) as unknown as typeof dialog.showMessageBox
      }, n)
    const said = (): Promise<string[]> => app.evaluate(() => (globalThis as unknown as { said: string[] }).said)
    await answer(0)
    await older.click()
    await expect.poll(said).toHaveLength(2)
    // It may have been a newer page on this Mac: the phone is not blamed.
    expect((await said())[0]).toContain('changed somewhere else since')
    expect((await said())[0] + (await older.getAttribute('title'))).not.toMatch(/phone/i)
    expect((await said())[0]).toMatch(/list \(1 of 2\): \["soup"\]\nlist \(2 of 2\): \["soup","rice"\]\n\n3 more versions did not fit/)
    expect((await said())[1]).toBe('list (1 of 2): ["soup"]\nlist (2 of 2): ["soup","rice"]')
    await expect(older).toBeVisible()
    await answer(1)
    await older.click()
    await expect(older).toHaveCount(0)
    expect(existsSync(file)).toBe(false)
  } finally {
    await app.close()
  }
})
