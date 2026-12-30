import { test, expect, _electron as electron, type Locator } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/**
 * Real data: the row under the message box is one quiet line (2026-12-21, "this is getting a lot
 * now can we clean it up somehow"): agent, model, one settings button that names the mode and what
 * is not at its default, and the meter. Measured in the Conductor, a chat and a split, wide and
 * narrow. COVE_PERF_DATA = a copy of the stores (cloned here), ROW_SHOTS = where pictures go,
 * ROW_PROJECT = the Conductor. ROW_BEFORE=1 with COVE_APP_OUT = an old build: pictures only.
 * Every agent CLI is a stand-in and HOME is empty, so no agent of the copy wakes.
 */
const DATA = process.env.COVE_PERF_DATA
const OUT = process.env.ROW_SHOTS
const BEFORE = !!process.env.ROW_BEFORE
const PROJECT = process.env.ROW_PROJECT ?? 'superagent'
const APP_OUT = process.env.COVE_APP_OUT ?? join(__dirname, '..', 'out')
const tag = BEFORE ? 'before' : 'after'

test.skip(!DATA || !OUT, 'set COVE_PERF_DATA and ROW_SHOTS')

const secret = Buffer.from('sk-ant-oat01-' + 'x'.repeat(40)).toString('base64')
function accounts(): string {
  const now = Date.now()
  const w = (label: string, percent: number): object => ({ label, percent, resetsAt: now + 9e6 })
  const a = (id: string, name: string): object => ({
    id,
    provider: 'claude',
    name,
    kind: 'token',
    addedAt: now,
    token: secret
  })
  return JSON.stringify({
    accounts: [a('claude:a', 'someone@example.com'), a('claude:b', 'person@example.com')],
    order: { claude: ['claude:a', 'claude:b', 'claude:login'] },
    defaults: { claude: 'claude:a' },
    usage: Object.fromEntries(
      ['claude:a', 'claude:b'].map((id) => [
        id,
        { at: now, windows: [w('5-hour', 12), w('Weekly', 51)] }
      ])
    ),
    limits: {},
    chats: {},
    picked: {},
    auth: {}
  })
}

/** The stand-in answers anything it is sent with one word and 210k tokens of context. */
const ANSWERS = `const say = (o) => console.log(JSON.stringify({ session_id: 's1', ...o }))
process.stdin.on('data', () => {
  say({ type: 'assistant', message: { id: 'm' + Date.now(), role: 'assistant', model: 'claude-opus-5-5', content: [{ type: 'text', text: 'Ok.' }], usage: { input_tokens: 4, cache_read_input_tokens: 210000, output_tokens: 2 } } })
  say({ type: 'result', subtype: 'success', is_error: false, usage: { input_tokens: 4, cache_read_input_tokens: 210000, output_tokens: 2 } })
})
setInterval(() => {}, 1000)`

