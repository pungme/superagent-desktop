import { expect, test, type Locator, type Page } from '@playwright/test'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { shortUse } from '../src/shared/keys'
import { rig } from './_user-apps'
import { startDecisions } from './decisions-app'

/**
 * "allow should always be on the right" (2027-01-01): on every card the plain yes is the last button and the one
 * furthest right, also in a narrow chat (components/Answers.tsx). Made-up requests only; nothing is answered.
 * ALLOW_SHOTS=<dir> saves pictures, light and dark. ALLOW_BEFORE=1 only takes them (for an older build, COVE_APP_OUT).
 * With COVE_PERF_DATA also the Conductor's card, on a clone of real stores.
 */
const SHOTS = process.env.ALLOW_SHOTS
const BEFORE = !!process.env.ALLOW_BEFORE

/** The buttons of one row: what they say, in the order of the Tab key, and where the last one stands. */
async function yesIsRight(row: Locator, words: RegExp[], what: string): Promise<void> {
  const got = await row.evaluate((el) =>
    [...el.querySelectorAll('button')].filter((b) => b.offsetParent).map((b) => {
      const r = b.getBoundingClientRect()
      return { said: (b.textContent || b.getAttribute('aria-label') || '').trim(), right: r.right, bottom: r.bottom, edge: el.getBoundingClientRect().right }
    })
  )
  if (BEFORE) return
  console.log(what, got.map((b) => b.said).join(' | '))
  expect(got.length, what).toBe(words.length)
  words.forEach((w, i) => expect(got[i].said, what).toMatch(w))
  const yes = got[got.length - 1]
  for (const b of got) {
    expect(yes.right, `${what}: ${b.said}`).toBeGreaterThanOrEqual(b.right - 1)
    expect(yes.bottom, `${what}: ${b.said}`).toBeGreaterThanOrEqual(b.bottom - 3)
  }
  // At the edge of its card, not somewhere in the middle.
  expect(yes.edge - yes.right, what).toBeLessThanOrEqual(2)
}

test('every card of a chat, Today and the clean-up agent', async () => {
  test.setTimeout(180_000)
  const { app, page } = await rig().launch({ FAKE_MAP: '[]' })
  const send = (channel: string, a: unknown): Promise<void> =>
    app.evaluate(({ BrowserWindow }, [c, v]) => BrowserWindow.getAllWindows()[0].webContents.send(c as string, v), [channel, a] as const)
  const size = async (w: number): Promise<void> => {
    await app.evaluate(({ BrowserWindow }, w) => BrowserWindow.getAllWindows()[0].setSize(w, 860), w)
    await page.waitForTimeout(350)
  }
  const look = async (name: string, card: Locator): Promise<void> => {
    if (!SHOTS) return
    mkdirSync(SHOTS, { recursive: true })
    await page.waitForTimeout(900)
    for (const t of ['light', 'dark'] as const) {
      await app.evaluate(({ nativeTheme }, t) => (nativeTheme.themeSource = t), t)
      await page.emulateMedia({ colorScheme: t })
      await page.evaluate((t) => document.documentElement.setAttribute('data-theme', t), t)
      await page.waitForTimeout(350)
      await card.screenshot({ path: join(SHOTS, `${name}-${t}.png`) })
    }
  }
  try {
    const chat = await page.evaluate(async () => {
      const ws = (await window.cove.storeTree()).flatMap((g) => g.workspaces).find((w) => w.path.endsWith('/proj'))!.id
      return window.cove.chatCreate(ws)
    })
    await page.reload()
    await page.waitForSelector('.sidebar')
    await page.locator(`.sidebar [data-chat-id="${chat}"], .sidebar [data-root-chat-id="${chat}"]`).first().click()
    const uses = [{ key: 'made-up key', as: 'env' as const, env: 'API_KEY' }]
    const found = [{ argv: ['node', '/p/release.js'], path: '/usr/local/bin/node' }]
    // Cut short on the card ("why i cant allow here?", 2027-01-02): no yes yet, and the card says why.
    const long = ['/usr/bin/curl', '-q', '-sS', '--max-time', '20', '--variable', '%STRIPE_KEY', ...Array.from({ length: 40 }, (_, i) => `--data=line-${i}`)]
    const asks: [string, object, RegExp[]][] = [
      ['command', { toolName: 'Bash', kind: 'guardrail', preview: 'git push origin main' }, [/^Deny/, /^Allow for this turn$/, /^Allow\s*⌘/]],
      ['permission', { toolName: 'Bash', kind: 'permission', why: 'A made-up reason.', preview: 'npm run build' }, [/^Deny/, /^Allow\s*⌘/]],
      [
        'key',
        {
          toolName: 'mcp__cove-browser__run_with_key',
          kind: 'login',
          preview: 'Use the key “made-up key” in:\nnode /p/release.js\n\nRuns in /p',
          card: { note: 'n', says: 'Release the next version', always: 'Always note', hour: 'Hour note', short: shortUse(uses, found, '/p', { home: '/Users/x', code: true, always: 'script', hour: true }) }
        },
        [/^Deny$/, /^Always allow$/, /^Allow for 1 hour$/, /^Allow once$/]
      ],
      [
        'key-locked',
        {
          toolName: 'mcp__cove-browser__run_with_key',
          kind: 'login',
          preview: `Use the key “made-up key” in:\n${long.join(' ')}\n\nRuns in an empty folder`,
          card: { note: 'n', says: 'See which orders are open', always: 'Always note', hour: 'Hour note', short: shortUse([{ key: 'made-up key', as: 'env', env: 'STRIPE_KEY' }], [{ argv: long, path: long[0] }], null, { home: '/Users/x', code: false, always: 'program', hour: true }) }
        },
        [/^Deny$/, /^Always allow$/, /^Allow for 1 hour$/, /^Allow once$/]
      ],
      ['login', { toolName: 'mcp__cove-browser__sign_in', kind: 'login', preview: 'Sign in to acme.test with “Acme”' }, [/^Deny$/, /^Always for this project$/, /^Allow once$/]],
      ['browser', { toolName: 'Safari', kind: 'browser', preview: 'to read a page you are signed in to' }, [/^Stay here$/, /^Use Safari$/]],
      ['by-hand', { toolName: 'Safari', kind: 'handoff', preview: 'Solve the captcha on acme.test' }, [/^Skip$/, /^Open Safari$/, /^Done$/]]
    ]
    const card = page.locator('.easy-guard:visible')
    for (const [name, a, words] of asks) {
      await send('guardrail:ask', { requestId: name, workspaceId: 'w', sessionId: chat, ...a })
      await expect(card).toHaveCount(1)
      const row = card.locator('.perm-btns, .easy-guard-actions').last()
      await yesIsRight(row, words, name)
      await look(name, card)
      await size(760)
      await yesIsRight(row, words, `${name}, narrow`)
      if (name.startsWith('key') || name === 'command') await look(`${name}-narrow`, card)
      if (name.startsWith('key')) {
        // As narrow as the person's: two rows of two, each answer as wide as the others, Allow once still the last.
        await card.evaluate((el) => ((el as HTMLElement).style.width = '418px'))
        await page.waitForTimeout(350)
        await yesIsRight(row, words, `${name}, two rows`)
        if (!BEFORE) {
          const at = await row.locator('button').evaluateAll((l) => l.map((b) => b.getBoundingClientRect()).map((r) => [Math.round(r.width), Math.round(r.top)]))
          expect(new Set(at.map(([w]) => w)).size).toBe(1)
          expect([at[0][1], at[2][1]]).toEqual([at[1][1], at[3][1]])
        }
        await look(`${name}-two-rows`, card)
      }
      await size(1440)
      await send('guardrail:resolved', { requestId: name })
      await expect(card).toHaveCount(0)
    }

    const clean = page.getByTestId('cleanup-card')
    const why = { why: 'The disk is 92% full.', estimate: 'It could free about 6 GB.' }
    const item = { id: 'a', kind: 'folder', title: 'Old app pictures', what: 'Made by Supercut', detail: '~/Library/Caches/Supercut', bytes: 12e9 }
    for (const [type, more, words] of [
      ['choose', why, [/^Not now$/, /^Off$/, /^Ask me first$/, /^Automatic$/]],
      ['ask', why, [/^Skip$/, /^Start$/]],
      ['question', { items: [item] }, [/^Keep all$/, /^Delete selected$/]]
    ] as [string, object, RegExp[]][]) {
      await send('cleanup:changed', { mode: 'ask', running: false, card: { type, ...more } })
      await expect(clean).toBeVisible()
      await yesIsRight(clean.locator('.clean-card-row'), words, `clean-up, ${type}`)
      await look(`clean-up-${type}`, clean)
    }
    await send('cleanup:changed', { mode: 'ask', running: false, card: null })

    // Today: the requests of any other chat.
    await send('guardrail:ask', { requestId: 't', workspaceId: 'w', sessionId: chat, toolName: 'Bash', kind: 'permission', preview: 'npm run build' })
    await page.evaluate(() => window.dispatchEvent(new Event('cove:open-today')))
    const today = page.getByTestId('today-ask')
    await expect(today).toBeVisible()
    await yesIsRight(today.locator('.tr-acts'), [/^Open$/, /^Show command$/, /^Deny$/, /^Allow$/], 'Today')
    await look('today', today)
  } finally {
    await app.close()
  }
})

