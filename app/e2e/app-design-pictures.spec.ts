import { expect, test } from '@playwright/test'
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { rig } from './_user-apps'

/**
 * The way the design text (main/user-app-design.ts) tells an app's agent to look at its work, with the
 * real apps_check in a quiet app: example entries only in its copy, 380 and 1100 wide, light and dark,
 * and empty. Pictures of the pages in DESIGN_PAGES/<set>/<app>.html go to DESIGN_SHOTS. A page that keeps its
 * entries in a way of its own has <app>.json beside it: {data, draw}, the same entries in its shape.
 */
const PAGES = process.env.DESIGN_PAGES
const SHOTS = process.env.DESIGN_SHOTS
test.skip(!PAGES || !SHOTS, 'set DESIGN_PAGES and DESIGN_SHOTS')

// 18 December, 10:00, so that every picture of an app shows the same day.
const DAY = `const D=Date;window.Date=class extends D{constructor(...a){a.length?super(...a):super(2026,11,18,10)}static now(){return +new D(2026,11,18,10)}};`
const back = (n: number): string => {
  const d = new Date(2026, 11, 18 - n)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}
const days = (skip: number[], len = 34): string[] =>
  Array.from({ length: len }, (_, i) => i).filter((i) => !skip.includes(i)).map(back)
const spent = (
  [
    [17, 'Rent share for the cellar', 'home', 95], [17, 'Weekly market', 'food', 62.4], [15, 'Train to Ghent', 'move', 38], [14, 'Ramen', 'out', 31.5],
    [12, 'Weekly market', 'food', 71.2], [11, 'Cinema', 'fun', 24], [9, 'Reading lamp', 'home', 49], [8, 'Dinner with Ida', 'out', 58.6],
    [6, 'Weekly market', 'food', 66.1], [5, 'Bus pass', 'move', 29], [4, 'Concert tickets', 'fun', 84], [2, 'Coffee and cake', 'out', 14.8], [1, 'Groceries', 'food', 41.3], [0, 'Lunch', 'out', 12.5]
  ] as [number, string, string, number][]
).map(([n, what, cat, amount], i) => ({ id: `e${10 + i}`, what, cat, amount, day: back(n) }))
const ITEMS = (
  [
    ['Pea soup', '2 portions', 'leftovers', 106, '2026-12-10'], ['Salmon fillets', '4', 'fish', 80, '2026-12-28'], ['Sourdough', 'half a loaf', 'bread', 60, '2027-01-19'],
    ['Lasagne', '3 portions', 'ready', 50, '2027-01-28'], ['Chicken thighs', '6', 'poultry', 200, '2027-02-20'], ['Vanilla ice cream', '', 'ice', 10, '2027-02-08'],
    ['Raspberries', '500 g', 'fruit', 180, '2027-04-14'], ['Spinach', '1 bag', 'veg', 150, '2027-05-20'], ['Beef stew', '4 portions', 'leftovers', 8, '2027-03-10']
  ] as [string, string, string, number, string][]
).map(([name, qty, kind, n, useBy], i) => ({ id: `f${i}`, name, qty, kind, frozen: back(n), useBy }))
const DATA: Record<string, Record<string, unknown>> = {
  habits: {
    habits: [
      { id: 'a', name: 'Read 10 pages', days: days([0, 13, 14, 25]) },
      { id: 'b', name: 'Morning run', days: days([2, 4, 5, 9, 11, 12, 16, 18, 19, 23, 26, 30]) },
      { id: 'c', name: 'Drink water', days: days([6, 13, 20]) },
      { id: 'd', name: 'Practise Spanish', days: days([0, 1, 3, 7, 8, 10, 12, 15, 17, 22, 24, 28]) },
      { id: 'e', name: 'In bed by eleven', days: days([3, 5, 6, 12, 13, 19, 20, 21]) }
    ]
  },
  budget: { spent, limit: 900 },
  freezer: { items: ITEMS }
}
/** Our pages draw again with load(); the page a real agent made has its own names for the same. */
const DRAW = `typeof load==='function'?load():(items=superagent.data.get('items',[]),reset(),render());`

