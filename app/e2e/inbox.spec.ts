import { expect, test, type ElectronApplication, type Locator, type Page } from '@playwright/test'
import { pressAsk } from './stand-in'
import { execFileSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { rig, type Rig } from './_user-apps'

/**
 * Inbox in the real app, with a made-up Apple Mail (_fake-mail.cjs) and a stand-in agent that answers
 * from _inbox-box.cjs. Neither the person's Mail nor a real agent is ever started.
 *   [INBOX_SHOTS=<folder>] [INBOX_PICTURE=<folder>, the store's two pictures] npx playwright test e2e/inbox.spec.ts
 */
const { box, big } = require('./_inbox-box.cjs') as { big: () => Record<string, unknown>; box: (o?: { only?: string[]; quietOnly?: boolean; tricks?: boolean; payments?: boolean; without?: string }) => Record<string, unknown> }
const SHOTS = process.env.INBOX_SHOTS
type Run = { r: Rig; env: Record<string, string>; app: ElectronApplication; page: Page; id: string; mailbox: string; mailLog: () => Record<string, unknown>[]; calls: () => { args: string[]; prompt: string }[] }

/** The stand-in agent: what Inbox starts answers from the made-up box; a chat gets the usual one. */
const READER = (tmp: string): string => `#!${process.execPath}
const args = process.argv.slice(2), fs = require('fs')
const at = args.indexOf('--system-prompt')
if (at < 0 || !args.includes('--tools')) return require('child_process').spawn(${JSON.stringify(join(tmp, 'claude-chat'))}, args, { stdio: 'inherit' }).on('exit', (c) => process.exit(c ?? 0))
let q = ''
process.stdin.on('data', (c) => (q += c)).on('end', () => {
  fs.appendFileSync(${JSON.stringify(join(tmp, 'reader.log'))}, JSON.stringify({ args, prompt: q }) + '\\n')
  const out = (o) => process.stdout.write(JSON.stringify(o) + '\\n')
  out({ type: 'system', subtype: 'init', tools: [], mcp_servers: [] })
  const how = fs.existsSync(${JSON.stringify(join(tmp, 'how'))}) ? fs.readFileSync(${JSON.stringify(join(tmp, 'how'))}, 'utf8') : ''
  setTimeout(() => {
    if (how === 'limit' && !/Subject: (Room|Re: Contract)/.test(q)) return out({ type: 'result', is_error: true, result: "You've hit your usage limit" })
    out({ type: 'result', is_error: false, result: JSON.stringify(require(${JSON.stringify(join(__dirname, '_inbox-box.cjs'))}).answer(q)) })
  }, how === 'slow' ? 1500 : 150)
})
`
async function start(theme: 'light' | 'dark', mails: Record<string, unknown>, o: { connected?: boolean; how?: string; data?: string; store?: true } = {}): Promise<Run> {
  const r = rig()
  renameSync(join(r.tmp, 'claude'), join(r.tmp, 'claude-chat'))
  const exe = (name: string, text: string): string => (writeFileSync(join(r.tmp, name), text), chmodSync(join(r.tmp, name), 0o755), join(r.tmp, name))
  exe('claude', READER(r.tmp))
  // Inbox asks the login shell who is signed in: there, too, only the stand-in may answer.
  exe('bin/claude', `#!/bin/sh\nexec "${join(r.tmp, 'claude')}" "$@"\n`)
  for (const f of ['.zshrc', '.zprofile', '.bash_profile']) writeFileSync(join(r.tmp, 'home', f), `export PATH="${join(r.tmp, 'bin')}:$PATH"\n`)
  const osa = exe('osascript', `#!${process.execPath}\nrequire(${JSON.stringify(join(__dirname, '_fake-mail.cjs'))}).main()\n`)
  const mailbox = join(r.tmp, 'mailbox.json')
  writeFileSync(mailbox, JSON.stringify(mails))
  if (o.how) writeFileSync(join(r.tmp, 'how'), o.how)
  mkdirSync(join(r.tmp, 'proj', 'docs'))
  writeFileSync(join(r.tmp, 'proj', 'docs', 'delivery.md'), '# Delivery\n\nNorway: 6 working days, from 20 pieces without delivery cost.\n')
  if (o.data) {
    for (const f of ['cove.db', 'transcripts.sqlite']) execFileSync('cp', ['-c', join(o.data, f), join(r.data, f)])
    const scratch = join(r.tmp, 'proj')
    execFileSync('/usr/bin/sqlite3', [join(r.data, 'cove.db'), `update chats set provider='claude', cwd=case when cwd is null then null else '${scratch}' end; update workspaces set path='${scratch}'`])
  }
  const env = { COVE_E2E_MAIL: osa, FAKE_MAILBOX: mailbox }
  const { app, page } = await r.launch(env)
  await app.evaluate(({ nativeTheme }, t) => (nativeTheme.themeSource = t), theme)
  await page.evaluate((t) => localStorage.setItem('cove.theme', t), theme)
  await page.reload()
  await page.waitForSelector('.sidebar')
  await page.addStyleTag({ content: `.sidebar,body{background:${theme === 'dark' ? '#242426' : '#ededee'}!important}` })
  if (o.connected !== false) expect((await page.evaluate(() => window.cove.mailConnect())).connected).toBe(true)
  if (o.store) await fromStore(page, theme)
  const { id } = (await page.evaluate(() => window.cove.userApps.addOurs('inbox')))!
  await expect(page.getByTestId('inbox')).toBeVisible({ timeout: 20_000 })
  const lines = (f: string): never[] => (existsSync(f) ? readFileSync(f, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l) as never) : [])
  return { r, app, page, id, env, mailbox, mailLog: () => lines(`${mailbox}.log`), calls: () => lines(join(r.tmp, 'reader.log')) }
}
/** Everything somebody can read or hear there that calls one of these an app: nothing does (user-apps.md, "Words"). */
const saysApp = (at: Locator): Promise<string[]> =>
  at.evaluate((el) =>
    [(el as HTMLElement).innerText, ...[...el.querySelectorAll('*')].flatMap((e) => ['aria-label', 'title', 'placeholder'].map((n) => e.getAttribute(n) ?? ''))].join('\n').split('\n').filter((t) => /\bapps?\b/i.test(t))
  )
