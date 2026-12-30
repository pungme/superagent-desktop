import { chromium, expect, test, type Browser, type Page } from '@playwright/test'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import DATA from './_catalog-data.cjs'

/**
 * The pages of our work apps on their own, in a plain headless browser: what the agent hands in,
 * and how a line is read. Nothing here clicks or types; a half-written text is put there by script.
 * PAGES=<folder> runs it on other pages. One with version-1 pages (7185ef13, no queue) is given its
 * hand-ins the way that version got them: one file, written over, and a reload.
 */
const DIR = process.env.PAGES ?? join(__dirname, '..', 'src', 'main', 'catalog')
const file = (n: string): string => readFileSync(join(DIR, n), 'utf8')
const QUEUED = existsSync(join(DIR, 'shared.js')) && file('shared.js').includes("'sa-files'")

type Put = Record<string, object[]>
interface Open {
  page: Page
  /** What its agent hands in; `quiet`: before the page looks. The app has the keyboard, unless `chat`. */
  hand: (put: Put, quiet?: boolean, chat?: boolean) => Promise<void>
  /** Main says the keyboard is in the chat now. */
  toChat: () => Promise<void>
  go: (query?: string) => Promise<void>
  list: (name: string) => Promise<Record<string, unknown>[]>
  text: () => Promise<string>
  run: <T>(code: string) => Promise<T>
}
let browser: Browser
test.beforeAll(async () => {
  browser = await chromium.launch({ args: ['--use-mock-keychain', '--password-store=basic'] })
})
test.afterAll(() => browser.close())

async function open(app: string, data: object = {}, o: { width?: number; now?: string; locale?: string; limit?: number } = {}): Promise<Open> {
  const page = await browser.newPage({ viewport: { width: o.width ?? 900, height: 800 }, locale: o.locale ?? 'en-US' })
  if (o.now) await page.clock.setFixedTime(new Date(o.now))
  let queue: { id: string; say: string; put: Put }[] = []
  let n = 0
  const html = file(`${app}.html`).replace('/* shared.css */', () => file('shared.css')).replace('/* shared.js */', () => file('shared.js'))
  await page.route('http://app/**', (r) =>
    r.request().url().endsWith('from-agent.json')
      ? r.fulfill({ contentType: 'application/json', body: JSON.stringify(QUEUED ? queue : (queue.at(-1) ?? {})) })
      : r.fulfill({ contentType: 'text/html; charset=utf-8', body: html })
  )
  // Kept across reloads, and full where the real one is (shared/user-app-data.ts).
  await page.addInitScript(
    ({ start, limit }) => {
      const s = window.sessionStorage
      if (!s.getItem('begun')) for (const [k, v] of Object.entries({ begun: '1', ...start })) s.setItem(k === 'begun' ? k : 'd:' + k, v)
      const size = (): number => Object.keys(s).reduce((x, k) => x + k.length + s.getItem(k)!.length, 0)
      Object.assign(window, {
        superagent: {
          data: {
            get: (k: string, f: unknown) => (s.getItem('d:' + k) === null ? f : JSON.parse(s.getItem('d:' + k)!)),
            set: (k: string, v: unknown) => {
              const text = JSON.stringify(v), old = s.getItem('d:' + k) ?? ''
              if (size() - old.length + text.length > limit) throw new Error('This app is full: it can keep 5 MB')
              s.setItem('d:' + k, text)
            },
            remove: (k: string) => s.removeItem('d:' + k),
            keys: () => Object.keys(s).filter((k) => k.startsWith('d:')).map((k) => k.slice(2))
          }
        }
      })
    },
    { start: Object.fromEntries(Object.entries(data).map(([k, v]) => [k, JSON.stringify(v)])), limit: o.limit ?? 4e6 }
  )
  const run = <T,>(code: string): Promise<T> => page.evaluate(code) as Promise<T>
  const go = async (query = ''): Promise<void> => {
    await page.goto('http://app/index.html' + query)
    await page.waitForTimeout(250)
    // What is typed by hand is folded away; as somebody who types there has it.
    await run("document.querySelectorAll('details.byhand').forEach((d) => (d.open = true))")
  }
  await go()
  return {
    page,
    run,
    go,
    toChat: async () => {
      await run("dispatchEvent(new CustomEvent('sa-files', { cancelable: true, detail: false }))")
      await page.waitForTimeout(500)
    },
    hand: async (put, quiet, chat) => {
      queue = [...queue, { id: `h${++n}`, say: `batch ${n}`, put }]
      if (quiet) return
      if (QUEUED) await run(`dispatchEvent(new CustomEvent('sa-files', { cancelable: true, detail: ${!chat} }))`)
      else await page.reload()
      await page.waitForTimeout(250)
    },
    list: (name) => run(`superagent.data.get(${JSON.stringify(name)}, [])`),
    text: () => run('document.body.innerText')
  }
}
const names = (l: Record<string, unknown>[]): unknown[] => l.map((x) => x.name ?? x.text ?? x.title)
const day = (n: number): string => {
  const d = new Date()
  d.setDate(d.getDate() + n)
  return [d.getFullYear(), d.getMonth() + 1, d.getDate()].map((x) => String(x).padStart(2, '0')).join('-')
}

test('1 two hand-ins before the page looks both arrive, once', async () => {
  const a = await open('follow-ups')
  await a.hand({ people: [{ name: 'Ana Ruiz' }] }, true)
  await a.hand({ people: [{ name: 'Emre Aksoy' }] })
  expect(names(await a.list('people'))).toEqual(['Ana Ruiz', 'Emre Aksoy'])
  await a.go()
  expect(await a.list('people')).toHaveLength(2)
})
test('1 a look at a copy takes nothing in, and says what it would take', async () => {
  const a = await open('follow-ups')
  await a.hand({ people: [{ name: 'Ana Ruiz' }] }, true)
  await a.go('?check')
  expect(await a.list('people')).toEqual([])
  const t = await a.run<{ took: number; out: string[] }>("trial({ put: { people: [{ name: 'Emre', next: 'soon' }, { company: 'x' }], nobody: [] } })")
  expect(t.took).toBe(1)
  expect(t.out.join('\n')).toMatch(/no list "nobody"[\s\S]*name missing[\s\S]*Emre came in, but without next/)
  expect(await a.list('people')).toEqual([])
  await a.go()
  expect(names(await a.list('people'))).toEqual(['Ana Ruiz'])
})

