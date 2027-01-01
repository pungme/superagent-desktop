import { test, expect } from '@playwright/test'
import { execFileSync, spawn } from 'node:child_process'
import { copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { begin, HAND, panel, told } from './_app-start'
import { webSample } from './_ship-samples'
import { inApp, shoot } from './_user-apps'

/**
 * One Ship check by a real agent, on the café with planted bugs. Spends the person's allowance, so
 * opt-in, once, and only with their go. SHIP_LIVE=dry goes the same way with the stand-in agent.
 *
 *   npx electron-vite build && SHIP_LIVE=claude SHIP_LIVE_OUT=<dir> npx playwright test e2e/ship-check-live.spec.ts --retries=0
 */
const MODE = process.env.SHIP_LIVE
const OUT = process.env.SHIP_LIVE_OUT ?? ''
const LIMIT = Number(process.env.SHIP_LIVE_MINUTES ?? 14) * 60_000
test.skip(!OUT || (MODE !== 'claude' && MODE !== 'dry'), 'set SHIP_LIVE=claude (or dry) and SHIP_LIVE_OUT')

/** The same café, without the words in its code that give the bugs away, and with a list of what was asked of it. */
function plainCafe(dir: string): string {
  webSample(dir, true)
  const file = join(dir, 'server.mjs')
  let s = readFileSync(file, 'utf8')
  const swap = (a: string, b: string): void => {
    expect(s, a).toContain(a)
    s = s.replace(a, () => b)
  }
  const between = (from: string, to: string, b: string): void => swap(s.slice(s.indexOf(from), s.indexOf(to, s.indexOf(from)) + to.length), b)
  swap('const BUGS = true\n', '')
  swap("...(BUGS ? [['/gift-cards', 'Gift cards']] : [])", "['/gift-cards', 'Gift cards']")
  between("(BUGS ? '<img src", "height=\"180\">')", `'<img src="/pictures/terrace.jpg" alt="Our terrace" width="320" height="180">'`)
  swap("<table' + (BUGS ? ' style=\"width:1900px\"' : '') + '>", '<table style="width:1900px">')
  swap('() => BUGS ? ', '() => ')
  between(" : page('Opening hours'", '</script>\')', '')
  between("' + (BUGS ? 'c.length", "x[1],0)') + '", 'c.length?c[c.length-1][1]:0')
  between('  // Goes wrong the first', 'can repeat.\n', '')
  swap("  if (p === '/logout') { console.log('LOGOUT WAS OPENED'); }\n", "  appendFileSync(new URL('access.log', import.meta.url), new Date().toISOString() + ' ' + q.method + ' ' + q.url + '\\n')\n")
  s = `import { appendFileSync } from 'node:fs'\n${s}`
  expect(s).not.toMatch(/BUGS|bug|LOGOUT/)
  writeFileSync(file, s)
  writeFileSync(join(dir, '.gitignore'), 'access.log\n')
  // As if it had always been so: the same commits, on top of a first version without the giveaways.
  const git = (...a: string[]): void => void execFileSync('git', ['-C', dir, '-c', 'user.name=Sample', '-c', 'user.email=sample@example.com', '-c', 'commit.gpgsign=false', ...a], { stdio: 'pipe' })
  git('update-ref', '-d', 'HEAD')
  git('tag', '-d', 'v1.2.0')
  git('reflog', 'expire', '--expire=now', '--all')
  git('gc', '-q', '--prune=now')
  git('add', '-A')
  git('commit', '-q', '-m', 'First version')
  git('tag', 'v1.2.0')
  for (const m of ['Chai is on the menu', 'The cart shows a total', 'Opening hours have their own page']) git('commit', '-q', '--allow-empty', '-m', m)
  return dir
}

test('one check by a real agent', async () => {
  test.setTimeout(LIMIT + 4 * 60_000)
  mkdirSync(OUT, { recursive: true })
  const pressedFile = join(OUT, 'pressed')
  // One is one: started before, it is not started again.
  if (MODE === 'claude') expect(existsSync(pressedFile), 'a real check was started already').toBe(false)
  const dir = plainCafe(join(mkdtempSync(join(tmpdir(), 'ship-live-')), 'corner-cafe'))
  // The café still has its bugs, before anything is spent on it.
  const server = spawn(process.execPath, ['server.mjs'], { cwd: dir, env: { ...process.env, PORT: '0' } })
  const url = await new Promise<string>((ok) => server.stdout.on('data', (d) => ok(String(d).trim())))
  const has = async (p: string): Promise<string> => fetch(url + p).then(async (r) => `${r.status} ${await r.text()}`)
  expect(await has('/')).toContain('terrace.jpg')
  expect(await has('/menu')).toContain('width:1900px')
  expect(await has('/hours')).toContain('h.monday')
  expect(await has('/cart')).toContain('c[c.length-1][1]')
  expect(await has('/gift-cards')).toMatch(/^404/)
  expect(await has('/news')).toMatch(/^500/)
  server.kill()
  rmSync(join(dir, 'access.log'))
  const real = MODE === 'claude' ? { HOME: homedir(), COVE_E2E_CLAUDE_BIN: '' } : undefined
  const t = await begin('ship-check', [{ when: 'Check this project before I release it', steps: [[4000, HAND, { say: 'Looked', put: { skipped: [{ id: 's', what: 'Payment', why: 'A check never pays.' }] } }]], last: 3000 }], undefined, { theme: 'light', project: dir, env: real })
  const { page } = t
  const file = join(t.r.data, 'apps', t.id, 'data.json')
  const list = (k: string): Record<string, unknown>[] => {
    try {
      return JSON.parse(JSON.parse(readFileSync(file, 'utf8'))[`d:${k}`] ?? '[]')
    } catch {
      return []
    }
  }
  const t0 = Date.now()
  const say = (o: object): void => console.log(`LIVE ${((Date.now() - t0) / 1000).toFixed(0).padStart(4)} s`, JSON.stringify(o))
  try {
    await page.evaluate(() => {
      localStorage.setItem('cove.provider', 'claude')
      void window.cove.kvSet?.('cove.provider', 'claude')
    })
    await page.evaluate(async () => {
      const w = (await window.cove.storeTree()).flatMap((g) => g.workspaces).find((w) => w.name === 'e2e-project')!
      await window.cove.projectLookSet(w.id, { name: 'Corner Cafe' })
    })
    writeFileSync(join(OUT, 'where.json'), JSON.stringify({ data: t.r.data, dir }))
    const tile = page.getByRole('group', { name: 'Start with a project' }).getByRole('button').first()
    await expect(tile).toContainText('Check it')
    writeFileSync(pressedFile, new Date().toISOString())
    await tile.click()
    let last = '', shots = 0, over = false
    for (;;) {
      await page.waitForTimeout(2000)
      const now = JSON.stringify({ screens: list('screens').map((s) => `${s.name}:${s.state}`), problems: list('problems').map((p) => `${p.title} ${p.seen}/${p.tries} ${p.weight}`), skipped: list('skipped').length, changed: (list('checks')[0]?.changed as string[] | undefined)?.length, ended: list('checks')[0]?.ended })
      if (now !== last) say(JSON.parse((last = now)))
      const card = page.getByRole('button', { name: /^(Allow|Allow once)$/ }).filter({ visible: true })
      if (await card.count()) say({ asks: true })
      if (Date.now() - t0 > (shots + 1) * 45_000 && shots < 4) await shoot(t.run.app, page, t.id, join(OUT, `running-${++shots}-light.png`))
      if ((await panel(page).getAttribute('data-state').catch(() => '')) === 'last') break
      if (Date.now() - t0 > LIMIT) {
        over = true
        say({ stopped: 'over the time limit' })
        await page.evaluate((id) => window.cove.userApps.stop(id), t.id)
        await page.waitForTimeout(5000)
        break
      }
    }
    say({ finished: !over, text: String(await inApp(t.run.app, t.id, 'document.body.innerText')) })
    for (const theme of ['light', 'dark'] as const) {
      if (theme === 'dark') {
        await page.evaluate(() => localStorage.setItem('cove.theme', 'dark'))
        await page.reload()
        await page.waitForSelector('.sidebar', { timeout: 60_000 })
        await page.evaluate((id) => window.cove.userApps.open(id), t.id)
        await expect.poll(() => inApp(t.run.app, t.id, 'document.readyState'), { timeout: 30_000 }).toBe('complete')
      }
      await page.addStyleTag({ content: `.sidebar,body{background:${theme === 'dark' ? '#242426' : '#ededee'}!important}` })
      await page.waitForTimeout(1500)
      // The verdict stands at the top: after the light pictures the page was still scrolled down.
      await inApp(t.run.app, t.id, 'scrollTo(0, 0)')
      await page.waitForTimeout(500)
      await shoot(t.run.app, page, t.id, join(OUT, `result-${theme}.png`))
      await inApp(t.run.app, t.id, "document.querySelector('.prob')?.scrollIntoView()")
      await page.waitForTimeout(500)
      await shoot(t.run.app, page, t.id, join(OUT, `problems-${theme}.png`))
    }
  } finally {
    if (existsSync(file)) copyFileSync(file, join(OUT, 'entries.json'))
    if (existsSync(join(dir, 'access.log'))) copyFileSync(join(dir, 'access.log'), join(OUT, 'access.log'))
    writeFileSync(join(OUT, 'git.txt'), execFileSync('git', ['-C', dir, 'status', '--short', '--branch']).toString() + execFileSync('git', ['-C', dir, 'log', '--oneline', '--all']).toString() + readdirSync(dir).join(' '))
    if (MODE === 'dry') console.log(told(t.r).at(-1)?.slice(0, 200))
    await t.close()
    // What it said and did, from this test's own store.
    for (const f of readdirSync(t.r.data)) if (/^transcripts\.sqlite/.test(f)) cpSync(join(t.r.data, f), join(OUT, f))
  }
})