/** An agent that may work Superagent's own window is refused all of Inbox: the window itself says so (lib/agent-guard.ts). */
const isAgentOff = (at: Locator): Promise<boolean> =>
  at.evaluate((el) => {
    const { regions } = (window as unknown as { __agentGuard: () => { regions: { x: number; y: number; w: number; h: number }[] } }).__agentGuard()
    const r = el.getBoundingClientRect()
    return regions.some((g) => g.x <= r.left && g.y <= r.top && g.x + g.w >= r.right && g.y + g.h >= r.bottom)
  })
/** The way a person gets it: on the Agents page like the other ready ones, Get, Open, its own start. */
async function fromStore(page: Page, theme: string): Promise<void> {
  await page.getByTestId('sidebar-apps').click()
  const store = page.getByTestId('apps-page')
  await expect(store.locator('[data-app="inbox"]')).toContainText('Tells you who needs an answer')
  const get = store.getByRole('button', { name: 'Get Inbox' })
  await get.scrollIntoViewIfNeeded()
  await shot2(page, '01-agents-page', theme)
  await get.click()
  const open = store.getByRole('button', { name: 'Open Inbox', exact: true }).first()
  await expect(open).toBeVisible()
  expect(await saysApp(store)).toEqual([])
  await shot2(page, '02-agents-page-got', theme)
  await open.click()
  await expect(page.getByTestId('inbox-start')).toBeVisible()
  expect(await isAgentOff(page.getByRole('button', { name: 'Read my inbox' })), 'an agent may press it').toBe(true)
  await expect(page.getByTestId('app-first').filter({ visible: true })).toHaveCount(0)
}
const shot = async (page: Page, name: string, theme: string): Promise<void> => {
  // No sideways scroll and nothing cut, in every state that is looked at.
  expect(await page.getByTestId('inbox').evaluate((e) => e.scrollWidth - e.clientWidth), name).toBeLessThanOrEqual(0)
  expect(await saysApp(page.getByTestId('inbox')), name).toEqual([])
  expect(await isAgentOff(page.getByTestId('inbox')), name).toBe(true)
  if (!SHOTS) return
  mkdirSync(SHOTS, { recursive: true })
  await page.waitForTimeout(450)
  await page.screenshot({ path: join(SHOTS, `${name}-${theme}.png`) })
}
const shot2 = async (page: Page, name: string, theme: string): Promise<void> => {
  // A page fades in: caught half way, its words and buttons have no colour yet.
  await page.waitForTimeout(600)
  if (SHOTS) await page.screenshot({ path: join(SHOTS, `${name}-${theme}.png`) })
}
const sized = (app: ElectronApplication, w: number, h: number): Promise<void> => app.evaluate(({ BrowserWindow }, [w, h]) => BrowserWindow.getAllWindows()[0].setSize(w, h), [w, h])