const HALF: Record<string, { box: string; put: Put; list: string }> = {
  meetings: { box: 'textarea.new', put: { items: [{ meeting: 'm1', kind: 'todo', text: 'Came in' }] }, list: 'items' },
  'follow-ups': { box: '.add input', put: { people: [{ name: 'Came in', next: '2020-01-01' }] }, list: 'people' },
  'weekly-report': { box: '#new', put: { reports: [{ id: day(-14), headline: 'Came in' }] }, list: 'reports' },
  research: { box: '.add input', put: { sources: [{ topic: 't2', title: 'Came in' }] }, list: 'sources' },
  bills: { box: '#new', put: { bills: [{ name: 'Came in', amount: 5, cur: 'EUR', due: day(3) }] }, list: 'bills' }
}
for (const [app, { box, put, list }] of Object.entries(HALF))
  test(`2 ${app}: half-written text and its cursor stay while entries come in`, async () => {
    const data = DATA[app] as Record<string, { id: string }[]>
    const a = await open(app, app === 'meetings' ? { ...data, meetings: [{ ...data.meetings[0], id: 'm1' }, ...data.meetings.slice(1)] } : data)
    const was = (await a.list(list)).length
    const title = await a.run('document.querySelector("h1").innerText + (document.querySelector(".letter h2, .story h2")?.innerText ?? "")')
    await a.run(`{ const e = document.querySelector('${box}'); e.focus(); e.value = 'half a thought'; e.setSelectionRange(4, 6); window.same = true }`)
    await a.hand(put)
    expect(await a.list(list)).toHaveLength(was + 1)
    expect(await a.run(`{ const e = document.querySelector('${box}'); [window.same, e.value, e === document.activeElement, e.selectionStart, e.selectionEnd] }`)).toEqual([true, 'half a thought', true, 4, 6])
    if (app !== 'bills' && app !== 'meetings') expect(await a.run('document.querySelector("h1").innerText + (document.querySelector(".letter h2, .story h2")?.innerText ?? "")')).toContain(String(title).slice(1))
    expect(await a.text()).toContain('From your agent')
  })
test('2 an open edit sheet stays, and what came in meanwhile is not written over', async () => {
  const a = await open('follow-ups', DATA['follow-ups'])
  await a.run("{ change(DB.people[2]); document.querySelector('dialog input').value = 'Half a na' }")
  await a.hand({ people: [{ id: 'p3', draft: 'New draft', about: 'Signed today' }] })
  expect(await a.run("document.querySelector('dialog[open] input')?.value")).toBe('Half a na')
  expect((await a.list('people'))[2]).toMatchObject({ draft: 'New draft', about: 'Signed today' })
  expect(await a.run("mixed(DB.people[2], { name: 'Petra', about: 'old', draft: 'old' }, new Set(['name']))")).toMatchObject({ name: 'Petra', about: 'Signed today', draft: 'New draft' })
})
/** Half-written text in its field, as it is after the last key, put there by script. */
const write = (a: Open, box: string, key: string, words: string): Promise<unknown> =>
  a.run(`{
    const e = document.querySelector('${box}'); e.focus()
    if (e.isContentEditable) e.textContent = ${JSON.stringify(words)}
    else { e.value = ${JSON.stringify(words)}; DB.people.find((p) => p.id === shown).draft = e.value; save() }
    if (typeof typedIn !== 'undefined') { typedIn = '${key}'; typedAt = Date.now() } else if (typeof typed !== 'undefined') typed = true
  }`)
const letter = (a: Open): Promise<string> => a.run("document.querySelector('.draft').value")
/** What the Undo in the bar does. */
const undo = "typeof undoCame === 'function' ? undoCame() : (takeOut(superagent.data.get('last')), save(), superagent.data.remove('last'), redraw())"

