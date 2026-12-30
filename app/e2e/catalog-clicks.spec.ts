import { expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { mkdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { byHand, inApp, rig, shoot, toolsOf } from './_user-apps'

/**
 * Our work apps used by hand: every press and key goes in as an input event at the place on screen,
 * to the page that has the keyboard, in a hidden copy with a stand-in agent. The window only
 * believes it is in front (as in keyboard-owner-real.spec.ts); nothing on the Mac's screen moves.
 * CLICK_SHOTS=<folder> keeps a picture of each app at the end.
 */
const SHOTS = process.env.CLICK_SHOTS
interface Os {
  holder: Electron.WebContents
  to: (c: Electron.WebContents) => void
}
type Entry = Record<string, unknown>
interface Hands {
  app: ElectronApplication
  page: Page
  /** Presses what `find` gives (code for one element in the app's page). */
  press: (find: string) => Promise<void>
  /** Marks text by dragging over the words. */
  drag: (find: string, words: string) => Promise<void>
  /** Types to whoever has the keyboard. "\n" is Return. */
  type: (text: string) => Promise<void>
  key: (keyCode: string) => Promise<void>
  /** Presses the message box beside the app. */
  chat: () => Promise<void>
  see: <T>(code: string) => Promise<T>
  text: () => Promise<string>
  kept: (list: string) => Entry[]
  hand: (say: string, put: Record<string, object[]>) => Promise<string>
}
const pause = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))
/** Code for the one shown element of a kind with these words. */
const named = (words: string, kind = 'button'): string =>
  `[...document.querySelectorAll(${JSON.stringify(kind)})].find((e) => e.offsetParent !== null && (e.textContent.trim() === ${JSON.stringify(words)} || e.getAttribute('aria-label') === ${JSON.stringify(words)}))`
const one = (selector: string): string => `document.querySelector(${JSON.stringify(selector)})`