/** The tools of an app's own agent, which is running already: its address is in the stand-in's log. */
async function tools(log: string, id: string): Promise<(args: object) => Promise<{ text: string; png?: string }>> {
  const start = (): string[] | undefined =>
    readFileSync(log, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as { cwd?: string; args?: string[] })
      .findLast((l) => l.args?.includes('--mcp-config') && l.cwd?.includes(id))?.args
  await expect.poll(() => !!start(), { timeout: 20_000 }).toBe(true)
  const args = start()!
  const config = JSON.parse(readFileSync(args[args.indexOf('--mcp-config') + 1], 'utf8')) as { mcpServers: Record<string, { url: string }> }
  const { url } = Object.values(config.mcpServers)[0]
  return async (a) => {
    const answer = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'apps_check', arguments: a } })
    }).then((x) => x.text())
    const line = answer.split('\n').find((l) => l.startsWith('data:'))
    const { content } = (JSON.parse(line ? line.slice(5) : answer) as { result: { content: { type: string; text?: string; data?: string }[] } }).result
    return { text: content.find((c) => c.type === 'text')?.text ?? '', png: content.find((c) => c.type === 'image')?.data }
  }
}

test.describe.configure({ mode: 'parallel' })
for (const set of PAGES ? readdirSync(PAGES).filter((d) => !d.startsWith('.')).sort() : [])
  for (const name of Object.keys(DATA))
    test(`${name}, ${set}`, async () => {
      test.setTimeout(150_000)
      mkdirSync(SHOTS!, { recursive: true })
      const r = rig()
      const own = join(PAGES!, set, `${name}.json`)
      const { data, draw } = existsSync(own)
        ? (JSON.parse(readFileSync(own, 'utf8')) as { data: Record<string, unknown>; draw: string })
        : { data: DATA[name], draw: DRAW }
      copyFileSync(join(PAGES!, set, `${name}.html`), join(r.pages, `${name}.html`))
      const { app, page } = await r.launch()
      try {
        const { id } = (await page.evaluate((b) => window.cove.userApps.make(b), `${name} page:${name}`))!
        const empty = (): Promise<boolean | undefined> =>
          page.evaluate(async (id) => (await window.cove.userApps.list()).find((a) => a.id === id)?.empty, id)
        await expect.poll(empty, { timeout: 30_000 }).toBe(false)
        const check = await tools(r.log, id)
        const said: string[] = []
        for (const scheme of ['light', 'dark']) {
          // A page with a media query follows the system; one with light-dark() needs only the line the text gives.
          if (set === 'before') {
            // The window puts its own choice back on every change, so it starts again with this one.
            await page.evaluate((t) => localStorage.setItem('cove.theme', t), scheme)
            await page.reload()
            await page.waitForSelector('.sidebar')
            await expect.poll(() => app.evaluate(({ nativeTheme }) => nativeTheme.themeSource)).toBe(scheme)
          }
          for (const width of [380, 1100])
            for (const state of ['', '-empty']) {
              const fill = state ? '' : Object.entries(data).map(([k, v]) => `superagent.data.set(${JSON.stringify(k)},${JSON.stringify(v)});`).join('')
              const mode = set === 'before' ? '' : `document.documentElement.style.colorScheme='${scheme}';`
              const { text, png } = await check({
                width,
                height: width === 380 ? 820 : 760,
                run: `${DAY}${mode}${fill}${draw}await new Promise(r=>setTimeout(r,350));const small=[...document.querySelectorAll('button,input')].filter(e=>e.offsetParent&&e.type!=='checkbox'&&e.getBoundingClientRect().height<44).length;return {dark:matchMedia('(prefers-color-scheme:dark)').matches,sideways:document.documentElement.scrollWidth-innerWidth,small}`
              })
              const file = `${name}-${set}-${width === 380 ? 'narrow' : 'wide'}-${scheme}${state}`
              if (set === 'before') expect(text).toContain(`"dark":${scheme === 'dark'}`)
              said.push(`${file}: ${text.split('\n').slice(1).join(' ')}`)
              expect(png, `${file}: ${text}`).toBeTruthy()
              writeFileSync(join(SHOTS!, `${file}.png`), Buffer.from(png!, 'base64'))
            }
        }
        writeFileSync(join(SHOTS!, `${name}-${set}.txt`), said.join('\n') + '\n')
        // The narrowest and widest it is told to work at: nothing goes over the side.
        for (const width of set === 'before' ? [] : [320, 1400]) {
          const fill = Object.entries(data).map(([k, v]) => `superagent.data.set(${JSON.stringify(k)},${JSON.stringify(v)});`).join('')
          const { text } = await check({ width, run: `${DAY}${fill}${draw}return {over: Math.max(0, document.documentElement.scrollWidth - innerWidth)}` })
          expect(text).toContain('"over":0')
        }
        // None of the examples got into what the person keeps.
        expect((await check({ run: 'return superagent.data.keys().length' })).text).toContain('run returned: 0')
      } finally {
        await app.close()
      }
    })