test('held: typed, then in the chat: the new draft comes in, and Undo gives the own text back', async () => {
  const a = await open('follow-ups', DATA['follow-ups'])
  await write(a, '.draft', 'draft', 'My rough words')
  await a.hand({ people: [{ id: 'p1', draft: 'Friendlier' }] }, false, true)
  expect(await letter(a)).toBe('Friendlier')
  await a.run(undo)
  expect(await letter(a)).toBe('My rough words')
})
test('held: typed and still in the app: it waits, everybody else’s comes in, and then it does', async () => {
  const a = await open('follow-ups', DATA['follow-ups'])
  await write(a, '.draft', 'draft', 'My rough words')
  await a.hand({ people: [{ id: 'p1', draft: 'Friendlier' }, { id: 'p2', draft: 'For Emre' }, { name: 'Rosa Conti' }] })
  await a.hand({ people: [{ id: 'p3', draft: 'For Petra' }, { id: 'p1', about: 'Asked twice' }] })
  await a.page.waitForTimeout(1200)
  expect(await letter(a)).toBe('My rough words')
  const people = await a.list('people')
  expect(people.slice(0, 3).map((p) => p.draft)).toEqual(['My rough words', 'For Emre', 'For Petra'])
  expect([people[0].about, names(people).includes('Rosa Conti')]).toEqual(['Asked twice', true])
  expect(await a.run('superagent.data.get("aside").length')).toBe(1)
  expect(await a.text()).toContain('One waits while you type there')
  // A second new draft for the same letter waits behind the first; nothing is lost over a restart.
  await a.hand({ people: [{ id: 'p1', draft: 'Friendlier still' }] })
  expect(await letter(a)).toBe('My rough words')
  await a.toChat()
  expect(await letter(a)).toBe('Friendlier still')
  expect(await a.run('superagent.data.get("aside").length')).toBe(0)
  // Undo goes back one at a time, newest first, and stops at the person's own words.
  await a.run(undo)
  expect(await letter(a)).toBe('Friendlier')
  await a.run(undo)
  expect(await letter(a)).toBe('My rough words')
  expect(names(await a.list('people'))).toContain('Rosa Conti')
  await a.run(undo)
  await a.run(undo)
  expect(names(await a.list('people'))).not.toContain('Rosa Conti')
  expect(await letter(a)).toBe('My rough words')
})
test('held: Undo of a new draft leaves the person it is for, who came in just before, and the own text', async () => {
  const a = await open('follow-ups')
  await a.hand({ people: [{ id: 'x1', name: 'Ana Ruiz' }] })
  await write(a, '.draft', 'draft', 'My rough words')
  await a.hand({ people: [{ id: 'x1', draft: 'Friendlier' }] }, false, true)
  await a.run(undo)
  expect(names(await a.list('people'))).toEqual(['Ana Ruiz'])
  expect(await letter(a)).toBe('My rough words')
})
test('held: what waits survives a restart, and an old pause does not hold', async () => {
  const a = await open('follow-ups', DATA['follow-ups'])
  await write(a, '.draft', 'draft', 'Mine')
  await a.hand({ people: [{ id: 'p1', draft: 'New' }] })
  expect(await letter(a)).toBe('Mine')
  await a.go()
  await expect.poll(() => letter(a)).toBe('New')
  const b = await open('follow-ups', DATA['follow-ups'])
  await write(b, '.draft', 'draft', 'Mine')
  await b.run('typedAt -= 150000')
  await b.hand({ people: [{ id: 'p1', draft: 'New' }] })
  expect(await letter(b)).toBe('New')
})
const HEAD = "document.querySelector('.story h2').textContent"
test('held: Weekly report, the cursor in the headline and nothing typed: the report comes in', async () => {
  const a = await open('weekly-report', DATA['weekly-report'])
  const id = String((await a.list('reports'))[0].id)
  await a.run("document.querySelector('.story h2').focus()")
  await a.hand({ reports: [{ id, headline: 'The new one' }] })
  expect(await a.run(HEAD)).toBe('The new one')
})
test('held: Weekly report, a headline half typed: notes come in around it, the report when the person is in the chat', async () => {
  const a = await open('weekly-report', DATA['weekly-report'])
  const id = String((await a.list('reports'))[0].id)
  await write(a, '.story h2', 'rheadline', 'My own hea')
  await a.hand({ jots: [{ text: 'Came in' }], reports: [{ id, headline: 'The new one' }, { id: day(-21), headline: 'Another week' }] })
  expect(names(await a.list('jots'))).toContain('Came in')
  expect(await a.list('reports')).toHaveLength(2)
  expect(await a.run(`[${HEAD}, document.activeElement === document.querySelector('.story h2')]`)).toEqual(['My own hea', true])
  await a.toChat()
  expect(await a.run(HEAD)).toBe('The new one')
  await a.run(undo)
  expect(await a.run(HEAD)).toBe('My own hea')
})
test('held: only the text waits, so an older hand-in never lands on a newer one', async () => {
  const a = await open('follow-ups', DATA['follow-ups'])
  await write(a, '.draft', 'draft', 'My rough words')
  await a.hand({ people: [{ id: 'p1', draft: 'Draft A', about: 'OLD', next: day(5) }] })
  await a.hand({ people: [{ id: 'p1', about: 'NEW', next: day(9) }] })
  await a.toChat()
  expect((await a.list('people'))[0]).toMatchObject({ draft: 'Draft A', about: 'NEW', next: day(9) })
  await a.run(undo)
  expect((await a.list('people'))[0]).toMatchObject({ draft: 'My rough words', about: 'NEW', next: day(9) })
})
test('held: a draft that waited for a letter marked Sent does not come in, and Undo of Sent brings all back', async () => {
  const a = await open('follow-ups', DATA['follow-ups'])
  await write(a, '.draft', 'draft', 'My rough words')
  await a.hand({ people: [{ id: 'p1', draft: 'Draft A', about: 'Noted', next: day(1) }] })
  await a.run("sent(DB.people.find((p) => p.id === 'p1'))")
  await a.page.waitForTimeout(500)
  await a.toChat()
  const p = (await a.list('people'))[0]
  expect(p).toMatchObject({ about: 'Noted', next: day(7) })
  expect(p.draft).toBeUndefined()
  expect((p.log as { text: string }[]).at(-1)!.text).toBe('My rough words')
  expect(await a.text()).not.toContain('One waits')
  // A draft for the next letter is a new one, and does come in.
  await a.hand({ people: [{ id: 'p1', draft: 'The next letter' }] }, false, true)
  expect((await a.list('people'))[0].draft).toBe('The next letter')

  const b = await open('follow-ups', DATA['follow-ups'])
  await write(b, '.draft', 'draft', 'My rough words')
  await b.hand({ people: [{ id: 'p1', draft: 'Draft A' }] })
  await b.run("sent(DB.people.find((p) => p.id === 'p1'))")
  await b.page.waitForTimeout(500)
  await b.toChat()
  await b.run('undo()')
  await expect.poll(() => letter(b)).toBe('Draft A')
  await b.run(undo)
  expect(await letter(b)).toBe('My rough words')
})
/** Written, maybe with a draft waiting, and marked Sent. */
const wroteAndSent = async (waits: boolean): Promise<Open> => {
  const a = await open('follow-ups', DATA['follow-ups'])
  await write(a, '.draft', 'draft', 'My rough words')
  if (waits) await a.hand({ people: [{ id: 'p1', draft: 'Old draft' }] })
  await a.run("sent(DB.people.find((p) => p.id === 'p1'))")
  await a.page.waitForTimeout(500)
  return a
}
test('unsent: Sent, a new draft, Undo: the own sent text is not lost', async () => {
  const a = await wroteAndSent(false)
  await a.hand({ people: [{ id: 'p1', draft: 'Newest', next: day(3) }] }, false, true)
  await a.run('undo()')
  await a.page.waitForTimeout(400)
  expect(await letter(a)).toBe('Newest')
  await a.run(undo)
  expect(await letter(a)).toBe('My rough words')
  // The day the agent set after Sent is newer than the one before it.
  expect((await a.list('people'))[0]).toMatchObject({ draft: 'My rough words', next: day(3) })
})
test('unsent: a draft waits, Sent, a newer draft, Undo: the older one does not land on the newer one', async () => {
  const a = await wroteAndSent(true)
  await a.hand({ people: [{ id: 'p1', draft: 'Newest' }] }, false, true)
  await a.run('undo()')
  await a.page.waitForTimeout(400)
  expect(await letter(a)).toBe('Newest')
  await a.run(undo)
  expect(await letter(a)).toBe('My rough words')
})
test('unsent: Sent, the person writes on, or has said OK to a new draft, Undo: both texts are there', async () => {
  const a = await wroteAndSent(true)
  await a.run("{ DB.people.find((p) => p.id === 'p1').draft = 'One more thing'; save(); undo() }")
  await a.page.waitForTimeout(400)
  expect(await letter(a)).toBe('My rough words\n\nOne more thing')
  const b = await wroteAndSent(false)
  await b.hand({ people: [{ id: 'p1', draft: 'Newest' }] }, false, true)
  await b.run("{ superagent.data.remove('came'); redraw(); undo() }")
  await b.page.waitForTimeout(400)
  expect(await letter(b)).toBe('My rough words\n\nNewest')
})
test('held: Weekly report, only the part being written over waits', async () => {
  const a = await open('weekly-report', DATA['weekly-report'])
  const id = String((await a.list('reports'))[0].id)
  await write(a, '.story h2', 'rheadline', 'My own hea')
  await a.hand({ reports: [{ id, headline: 'Older', lead: 'Old lead', stuck: ['Old'] }] })
  // The rest is there at once; the headline alone waits.
  expect((await a.list('reports'))[0]).toMatchObject({ lead: 'Old lead', stuck: ['Old'] })
  expect(await a.run('superagent.data.get("aside").map((b) => b.put)')).toEqual([{ reports: [{ id, headline: 'Older' }] }])
  await a.hand({ reports: [{ id, lead: 'New lead', stuck: ['New'] }] })
  expect(await a.run(HEAD)).toBe('My own hea')
  await a.toChat()
  expect((await a.list('reports'))[0]).toMatchObject({ headline: 'Older', lead: 'New lead', stuck: ['New'] })
})
test('held: Weekly report, a half-typed headline outlives the week it was typed in', async () => {
  const reports = ['2026-12-28', '2027-01-04'].map((id) => ({ id, headline: 'Of ' + id, lead: '', done: [], stuck: [], next: [] }))
  const a = await open('weekly-report', { reports }, { now: '2027-01-03T23:59:50' })
  await write(a, '.story h2', 'rheadline', 'My own hea')
  const at = async (now: string): Promise<void> => {
    await a.page.clock.setFixedTime(new Date(now))
    await a.run("document.dispatchEvent(new Event('visibilitychange'))")
  }
  // Nobody has said who has the keyboard. The page does not turn under the person's hands …
  await at('2027-01-04T00:00:20')
  expect(await a.run(HEAD)).toBe('My own hea')
  // … and when it does, their words stay with their own week.
  await at('2027-01-04T00:05:00')
  expect(await a.run(HEAD)).toBe('Of 2027-01-04')
  expect((await a.list('reports')).map((r) => r.headline)).toEqual(['My own hea', 'Of 2027-01-04'])
})
test('nit: the hint in the add line is whole beside the chat', async () => {
  for (const width of [400, 740, 780, 900, 1280]) {
    const a = await open('follow-ups', DATA['follow-ups'], { width })
    const [room, need] = await a.run<number[]>("(() => { const i = document.querySelector('.add input'), c = document.createElement('canvas').getContext('2d'), s = getComputedStyle(i); c.font = s.font; return [i.clientWidth, c.measureText(i.placeholder).width] })()")
    expect(need, `${width}`).toBeLessThanOrEqual(room)
  }
})