async function use(catalogId: string, work: (h: Hands) => Promise<void>): Promise<void> {
  const r = rig()
  const run = await r.launch()
  const { app, page } = run
  const thrown: string[] = []
  try {
    const id = (await page.evaluate((c) => window.cove.userApps.addOurs(c), catalogId))!.id
    await expect(async () => {
      if ((await inApp(app, id, '1')) === '(not open)') await page.evaluate((id) => window.cove.userApps.open(id), id)
      await byHand(page)
      await expect.poll(() => inApp(app, id, 'document.readyState'), { timeout: 5000 }).toBe('complete')
    }).toPass({ timeout: 40_000 })
    const tool = await toolsOf(r, run, id)
    // What macOS does with the keyboard, for this hidden window only (see pane-key-guard.spec.ts).
    await app.evaluate(async ({ BrowserWindow, webContents }, own) => {
      const win = BrowserWindow.getAllWindows()[0]
      const mine = webContents.getAllWebContents().find((c) => c.getURL().startsWith(own))!
      if (!mine.debugger.isAttached()) mine.debugger.attach()
      const os: Os = {
        holder: win.webContents,
        to(c) {
          if (os.holder === c) return
          os.holder = c
          // The page is focused when it has the keyboard and is not when the chat has it.
          void mine.debugger.sendCommand('Emulation.setFocusEmulationEnabled', { enabled: c === mine })
          c.emit('focus')
        }
      }
      ;(globalThis as Record<string, unknown>).__os = os
      win.isFocused = () => true
      for (const c of [win.webContents, mine]) {
        c.focus = () => os.to(c)
        c.isFocused = () => os.holder === c
      }
    }, `sa-app://${id}/`)
    await inApp(app, id, "window.thrown = []; addEventListener('error', (e) => thrown.push(e.message)); addEventListener('unhandledrejection', (e) => thrown.push(String(e.reason))); void 0")

    const mouse = (mine: boolean, points: { x: number; y: number }[]): Promise<void> =>
      app.evaluate(
        async ({ BrowserWindow, webContents }, { own, points }) => {
          const win = BrowserWindow.getAllWindows()[0]
          const c = own ? webContents.getAllWebContents().find((x) => x.getURL().startsWith(own))! : win.webContents
          const [a, z] = [points[0], points.at(-1)!]
          const wait = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))
          c.sendInputEvent({ type: 'mouseMove', ...a })
          c.sendInputEvent({ type: 'mouseDown', button: 'left', clickCount: 1, ...a })
          ;(globalThis as unknown as { __os: Os }).__os.to(c)
          await wait(70)
          for (const p of points.slice(1)) {
            c.sendInputEvent({ type: 'mouseMove', button: 'left', modifiers: ['leftButtonDown'], ...p })
            await wait(30)
          }
          c.sendInputEvent({ type: 'mouseUp', button: 'left', clickCount: 1, ...z })
          await wait(120)
        },
        { own: mine ? `sa-app://${id}/` : '', points }
      )
    const see = async <T,>(code: string): Promise<T> => (await inApp(app, id, code)) as T
    const h: Hands = {
      app,
      page,
      see,
      text: () => see('document.body.innerText'),
      press: async (find) => {
        let at: { x: number; y: number } | string = ''
        await expect(async () => {
          // The middle of it, once it stands still, and only if nothing lies over it.
          at = await see(`(async () => {
            const e = ${find}; if (!e) return 'not there'
            e.scrollIntoView({ block: 'center', behavior: 'instant' })
            const box = () => { const b = e.getBoundingClientRect(); return { x: Math.round(b.x + b.width / 2), y: Math.round(b.y + b.height / 2) } }
            const a = box(); await new Promise((r) => setTimeout(r, 80)); const b = box()
            if (a.x !== b.x || a.y !== b.y) return 'still moving'
            const hit = document.elementFromPoint(b.x, b.y)
            return hit && (e === hit || e.contains(hit)) ? b : 'covered by ' + (hit?.className || hit?.tagName)
          })()`)
          expect(typeof at, `${find}: ${JSON.stringify(at)}`).toBe('object')
        }).toPass({ timeout: 10_000 })
        await mouse(true, [at as unknown as { x: number; y: number }])
      },
      drag: async (find, words) => {
        const [a, z] = await see<{ x: number; y: number }[]>(`(() => {
          const e = ${find}, w = document.createTreeWalker(e, NodeFilter.SHOW_TEXT); e.scrollIntoView({ block: 'center', behavior: 'instant' })
          for (let n; (n = w.nextNode()); ) { const at = n.data.indexOf(${JSON.stringify(words)}); if (at < 0) continue
            const edge = (i, end) => { const r = document.createRange(); r.setStart(n, i); r.setEnd(n, i + 1); const b = r.getBoundingClientRect(); return { x: Math.round(end ? b.right : b.left), y: Math.round(b.y + b.height / 2) } }
            return [edge(at), edge(at + ${words.length} - 1, true)] }
        })()`)
        await mouse(true, [a, { x: Math.round((a.x + z.x) / 2), y: z.y }, z])
      },
      type: (text) =>
        app.evaluate(async (_e, text) => {
          const { __os: os } = globalThis as unknown as { __os: Os }
          for (const k of text) {
            const keyCode = k === '\n' ? 'Return' : k === ' ' ? 'Space' : k
            const plain = /^[a-z0-9 \n]$/i.test(k)
            if (plain) os.holder.sendInputEvent({ type: 'keyDown', keyCode })
            os.holder.sendInputEvent({ type: 'char', keyCode: k === '\n' ? '\r' : k })
            if (plain) os.holder.sendInputEvent({ type: 'keyUp', keyCode })
            await new Promise((r) => setTimeout(r, 25))
          }
          await new Promise((r) => setTimeout(r, 120))
        }, text),
      key: (keyCode) =>
        app.evaluate(async (_e, keyCode) => {
          const { holder } = (globalThis as unknown as { __os: Os }).__os
          holder.sendInputEvent({ type: 'keyDown', keyCode })
          holder.sendInputEvent({ type: 'keyUp', keyCode })
          await new Promise((r) => setTimeout(r, 120))
        }, keyCode),
      chat: async () => {
        const b = (await page.locator('textarea:visible').last().boundingBox())!
        await mouse(false, [{ x: Math.round(b.x + b.width / 2), y: Math.round(b.y + b.height / 2) }])
      },
      kept: (list) => {
        try {
          return JSON.parse(JSON.parse(readFileSync(join(r.data, 'apps', id, 'data.json'), 'utf8'))[`d:${list}`] ?? '[]')
        } catch {
          return []
        }
      },
      hand: (say, put) => tool('apps_hand_in', { say, put })
    }
    await work(h)
    if (SHOTS) {
      mkdirSync(SHOTS, { recursive: true })
      await shoot(app, page, id, join(SHOTS, `clicked-${catalogId}.png`))
    }
    thrown.push(...(await see<string[]>('window.thrown')))
    expect(await h.text()).not.toMatch(/undefined|NaN|\[object|Invalid Date/)
  } finally {
    await app.close()
  }
  expect(thrown).toEqual([])
}
test.beforeEach(() => test.setTimeout(180_000))
/** Whether the page says that something waits. */
const NOTE = "!!document.querySelector('#toast:not([hidden])')?.innerText.includes('while you type')"
const LETTER = "document.querySelector('.draft').value"

