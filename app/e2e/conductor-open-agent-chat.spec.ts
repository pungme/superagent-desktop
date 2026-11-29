import { test, expect, _electron as electron, type Page } from '@playwright/test'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { deflateSync } from 'node:zlib'

/**
 * An agent opened inside the Conductor is the agent's OWN chat (its mounted EasyChat, docked under
 * the header and the fleet strip), so everything a normal chat does works there. One check per
 * feature of a normal chat; SHOT=<folder> saves a picture of each, light and dark.
 */

/** A stand-in `claude`: logs what it is sent; "SLOW" never finishes, "TOOLS" runs a step, "ASK" offers choices. */
const FAKE = `#!${process.execPath}
const fs = require('fs')
const args = process.argv.slice(2)
const [cmd, sub] = args
if (cmd === '--version') { console.log('2.1.314 (Claude Code)'); process.exit(0) }
if (cmd === 'auth' && sub === 'status') { console.log(JSON.stringify({ loggedIn: true, email: 'e2e@example.com', subscriptionType: 'max' })); process.exit(0) }
if (cmd === 'mcp' || cmd === 'update') process.exit(0)
if (args.includes('text')) { console.log('Header'); process.exit(0) }
const out = (o) => process.stdout.write(JSON.stringify(o) + '\\n')
out({ type: 'system', subtype: 'init', session_id: 's-w', model: 'claude-opus-5-5', tools: [] })
let buf = ''
process.stdin.on('data', (c) => {
  buf += c
  let nl
  while ((nl = buf.indexOf('\\n')) >= 0) {
    const line = buf.slice(0, nl); buf = buf.slice(nl + 1)
    let msg; try { msg = JSON.parse(line) } catch { continue }
    if (msg.type !== 'user') continue
    const content = msg.message.content
    const text = typeof content === 'string' ? content : content.map((p) => p.text || (p.type === 'image' ? '[image]' : '')).join('')
    fs.appendFileSync(process.env.FAKE_LOG, text + '\\n---\\n')
    if (text.includes('SLOW')) continue
    if (text.includes('TOOLS')) {
      const steps = [['Bash', { command: 'ls shots', description: 'List the shots' }], ['Read', { file_path: '/p/46.png' }], ['Bash', { command: 'npm test' }], ['Read', { file_path: '/p/a.ts' }], ['Bash', { command: 'git status' }]]
      steps.forEach(([name, input], i) => {
        out({ type: 'assistant', message: { id: 'a' + Math.random(), role: 'assistant', model: 'claude-opus-5-5', content: [{ type: 'tool_use', id: 'tu' + i, name, input }] } })
        out({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'tu' + i, content: 'ok ' + i }] } })
      })
    }
    if (text.includes('RECEIPT')) {
      const steps = [['Bash', { command: 'ls' }], ['mcp__cove__conductor_spawn_session', { title: 'Pricing page', task: 'Start it' }], ['Read', { file_path: '/p/a.ts' }]]
      steps.forEach(([name, input], i) => {
        out({ type: 'assistant', message: { id: 'a' + Math.random(), role: 'assistant', model: 'claude-opus-5-5', content: [{ type: 'tool_use', id: 'tr' + i, name, input }] } })
        out({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'tr' + i, content: i === 1 ? 'Started "Pricing page" [agent:abc123]' : 'ok ' + i }] } })
      })
    }
    const reply = text.includes('ASK')
      ? 'Which one?\\n\\n\\u0060\\u0060\\u0060ask\\n{"question":"Which one?","multiple":false,"options":[{"label":"Left"},{"label":"Right"}]}\\n\\u0060\\u0060\\u0060'
      : 'Done: ' + (text.trim().split('\\n').pop() || '').slice(0, 40)
    out({ type: 'assistant', message: { id: 'a' + Math.random(), role: 'assistant', model: 'claude-opus-5-5', content: [{ type: 'text', text: reply }] } })
    out({ type: 'result', subtype: 'success', is_error: false, result: 'done' })
  }
})
`