test('3 a name is never cut', async () => {
  for (const locale of ['en-US', 'fr-FR', 'es-ES', 'de-DE']) {
    const a = await open('follow-ups', {}, { locale, now: '2026-12-30T10:00:00' })
    for (const line of ['Sam Miller, Kontor 9, offer sent', 'Ask Sam about the budget', 'Send Dom the plan', 'Sun Life, renewal', 'Mar Costa, Acme, quote', 'Joe Friday', 'Addams, Wednesday', 'Sunday Times, renewal', 'Black Friday, renewal', 'Quote by Sun Life', 'Written by Sun', 'Call Mar', 'Ask Jan 12 questions', 'April May, offer', 'USA Today, renewal', 'Lee, Sun', 'Send 2 Mar Costa bags'])
      expect((await a.run<{ text: string }>(`readDay(${JSON.stringify(line)})`)).text, `${locale}: ${line}`).toBe(line)
  }
  const a = await open('follow-ups', {}, { now: '2026-12-30T10:00:00' })
  for (const [line, date, text] of [['Ana Ruiz, Kontor 9, offer sent, Friday', '2027-01-01', 'Ana Ruiz, Kontor 9, offer sent'], ['Send Sam the plan by Friday', '2027-01-01', 'Send Sam the plan'], ['Call Sam tomorrow', '2026-12-31', 'Call Sam'], ['offer in 2 weeks', '2027-01-13', 'offer'], ['Pay rent 3 January', '2027-01-03', 'Pay rent'], ['by Jan 4 send plan', '2027-01-04', 'send plan'], ['Plan 2026-12-31', '2026-12-31', 'Plan']])
    expect(await a.run(`readDay(${JSON.stringify(line)})`), line).toMatchObject({ date, text })
})