for (const part of ['conductor', 'chats'] as const)
  test(`real data: one quiet line under the message box, ${part}`, async () => {
    test.skip(BEFORE && part === 'chats')
    test.setTimeout(150_000)
    const home = mkdtempSync(join(tmpdir(), 'cove-row-'))
    const fake = join(home, '.local', 'bin')
    const data = join(home, 'data')
    mkdirSync(fake, { recursive: true })
    mkdirSync(data)
    mkdirSync(OUT!, { recursive: true })
    for (const f of ['cove.db', 'transcripts.sqlite'])
      execFileSync('cp', ['-c', join(DATA!, f), join(data, f)])
    writeFileSync(join(data, 'accounts.json'), accounts())
    for (const bin of ['claude', 'codex', 'agy', 'gemini']) {
      writeFileSync(
        join(fake, bin),
        `#!${process.execPath}\nif (process.argv[2] === '--version') { console.log('2.1.332 (Claude Code)'); process.exit(0) }\n${ANSWERS}\n`
      )
      chmodSync(join(fake, bin), 0o755)
    }
    const entry = join(APP_OUT, 'main', 'quiet-launch.cjs')
    copyFileSync(join(__dirname, 'quiet-launch.cjs'), entry)
    const app = await electron.launch({
      args: [entry, '--use-mock-keychain', '--password-store=basic'],
      env: {
        ...process.env,
        HOME: home,
        PATH: `${fake}:${process.env.PATH}`,
        COVE_E2E_QUIET: '1',
        COVE_USER_DATA: data,
        COVE_E2E_CLAUDE_BIN: join(fake, 'claude'),
        COVE_E2E_AGY_BIN: join(fake, 'agy'),
        NODE_ENV: 'production'
      }
    })
    try {
      await app.evaluate(() => {
        globalThis.fetch = (async () => new Response('{}', { status: 404 })) as typeof fetch
      })
      const page = await app.firstWindow()
      await page.waitForLoadState('domcontentloaded')
      await page.evaluate(() => {
        localStorage.setItem('cove.onboarded', '1')
        localStorage.setItem('cove.connectionsOffered', '1')
      })
      const size = async (w: number, h: number): Promise<void> => {
        await app.evaluate(
          ({ BrowserWindow }, [ww, hh]) => BrowserWindow.getAllWindows()[0].setSize(ww, hh),
          [w, h] as const
        )
        await page.waitForTimeout(500)
      }
      await size(1900, 1000)
      await page.reload()
      await page.waitForSelector('.sidebar', { timeout: 60_000 })
      const shoot = async (name: string, chat: Locator): Promise<void> => {
        for (const theme of ['light', 'dark']) {
          await page.evaluate((t) => document.documentElement.setAttribute('data-theme', t), theme)
          await page.waitForTimeout(250)
          const b = (await chat.boundingBox())!
          const h = Math.min(b.height, 520)
          await page.screenshot({
            path: join(OUT!, `${tag}-${name}-${theme}.png`),
            clip: { x: b.x, y: b.y + b.height - h, width: b.width, height: h }
          })
        }
        await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'light'))
      }

      await page.evaluate(async (name) => {
        const has = async (): Promise<boolean> =>
          (await window.cove.storeTree()).flatMap((g) => g.workspaces).some((x) => x.name === name)
        if (await has()) return
        for (const sp of (await window.cove.spacesList()).spaces) {
          await window.cove.spacesSwitch(sp.id)
          if (await has()) return
        }
      }, PROJECT)
      // As the person has it: Routing Auto, Answers Obvious.
      await page.evaluate(async (name) => {
        const ws = (await window.cove.storeTree())
          .flatMap((g) => g.workspaces)
          .find((x) => x.name === name)!
        window.cove.conductorSetRouting(ws.id, 'auto')
        window.cove.conductorSelfAnswerSet(ws.id, true)
      }, PROJECT)
      await page
        .getByTestId('sidebar-conductor-row')
        .filter({ hasText: PROJECT })
        .first()
        .locator('.sidebar-conductor-name')
        .click()
      const main = page.locator('.easy-chat:visible').first()
      await expect(main.locator('textarea.easy-input')).toBeVisible({ timeout: 30_000 })
      await page.waitForTimeout(1500)
      // The copy comes with whatever the person had open: a page beside Main leaves it 440px, folded.
      const openTab = page.locator('[aria-label="Browser"].toolbar-btn.on:visible')
      if (await openTab.count()) {
        await openTab.first().click()
        await page.waitForTimeout(1000)
      }
      await shoot('conductor-wide', main)
      await page.screenshot({ path: join(OUT!, `${tag}-conductor-window.png`) })
      if (BEFORE) {
        await size(1200, 800)
        await main.locator('.easy-input-agent').click()
        await page.waitForTimeout(400)
        await shoot('conductor-narrow-open', main)
        return
      }

      /** One line, nothing cut or outside, whatever is shown. */
      const checkRow = async (chat: Locator, what: string): Promise<void> => {
        const r = await chat.locator('.easy-controls').evaluate((row) => {
          const box = row.getBoundingClientRect()
          const kids = ([...row.children] as HTMLElement[]).filter((c) => c.offsetWidth)
          const rects = kids.map((k) => k.getBoundingClientRect())
          const btn = row.querySelector<HTMLElement>('[data-testid=chat-settings-button]')
          return {
            width: Math.round(box.width),
            height: Math.round(box.height),
            middles: rects.map((b) => Math.round(b.top + b.height / 2)),
            right: Math.max(0, ...rects.map((b) => b.right)) - box.right,
            overlap: rects.some((b, i) => i > 0 && b.left < rects[i - 1].right - 0.5),
            cut: !!btn && btn.scrollWidth > btn.clientWidth + 1,
            text: kids.map((k) => k.innerText.replace(/\s+/g, ' ')).join(' | ')
          }
        })
        console.log(`ROW ${what}: ${JSON.stringify(r)}`)
        if (!r.middles.length) return // folded into the logo
        expect(Math.max(...r.middles) - Math.min(...r.middles)).toBeLessThanOrEqual(2)
        expect(r.right).toBeLessThanOrEqual(0)
        expect(r.overlap).toBe(false)
        expect(r.cut).toBe(false)
        expect(r.text).toContain('Full access')
      }
      if (part === 'chats') {
        // An agent opened in the Conductor: the same row.
        const all = page.locator('.easy-chat:visible')
        const card = page.locator('[data-testid="conductor-session"] .cr-open:visible').first()
        await card.click()
        await page.waitForTimeout(2000)
        const n0 = await all.count()
        for (let i = 0; i < n0; i++) await checkRow(all.nth(i), `agent opened, ${i + 1} of ${n0}`)
        for (const theme of ['light', 'dark']) {
          await page.evaluate((t) => document.documentElement.setAttribute('data-theme', t), theme)
          await page.waitForTimeout(250)
          await page.screenshot({ path: join(OUT!, `after-agent-opened-${theme}.png`) })
        }

        // An ordinary chat, with its memory meter once it has answered.
        const rows = page.locator(
          '.sidebar .sidebar-chat-row[data-split-chat]:visible, .sidebar .chat-tree-row[data-split-chat]:visible'
        )
        console.log('ROW chat rows:', await rows.count())
        // An ordinary one: no Conductor's own chat, and none with a pane beside it (narrow).
        await size(2200, 1000)
        const chat = page.locator('.easy-chat:visible').first()
        const mains = await page.evaluate(async () => {
          const ids = (await window.cove.conductorOverview()).map((r) => r.workspaceId)
          return Promise.all(ids.map(async (id) => (await window.cove.conductorGet(id))?.chatId))
        })
        const ids = await rows.evaluateAll((els) =>
          els.map((e) => (e as HTMLElement).dataset.splitChat ?? '')
        )
        const own = [...new Set(ids)].filter((id) => id && !mains.includes(id))
        let wide = false
        let opened = ''
        for (const id of own) {
          // By id: the list reorders as chats are opened.
          await rows
            .and(page.locator(`[data-split-chat="${id}"]`))
            .first()
            .click()
          await page.waitForTimeout(700)
          wide = (await chat.boundingBox())!.width > 930
          opened = id
          if (wide) break
        }
        expect(wide).toBe(true)
        const box = chat.locator('textarea.easy-input')
        await expect(box).toBeVisible({ timeout: 30_000 })
        await box.fill('hello')
        await box.press('Enter')
        await expect(chat.locator('.easy-ctx')).toBeVisible({ timeout: 30_000 })
        await expect(chat.locator('.easy-session-tokens')).toBeHidden()
        await checkRow(chat, 'chat')
        await shoot('chat-wide', chat)
        await chat.locator('.easy-ctx').hover()
        await page.waitForTimeout(300)
        await expect(chat.locator('.easy-ctx-tip')).toContainText('tokens in this chat so far')
        await shoot('chat-meter', chat)
        await chat.getByTestId('chat-settings-button').click()
        // Routing and Answers are a Conductor's only (and Browser a project's).
        await expect(chat.getByTestId('setting-until-done')).toBeVisible()
        await expect(chat.getByTestId('setting-mode')).toBeVisible()
        await expect(chat.getByTestId('setting-routing')).toHaveCount(0)
        await expect(chat.getByTestId('setting-answers')).toHaveCount(0)
        await shoot('chat-open', chat)
        // Until done: running, waiting for the person, stopped without progress. The states come from
        // main as they do in a run (e2e/until-done.spec.ts drives real ones).
        const until = chat.getByTestId('setting-until-done')
        await expect(until).toHaveAttribute('data-value', 'false')
        for (const [name, count, note] of [
          ['running', 3, ''],
          ['waiting', 3, 'Waiting for you: it asked you a question'],
          ['stopped', 7, 'Stopped, no progress: 3 tries in a row changed nothing']
        ] as const) {
          await app.evaluate(
            ({ BrowserWindow }, p) =>
              BrowserWindow.getAllWindows()[0].webContents.send('until-done:changed', {
                chatId: p.id,
                state: { on: true, count: p.count, startedAt: Date.now() - 72 * 60_000, note: p.note }
              }),
            { id: opened, count, note }
          )
          await expect(until).toContainText(`sent on ${count} of 50`)
          await shoot(`until-done-${name}`, chat)
        }
        await box.click()
        await expect(chat.getByTestId('chat-settings-panel')).toHaveCount(0)

        await size(1900, 1000)
        const beside = page.locator(`[data-split-chat="${mains.find(Boolean)}"]:visible`)
        await beside.first().click({ modifiers: ['Meta'] })
        await page.waitForTimeout(1500)
        const n = await all.count()
        for (let i = 0; i < n; i++) await checkRow(all.nth(i), `split ${i + 1} of ${n}`)
        expect(n).toBeGreaterThan(1)
        const left = all.first()
        await left.locator('.easy-input-agent').click()
        await left.getByTestId('chat-settings-button').click()
        await expect(left.getByTestId('chat-settings-panel')).toBeVisible()
        for (const theme of ['light', 'dark']) {
          await page.evaluate((t) => document.documentElement.setAttribute('data-theme', t), theme)
          await page.waitForTimeout(250)
          await page.screenshot({ path: join(OUT!, `after-split-${theme}.png`) })
        }
        return
      }
      await checkRow(main, 'conductor 1900')

      // The panel: all five in one place, the keyboard goes in and Esc comes back out.
      const button = main.getByTestId('chat-settings-button')
      const panel = main.getByTestId('chat-settings-panel')
      const inside = async (): Promise<void> => {
        const b = (await panel.boundingBox())!
        const width = await page.evaluate(() => innerWidth)
        expect(b.x).toBeGreaterThanOrEqual(0)
        expect(b.y).toBeGreaterThanOrEqual(0)
        expect(b.x + b.width).toBeLessThanOrEqual(width)
      }
      await button.click()
      await expect(panel.locator('.chat-setting')).toHaveCount(5)
      await inside()
      await shoot('conductor-wide-open', main)
      const keep = panel.getByTestId('setting-until-done')
      // A pick reaches the app: Routing in main's store, Mode in the app's own setting.
      const routing = panel.getByTestId('setting-routing')
      const stored = (): Promise<string | undefined> =>
        page.evaluate(async (name) => {
          const ws = (await window.cove.storeTree())
            .flatMap((g) => g.workspaces)
            .find((x) => x.name === name)!
          return (await window.cove.conductorGet(ws.id))?.routing
        }, PROJECT)
      await routing.getByRole('button', { name: 'Confirm' }).click()
      await expect.poll(stored).toBe('confirm')
      await expect(button).not.toContainText('Auto routing')
      await routing.getByRole('button', { name: 'Auto' }).click()
      await expect.poll(stored).toBe('auto')
      const modeRow = panel.getByTestId('setting-mode')
      await modeRow.getByRole('button', { name: 'Ask', exact: true }).click()
      await expect(button).toContainText('Asks first')
      expect(await page.evaluate(() => localStorage.getItem('cove.permissionMode'))).toBe('ask')
      await modeRow.getByRole('button', { name: 'Full', exact: true }).click()
      await expect(button).toContainText('Full access')
      /** The room a row keeps under its chosen line for a longer one (2026-12-30, "why a space here?"). */
      const gaps = (): Promise<number[]> =>
        panel.locator('.chat-setting-hints').evaluateAll((els) =>
          els.map((e) => Math.round(e.clientHeight - e.querySelector<HTMLElement>('.on')!.scrollHeight))
        )
      const height = async (): Promise<number> => (await panel.boundingBox())!.height
      console.log('ROW gaps, wide:', JSON.stringify(await gaps()))
      // Under one line of text in every row.
      expect(Math.max(...(await gaps()))).toBeLessThan(14)
      const onButton = keep.getByRole('button', { name: 'On', exact: true })
      const h0 = await height()
      await onButton.hover()
      await expect(keep.locator('.chat-setting-hints .on')).toContainText('within limits')
      expect(await height()).toBe(h0)
      await expect(keep.locator('.chat-setting-more')).toHaveCount(0)
      await onButton.click()
      await expect(keep).toHaveAttribute('data-value', 'true')
      // What On promises: it spots a step of the person's, it does not guard it.
      const more = keep.locator('.chat-setting-more')
      await expect(more).toContainText('can miss one')
      await expect(more).toContainText('It approves nothing: Mode and a Conductor’s Auto-allow decide what asks you first')
      await expect(more).toContainText('A merge or release it says is next does not stop it')
      const h1 = await height()
      await keep.getByRole('button', { name: 'Off', exact: true }).hover()
      expect(await height()).toBe(h1)
      await inside()
      await shoot('conductor-until-done-on', main)
      await page.keyboard.press('Escape')
      await expect(panel).toHaveCount(0)
      await expect(button).toBeFocused()
      await page.keyboard.press('Enter')
      await expect(panel.getByRole('button', { name: 'Full', exact: true })).toBeFocused()
      await page.keyboard.press('ArrowRight')
      await expect(panel.getByRole('button', { name: 'Ask', exact: true })).toBeFocused()
      // Arrows only move; nothing is picked until Return.
      await expect(panel.getByTestId('setting-mode')).toHaveAttribute(
        'data-value',
        'bypassPermissions'
      )
      await page.keyboard.press('Escape')
      await expect(button).toHaveAttribute('aria-label', /Until done/)
      // How wide Main is at a window width depends on the data (its agents' column, a pane), and under
      // 928px of chat the row folds into the logo. The narrowest window that still shows the row is
      // where room is short, so it is looked for, never assumed.
      const unfolded: number[] = []
      for (const w of [2200, 1800, 1700, 1650, 1600]) {
        await size(w, 1000)
        await checkRow(main, `conductor ${w}, four on`)
        if (await button.isVisible()) unfolded.push(w)
      }
      expect(unfolded.length, 'a window width at which Main shows its row').toBeGreaterThan(0)
      const tight = Math.min(...unfolded)

      // All five changed: what does not fit is counted, never cut or wrapped.
      await size(2200, 1000)
      await button.click()
      await panel.getByTestId('setting-browser').getByRole('button').nth(1).click()
      await button.click()
      await expect(panel).toHaveCount(0)
      await expect(button).toHaveAttribute('aria-label', /Auto routing, \w+/)
      await size(tight, 1000)
      await expect(button).toBeVisible()
      await checkRow(main, `conductor ${tight}, five on`)
      await shoot('conductor-five', main)
      // Something else lands in the row (worktrees, a dev server): the end gives way to "+N".
      await main.locator('.easy-controls').evaluate((row) => {
        const d = document.createElement('div')
        d.id = 'row-filler'
        d.style.cssText = 'flex: none; width: 260px; height: 24px'
        row.append(d)
      })
      await expect(button).toContainText(/\+[1-4]/)
      await expect(button).toBeVisible()
      await checkRow(main, `conductor ${tight}, five on, less room`)
      await shoot('conductor-five-less-room', main)
      await main.locator('#row-filler').evaluate((d) => d.remove())
      await expect(button).not.toContainText('+')

      // Narrow: folded into the logo, which carries no dot (the person, 2026-12-24); open, a list with Settings as one row.
      await size(1200, 800)
      await checkRow(main, 'conductor 1200')
      const logo = main.locator('.easy-input-agent')
      await expect(logo).toBeVisible()
      await expect(logo.getByTestId('settings-changed-dot')).toHaveCount(0)
      await shoot('conductor-narrow', main)
      await logo.click()
      await expect(button).toBeVisible()
      await page.waitForTimeout(400)
      await shoot('conductor-narrow-list', main)
      await button.click()
      await expect(panel.locator('.chat-setting')).toHaveCount(5)
      await inside()
      await shoot('conductor-narrow-open', main)
      await page.keyboard.press('Escape')
      await logo.click()
    } finally {
      await app.close()
    }
  })