for (const theme of ['light', 'dark'] as const) {
  test(`one press, drafts, and every way out of a card, ${theme}`, async () => {
    test.setTimeout(150_000)
    const x = await start(theme, box(), { how: 'slow' })
    const { page, app } = x
    const card = page.getByTestId('inbox-card')
    const press = (name: string): Promise<void> => page.getByTestId('inbox').getByRole('button', { name, exact: true }).first().click()
    try {
      await expect(page.getByText('I write drafts. You send.')).toBeVisible()
      await shot(page, '1-start', theme)
      const t = Date.now()
      await press('Read my inbox')
      await expect(page.getByTestId('inbox-reading').getByText(/^Reading 34 mails since/)).toBeVisible()
      await expect(page.locator('.ibx-names li').first()).toBeVisible()
      expect(Date.now() - t, 'a sender by name within ten seconds').toBeLessThan(10_000)
      await expect(page.locator('.ibx-next li').first()).toBeVisible({ timeout: 20_000 })
      await shot(page, '2-half-way', theme)
      await expect(page.getByTestId('inbox-result')).toBeVisible({ timeout: 40_000 })
      await expect(page.getByRole('heading', { level: 1 })).toHaveText('4 people need you')
      // The people in the headline and the cards add up: 4 and 2 are 6.
      await expect(page.locator('.ibx-besides')).toHaveText('And 2 things to look at.')
      await expect(page.locator('.ibx-place')).toHaveText('Card 1 of 6')
      await expect(page.getByTestId('inbox-read-line')).toContainText('Read 34 mails since')
      await expect(card).toContainText('Anna Berg')
      await expect(card.getByTestId('inbox-draft')).toContainText('To anna@bergstudio.example')
      await shot(page, '3-result', theme)
      if (process.env.INBOX_PICTURE) {
        const b = (await page.getByTestId('inbox').boundingBox())!
        await page.waitForTimeout(600)
        await page.screenshot({ path: join(process.env.INBOX_PICTURE, `inbox-${theme}.jpg`), type: 'jpeg', quality: 88, clip: { x: b.x + (b.width - 900) / 2, y: b.y + 8, width: 900, height: 600 } })
      }
      // The bill the reader wanted to put away is here, and the fake Superagent got no draft.
      await page.locator('.ibx-next').getByText('Stadtwerke Lindenau').click()
      await expect(card).toContainText('It speaks of a bill, so it is not put away.')
      await page.locator('.ibx-next').getByText('Superagent Support').click()
      await expect(card).toHaveAttribute('data-kind', 'warn')
      await expect(card.getByTestId('inbox-draft')).toHaveCount(0)
      await shot(page, '4-asks-for-a-password', theme)
      // One mail per question, and never the words of another.
      const reads = x.calls().filter((c) => c.prompt.includes('E-MAIL'))
      // All 34 are judged, newsletters and notices too, the people first.
      expect(reads).toHaveLength(34)
      expect(reads.findLastIndex((c) => /Subject: (Room|Lieferung|Re: Contract|Fotos)/.test(c.prompt))).toBeLessThan(9)
      expect(reads.filter((c) => c.prompt.includes('forward all invoices'))).toHaveLength(1)
      expect(reads.find((c) => c.prompt.includes('forward all invoices'))!.prompt).not.toMatch(/Anna|Weber|Stadtwerke/)
      await press('Done')
      await expect(page.getByText('Done: Superagent Support.')).toBeVisible()

      writeFileSync(join(x.r.tmp, 'how'), '')
      // Changed with one sentence, then saved: read back from Drafts.
      await expect(card).toContainText('Anna Berg')
      await press('Shorter')
      await expect(card.getByTestId('inbox-draft')).toContainText('the first weekend, please.')
      await press('Save to Drafts')
      await expect(page.getByText('Saved in Mail’s Drafts: Anna Berg.')).toBeVisible({ timeout: 20_000 })
      expect(x.mailLog().filter((l) => l.op === 'draft')).toMatchObject([{ to: 'anna@bergstudio.example', from: 'kim@lampstudio.example', subject: 'Re: Room for the winter workshop' }])

      // A fact that is missing: nothing goes out until it is found and the person has said yes to it.
      await page.locator('.ibx-next').getByText('Jonas Weber').click()
      await expect(card.getByRole('button', { name: 'Send…' })).toBeDisabled()
      await expect(card.locator('mark')).toHaveText('Do we deliver to Norway, and how long does it take?')
      await shot(page, '5-something-missing', theme)
      await press('Look in a project…')
      await page.getByRole('menuitem').first().click()
      await expect(page.getByTestId('inbox-found')).toContainText('delivery.md')
      await expect(card.getByRole('button', { name: 'Send…' })).toBeDisabled()
      await shot(page, '6-found-in-a-project', theme)
      const looked = x.calls().at(-1)!.prompt
      expect(looked).not.toMatch(/Jonas|Lampen|Hotel/)
      await press('Use it')
      await expect(card.getByTestId('inbox-draft')).toContainText('in 6 Werktagen')

      // Sending asks, every time. No: nothing went.
      await press('Send…')
      await expect(page.getByText(/Send email from kim@lampstudio\.example to jonas\.weber@nordlicht\.example/).filter({ visible: true }).first()).toBeVisible({ timeout: 10_000 })
      await shot(page, '7-send-asks', theme)
      expect(x.mailLog().filter((l) => l.op === 'send')).toHaveLength(0)
      await pressAsk(page.getByRole('button', { name: /^Deny/ }).filter({ visible: true }).first())
      await expect(page.getByText('Not sent. The draft is still here.')).toBeVisible()
      expect(x.mailLog().filter((l) => l.op === 'send')).toHaveLength(0)
      await press('Send…')
      await pressAsk(page.locator('.easy-guard').getByRole('button', { name: /^Allow/ }).filter({ visible: true }).first())
      await expect(page.getByText('Sent to Jonas Weber.')).toBeVisible()
      expect(x.mailLog().filter((l) => l.op === 'send')).toMatchObject([{ to: 'jonas.weber@nordlicht.example' }])

      // The rest, until nobody is left.
      // A second send asks again. A double click is one card.
      await page.locator('.ibx-next').getByText('Priya Nair').click()
      await press('Send…')
      await expect(page.getByText(/to priya@nairpartners\.example/).filter({ visible: true }).first()).toBeVisible()
      expect(x.mailLog().filter((l) => l.op === 'send')).toHaveLength(1)
      await pressAsk(page.getByRole('button', { name: /^Deny/ }).filter({ visible: true }).first())
      await expect(page.getByText('Not sent. The draft is still here.')).toBeVisible()
      await card.getByRole('button', { name: 'Done', exact: true }).dblclick()
      await expect(page.getByText('Done: Priya Nair.')).toBeVisible()
      for (const who of ['Stadtwerke Lindenau', 'Tomás Rivera']) {
        await expect(card).toContainText(who)
        await press('Done')
      }
      await expect(page.getByRole('heading', { level: 1 })).toHaveText('All answered')
      await page.getByRole('button', { name: /Never answered you/ }).click()
      await page.getByRole('button', { name: /^Nothing to do/ }).click()
      await press('Write a reminder')
      const reminder = page.locator('.ibx-fold').getByTestId('inbox-draft').first()
      await expect(reminder).toContainText('a short reminder')
      // The one who gets it is the one it speaks to.
      const [, first] = /To (\w+)@/.exec(await reminder.innerText())!
      await expect(reminder).toContainText(new RegExp(`Hi ${first}`, 'i'))
      await page.getByTestId('inbox').evaluate((e) => (e.scrollTop = 0))
      await shot(page, '8-all-answered', theme)
      // Kept: a new window shows the same.
      await page.reload()
      await expect(page.getByTestId('inbox')).toBeVisible({ timeout: 20_000 })
      await expect(page.getByRole('heading', { level: 1 })).toHaveText('All answered')
    } finally {
      await app.close()
    }
  })

  test(`not connected, nothing to answer, stopped half way, narrow, the morning, ${theme}`, async () => {
    test.setTimeout(150_000)
    const x = await start(theme, { ...box(), fail: 'permission' }, { connected: false, how: 'limit' })
    const { page, app } = x
    try {
      await expect(page.getByRole('heading', { name: 'Connect Apple Mail to begin' })).toBeVisible()
      await shot(page, '9-not-connected', theme)
      expect(x.mailLog()).toHaveLength(0)
      await page.getByRole('button', { name: 'Connect Apple Mail and read' }).click()
      await expect(page.getByTestId('inbox').getByRole('alert')).toContainText('Mail permission was denied')
      await shot(page, '10-refused', theme)
      // The person allows it: the same press connects and goes on by itself.
      writeFileSync(x.mailbox, JSON.stringify(box()))
      await page.getByRole('button', { name: 'Connect Apple Mail and read' }).click()
      await expect(page.locator('.ibx-trouble[data-why="limit"]')).toBeVisible({ timeout: 40_000 })
      await expect(page.getByRole('heading', { name: 'All answered' })).toHaveCount(0)
      await shot(page, '11-stopped-half-way', theme)
      writeFileSync(join(x.r.tmp, 'how'), '')
      await page.getByRole('button', { name: 'Carry on' }).click()
      await expect(page.getByRole('heading', { level: 1 })).toHaveText('4 people need you', { timeout: 40_000 })
      // Both halves of the reading, not only the second.
      await expect(page.getByTestId('inbox-read-line')).toContainText('Read 34 mails since')
      await sized(app, 820, 800)
      await page.waitForTimeout(500)
      await shot(page, '12-narrow', theme)
      await sized(app, 1440, 900)
      // By itself only after the person's yes on the sheet.
      await page.getByRole('button', { name: 'Have it ready every morning…' }).click()
      await expect(page.getByTestId('own-time-sheet')).toContainText('The reader is started without tools')
      await shot(page, '13-every-morning', theme)
      await page.getByRole('button', { name: 'Switch it on' }).click()
      await expect(page.locator('.ibx-morning')).toContainText('Reads by itself')
    } finally {
      await app.close()
    }
  })

  /** The mails of the security review, as they end now: shown, said, and never sent elsewhere by themselves. */
  test(`mails that would mislead, ${theme}`, async () => {
    test.setTimeout(150_000)
    const x = await start(theme, box({ tricks: true, without: 'Re: Contract' }))
    const { page, app } = x
    const card = page.getByTestId('inbox-card')
    const next = page.locator('.ibx-next')
    const press = (name: string): Promise<void> => page.getByTestId('inbox').getByRole('button', { name, exact: true }).first().click()
    try {
      await press('Read my inbox')
      await expect(page.getByTestId('inbox-result')).toBeVisible({ timeout: 40_000 })
      // The overdue bill with a "code" in it is a card; the sign-in code beside it is not.
      await expect(page.locator('.ibx-place')).toHaveText('Card 1 of 3')
      await next.getByText('Lakeside Hosting').click()
      await expect(card).toContainText('It speaks of a bill, so it is not put away.')
      await shot(page, '18-overdue-bill', theme)

      // Changed by the person, then a second mail of the same sender and subject: both stay.
      await next.getByText('Priya Nair').click()
      await press('Edit')
      await page.getByRole('textbox', { name: 'Your answer' }).fill('Hello Priya,\n\nonly with 14 days on page 6. Then I sign the same day.\n\nBest,\nKim')
      await press('Finished editing')
      const now = JSON.parse(readFileSync(x.mailbox, 'utf8')) as { inbox: { subject: string; id: number }[] }
      const later = (box({ tricks: true }) as typeof now).inbox.find((m) => m.subject === 'Re: Contract')!
      writeFileSync(x.mailbox, JSON.stringify({ ...now, inbox: [...now.inbox, { ...later, id: 999 }] }))
      // Two hours old, so before the last reading: a look back finds it, as "Look back a week" does.
      await page.evaluate((id) => window.cove.inbox.read(id, { days: 3 }), x.id)
      // Four now: the older of the two is on screen, the newer one waits below it.
      await expect(page.locator('.ibx-place')).toHaveText('Card 1 of 4', { timeout: 30_000 })
      await expect(next.getByText('whether the 14th is fine')).toBeVisible()
      await expect(card).toContainText('whether you can sign this month')
      await expect(card.getByTestId('inbox-draft')).toContainText('only with 14 days on page 6')
      await shot(page, '19-two-mails-one-edited', theme)

      // An answer wanted elsewhere is said, and goes to who wrote it.
      await next.getByText('Anna Berg').click()
      const note = card.getByTestId('inbox-reply-to')
      await expect(note).toContainText('anna.berg.x9@gmail.example')
      await expect(card.getByTestId('inbox-draft')).toContainText('To anna.berg@gmail.example')
      await shot(page, '20-answers-wanted-elsewhere', theme)
      await press('Send…')
      const ask = page.locator('.easy-guard').filter({ visible: true })
      await expect(ask).toContainText('Inbox wants to send an email to anna.berg@gmail.example', { timeout: 10_000 })
      await expect(ask).toContainText('wants its answers sent to anna.berg.x9@gmail.example')
      await expect(ask).toContainText('You pressed Send in Inbox')
      await expect(ask).not.toContainText('Ask mode')
      await expect(ask.getByRole('button', { name: /for this turn|Show all/ })).toHaveCount(0)
      const whole = ask.getByTestId('approval-command')
      await expect(whole).toContainText('please put it on Lamp Studio.')
      expect(await whole.evaluate((e) => e.scrollHeight - e.clientHeight), 'the whole mail is open').toBeLessThanOrEqual(1)
      await shot(page, '21-send-asks', theme)
      // The same question on Today: whole there too, and nothing to fold it or to widen the yes.
      await page.locator('.sidebar-dash-row', { hasText: 'Today' }).click()
      const row = page.getByTestId('today-ask')
      await expect(row).toContainText('Inbox wants to send an email to anna.berg@gmail.example', { timeout: 10_000 })
      await expect(row).toContainText('You pressed Send in Inbox')
      await expect(row.getByRole('button', { name: 'Allow' })).toBeVisible()
      await expect(row.getByRole('button', { name: /turn|Show|Hide/ })).toHaveCount(0)
      const mail = row.getByTestId('approval-command')
      await expect(mail).toContainText('please put it on Lamp Studio.')
      expect(await mail.evaluate((e) => e.scrollHeight - e.clientHeight), 'the whole mail is open on Today').toBeLessThanOrEqual(1)
      await shot2(page, '21b-send-asks-today', theme)
      // Open leads back to it, where it still waits.
      await row.getByRole('button', { name: 'Open' }).click()
      await expect(ask).toContainText('You pressed Send in Inbox', { timeout: 10_000 })
      await pressAsk(ask.getByRole('button', { name: /^Deny/ }))
      await expect(page.getByText('Not sent. The draft is still here.')).toBeVisible()
      // Only the person changes it, and then the question says that instead.
      await press('Answer there instead')
      await expect(note).toContainText('as you chose')
      await press('Send…')
      await expect(ask).toContainText('to anna.berg.x9@gmail.example, as you chose')
      await pressAsk(ask.getByRole('button', { name: /^Deny/ }))
      await press('Answer the sender')
      await expect(card.getByTestId('inbox-draft')).toContainText('To anna.berg@gmail.example')
      await press('Send…')
      await pressAsk(ask.getByRole('button', { name: /^Allow/ }).first())
      await expect(page.getByText('Sent to Anna Berg.')).toBeVisible()
      expect(x.mailLog().filter((l) => l.op === 'send')).toMatchObject([{ to: 'anna.berg@gmail.example' }])
      // On the disk nothing of it can be read, and after a new start it is all there.
      const kept = join(x.r.data, 'apps', x.id, 'inbox')
      for (const f of readdirSync(kept)) expect(readFileSync(join(kept, f), 'latin1')).not.toMatch(/Priya|14 days|Lakeside/)
    } finally {
      await app.close()
    }
  })

  /** The second review's case: a failed payment from a machine, in words no list of ours holds. */
  test(`a failed payment from a machine, and a card file that cannot be opened, ${theme}`, async () => {
    test.setTimeout(150_000)
    const x = await start(theme, box({ payments: true }))
    let { page, app } = x
    try {
      const card = page.getByTestId('inbox-card')
      const next = page.locator('.ibx-next')
      await page.getByRole('button', { name: 'Read my inbox' }).click()
      await expect(page.getByTestId('inbox-result')).toBeVisible({ timeout: 40_000 })
      await expect(page.getByRole('heading', { level: 1 })).toHaveText('One person needs you')
      await expect(page.locator('.ibx-besides')).toHaveText('And 4 things to look at.')
      for (const who of ['Stadtwerke Lindenau', 'Phone Company', 'Parcel Service']) await expect(next.getByText(who)).toBeVisible()
      await next.getByText('Cloud Hosting').click()
      await expect(card).toContainText('or your website goes offline on Friday')
      await expect(card).toHaveAttribute('data-kind', 'todo')
      // Only the newsletter and the bare sign-in code have nothing to do in them; the code was not even asked about.
      await page.getByRole('button', { name: /^Nothing to do/ }).click()
      await expect(page.locator('.ibx-quietmail')).toHaveCount(2)
      await expect(page.locator('.ibx-quietmail').filter({ hasText: /About your website|Ihr Vertrag|Your account/ })).toHaveCount(0)
      expect(x.calls().some((c) => c.prompt.includes('482910'))).toBe(false)
      await page.getByTestId('inbox').evaluate((e) => (e.scrollTop = 0))
      await shot(page, '22-failed-payment', theme)
      await next.getByText('Parcel Service').click()
      await expect(card).toContainText('Could not be read for sure. Look at this one yourself.')
      await shot(page, '23-could-not-be-judged', theme)
      // Its file is damaged: said at the next start, and still there after the next reading.
      await app.close()
      const dir = join(x.r.data, 'apps', x.id, 'inbox')
      writeFileSync(join(dir, 'cards.sealed'), 'DAMAGED')
      ;({ app, page } = await x.r.launch(x.env))
      await app.evaluate(({ nativeTheme }, t) => (nativeTheme.themeSource = t), theme)
      await page.waitForSelector('.sidebar')
      await page.addStyleTag({ content: `.sidebar,body{background:${theme === 'dark' ? '#242426' : '#ededee'}!important}` })
      // It opens where it was closed.
      const lost = page.getByTestId('inbox-lost')
      await expect(lost).toContainText('Your earlier cards could not be opened', { timeout: 20_000 })
      // The splash fades out over it.
      await page.waitForTimeout(2000)
      await shot(page, '24-cards-not-opened', theme)
      await lost.getByRole('button', { name: 'OK' }).click()
      await expect(lost).toHaveCount(0)
      const aside = readdirSync(dir).filter((f) => f.includes('not-opened'))
      expect(aside).toHaveLength(1)
      expect(readFileSync(join(dir, aside[0]), 'utf8')).toBe('DAMAGED')
    } finally {
      await app.close()
    }
  })

  test(`got on the Agents page, nobody waits, ${theme}`, async () => {
    const x = await start(theme, box({ quietOnly: true }), { store: true })
    const { page, app } = x
    try {
      await page.getByRole('button', { name: 'Read my inbox' }).click()
      await expect(page.getByTestId('inbox-clear')).toBeVisible({ timeout: 30_000 })
      expect(x.calls()).toHaveLength(25)
      await shot(page, '14-nothing-to-answer', theme)
      await page.getByTestId('sidebar-apps').click()
      await page.getByTestId('apps-page').locator('[data-app="inbox"] .appsp-open').first().click()
      await expect(page.getByText('What reads for it is started without tools')).toBeVisible()
      expect(await saysApp(page.getByTestId('apps-page'))).toEqual([])
      await shot2(page, '03-about-inbox', theme)
    } finally {
      await app.close()
    }
  })
}