test('4 a bill keeps its name and gets a real currency, or is asked for one', async () => {
  const a = await open('bills', { cur: 'CHF' }, { now: '2026-12-30T10:00:00' })
  const read = (s: string): Promise<object> => a.run(`read(${JSON.stringify(s)})`)
  for (const [line, r] of [
    ['AWS 45 monthly', { name: 'AWS', amount: 45, cur: 'CHF', every: 'month' }],
    ['IBM 1200 15 January', { name: 'IBM', amount: 1200, cur: 'CHF', due: '2027-01-15' }],
    ['DHL 32.50', { name: 'DHL', amount: 32.5, cur: 'CHF' }],
    ['AWS 45 USD monthly', { name: 'AWS', amount: 45, cur: 'USD' }],
    ['AWS $45 monthly', { name: 'AWS', amount: 45, cur: 'USD' }],
    ['Studio Kern SEK 1,850.00 on 15 January', { name: 'Studio Kern', amount: 1850, cur: 'SEK', due: '2027-01-15' }],
    ['Studio Kern 1.850,00€', { name: 'Studio Kern', amount: 1850, cur: 'EUR' }],
    ['Studio Kern 1 850,00 €', { name: 'Studio Kern', amount: 1850, cur: 'EUR' }],
    ['Office 365 12.50 monthly', { name: 'Office 365', amount: 12.5 }],
    ['Figma 45 Jan 12', { name: 'Figma', amount: 45, due: '2027-01-12' }],
    ['Sam Miller 200', { name: 'Sam Miller', amount: 200 }],
    ['Figma 45 monthly 12 Jan', { name: 'Figma', amount: 45, every: 'month', due: '2027-01-12' }]
  ] as const)
    expect(await read(line), line).toMatchObject(r)
  const b = await open('bills')
  expect(await b.run("read('AWS 45 monthly')")).toMatchObject({ name: 'AWS', amount: 45, cur: '' })
  await b.run("{ document.querySelector('#new').value = 'AWS 45 monthly'; look() }")
  expect(await b.text()).toContain('In which currency?')
})
test('4 what the agent hands in keeps its currency, and an unknown one is left out', async () => {
  const a = await open('bills')
  const due = day(5)
  await a.hand({ bills: [['A', '$'], ['B', 'usd'], ['C', 'US$'], ['D', 'CHF'], ['E', '€'], ['F', 'AWS'], ['G', '']].map(([name, cur]) => ({ name, cur, amount: 99, due })) })
  expect((await a.list('bills')).map((b) => `${b.name} ${b.cur}`)).toEqual(['A USD', 'B USD', 'C USD', 'D CHF', 'E EUR'])
  expect(await a.text()).toContain('2 entries left out')
  await a.hand({ bills: [{ name: 'No currency', amount: 5, due }] })
  expect(await a.list('bills')).toHaveLength(5)
})

test('5 empty and unexpected dates: shown, on the right day, or said to be left out', async () => {
  const a = await open('follow-ups')
  await a.hand({ people: [{ name: 'No day', next: '' }, { name: 'Odd day', next: 'soon' }] })
  expect((await a.list('people')).map((p) => p.next)).toEqual([day(0), day(0)])
  expect(await a.text()).not.toMatch(/Invalid|NaN|undefined/)
  await a.hand({ people: [{ id: String((await a.list('people'))[0].id), next: '' , about: 'x' }] })
  expect((await a.list('people'))[0]).toMatchObject({ next: day(0), about: 'x' })

  const w = await open('weekly-report')
  await w.hand({ jots: [{ text: 'A note without a day', date: '' }] })
  expect(await w.text()).toContain('A note without a day')
  await w.hand({ reports: [{ id: day(0), headline: 'This very week' }] })
  expect(await w.text()).toContain('This very week')
  await w.hand({ reports: [{ id: 'week 53', headline: 'Never seen' }] })
  expect(await w.list('reports')).toHaveLength(1)
  expect(await w.text()).toContain('1 entry left out')

  const r = await open('research', DATA.research)
  await r.hand({ sources: [{ topic: 'nowhere', title: 'Lost' }] })
  expect(await r.text()).toContain('1 entry left out')
  const m = await open('meetings')
  await m.hand({ items: [{ meeting: 'nowhere', kind: 'decision', text: 'Lost' }] })
  expect(await m.text()).toContain('1 entry left out')
})