test('Follow-ups by hand: add, write, the chat and back, Undo, Sent', async () => {
  await use('follow-ups', async (h) => {
    await h.press(one('details.byhand summary'))
    await h.press(one('.add input'))
    await h.type('Ana Ruiz, Kontor 9, offer sent, tomorrow')
    await h.press(named('Add'))
    await expect.poll(() => h.kept('people')).toMatchObject([{ name: 'Ana Ruiz', company: 'Kontor 9', about: 'offer sent' }])
    await h.press(one('.add input'))
    await h.type('Emre Aksoy\n')
    await expect.poll(() => h.kept('people').map((p) => p.name)).toEqual(['Ana Ruiz', 'Emre Aksoy'])
    const [ana, emre] = h.kept('people').map((p) => String(p.id))

    // Typing in Ana's letter while the agent writes one: hers waits, its other fields and Emre's do not.
    await h.press(named('Ana Ruiz', '.queue b'))
    await h.press(one('.draft'))
    await h.type('My rough wor')
    const said = await h.hand('drafts', { people: [{ id: ana, draft: 'Friendlier', about: 'said yes' }, { id: emre, draft: 'Hello Emre' }] })
    expect(said).toContain('except for one text')
    await h.type('ds')
    expect(await h.see(LETTER)).toBe('My rough words')
    expect(h.kept('people')).toMatchObject([{ about: 'said yes' }, { draft: 'Hello Emre' }])
    // Still there after a while, and in as soon as the person goes to the chat.
    await pause(1500)
    expect(await h.see(LETTER)).toBe('My rough words')
    await h.chat()
    await expect.poll(() => h.see(LETTER), { timeout: 5000 }).toBe('Friendlier')
    await h.type('make it shorter')
    expect(await h.page.locator('textarea:visible').last().inputValue()).toBe('make it shorter')
    expect(await h.see(LETTER)).toBe('Friendlier')
    // Sent from the chat, a new one is there at once.
    expect(await h.hand('shorter', { people: [{ id: ana, draft: 'Shorter' }] })).toContain('It is in the person’s app.')
    expect(await h.see(LETTER)).toBe('Shorter')
    await h.press(named('Take out: shorter'))
    expect(await h.see(LETTER)).toBe('Friendlier')
    await h.press(`document.querySelector('#came button')`)
    expect(await h.see(LETTER)).toBe('My rough words')
    await h.press(named('OK'))
    expect(await h.see(`document.querySelector('#came').innerText`)).toBe('')

    // Choosing when to write again is part of the letter; pressing elsewhere is leaving it, and what waited comes in.
    await h.press(one('.draft'))
    await h.key('End')
    await h.type(' again')
    const mine = await h.see<string>(LETTER)
    expect(mine).toContain('again')
    expect(await h.hand('one more', { people: [{ id: ana, draft: 'One more' }] })).toContain('except for one text')
    expect(await h.see(LETTER)).toBe(mine)
    expect(await h.see(NOTE)).toBe(true)
    await h.press(named('2 weeks'))
    await pause(1500)
    expect(await h.see(LETTER)).toBe(mine)
    await h.press(one('.add input'))
    await expect.poll(() => h.see(LETTER), { timeout: 5000 }).toBe('One more')
    expect(await h.see(NOTE)).toBe(false)
    await h.press(one('#came button'))
    expect(await h.see(LETTER)).toBe(mine)
  })
})

