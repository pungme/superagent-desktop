import { test, expect, _electron as electron } from '@playwright/test'
import { execFileSync } from 'child_process'
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'

/**
 * A picture that cannot be shown keeps its place in the decision card (2027-01-01): left out, the button that answers
 * jumped to where the person was about to click. Every frame from the card's first is measured. Made-up store and
 * pictures, stand-in agents. MISSING_SHOTS=<dir> takes pictures, light and dark.
 */
const SHOTS = process.env.MISSING_SHOTS
const OUT = process.env.COVE_APP_OUT ?? join(__dirname, '..', 'out')
const q = (s: string): string => `'${s.replace(/'/g, "''")}'`
const FAKE = `#!${process.execPath}
const [cmd, sub] = process.argv.slice(2)
if (cmd === '--version') console.log('2.1.314 (Claude Code)')
if (cmd === 'auth' && sub === 'status') console.log(JSON.stringify({ loggedIn: true, email: 'e2e@example.com', subscriptionType: 'max' }))
process.exit(0)
`
function picture(file: string, w: number, h: number, hue: number, title: string): void {
  const rows = Array.from({ length: Math.floor((h - w * 0.3) / (w * 0.16)) }, (_, i) => `<text x="${w * 0.1}" y="${w * 0.35 + i * w * 0.16}" font-size="${w * 0.05}" fill="#333">Row ${i + 1}</text>`).join('')
  writeFileSync(`${file}.svg`, `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" font-family="Helvetica"><rect width="${w}" height="${h}" fill="hsl(${hue},40%,93%)"/><text x="${w * 0.05}" y="${w * 0.13}" font-size="${w * 0.08}">${title}</text>${rows}</svg>`)
  execFileSync('/usr/bin/sips', ['-s', 'format', 'png', `${file}.svg`, '--out', file], { stdio: 'ignore' })
}