test('minor: a full app says so, keeps the hand-in for later, and the person can go on', async () => {
  const jots = Array.from({ length: 40 }, (_, i) => ({ id: `j${i}`, text: 'x'.repeat(200), kind: 'done', date: day(0) }))
  const a = await open('weekly-report', { jots }, { limit: 11_500 })
  await a.hand({ jots: Array.from({ length: 30 }, (_, i) => ({ text: `new ${i} ` + 'y'.repeat(200) })) })
  expect(await a.list('jots')).toHaveLength(40)
  expect(await a.text()).toMatch(/this app is full.*Remove something, then press Try again/)
  await a.run('{ DB.jots.pop(); save() }')
  expect(await a.list('jots')).toHaveLength(39)
  await a.run('{ DB.jots.length = 5; save(); void arrive() }')
  await expect.poll(async () => (await a.list('jots')).length).toBe(35)
  expect(await a.text()).not.toContain('is full')
})
test('minor: early in January, 28 December is last month', async () => {
  const a = await open('bills', { cur: 'EUR' }, { now: '2027-01-05T10:00:00' })
  expect(await a.run("read('Studio Kern 1850 28 December')")).toMatchObject({ name: 'Studio Kern', due: '2026-12-28' })
  expect(await a.run("readDay('Standup 20 Dec')")).toMatchObject({ date: '2026-12-20' })
  expect(await a.run("readDay('Fair 3 May')")).toMatchObject({ date: '2027-05-03' })
  // One that began long ago still comes round.
  expect(await a.run("dates({ every: 'week', due: '2000-01-03' }, '2027-01-04', '2027-01-20')")).toEqual(['2027-01-04', '2027-01-11', '2027-01-18'])
})
test('minor: taking back what came in makes the notes unsorted again', async () => {
  const a = await open('meetings', { meetings: [{ id: 'm1', title: 'Call', date: day(0), notes: 'Mira sends it', sorted: false }] })
  await a.hand({ items: [{ meeting: 'm1', kind: 'todo', text: 'Send it' }] })
  expect((await a.list('meetings'))[0].sorted).toBe(true)
  await a.run(undo)
  expect((await a.list('meetings'))[0].sorted).toBe(false)
  expect(await a.text()).toContain('Sort my new notes')
})
test('minor: a copy without an agent does not send anybody to one', async () => {
  for (const app of Object.keys(DATA))
    for (const data of [{}, DATA[app] as object]) {
      const a = await open(app, data)
      await a.page.route('http://app/index.html?copy', (r) => r.fulfill({ contentType: 'text/html; charset=utf-8', body: file(`${app}.html`).replace('/* shared.css */', () => file('shared.css')).replace('/* shared.js */', () => file('shared.js').replace('const AGENT = true', 'const AGENT = false')) }))
      await a.go('?copy')
      expect(await a.text(), app).not.toMatch(/your agent|say in the chat/i)
    }
})
test('a very long word stays on the page', async () => {
  const long = 'Donaudampfschifffahrtselektrizitätenhauptbetriebswerkbau'
  for (const width of [380, 900]) {
    const f = await open('follow-ups', { people: [{ id: 'a', name: long, company: long, about: long, next: day(0), state: 'open', log: [] }] }, { width })
    const b = await open('bills', { bills: [{ id: 'a', name: long, amount: 12345.67, cur: 'EUR', every: 'month', due: day(2), note: long, paid: [] }] }, { width })
    for (const a of [f, b])
      expect(await a.run('[document.documentElement.scrollWidth - innerWidth, [...document.querySelectorAll("main *")].filter((e) => e.getBoundingClientRect().right > innerWidth + 1).length]')).toEqual([0, 0])
  }
})

test('meetings: notes given in the chat are kept whole, and nobody’s notes are written over', async () => {
  const o = await open('meetings')
  const notes = 'With Mira, Tom.\nWe go with one page.\n' + 'x'.repeat(30_000)
  await o.hand({ meetings: [{ id: 'a', title: 'Weekly', notes }], items: [{ meeting: 'a', kind: 'decision', text: 'One page', quote: 'We go with one page' }] })
  const [m] = await o.list('meetings')
  expect(m.notes).toBe(notes)
  expect(m.sorted).toBe(true)
  expect(m.date).toBe(day(0))
  await o.hand({ meetings: [{ id: 'a', title: 'Weekly, new title', notes: 'mine now' }] })
  expect((await o.list('meetings'))[0]).toMatchObject({ title: 'Weekly, new title', notes })
  // Too long to keep whole: not at all, and the agent hears it.
  const t = await o.run<{ took: number; out: string[] }>(`trial({ put: { meetings: [{ title: 'Long', notes: 'y'.repeat(200001) }] } })`)
  expect(t.took).toBe(0)
  expect(t.out[0]).toContain('notes missing or not readable')
  await o.page.close()
})

test('release notes: what comes in stands under its project, and a release that is not out is one', async () => {
  const o = await open('release-notes')
  expect(await o.text()).toContain('It only reads there.')
  await o.hand({ projects: [{ id: 'p', name: 'checkout', folder: '~/code/checkout' }], releases: [{ id: 'r', project: 'p', version: '2.4.0', new: ['One page'], fixed: ['Tax'], upTo: 'abc' }] })
  expect(await o.text()).toMatch(/2\.4\.0[\s\S]*Not out yet[\s\S]*New[\s\S]*One page[\s\S]*Fixed/)
  await o.hand({ releases: [{ id: 'r', project: 'p', new: ['One page', 'Vouchers'] }, { project: 'nobody', version: '9' }] })
  const list = await o.list('releases')
  expect(list).toHaveLength(1)
  expect(list[0]).toMatchObject({ new: ['One page', 'Vouchers'], fixed: ['Tax'], date: '' })
  await o.run(`undoCame()`)
  expect((await o.list('releases'))[0].new).toEqual(['One page'])
  await o.page.close()
})

test('release notes: a line half written over stays, the rest comes in', async () => {
  const o = await open('release-notes', (DATA as Record<string, object>)['release-notes'])
  await o.run(`(() => { const e = document.querySelector('[data-key="rnew0"]'); e.focus(); e.textContent = 'My own words'; e.dispatchEvent(new Event('input', { bubbles: true })) })()`)
  await o.hand({ releases: [{ id: 'r1', new: ['From the agent'], fixed: ['Something else'] }] })
  expect(await o.run(`document.querySelector('[data-key="rnew0"]').innerText`)).toBe('My own words')
  expect((await o.list('releases'))[0].fixed).toEqual(['Something else'])
  await o.toChat()
  expect((await o.list('releases'))[0].new).toEqual(['From the agent'])
  await o.run(`undoCame()`)
  expect((await o.list('releases'))[0].new).toContain('My own words')
  await o.page.close()
})