test('Follow-ups by hand: Sent while a draft waits, and the rest of the buttons', async () => {
  await use('follow-ups', async (h) => {
    await h.press(one('details.byhand summary'))
    await h.press(one('.add input'))
    await h.type('Ana Ruiz\n')
    await expect.poll(() => h.kept('people')).toHaveLength(1)
    const id = String(h.kept('people')[0].id)
    await h.press(one('.draft'))
    await h.type('Hello Ana')
    expect(await h.hand('a draft', { people: [{ id, draft: 'Too late', about: 'noted' }] })).toContain('except for one text')
    await h.press(named('Sent to Ana Ruiz'))
    await expect.poll(() => h.kept('people')[0].log).toMatchObject([{ text: 'Hello Ana' }])
    await pause(1500)
    expect(h.kept('people')[0].draft).toBeUndefined()
    expect(h.kept('people')[0].about).toBe('noted')
    expect(await h.see(LETTER)).toBe('')
    await h.press(`document.querySelector('#toast button')`)
    await expect.poll(() => h.kept('people')[0]).toMatchObject({ log: [], draft: 'Too late' })
    await h.press(named('Take out: a draft', '#came button') + ' ?? ' + one('#came button'))
    await expect.poll(() => h.see(LETTER)).toBe('Hello Ana')

    // Sent again, and a new draft comes in before Undo: it stays on top, the own text is under it.
    await h.press(named('Sent to Ana Ruiz'))
    await expect.poll(() => h.kept('people')[0].log).toMatchObject([{ text: 'Hello Ana' }])
    await h.hand('the newest', { people: [{ id, draft: 'Newest' }] })
    await h.press(`document.querySelector('#toast button')`)
    await expect.poll(() => h.kept('people')[0]).toMatchObject({ log: [], draft: 'Newest' })
    await h.press(one('#came button'))
    await expect.poll(() => h.see(LETTER)).toBe('Hello Ana')

    await h.press(named('Edit Ana Ruiz'))
    await h.type(' Diaz')
    await h.press(named('Done', 'dialog button'))
    await expect.poll(() => String(h.kept('people')[0].name)).toContain('Diaz')
    const name = String(h.kept('people')[0].name)
    await h.press(named(`${name}: won`))
    await expect.poll(() => h.kept('people')[0].state).toBe('won')
    await h.press(named('1 won, 0 closed'))
    await h.press(named(`Open again: ${name}`))
    await expect.poll(() => h.kept('people')[0].state).toBe('open')
    await h.press(named(`Edit ${name}`))
    await h.press(named('Remove', 'dialog button'))
    await expect.poll(() => h.kept('people')).toHaveLength(0)
    await h.press(`document.querySelector('#toast button')`)
    await expect.poll(() => h.kept('people')).toHaveLength(1)
  })
})

