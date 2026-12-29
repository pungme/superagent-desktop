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
  /** What its agent hands in; `quiet`: before the page looks. */
  hand: (put: Put, quiet?: boolean) => Promise<void>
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
  }
  await go()
  return {
    page,
    run,
    go,
    hand: async (put, quiet) => {
      queue = [...queue, { id: `h${++n}`, say: `batch ${n}`, put }]
      if (quiet) return
      if (QUEUED) await run("dispatchEvent(new Event('sa-files', { cancelable: true }))")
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
test('2 a report being written over, and a letter, are left alone until the person leaves them', async () => {
  const a = await open('weekly-report', DATA['weekly-report'])
  await a.run("{ const e = document.querySelector('.story h2'); e.focus(); e.textContent = 'My own hea' }")
  await a.hand({ jots: [{ text: 'Came in' }] })
  expect(await a.run("document.querySelector('.story h2')?.textContent")).toBe('My own hea')
  await a.run('document.activeElement.blur()')
  await expect.poll(async () => names(await a.list('jots'))).toContain('Came in')
  expect((await a.list('reports'))[0].headline).toBe('My own hea')

  const b = await open('follow-ups', DATA['follow-ups'])
  await b.run("{ const e = document.querySelector('.draft'); e.focus(); e.value = 'Mine'; DB.people[0].draft = 'Mine'; save(); if (typeof typed !== 'undefined') typed = true }")
  await b.hand({ people: [{ id: 'p1', draft: 'The agent’s' }] })
  expect(await b.run("document.querySelector('.draft').value")).toBe('Mine')
  await b.run('document.activeElement.blur()')
  await expect.poll(() => b.run("document.querySelector('.draft').value")).toBe('The agent’s')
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
  expect(await a.text()).toContain('this app is full')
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
  await a.run("{ takeOut(superagent.data.get('last')); save(); superagent.data.remove('last'); redraw() }")
  expect((await a.list('meetings'))[0].sorted).toBe(false)
  expect(await a.text()).toContain('Sort my new notes')
})
test('minor: a copy without an agent does not send anybody to one', async () => {
  for (const app of Object.keys(HALF))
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