test('a picture that cannot be shown keeps its place and answers nothing', async () => {
  test.setTimeout(240_000)
  const [data, proj, home] = ['d', 'p', 'h'].map((x) => mkdtempSync(join(tmpdir(), `pics-${x}-`)))
  mkdirSync(join(home, '.claude'), { recursive: true })
  writeFileSync(join(home, '.claude.json'), '{}')
  const fake = join(home, 'claude')
  writeFileSync(fake, FAKE)
  chmodSync(fake, 0o755)
  const at = (n: string): string => join(proj, n)
  picture(at('a.png'), 1206, 2622, 210, 'Version A')
  picture(at('d.png'), 1206, 2622, 280, 'Version D')
  picture(at('before.png'), 1440, 900, 200, 'Before')
  picture(at('after.png'), 1440, 900, 20, 'After')
  writeFileSync(at('unreadable.png'), 'not a picture')
  const ABCD = ['A: Projects', 'B: Who asks first', 'C: Progress', 'D: The day in numbers'].map((label) => ({ label, hint: 'What it shows' }))
  const cases: [string, [string, string][], { question: string; options: { label: string; hint?: string }[] }][] = [
    ['Each option', [[ABCD[0].label, at('a.png')], ['B', at('gone.png')], ['C', at('unreadable.png')], [ABCD[3].label, at('d.png')]], { question: 'Which version?', options: ABCD }],
    ['Two sheets', [['All, dark', at('gone.png')], ['All, light', at('a.png')]], { question: 'Which sheet?', options: [{ label: 'Keep' }, { label: 'Change' }] }],
    ['Captions', [['1. Before', at('before.png')], ['2. After', at('after.png')]], { question: 'Which one goes in?', options: [{ label: '1. Take it' }, { label: '2. Wait' }] }],
    ['Web', [['Left', 'http://127.0.0.1:9/l.png'], ['Right', 'http://127.0.0.1:9/r.png']], { question: 'Which side?', options: [{ label: 'Left' }, { label: 'Right' }] }],
    ['Long', [], { question: 'A long one without pictures?', options: ABCD.map((o) => ({ ...o, hint: 'word after word '.repeat(70) })) }]
  ]
  copyFileSync(join(__dirname, 'quiet-launch.cjs'), join(OUT, 'main', 'quiet-launch.cjs'))
  const launch = (): ReturnType<typeof electron.launch> =>
    electron.launch({
      args: ['--force-device-scale-factor=2', '--use-mock-keychain', '--password-store=basic', join(OUT, 'main', 'quiet-launch.cjs')],
      env: { ...process.env, COVE_E2E_QUIET: '1', COVE_USER_DATA: data, COVE_E2E_PROJECT: proj, COVE_E2E_CLAUDE_BIN: fake, HOME: home, NODE_ENV: 'production' }
    })
  let app = await launch()
  try {
    let page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    const ids = await page.evaluate(async (names) => {
      const w = (await window.cove.storeTree()).flatMap((g) => g.workspaces).find((x) => x.name === 'e2e-project')!
      const made: string[] = []
      for (const title of names) {
        const id = await window.cove.chatCreate(w.id)
        await window.cove.chatUpdate(id, { title })
        made.push(id)
      }
      await window.cove.conductorEnable(w.id, made)
      return made
    }, cases.map((c) => c[0]))
    await page.waitForTimeout(500)
    await app.close()
    const now = Date.now()
    execFileSync('/usr/bin/sqlite3', [join(data, 'cove.db')], {
      input: cases
        .map(([, pics, ask], i) => {
          const text = pics.map(([a, s]) => `![${a}](${s})`).join('\n') + '\n\n```ask\n' + JSON.stringify(ask) + '\n```'
          const t = now - 90_000 + i * 1000
          return `INSERT INTO chat_events(chatId,seq,ts,kind,data) VALUES(${q(ids[i])},1,${t},'user',${q(JSON.stringify({ kind: 'user', text: 'go' }))}),(${q(ids[i])},2,${t + 500},'assistant',${q(JSON.stringify({ kind: 'assistant', text }))});`
        })
        .join('\n')
    })
    app = await launch()
    page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    await page.evaluate(() => {
      for (const k of ['cove.onboarded', 'cove.connectionsOffered']) localStorage.setItem(k, '1')
    })
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1440, 900))
    await page.reload()
    await page.waitForSelector('.sidebar', { timeout: 60_000 })
    // Where each answer stands in the card, in every frame, by question.
    await page.evaluate(() => {
      const seen: Record<string, string[]> = ((window as unknown as { __seen: unknown }).__seen = {}) as never
      const look = (): void => {
        const pane = document.querySelector('[data-testid="conductor-escalations"] .dec-pane')
        const name = pane?.querySelector('.easy-choices-q')?.textContent
        if (pane && name) {
          // From the pane itself: it glides in, and its own offsets count from elsewhere while it does.
          const from = pane.getBoundingClientRect()
          const spots = [...pane.querySelectorAll('.easy-choice')]
            .map((b) => b.getBoundingClientRect())
            .map((r) => [r.x - from.x, r.y - from.y + pane.scrollTop, r.width, r.height].map(Math.round).join(','))
            .join(' ')
          const l = (seen[name] ??= [])
          if (l.at(-1) !== spots) l.push(spots)
        }
        requestAnimationFrame(look)
      }
      look()
    })
    const places = (name: string): Promise<string[]> => page.evaluate((n) => (window as unknown as { __seen: Record<string, string[]> }).__seen[n], name)
    await page.getByTestId('sidebar-conductor-row').first().locator('.sidebar-conductor-name').click()
    const card = page.locator('[data-testid="conductor-escalations"]:visible')
    await expect(card).toBeVisible({ timeout: 30_000 })
    if (await page.getByTestId('decision-start').count()) await page.getByTestId('decision-start').click()
    const shoot = async (name: string): Promise<void> => {
      if (!SHOTS) return
      mkdirSync(SHOTS, { recursive: true })
      for (const d of ['dark', 'light'] as const) {
        await page.emulateMedia({ colorScheme: d })
        await page.evaluate((x) => document.documentElement.setAttribute('data-theme', x), d)
        await page.waitForTimeout(350)
        await page.screenshot({ path: join(SHOTS, `${name}-${d}.png`) })
      }
    }
    const missing = card.getByTestId('ask-image-missing')
    const asks = (text: string): Promise<void> => expect(card.locator('.easy-choices-q')).toHaveText(text, { timeout: 15_000 })
    const later = (): Promise<void> => page.getByTestId('decision-later').click()

    // One missing, one unreadable, each of them an option's own.
    await asks('Which version?')
    await page.waitForTimeout(3000)
    await shoot('1-each-option')
    expect(await places('Which version?')).toHaveLength(1)
    await expect(missing).toHaveCount(2)
    await expect(missing.first()).toHaveText('Picture not available')
    await expect(card.locator('.ask-img-frame.ready')).toHaveCount(2)
    const heights = await card.locator('.ask-img-frame').evaluateAll((l) => l.map((x) => (x as HTMLElement).offsetHeight))
    expect(new Set(heights).size).toBe(1)
    // A click there answers nothing; the other one still enlarges.
    await missing.first().click()
    await missing.last().click()
    await page.waitForTimeout(600)
    await asks('Which version?')
    await expect(card.getByTestId('decision-answered')).toHaveCount(0)
    await card.getByTestId('ask-image').first().click()
    await page.getByTestId('lightbox').getByRole('button', { name: 'Close' }).click()
    await asks('Which version?')
    // The file changes its shape, another one goes, while the card stands there: nothing moves.
    copyFileSync(at('before.png'), at('a.png'))
    rmSync(at('d.png'))
    await page.evaluate((id) => window.cove.chatUpdate(id, { title: 'Each option again' }), ids[0])
    await expect(card).toContainText('Each option again', { timeout: 30_000 })
    await page.waitForTimeout(1500)
    expect(await places('Which version?')).toHaveLength(1)

    await later()
    await asks('Which sheet?')
    await page.waitForTimeout(2000)
    await shoot('2-above')
    expect(await places('Which sheet?')).toHaveLength(1)
    await expect(missing).toHaveCount(1)

    await later()
    await asks('Which one goes in?')
    await page.waitForTimeout(2000)
    await shoot('3-other-captions')
    await expect(card.locator('.easy-choice-cell')).toHaveCount(0)
    await expect(card.locator('figcaption')).toHaveText(['1. Before', '2. After'])
    expect(await places('Which one goes in?')).toHaveLength(1)

    await later()
    await asks('Which side?')
    await page.waitForTimeout(800)
    await shoot('4-web')
    await expect(card.locator('.ask-img-frame')).toHaveCount(0)

    // As tall as the chat, and no picture: the empty chat's words do not show through.
    await later()
    await asks('A long one without pictures?')
    await page.waitForTimeout(800)
    await shoot('5-long')
    expect(await card.evaluate((el) => getComputedStyle(el).backgroundColor)).toMatch(/^rgb\(/)
  } finally {
    await app.close().catch(() => undefined)
    for (const d of [data, proj, home]) rmSync(d, { recursive: true, force: true })
  }
})