test('Weekly report by hand: notes, a headline written over while a report comes in', async () => {
  await use('weekly-report', async (h) => {
    const head = "document.querySelector('.story h2').textContent"
    await h.press(one('details.byhand summary'))
    await h.press(one('#new'))
    await h.type('Checkout is live\n')
    await h.type('Errors are down\n')
    await h.press(named('Stuck', '.kinds button'))
    await h.type('Legal has the contract\n')
    await expect.poll(() => h.kept('jots').map((j) => [j.text, j.kind])).toEqual([['Checkout is live', 'done'], ['Errors are down', 'done'], ['Legal has the contract', 'stuck']])
    const id = String(h.kept('jots')[0].date)
    await h.hand('your report', { reports: [{ id, headline: 'First', lead: 'Lead one', done: ['Live'], stuck: ['Legal'], next: [] }] })
    if (await h.see(`!${named('Show the report')}`)) expect(await h.see(head)).toBe('First')
    // Written over, half: what comes in leaves it alone, its lead comes in.
    await h.press(one('.story h2'))
    await h.key('End')
    await h.type(' and mine')
    const own = await h.see<string>(head)
    expect(own).toContain('and mine')
    expect(await h.hand('a new one', { reports: [{ id, headline: 'Second', lead: 'Lead two' }] })).toContain('except for one text')
    await h.type(' too')
    const now = await h.see<string>(head)
    expect(now).toHaveLength(own.length + 4)
    expect(await h.see("document.querySelector('.lead').textContent")).toBe('Lead two')
    await h.chat()
    await expect.poll(() => h.see(head), { timeout: 5000 }).toBe('Second')
    expect(await h.see(NOTE)).toBe(false)
    await h.press(one('#came button'))
    await expect.poll(() => h.see(head)).toBe(now)
    // Leaving it keeps it; Escape does not.
    await h.press(one('.lead'))
    await h.type('X')
    await h.press(one('#new'))
    await expect.poll(() => String(h.kept('reports')[0].lead)).toContain('X')
    const lead = h.kept('reports')[0].lead
    await h.press(one('.lead'))
    await h.type('YY')
    await h.key('Escape')
    expect(await h.see("document.querySelector('.lead').textContent")).toBe(lead)
    await h.press(named('Week before'))
    expect(await h.text()).not.toContain('Lead two')
    await h.press(named('Week after'))
    expect(await h.see(head)).toBe(now)
  })
})

test('Meetings by hand: notes, marking words, ticking off, entries coming in while typing', async () => {
  await use('meetings', async (h) => {
    // The notes come through Superagent's own field above the page; its agent puts them in.
    await h.hand('your notes', { meetings: [{ title: 'Budget call', date: '2026-12-30', notes: 'Hanna wants two parts\nTom sends the quote' }] })
    await expect.poll(() => h.kept('meetings')).toMatchObject([{ title: 'Budget call', notes: 'Hanna wants two parts\nTom sends the quote' }])
    const meeting = String(h.kept('meetings')[0].id)
    await h.drag(one('.notes'), 'Hanna wants two parts')
    await h.press(named('Decision', '.pens button'))
    await expect.poll(() => h.kept('items')).toMatchObject([{ kind: 'decision', text: 'Hanna wants two parts' }])
    await h.press(one('details.byhand summary'))
    await h.press(one('.add input'))
    await h.type('Half a tho')
    await h.hand('sorted', { items: [{ meeting, kind: 'todo', text: 'Send the quote', who: 'Tom', quote: 'Tom sends the quote' }] })
    await h.type('ught')
    expect(await h.see("document.querySelector('.add input').value")).toBe('Half a thought')
    await h.press(one('.add input'))
    await h.type('\n')
    await expect.poll(() => h.kept('items').at(-1)!.text).toBe('Half a thought')
    await h.press(named('Done: Send the quote'))
    const quote = (): unknown => h.kept('items').find((i) => i.text === 'Send the quote')!.done
    await expect.poll(quote).toBe(true)
    await h.press(`document.querySelector('#toast button')`)
    await expect.poll(quote).toBe(false)
    await h.press(one('.add input'))
    await h.type('Book the room tomorrow\n')
    await expect.poll(() => h.kept('items').at(-1)!.text).toBe('Book the room')
    await h.press(one('#came button'))
    await expect.poll(() => h.kept('items').map((i) => i.text)).toEqual(['Hanna wants two parts', 'Half a thought', 'Book the room'])
    await h.press(`${named('Book the room', '.t b')}`)
    await h.press(named('Question', 'dialog button'))
    await h.press(named('Done', 'dialog button'))
    await expect.poll(() => h.kept('items').at(-1)!.kind).toBe('question')
  })
})