/** A plain PNG of one colour. */
function png(w: number, h: number): Buffer {
  const crcTable = Array.from({ length: 256 }, (_, n) => {
    let c = n
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    return c >>> 0
  })
  const crc = (b: Buffer): number => {
    let c = 0xffffffff
    for (const x of b) c = crcTable[(c ^ x) & 0xff] ^ (c >>> 8)
    return (c ^ 0xffffffff) >>> 0
  }
  const chunk = (type: string, data: Buffer): Buffer => {
    const t = Buffer.from(type)
    const len = Buffer.alloc(4)
    len.writeUInt32BE(data.length)
    const c = Buffer.alloc(4)
    c.writeUInt32BE(crc(Buffer.concat([t, data])))
    return Buffer.concat([len, t, data, c])
  }
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(w, 0)
  ihdr.writeUInt32BE(h, 4)
  ihdr[8] = 8
  ihdr[9] = 2
  const row = Buffer.concat([Buffer.from([0]), Buffer.alloc(w * 3, 0x5b)])
  const raw = Buffer.concat(Array.from({ length: h }, () => row))
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0))
  ])
}

test('an opened agent is its real chat: every normal-chat feature works there', async () => {
  test.setTimeout(240_000)
  const data = mkdtempSync(join(tmpdir(), 'cove-oachat-data-'))
  const proj = mkdtempSync(join(tmpdir(), 'cove-oachat-proj-'))
  const fake = mkdtempSync(join(tmpdir(), 'cove-oachat-cli-'))
  const home = mkdtempSync(join(tmpdir(), 'cove-oachat-home-'))
  const log = join(fake, 'messages.log')
  writeFileSync(log, '')
  mkdirSync(join(home, '.claude'), { recursive: true })
  writeFileSync(join(home, '.claude', 'settings.json'), '{}')
  writeFileSync(join(home, '.claude.json'), '{}')
  writeFileSync(join(proj, 'README.md'), '# e2e\n')
  mkdirSync(join(proj, 'shots'))
  writeFileSync(join(proj, 'shots', 'header.png'), png(320, 120))
  writeFileSync(join(fake, 'claude'), FAKE)
  chmodSync(join(fake, 'claude'), 0o755)
  const urlFile = join(data, 'mcp-url.txt')
  const app = await electron.launch({
    args: [join(__dirname, '..', 'out', 'main', 'index.js')],
    env: {
      ...process.env,
      COVE_USER_DATA: data,
      COVE_E2E_PROJECT: proj,
      COVE_E2E_MCP_URL_FILE: urlFile,
      COVE_E2E_CLAUDE_BIN: join(fake, 'claude'),
      FAKE_LOG: log,
      HOME: home,
      NODE_ENV: 'production'
    }
  })
  const shot = async (page: Page, name: string): Promise<void> => {
    if (!process.env.SHOT) return
    mkdirSync(process.env.SHOT, { recursive: true })
    for (const dark of [false, true]) {
      await page.evaluate(
        (d) => document.documentElement.setAttribute('data-theme', d ? 'dark' : 'light'),
        dark
      )
      await page.waitForTimeout(200)
      await page.screenshot({
        path: join(process.env.SHOT, `openagent-chat-${name}-${dark ? 'dark' : 'light'}.png`)
      })
    }
    await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'light'))
  }
  try {
    const page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    await page.evaluate(() => {
      localStorage.setItem('cove.onboarded', '1')
      localStorage.setItem('cove.connectionsOffered', '1')
    })
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.reload()
    await page.waitForSelector('.sidebar', { timeout: 20_000 })
    await expect.poll(() => existsSync(urlFile)).toBe(true)
    const mcp = readFileSync(urlFile, 'utf8')
    // A second Claude account: an agent shows its Account pill only when it has a choice.
    await page.evaluate(
      (t) => window.cove.accountsAddClaude('Second account', t),
      'sk-ant-oat01-' + 'e2e'.repeat(12) + 'aaaaaa'
    )
    const shown = join(proj, 'shots', 'header.png')
    const attached = `data:image/png;base64,${png(40, 40).toString('base64')}`
    // Two agents; the first has a long conversation with pictures, markdown, a link and code.
    const made = await page.evaluate(
      async ({ shown, attached }) => {
        const tree = await window.cove.storeTree()
        const w = tree.flatMap((g) => g.workspaces).find((x) => x.name === 'e2e-project')!
        const a = await window.cove.chatCreate(w.id)
        await window.cove.chatUpdate(a, { title: 'WD-310 Fix the header' })
        const b = await window.cove.chatCreate(w.id)
        await window.cove.chatUpdate(b, { title: 'Pricing page' })
        const items: unknown[] = []
        for (let i = 0; i < 40; i++)
          items.push({
            kind: 'msg',
            msg: { id: `f${i}`, role: i % 2 ? 'assistant' : 'user', text: `Filler line ${i}` }
          })
        items.push(
          {
            kind: 'msg',
            msg: { id: 'u1', role: 'user', text: 'two shots', images: [attached, attached] }
          },
          {
            kind: 'msg',
            msg: {
              id: 'a1',
              role: 'assistant',
              text: `**The header**, as it is now:\n\n![the header](${shown})\n\nSee [the docs](https://example.test/docs) and \`npm test\`.\n\n- one\n- two`
            }
          }
        )
        window.cove.chatSave(a, JSON.stringify(items))
        await window.cove.conductorEnable(w.id, [a, b])
        return { ws: w.id, a, b }
      },
      { shown, attached }
    )
    await page.reload()
    await page.waitForSelector('.sidebar', { timeout: 20_000 })
    await page.getByTestId('sidebar-conductor-row').first().click()
    await expect(page.getByTestId('conductor-session')).toHaveCount(2, { timeout: 15_000 })
    await page.locator(`.cr[data-chat="${made.a}"] .cr-open`).click()

    const chat = page.getByTestId('agent-docked-chat')
    const input = chat.locator('textarea.easy-input')
    const done: string[] = []
    const check = async (name: string, fn: () => Promise<void>): Promise<void> => {
      await test.step(name, fn)
      done.push(name)
    }

    await check('the real chat is docked under the header, mounted once', async () => {
      await expect(chat).toBeVisible({ timeout: 15_000 })
      await expect(chat).toHaveAttribute('data-desk', made.a)
      await expect(page.locator(`[data-desk="${made.a}"]`)).toHaveCount(1)
      await expect(input).toHaveCount(1)
      await expect(page.locator('.cd-out')).toHaveCount(0)
      // The desk sits exactly on the slot (it follows the slide, then settles).
      await expect
        .poll(async () => {
          const s = (await page.getByTestId('agent-chat-slot').boundingBox())!
          const d = (await chat.boundingBox())!
          return Math.max(
            Math.abs(s.x - d.x),
            Math.abs(s.y - d.y),
            Math.abs(s.width - d.width),
            Math.abs(s.height - d.height)
          )
        })
        .toBeLessThan(1.5)
      const box = await chat.boundingBox()
      // The header and the strip stay above it.
      const head = await page.getByTestId('agent-header').boundingBox()
      expect(box!.y).toBeGreaterThan(head!.y + head!.height - 1)
      await expect(page.getByTestId('agent-fleet')).toBeVisible()
    })
    await shot(page, 'docked')

    await check('the Account pill is back in the opened agent and opens the menu', async () => {
      const row = page.locator('.cd-view:not(.cd-out)').getByTestId('conductor-inspector-account')
      await expect(row).toBeVisible()
      const pill = row.getByTestId('agent-account-pill')
      await expect(pill).toBeVisible()
      await pill.click()
      await expect(page.getByTestId('account-menu')).toBeVisible()
      await expect(page.getByTestId('account-best')).toBeVisible()
      await shot(page, 'account-menu')
      await page.getByTestId('account-menu').press('Escape')
      await expect(page.getByTestId('account-menu')).toHaveCount(0)
    })

    await check('markdown: bold, lists, inline code, links', async () => {
      await expect(chat.locator('strong', { hasText: 'The header' })).toBeVisible()
      await expect(chat.locator('li', { hasText: 'two' })).toBeVisible()
      await expect(chat.locator('code', { hasText: 'npm test' })).toBeVisible()
      await expect(chat.locator('a[href="https://example.test/docs"]')).toBeVisible()
    })

    await check('an image in a reply opens the viewer', async () => {
      await chat.locator('.md-img-thumb').first().click()
      const box = page.locator('.easy-lightbox')
      await expect(box.locator('img')).toBeVisible()
      await shot(page, 'image-viewer')
      // The viewer sits on the page, not inside the desk, so it covers the chat's "↓" button.
      expect(await box.evaluate((el) => el.parentElement === document.body)).toBe(true)
      await page.keyboard.press('Escape')
      await expect(box).toHaveCount(0)
    })

    await check('a picture you sent opens the viewer', async () => {
      await chat.locator('.easy-msg-images img').first().click()
      await expect(page.locator('.easy-lightbox img')).toBeVisible()
      await page.keyboard.press('Escape')
      await expect(page.locator('.easy-lightbox')).toHaveCount(0)
    })

    await check('copy on a reply', async () => {
      const reply = chat.locator('.easy-msg', { hasText: 'as it is now' }).first()
      await reply.hover()
      const copy = reply.locator('.easy-msg-copy')
      await copy.click()
      await expect(copy).toHaveText('Copied')
    })

    await check('scrolled up: the scroll-to-bottom button', async () => {
      await chat.locator('.easy-scroll').evaluate((el) => (el.scrollTop = 0))
      const down = chat.locator('.easy-scrolldown')
      await expect(down).toBeVisible()
      await down.click()
      await expect
        .poll(() =>
          chat
            .locator('.easy-scroll')
            .evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight)
        )
        .toBeLessThan(40)
    })

    await check('the composer: model/agent pill, attach, dictation', async () => {
      await expect(chat.locator('.easy-input-agent')).toBeVisible()
      await expect(chat.locator('.easy-attach').first()).toBeVisible()
      await expect(chat.locator('.easy-mic')).toBeVisible()
    })

    await check('typing goes to this agent, not to the Conductor', async () => {
      await input.click()
      await page.keyboard.type('Hello from the opened agent')
      await expect(input).toHaveValue('Hello from the opened agent')
      const mainInput = page.locator(
        `[data-desk]:not([data-desk="${made.a}"]) textarea.easy-input:visible`
      )
      await expect(mainInput.first()).toHaveValue('')
      await page.keyboard.press('Enter')
      await expect.poll(() => readFileSync(log, 'utf8')).toContain('Hello from the opened agent')
      await expect(
        chat.locator('.easy-msg', { hasText: 'Done: Hello from the opened' })
      ).toBeVisible({
        timeout: 15_000
      })
    })

    await check('pasting a picture attaches it', async () => {
      await input.click()
      await input.evaluate(async (el, b64) => {
        const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))
        const dt = new DataTransfer()
        dt.items.add(new File([bytes], 'pasted.png', { type: 'image/png' }))
        el.dispatchEvent(
          new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true })
        )
      }, png(24, 24).toString('base64'))
      await expect(chat.locator('.easy-attachment img')).toHaveCount(1, { timeout: 5000 })
      await shot(page, 'attachment')
      await page.keyboard.type('With a picture')
      await page.keyboard.press('Enter')
      await expect.poll(() => readFileSync(log, 'utf8')).toContain('[image]')
      await expect(chat.locator('.easy-attachment')).toHaveCount(0)
    })

    await check('tool steps are grouped: one collapsed "N steps" line that expands', async () => {
      await input.fill('TOOLS please')
      await input.press('Enter')
      const toggle = chat.locator('.easy-tools-toggle').last()
      await expect(toggle).toBeVisible({ timeout: 15_000 })
      await expect(chat.locator('.easy-msg', { hasText: 'Done: TOOLS please' })).toBeVisible({
        timeout: 15_000
      })
      // Collapsed: one line, the count and what they were, no row per step.
      await expect(toggle).toHaveAttribute('aria-expanded', 'false')
      await expect(toggle.locator('.easy-tools-count')).toContainText('5 steps')
      await expect(toggle.locator('.easy-tools-summary')).toContainText('×3')
      await expect(toggle.locator('.easy-tools-summary')).toContainText('×2')
      const group = chat.locator('.easy-toolgroup').last()
      await expect(group.locator('.easy-toollist')).toHaveCount(0)
      await shot(page, 'steps-collapsed')
      await toggle.click()
      await expect(toggle).toHaveAttribute('aria-expanded', 'true')
      await expect(group.locator('.easy-toollist .easy-toolrow')).toHaveCount(5)
      await shot(page, 'steps-open')
      await toggle.click()
      await expect(group.locator('.easy-toollist')).toHaveCount(0)
    })

    await check('an expanded step strip shows a routing receipt once, not twice', async () => {
      await input.fill('RECEIPT please')
      await input.press('Enter')
      await expect(chat.locator('.easy-msg', { hasText: 'Done: RECEIPT please' })).toBeVisible({
        timeout: 15_000
      })
      const group = chat.locator('.easy-toolgroup').last()
      await expect(group.getByTestId('receipt')).toHaveCount(1)
      await group.locator('.easy-tools-toggle').click()
      await expect(group.locator('.easy-toollist')).toBeVisible()
      // Still one "Started" receipt; the list holds only the other two steps.
      await expect(group.getByTestId('receipt')).toHaveCount(1)
      await expect(group.locator('.easy-toollist .easy-receipt')).toHaveCount(0)
      await expect(group.locator('.easy-toollist .easy-toolrow')).toHaveCount(2)
      await shot(page, 'receipt-open')
      await group.locator('.easy-tools-toggle').click()
    })

    await check('ask options: click one and it is sent', async () => {
      await input.fill('ASK me')
      await input.press('Enter')
      const pick = chat.locator('.easy-choice', { hasText: 'Right' })
      await expect(pick).toBeVisible({ timeout: 15_000 })
      await shot(page, 'ask')
      await pick.click()
      await expect.poll(() => readFileSync(log, 'utf8')).toMatch(/Right/)
    })

    await check('working: the stop button stops the turn', async () => {
      await input.fill('SLOW one')
      await input.press('Enter')
      const stop = chat.locator('.easy-stop')
      await expect(stop).toBeVisible({ timeout: 15_000 })
      await expect(
        page
          .locator(`.cr[data-chat="${made.a}"], [data-testid=fleet-chip][data-chat="${made.a}"]`)
          .first()
      ).toBeVisible()
      await shot(page, 'working')
      await stop.click()
      await expect(stop).toHaveCount(0, { timeout: 15_000 })
    })

    await check('an approval shows in the chat and is answered there', async () => {
      const asked = fetch(`${mcp}?ws=${made.ws}&chat=${made.a}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json, text/event-stream'
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'tools/call',
          params: {
            name: 'permission_prompt',
            arguments: { tool_name: 'Bash', input: { command: 'npm run build' } }
          }
        })
      }).then((r) => r.text())
      const card = chat.locator('.easy-guard')
      await expect(card).toBeVisible({ timeout: 15_000 })
      await expect(card).toContainText('npm run build')
      // The opened agent's own card says what it is about before Approve.
      await expect(card.getByTestId('guard-line')).toContainText('wants to run: npm run build')
      await shot(page, 'approval')
      await card.getByRole('button', { name: 'Approve once' }).click()
      expect(await asked).toContain('allow')
      await expect(card).toHaveCount(0)
    })

    await check(
      'switching agents keeps each chat mounted (its agent is not restarted)',
      async () => {
        await chat.evaluate((el) => (el.dataset.mark = 'kept'))
        await page
          .locator(`.cd-view:not(.cd-out) [data-testid=fleet-chip][data-chat="${made.b}"]`)
          .click()
        await expect(page.getByTestId('agent-docked-chat')).toHaveAttribute('data-desk', made.b, {
          timeout: 10_000
        })
        await page
          .locator(`.cd-view:not(.cd-out) [data-testid=fleet-chip][data-chat="${made.a}"]`)
          .click()
        await expect(page.getByTestId('agent-docked-chat')).toHaveAttribute('data-desk', made.a, {
          timeout: 10_000
        })
        await expect(page.getByTestId('agent-docked-chat')).toHaveAttribute('data-mark', 'kept')
      }
    )

    await check('back to the list: the docked chat goes away, Main stays', async () => {
      await page.locator('.cd-view:not(.cd-out)').getByTestId('conductor-inspector-back').click()
      await expect(page.getByTestId('agent-docked-chat')).toHaveCount(0)
      await expect(page.getByTestId('conductor-session')).toHaveCount(2)
    })

    console.log(`OPENAGENT parity: ${done.length} checks\n - ${done.join('\n - ')}`)
  } finally {
    await app.close()
    for (const d of [data, proj, fake, home]) rmSync(d, { recursive: true, force: true })
  }
})