test('real data: the Conductor’s one card, for a command, a key and a login', async () => {
  test.skip(!process.env.COVE_PERF_DATA, 'set COVE_PERF_DATA')
  test.setTimeout(300_000)
  const d = await startDecisions({ data: process.env.COVE_PERF_DATA!, shots: SHOTS, project: process.env.DECISIONS_PROJECT, quiet: true })
  const { page } = d
  const [one, two] = d.agents
  const open = async (p: Page): Promise<Locator> => {
    const card = p.locator('[data-testid="conductor-escalations"]:visible')
    await expect(card).toBeVisible({ timeout: 30_000 })
    await p.waitForTimeout(900)
    return card
  }
  try {
    await d.keep(one, 'openrouter-dev', 'made-up-key-0011223344')
    await d.show(d.main)
    const gate = d.tool(one, 'permission_prompt', { tool_name: 'Bash', input: { command: 'git push origin shorter-checkout' } })
    let card = await open(page)
    await yesIsRight(card.locator('.perm-btns'), [/^Deny/, /^Auto-allow all$/, /^Allow\s*⌘/], 'the Conductor’s card, a command')
    await d.shoot('conductor-command')
    await card.getByTestId('approval-strip-deny').click()
    await gate
    const key = d.tool(two, 'run_with_key', { what_for: 'A test chat.', keys: [{ key: 'openrouter-dev', give_as: 'env', env_name: 'OPENROUTER_API_KEY' }], commands: [[process.execPath, d.chatScript, 'mia']] })
    card = await open(page)
    console.log('after the no:', (await card.innerText()).slice(0, 300))
    await expect(card.getByTestId('key-use')).toBeVisible({ timeout: 15_000 })
    await page.waitForTimeout(900)
    await yesIsRight(card.locator('.easy-guard-actions'), [/^Deny$/, /^Always allow$/, /^Allow for 1 hour$/, /^Allow once$/], 'the Conductor’s card, a key')
    await d.shoot('conductor-key')
    await card.getByTestId('key-use-deny').click()
    expect(await key).toContain('the person said no')
  } finally {
    await d.close()
  }
})