test('Research by hand: a question, sources, an answer with numbers to press', async () => {
  await use('research', async (h) => {
    // Questions are asked in Superagent's own field above the page.
    await h.hand('your question', { topics: [{ question: 'Own warehouse next year' }] })
    await expect.poll(() => h.kept('topics')).toHaveLength(1)
    const topic = String(h.kept('topics')[0].id)
    await h.press(one('details.byhand summary'))
    await h.press(one('.add input'))
    await h.type('Parcel costs\n')
    await h.type('Half a sour')
    await h.hand('an answer', { topics: [{ id: topic, answer: 'Not yet [s1].' }], sources: [{ id: 's1', topic, title: 'Kern', take: 'Too few parcels', side: 'against' }] })
    await h.type('ce')
    expect(await h.see("document.querySelector('.add input').value")).toBe('Half a source')
    await h.press(named('Source 2: Kern', '.answer button'))
    expect(await h.see("document.activeElement.dataset.key")).toBe('ss1')
    await h.press(one('[data-key="ss1"]'))
    await h.press(named('For it', 'dialog button'))
    await h.press(named('Done', 'dialog button'))
    await expect.poll(() => h.kept('sources').find((s) => s.id === 's1')!.side).toBe('for')
    await h.hand('another', { topics: [{ question: 'Which country first' }] })
    await expect.poll(() => h.kept('topics')).toHaveLength(2)
    await h.press(named('Own warehouse next year', '.tabs button'))
    expect(await h.see("document.querySelector('h1').innerText")).toContain('Own warehouse')
  })
})

test('Bills by hand: a line without a currency, Paid, Edit, Remove', async () => {
  await use('bills', async (h) => {
    await h.press(one('details.byhand summary'))
    await h.press(one('#new'))
    await h.type('Figma 45 monthly')
    expect(await h.text()).toContain('In which currency?')
    await h.press(named('EUR', '#says button'))
    await h.press(named('Add', '#add button'))
    await expect.poll(() => h.kept('bills')).toMatchObject([{ name: 'Figma', amount: 45, cur: 'EUR', every: 'month' }])
    await h.press(one('#new'))
    await h.type('Studio Ke')
    const due = String(h.kept('bills')[0].due)
    await h.hand('an invoice', { bills: [{ name: 'Print shop', amount: 90, cur: 'EUR', due }] })
    await h.type('rn 1850\n')
    await expect.poll(() => h.kept('bills').map((b) => [b.name, b.amount])).toEqual([['Figma', 45], ['Print shop', 90], ['Studio Kern', 1850]])
    await h.press(named('Print shop is paid'))
    await expect.poll(() => h.kept('bills')[1].paid).toHaveLength(1)
    await h.press(`document.querySelector('#toast button')`)
    await expect.poll(() => h.kept('bills')[1].paid).toHaveLength(0)
    const row = (n: string): string => `[...document.querySelectorAll('.row')].find((e) => e.textContent.includes('${n}'))`
    await h.press(row('Studio Kern'))
    await h.press(named('Every year', 'dialog button'))
    await h.press(named('Done', 'dialog button'))
    await expect.poll(() => h.kept('bills')[2].every).toBe('year')
    await h.press(row('Studio Kern'))
    await h.press(named('Remove', 'dialog button'))
    await expect.poll(() => h.kept('bills')).toHaveLength(2)
    await h.press(`document.querySelector('#toast button')`)
    await expect.poll(() => h.kept('bills')).toHaveLength(3)
  })
})