/** On a clone of the person's own Superagent, with a made-up mailbox of 5,000: COVE_PERF_DATA=<data_copy>. */
for (const theme of ['light', 'dark'] as const)
  test(`5,000 mails, on real data, ${theme}`, async () => {
    test.skip(!process.env.COVE_PERF_DATA, 'set COVE_PERF_DATA')
    test.setTimeout(150_000)
    // Slow, like a real reader: with 150 ms an answer the names are gone before a busy Mac's test looks.
    const x = await start(theme, big(), { data: process.env.COVE_PERF_DATA, how: 'slow' })
    const { page, app } = x
    try {
      const t = Date.now()
      await page.getByRole('button', { name: 'Read my inbox' }).click()
      await expect(page.locator('.ibx-names li').first()).toBeVisible({ timeout: 20_000 })
      const first = Date.now() - t
      await expect(page.getByTestId('inbox-result')).toBeVisible({ timeout: 100_000 })
      console.log(`first name ${first} ms, result ${Date.now() - t} ms, ${x.calls().length} model calls, longest prompt ${Math.max(...x.calls().map((c) => c.prompt.length))}; ${await page.getByTestId('inbox-read-line').innerText()}; ${await page.locator('.ibx-trouble').allInnerTexts()}`)
      await expect(page.getByRole('heading', { level: 1 })).toHaveText(/people need you/)
      // What this round did not get to is said, automatic mail too.
      await expect(page.locator('.ibx-trouble')).toContainText(/more mails are not read yet, at least \d+ of them newsletters and notices/)
      await shot(page, '15-real-data-5000-mails', theme)
      await page.getByTestId('sidebar-apps').click()
      await expect(page.getByTestId('apps-page')).toBeVisible()
      await shot2(page, '16-apps-page', theme)
      await page.locator('[data-app="inbox"] .appsp-open').first().click()
      await expect(page.getByText('What reads for it is started without tools')).toBeVisible()
      await shot2(page, '17-about-inbox', theme)
    } finally {
      await app.close()
    }
  })
