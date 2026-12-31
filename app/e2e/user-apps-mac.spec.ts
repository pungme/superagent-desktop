import { expect, test, type ElectronApplication } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { createServer } from 'node:net'
import { existsSync, mkdirSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { HARBOR, SHOEBOX } from './_mac-apps'
import { inApp, openFromPage, rig, shoot } from './_user-apps'

/**
 * Two made apps that use this Mac, in the real app: Shoebox reads one chosen folder in the macOS
 * fence; Harbor does too, and may ask to run a command. Connected from above the app, in Superagent's
 * own window. The question for a command needs a real press in the app's page: `press` hands one to that
 * page of this hidden test copy only (the person allowed it, 2026-12-30), never to the Mac.
 *
 * With COVE_PERF_DATA=<data_copy> on a clone of real data; MAC_SHOTS=<dir> keeps the pictures.
 */
const DATA = process.env.COVE_PERF_DATA
const SHOTS = process.env.MAC_SHOTS
test.skip(process.platform !== 'darwin', 'helpers run on a Mac')

const text = (app: ElectronApplication, id: string): Promise<string> => inApp(app, id, 'document.body.innerText') as Promise<string>
const press = async (app: ElectronApplication, id: string, sel: string): Promise<void> => {
  const at = (await inApp(app, id, `(() => { const r = document.querySelector(${JSON.stringify(sel)}).getBoundingClientRect(); return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) } })()`)) as { x: number; y: number }
  await app.evaluate(({ webContents }, { id, at }) => {
    const wc = webContents.getAllWebContents().find((w) => w.getURL().startsWith(`sa-app://${id}/`))!
    for (const type of ['mouseDown', 'mouseUp'] as const) wc.sendInputEvent({ type, ...at, button: 'left', clickCount: 1 })
  }, { id, at })
}
/** A port of this run's own, so that two runs on one Mac do not meet. */
const freePort = (): Promise<number> =>
  new Promise((ok, no) => {
    const s = createServer().once('error', no).listen(0, '127.0.0.1', () => {
      const { port } = s.address() as { port: number }
      s.close(() => ok(port))
    })
  })

test('Shoebox and Harbor', async () => {
  test.setTimeout(540_000)
  if (SHOTS) mkdirSync(SHOTS, { recursive: true })
  const r = rig()
  const home = realpathSync.native(join(r.tmp, 'home'))
  const scratch = join(r.tmp, 'proj')
  const db = (sql: string): string => execFileSync('/usr/bin/sqlite3', [join(r.data, 'cove.db'), sql], { encoding: 'utf8' })
  if (DATA) {
    for (const f of ['cove.db', 'transcripts.sqlite']) execFileSync('cp', ['-c', join(DATA, f), join(r.data, f)])
    // Every folder in the clone points at a scratch one.
    db(`update chats set provider='claude', cwd=case when cwd is null then null else '${scratch}' end; update workspaces set path='${scratch}'`)
  }
  // Made-up invoices and projects.
  const [invoices, code] = [join(home, 'Invoices'), join(home, 'Code')]
  mkdirSync(invoices)
  const per = [6, 9, 7, 8, 4, 6, 9, 5]
  per.forEach((n, i) => {
    for (let k = 0; k < n; k++) writeFileSync(join(invoices, `2026-${String(12 - i).padStart(2, '0')} ${['Power', 'Internet', 'Rent', 'Phone', 'Van', 'Paper', 'Water', 'Post', 'Bank'][k]}.pdf`), 'made up')
  })
  writeFileSync(join(home, 'secret.txt'), 'SECRET-MADE-UP')
  const git = (dir: string, ...a: string[]): void => void execFileSync('git', ['-C', dir, '-c', 'user.name=x', '-c', 'user.email=x@example.com', ...a], { stdio: 'ignore' })
  for (const [name, branch, n] of [['Bakery site', 'main', 5], ['Tide tables', 'new-map', 7], ['Recipe box', 'main', 2]] as const) {
    const d = join(code, name)
    mkdirSync(d, { recursive: true })
    git(d, 'init', '-q', '-b', branch)
    for (let i = 0; i < n; i++) git(d, 'commit', '-q', '--allow-empty', '-m', `Change ${i + 1}`)
    if (branch === 'new-map') for (const f of ['map.js', 'tides.csv']) writeFileSync(join(d, f), '')
  }

  const tool = join(home, 'Tools', 'tidy')
  mkdirSync(join(home, 'Tools'))
  symlinkSync('/usr/bin/true', tool)

  const PORT = await freePort()
  // In a file its server serves: an answer is this run's own, or it is somebody else's.
  const mark = randomUUID()
  const up = (): Promise<'nobody' | 'ours' | 'another'> =>
    fetch(`http://127.0.0.1:${PORT}/helpers/run.txt`).then(async (r) => ((await r.text()) === mark ? 'ours' : 'another'), () => 'nobody')
  const env = { HOME: home }
  let { app, page } = await r.launch(env)
  const ids: string[] = []
  for (const [name, files] of [['Shoebox', SHOEBOX], ['Harbor', HARBOR(PORT, join(invoices, '2026-12 Power.pdf'), tool, mark)]] as const) {
    writeFileSync(join(r.pages, `${name.toLowerCase()}.html`), files['index.html'])
    const m = await page.evaluate((n) => window.cove.userApps.make(`Make ${n} page:${n.toLowerCase()}`, 'claude'), name)
    ids.push(m!.id)
    await page.evaluate(([id, n]) => window.cove.userApps.rename(id, n), [m!.id, name])
    const dir = join(r.data, 'apps', m!.id, 'files')
    await expect.poll(() => existsSync(join(dir, 'index.html')), { timeout: 30_000 }).toBe(true)
    await page.waitForTimeout(1500)
    for (const [f, body] of Object.entries(files)) {
      mkdirSync(join(dir, f, '..'), { recursive: true })
      writeFileSync(join(dir, f), body)
    }
  }
  await app.close()
  db(`update user_apps set icon='book', color='green' where id='${ids[0]}'; update user_apps set icon='chart', color='teal' where id='${ids[1]}'`)
  ;({ app, page } = await r.launch(env))
  const pick = (dir: string): Promise<void> =>
    app.evaluate(({ dialog }, dir) => void (dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [dir] })) as never), dir)
  const [shoebox, harbor] = ids
  const ask = page.getByTestId('mac-ask')
  const button = page.locator('[data-testid=mac-button]:visible')
  const yes = async (): Promise<void> => {
    await expect(page.getByTestId('mac-yes')).toBeEnabled()
    await page.getByTestId('mac-yes').click()
    await expect(ask).toBeHidden()
  }
  const connect = async (): Promise<void> => {
    await expect(button).toContainText('Connect…')
    await button.click()
    await page.getByTestId('mac-connect').click()
    await expect(ask).toBeVisible()
  }
  const pic = async (id: string | null, name: string): Promise<void> => {
    if (!SHOTS) return
    await page.waitForTimeout(600)
    await shoot(app, page, id, join(SHOTS, `${name}.png`))
  }
  try {
    for (const t of ['light', 'dark'] as const) {
      await app.evaluate(({ nativeTheme }, t) => (nativeTheme.themeSource = t), t)
      await page.evaluate((t) => localStorage.setItem('cove.theme', t), t)
      await page.reload()
      await page.waitForSelector('.sidebar')
      await page.evaluate((d) => {
        const s = document.createElement('style')
        s.textContent = `.sidebar,body{background:${d ? '#26272e' : '#ececef'}!important}`
        document.head.appendChild(s)
      }, t === 'dark')

      /* --- Shoebox: one folder, in the fence --- */
      await openFromPage(page, shoebox)
      await expect.poll(() => text(app, shoebox), { timeout: 45_000 }).toContain('Choose the folder')
      // A click its own code makes is no press: no question.
      await inApp(app, shoebox, `window.last = ''; document.querySelector('#go').click()`)
      await expect.poll(() => inApp(app, shoebox, 'window.last')).toBe('not-connected')
      await expect(ask).toBeHidden()
      // Text cannot become code in this page, and it still has no internet.
      expect(await inApp(app, shoebox, `(() => { const s = document.createElement('script'); s.textContent = 'window.__got = 1'; document.body.append(s); document.body.insertAdjacentHTML('beforeend', '<img src=x onerror="window.__got = 2">'); return new Promise((r) => setTimeout(() => { document.querySelector('img').remove(); r(window.__got ?? 'nothing') }, 300)) })()`)).toBe('nothing')
      expect(await inApp(app, shoebox, `fetch('http://127.0.0.1:${PORT}/').then(() => 'reached', () => 'stopped')`)).toBe('stopped')

      await connect()
      await expect(ask).toContainText('Let the agent “Shoebox” use this on your Mac?')
      await expect(page.getByTestId('mac-yes')).toBeDisabled()
      await pic(null, `1-shoebox-question-${t}`)
      await pick(invoices)
      await page.getByTestId('mac-folder').click()
      await expect(ask).toContainText('Read the folder Invoices')
      await expect(ask).toContainText('also passwords and keys kept in it')
      await pic(null, `2-shoebox-folder-chosen-${t}`)
      await yes()
      // The page looks again by itself.
      await expect.poll(() => text(app, shoebox), { timeout: 45_000 }).toContain('54 invoices, by month')
      // What the helper tried besides: a file next to the folder, a new file, a socket.
      expect(await inApp(app, shoebox, 'JSON.stringify(window.tried)')).toBe('[]')
      expect(readdirSync(invoices)).toHaveLength(54)
      await expect(button).toContainText('1 connection')
      await pic(shoebox, `3-shoebox-${t}`)

      /* --- Harbor: the same, and a command --- */
      await openFromPage(page, harbor)
      await expect.poll(() => text(app, harbor), { timeout: 45_000 }).toContain('Connect it to begin')
      await connect()
      await expect(ask).toContainText('Always asks')
      await pick(code)
      await page.getByTestId('mac-folder').click()
      await expect(ask).toContainText('Read the folder Code')
      await pic(null, `4-harbor-question-${t}`)
      await page.getByText('Show details').click()
      await expect(ask).toContainText('helpers/start.sh')
      await pic(null, `5-harbor-details-${t}`)
      await yes()
      await expect.poll(() => text(app, harbor), { timeout: 45_000 }).toMatch(/Unsaved[\s\S]*Tide tables/)
      // Connected, and still: its code alone cannot get the command asked for, let alone run.
      await inApp(app, harbor, `window.last = ''; document.querySelector('#start').click()`)
      await expect.poll(() => inApp(app, harbor, 'window.last')).toBe('not-connected')
      await expect(ask).toBeHidden()
      await pic(harbor, `6-harbor-${t}`)
      // A press: the exact command, and a no runs nothing.
      expect(await up()).toBe('nobody')
      await press(app, harbor, '#start')
      await expect(page.getByTestId('mac-command')).toHaveText('/bin/sh helpers/start.sh tide-tables')
      await expect(ask).toContainText('full access to your Mac')
      await expect(page.getByTestId('mac-later')).toHaveText('Files outside this copy that the command or its scripts open can still change after your yes.')
      await expect(page.getByTestId('mac-yes')).toBeEnabled()
      await pic(null, `10-harbor-command-${t}`)
      // What its script holds, closed until wanted.
      const script = ask.getByTestId('mac-file')
      await expect(script.locator('pre')).toBeHidden()
      await script.locator('summary').click()
      await expect(script.locator('pre')).toHaveText(HARBOR(PORT, '', '', '')['helpers/start.sh'])
      await pic(null, `10b-harbor-command-script-${t}`)
      await page.getByTestId('mac-no').click()
      await expect.poll(() => inApp(app, harbor, 'window.last')).toBe('refused')
      expect(await up()).toBe('nobody')
      await page.waitForTimeout(3100)
      // A long command: no yes before its end was on the screen, and a clicking hand does not get one either.
      await press(app, harbor, '#report')
      await expect(ask).toContainText('run this command?')
      await page.waitForTimeout(900)
      await expect(page.getByTestId('mac-yes')).toHaveAttribute('aria-disabled', 'true')
      await expect(ask).toContainText('Scroll down to read all of it first')
      await pic(null, `10c-harbor-long-command-${t}`)
      // Every letter stands where it is in the command, also those of a language written from the right.
      const order = await page.getByTestId('mac-command').evaluate((el) => {
        const n = el.firstChild as Text
        const at = [...n.data.slice(0, 60)].map((_, i) => {
          const r = document.createRange()
          r.setStart(n, i)
          r.setEnd(n, i + 1)
          const b = r.getBoundingClientRect()
          return [Math.round(b.top), b.left]
        })
        return at.every(([y, x], i) => !i || y > at[i - 1][0] + 4 || x >= at[i - 1][1] - 0.5)
      })
      expect(order).toBe(true)
      await page.getByTestId('mac-scroll').evaluate((e) => e.scrollTo(0, e.scrollHeight))
      await expect(page.getByTestId('mac-yes')).toHaveAttribute('aria-disabled', 'false')
      await expect(page.getByTestId('mac-outside')).toContainText('Invoices/2026-12 Power.pdf')
      await expect(page.getByTestId('mac-outside')).toContainText('can still change after your yes')
      await pic(null, `10d-harbor-long-command-end-${t}`)
      await page.getByTestId('mac-no').click()
      await page.waitForTimeout(3100)
      // A link of the person's own, though it leads to the system's: named, and where it leads.
      await press(app, harbor, '#tidy')
      await expect(page.getByTestId('mac-outside')).toContainText(`${tool} → /usr/bin/true`)
      await expect(page.getByTestId('mac-installed')).toBeHidden()
      await expect(page.getByTestId('mac-yes')).toHaveAttribute('aria-disabled', 'false')
      await pic(null, `12-harbor-link-${t}`)
      if (SHOTS) {
        const size = (w: number, h: number): Promise<void> => app.evaluate(({ BrowserWindow }, [w, h]) => BrowserWindow.getAllWindows()[0].setSize(w, h), [w, h])
        await size(800, 600)
        await pic(null, `12-harbor-link-narrow-${t}`)
        await size(1440, 900)
        await page.waitForTimeout(600)
      }
      // Turned while the question is open: nothing runs.
      rmSync(tool)
      symlinkSync('/usr/bin/false', tool)
      await yes()
      await expect.poll(() => inApp(app, harbor, 'window.last')).toBe('stopped')
      rmSync(tool)
      symlinkSync('/usr/bin/true', tool)
      // An installed program is said calmly, and is no warning.
      await press(app, harbor, '#count')
      await expect(page.getByTestId('mac-installed')).toContainText('installed on your Mac')
      await expect(page.getByTestId('mac-outside')).toBeHidden()
      await pic(null, `13-harbor-installed-${t}`)
      await page.getByTestId('mac-no').click()
      await page.waitForTimeout(3100)
      // Somebody who keeps clicking: the wait starts again each time.
      await press(app, harbor, '#start')
      await expect(ask).toBeVisible()
      for (let i = 0; i < 5; i++) {
        await ask.locator('h2').click()
        await page.waitForTimeout(250)
        expect(await page.getByTestId('mac-yes').getAttribute('aria-disabled')).toBe('true')
      }
      await yes()
      await expect.poll(up, { timeout: 45_000 }).toBe('ours')
      await expect.poll(() => text(app, harbor)).toContain('Running on localhost')
      await pic(harbor, `11-harbor-running-${t}`)

      /* --- what it did, Settings, and taking it back --- */
      await button.click()
      await expect(page.getByTestId('mac-event').first()).toContainText('Ran a command')
      await expect(page.getByTestId('mac-panel')).toContainText('You said no')
      await pic(null, `7-harbor-what-it-did-${t}`)
      await page.getByRole('button', { name: 'What it may do' }).click()
      await pic(null, `8-harbor-what-it-may-do-${t}`)
      await page.getByTestId('mac-disconnect').click()
      // The server it started ends with it.
      await expect.poll(up, { timeout: 5000 }).toBe('nobody')
      await expect(page.getByTestId('mac-connect')).toBeVisible()
      await page.getByTestId('mac-panel').press('Escape')
      await expect(page.getByTestId('mac-panel')).toBeHidden()
      await expect(button).toContainText('Connect…')
      // Found by the quick search, which opens Settings at it.
      {
        await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.send('menu:command-palette'))
        await page.fill('.cmdk-input', 'your apps')
        await page.locator('.cmdk-section[data-section="Settings"] .cmdk-item', { hasText: 'Your agents' }).first().click()
        const list = page.getByTestId('mac-connections')
        await expect(list).toContainText('Reads the folder Invoices')
        await list.scrollIntoViewIfNeeded()
        await pic(null, `9-settings-${t}`)
        await list.getByRole('button', { name: 'Disconnect' }).click()
        await expect(list).toContainText('None is connected')
      }
    }
  } finally {
    await app.close()
    rmSync(r.tmp, { recursive: true, force: true })
  }
})