for (const width of [340, 620, 1080])
  test(`release notes: nothing leaves the page at ${width}`, async () => {
    const o = await open('release-notes', (DATA as Record<string, object>)['release-notes'], { width })
    expect(await o.text()).not.toMatch(/undefined|NaN|\[object|Invalid Date/)
    expect(await o.run('document.documentElement.scrollWidth <= innerWidth')).toBe(true)
    if (process.env.PAGE_SHOTS)
      for (const scheme of ['light', 'dark'] as const) {
        await o.page.emulateMedia({ colorScheme: scheme })
        await o.page.screenshot({ path: `${process.env.PAGE_SHOTS}/release-notes-${width}-${scheme}.png` })
        if (width === 340) {
          const e = await open('release-notes', {}, { width: 760 })
          await e.page.emulateMedia({ colorScheme: scheme })
          await e.page.screenshot({ path: `${process.env.PAGE_SHOTS}/release-notes-empty-${scheme}.png` })
          await e.page.close()
        }
      }
    await o.page.close()
  })

/** The agents that read the web or somebody's files: what they bring is a stranger's text. */
const READERS: Record<string, { list: string; entry: (x: string) => object }> = {
  'page-watch': { list: 'looks', entry: (x) => ({ page: 'w1', state: 'changed', title: x, was: x, now: x }) },
  'morning-brief': { list: 'stories', entry: (x) => ({ title: x, take: x, source: x, where: x }) },
  'site-check': { list: 'finds', entry: (x) => ({ site: 's1', state: 'broken', title: x, what: x, fix: x, where: x }) },
  'bug-triage': { list: 'bugs', entry: (x) => ({ title: x, why: x, guess: x, weight: 'now' }) },
  paperwork: { list: 'papers', entry: (x) => ({ name: x, from: x, gist: x, fact: x, file: x, kind: x, todo: x, act: day(3) }) }
}
for (const [app, { list, entry }] of Object.entries(READERS))
  test(`${app}: a stranger's markup is only text, a long word stays on the page, nothing is broken`, async () => {
    const nasty = '<img src=x onerror="window.bad=1"><script>window.bad=1</scr' + 'ipt><b id=bad>' + 'Donaudampfschifffahrtselektrizitätenhauptbetriebswerk'
    await Promise.all([340, 620, 1080].map(async (width) => {
      const data = structuredClone(DATA[app]) as Record<string, object[]>
      if (app === 'page-watch') data.pages.push({ id: 'w1', name: 'W', where: 'w.example' })
      if (app === 'site-check') data.sites.push({ id: 's1', name: 'S', where: 's.example' })
      const a = await open(app, data, { width })
      const was = (await a.list(list)).length
      await a.hand({ [list]: [entry(nasty)] })
      expect(await a.list(list)).toHaveLength(was + 1)
      expect(await a.text()).toContain('<img src=x')
      expect(await a.text()).not.toMatch(/undefined|NaN|\[object|Invalid Date/)
      expect(await a.run('[typeof window.bad, !!document.querySelector("#bad"), document.documentElement.scrollWidth <= innerWidth]'), `${width}`).toEqual(['undefined', false, true])
      await a.run('undoCame()')
      expect(await a.list(list)).toHaveLength(was)
      await a.page.close()
    }))
  })

const see = (a: Open, words: string): Promise<unknown> => a.run(`[...document.querySelectorAll('button')].find((b) => b.textContent.trim() === ${JSON.stringify(words)} || b.getAttribute('aria-label') === ${JSON.stringify(words)}).click()`)
const PAPER = { id: 'a1', name: 'Phone contract', file: '~/a.pdf', act: day(3), todo: 'Cancel it' }

test('paperwork: every deadline can be seen, and the button says how many more', async () => {
  const a = await open('paperwork', { papers: Array.from({ length: 9 }, (_, i) => ({ id: 'a' + i, name: 'Paper ' + i, file: '/' + i, act: day(i + 1), todo: 'Do number ' + i })) })
  expect(await a.text()).toContain('9 need you this month')
  await see(a, 'Show 3 more')
  expect(await a.run('document.querySelectorAll(".need").length')).toBe(9)
  expect(await a.text()).not.toContain('more')
})
test('paperwork: done is kept with a way back, also after a restart', async () => {
  const a = await open('paperwork', { papers: [PAPER] })
  await see(a, 'Done: Cancel it')
  await a.go()
  expect(await a.text()).toContain('Nothing needs you')
  await see(a, '1 done')
  expect(await a.text()).toContain('Cancel it')
  await see(a, 'Not done after all: Cancel it')
  expect(await a.text()).toContain('1 needs you this month')
})
test('paperwork: done counts for the day it was pressed for, a new day shows again', async () => {
  const a = await open('paperwork', { papers: [PAPER] })
  await see(a, 'Done: Cancel it')
  await a.hand({ papers: [{ id: 'a1', act: day(20), todo: 'Cancel it this year' }] })
  expect(await a.run('document.querySelector(".need h2").textContent')).toBe('Cancel it this year')
  // Taking the hand-in out again: the old day, and that is done.
  await a.run('undoCame()')
  expect(await a.run('document.querySelectorAll(".need").length')).toBe(0)
  // By hand, in the sheet.
  await a.run(`{ change(DB.papers[0]); const i = [...document.querySelectorAll('dialog label')].find((l) => l.firstChild.textContent === 'By').querySelector('input'); i.value = '${day(25)}'; i.oninput(); document.querySelector('dialog form').requestSubmit() }`)
  expect(await a.run('document.querySelectorAll(".need").length')).toBe(1)
})
test('paperwork: a day without words is no empty card, and no tab lies on another', async () => {
  const papers = [{ ...PAPER, todo: '' }, ...[1, 2, 3, 4, 60].map((n) => ({ id: 'b' + n, name: 'B' + n, file: '/b', act: day(n), todo: 'Do ' + n }))]
  for (const width of [340, 1080]) {
    const a = await open('paperwork', { papers }, { width })
    expect(await a.run('[...document.querySelectorAll(".need")].every((e) => e.querySelector("h2").textContent.trim() && !/^Done: $/.test(e.querySelector(".btn").getAttribute("aria-label")))')).toBe(true)
    expect(await a.run('[...document.querySelectorAll(".time i")].map((e) => e.getBoundingClientRect()).every((r, i, all) => !i || r.left >= all[i - 1].right - .5)'), `${width}`).toBe(true)
    // None is lost: those that are one say how many.
    expect(await a.run('[...document.querySelectorAll(".time i")].reduce((n, e) => n + (+e.textContent || 1), 0)')).toBe(6)
  }
})
test('seen counts for the words that were seen: Page watch and Bills', async () => {
  const w = await open('page-watch', { pages: [{ id: 'w1', name: 'Shop', where: 'x' }], looks: [{ id: 'n1', page: 'w1', date: day(0), state: 'small', title: 'A comma moved', was: 'a', now: 'b' }] })
  await see(w, 'Seen: A comma moved')
  expect(await w.text()).toContain('Nothing new')
  await w.hand({ looks: [{ id: 'n1', state: 'changed', title: 'The price doubled', was: '90', now: '180' }] })
  expect(await w.run('[document.querySelector("h1").textContent, document.querySelector(".change h2").textContent]')).toEqual(['1 page changed', 'The price doubled'])
  await w.run('undoCame()')
  expect(await w.text()).toContain('Nothing new')
  const b = await open('bills', { finds: [{ id: 'f1', title: 'Hosting went up', text: 'By 5' }] })
  await see(b, 'Seen: Hosting went up')
  expect(await b.run('document.querySelectorAll(".find").length')).toBe(0)
  await b.hand({ finds: [{ id: 'f1', text: 'By 50' }] })
  expect(await b.run('document.querySelectorAll(".find").length')).toBe(1)
})
test('what the agent found can be put right by hand: a find, and the story on top', async () => {
  const s = await open('site-check', { sites: [{ id: 's1', name: 'Shop', where: 'x' }], checks: [{ id: 'c', site: 's1', date: day(0), says: 'x' }], finds: [{ id: 'f1', site: 's1', state: 'broken', title: 'Not true', found: day(0), gone: '' }] })
  await see(s, 'Change: Not true')
  await see(s, 'Remove')
  expect(await s.list('finds')).toEqual([])
  const m = await open('morning-brief', { briefs: [{ id: day(0), headline: 'H' }], stories: [{ id: 's', day: day(0), title: 'On top', take: 't', where: 'x.example', big: true }] })
  await see(m, 'Edit: On top')
  await see(m, 'Remove')
  expect(await m.list('stories')).toEqual([])
})
test('a long list says there is more, a long site name stays in one line, and names have no www', async () => {
  const m = await open('morning-brief', { briefs: Array.from({ length: 20 }, (_, i) => ({ id: day(-i), headline: 'H' + i })) })
  await see(m, 'Show 6 more')
  expect(await m.run('document.querySelectorAll(".days button").length')).toBe(20)
  const w = await open('page-watch', { pages: [{ id: 'w1', name: 'Shop', where: 'x' }], looks: Array.from({ length: 45 }, (_, i) => ({ id: 'n' + i, page: 'w1', date: day(-i), state: 'changed', title: 'T' + i, ok: true })) })
  await see(w, '45 earlier changes')
  await see(w, 'Show 5 more')
  expect(await w.run('document.querySelectorAll(".change").length')).toBe(45)
  const f = { site: 's1', state: 'poor', found: day(-9), gone: day(-1) }
  const s = await open('site-check', { sites: [{ id: 's1', name: 'Donaudampfschifffahrt elektrizitäten hauptbetriebswerk bauunterbeamten gesellschaft', where: 'x' }, { id: 's2', name: 'B', where: 'y' }], finds: Array.from({ length: 33 }, (_, i) => ({ ...f, id: 'f' + i, title: 'T' + i })) }, { width: 340 })
  await s.run('pick("s1")')
  expect(await s.run('(() => { const b = document.querySelector("nav button"), r = document.createRange(); r.selectNodeContents(b); return new Set([...r.getClientRects()].map((c) => Math.round(c.top))).size })()')).toBe(1)
  await see(s, '33 fixed since')
  await see(s, 'Show 3 more')
  expect(await s.run('document.querySelectorAll(".find").length')).toBe(33)
  expect(await s.run('[nameOf("www.one.example/"), nameOf("https://www.one.example"), nameOf("~/work/shop/")]')).toEqual(['one.example', 'one.example', 'shop'])
})
test('meetings: "Say in the chat" stands there once', async () => {
  const a = await open('meetings', DATA.meetings as object)
  expect(await a.run('document.querySelectorAll("#left .ask").length')).toBe(1)
  expect(await a.text()).toContain('Sort my new notes')
})
test('a field the app does not know is said, not dropped without a word', async () => {
  const a = await open('meetings')
  expect(await a.run(`trial({ put: { meetings: [{ id: 'm', title: 'T', notes: 'n', mood: 'good' }] } })`)).toMatchObject({ took: 1, out: [expect.stringContaining('mood left out')] })
})
test('the Undo button stays in one line on a narrow page', async () => {
  const a = await open('paperwork', { papers: [{ ...PAPER, todo: 'Tell the landlord about the parking space behind the house' }] }, { width: 340 })
  await see(a, 'Done: Tell the landlord about the parking space behind the house')
  expect(await a.run('(() => { const b = document.querySelector(".toast button"), r = b.closest(".toast").getBoundingClientRect(); return [b.scrollHeight <= b.clientHeight, r.left >= 0 && r.right <= innerWidth] })()')).toEqual([true, true])
})
