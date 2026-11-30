import { test, expect, _electron as electron } from '@playwright/test'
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

const OUT = process.env.ICON_SHOTS

/** A stand-in `claude` that takes a message and never finishes it: the agent stays "working". */
const FAKE = `#!${process.execPath}
const args = process.argv.slice(2)
const [cmd, sub] = args
if (cmd === '--version') { console.log('2.1.314 (Claude Code)'); process.exit(0) }
if (cmd === 'auth' && sub === 'status') { console.log(JSON.stringify({ loggedIn: true, email: 'e2e@example.com', subscriptionType: 'max' })); process.exit(0) }
if (cmd === 'mcp' || cmd === 'update') process.exit(0)
if (args.includes('text')) { console.log('Header'); process.exit(0) }
process.stdout.write(JSON.stringify({ type: 'system', subtype: 'init', session_id: 's-w', model: 'claude-opus-5-5', tools: [] }) + '\\n')
process.stdin.on('data', () => {})
setInterval(() => {}, 1000)
`

test.skip(!OUT, 'set ICON_SHOTS=<folder> to take the pictures')

const NAMES = [
  'superagent',
  'wepush',
  'mff-landingpage',
  'supercut',
  'a-very-long-project-name-that-keeps-going-and-going',
  'portal',
  'relay',
  'songpush-backend-main',
  'mail',
  'notify',
  'database',
  'uploads'
]

/** A 64x64 solid PNG, so one project has a real favicon. */
function png(): Buffer {
  const crc = (b: Buffer): number => {
    let c = ~0
    for (const x of b) {
      c ^= x
      for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1))
    }
    return ~c >>> 0
  }
  const chunk = (t: string, d: Buffer): Buffer => {
    const len = Buffer.alloc(4)
    len.writeUInt32BE(d.length)
    const td = Buffer.concat([Buffer.from(t), d])
    const c = Buffer.alloc(4)
    c.writeUInt32BE(crc(td))
    return Buffer.concat([len, td, c])
  }
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(64, 0)
  ihdr.writeUInt32BE(64, 4)
  ihdr[8] = 8
  ihdr[9] = 2
  const raw = Buffer.alloc(64 * (1 + 64 * 3))
  for (let y = 0; y < 64; y++)
    for (let x = 0; x < 64; x++) {
      const o = y * 193 + 1 + x * 3
      raw[o] = 230
      raw[o + 1] = 40 + y * 2
      raw[o + 2] = 70
    }
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0))
  ])
}

for (const count of [1, 4, 12]) {
  test(`sidebar icons: ${count} Conductor projects`, async () => {
    test.setTimeout(240_000)
    const data = mkdtempSync(join(tmpdir(), 'cove-ic-data-'))
    const fake = mkdtempSync(join(tmpdir(), 'cove-ic-fake-'))
    const home = mkdtempSync(join(tmpdir(), 'cove-ic-home-'))
    const projs = NAMES.slice(0, count).map((n, i) => {
      const d = mkdtempSync(join(tmpdir(), `cove-ic-${i}-`))
      writeFileSync(join(d, 'README.md'), `# ${n}\n`)
      if (i === 1) writeFileSync(join(d, 'favicon.png'), png())
      return d
    })
    writeFileSync(join(fake, 'claude'), FAKE)
    chmodSync(join(fake, 'claude'), 0o755)
    const urlFile = join(data, 'mcp-url.txt')
    const app = await electron.launch({
      args: [join(__dirname, '..', 'out', 'main', 'index.js')],
      env: {
        ...process.env,
        COVE_USER_DATA: data,
        COVE_E2E_PROJECT: projs[0],
        COVE_E2E_MCP_URL_FILE: urlFile,
        COVE_E2E_CLAUDE_BIN: join(fake, 'claude'),
        HOME: home,
        NODE_ENV: 'production'
      }
    })
    try {
      const page = await app.firstWindow()
      await page.waitForLoadState('domcontentloaded')
      await page.evaluate(() => {
        localStorage.setItem('cove.onboarded', '1')
        localStorage.setItem('cove.connectionsOffered', '1')
      })
      await app.evaluate(({ BrowserWindow }) => {
        BrowserWindow.getAllWindows()[0].setSize(1440, 900)
      })
      await page.reload()
      await page.waitForSelector('.sidebar', { timeout: 20_000 })
      await expect.poll(() => existsSync(urlFile)).toBe(true)
      const mcp = readFileSync(urlFile, 'utf8')
      const call = async (ws: string, chat: string, name: string, args: object): Promise<void> => {
        const res = await fetch(`${mcp}?ws=${ws}&chat=${chat}`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Accept: 'application/json, text/event-stream'
          },
          body: JSON.stringify({
            jsonrpc: '2.0',
            id: 1,
            method: 'tools/call',
            params: { name, arguments: args }
          })
        })
        await res.text()
      }
      const names = NAMES.slice(0, count)
      const made = await page.evaluate(
        async ([paths, nm]) => {
          const tree = await window.cove.storeTree()
          const group = tree[0].id
          const first = tree.flatMap((g) => g.workspaces)[0]
          await window.cove.updateWorkspace(first.id, { name: nm[0] })
          const ids: { ws: string; chats: string[]; main: string }[] = []
          for (let i = 0; i < nm.length; i++) {
            const ws =
              i === 0
                ? first.id
                : (await window.cove.createWorkspace(group, nm[i], paths[i])).workspaceId
            const chats: string[] = []
            for (let k = 0; k < (i % 3) + 1; k++) {
              const c = await window.cove.chatCreate(ws)
              await window.cove.chatUpdate(c, { title: `Task ${k + 1}` })
              chats.push(c)
            }
            const st = await window.cove.conductorEnable(ws, chats)
            ids.push({ ws, chats, main: st!.chatId })
          }
          return ids
        },
        [projs, names] as [string[], string[]]
      )
      // First: three working. Second: one needs you, two working. The rest: quiet.
      for (let k = 0; k < 3; k++)
        await call(made[0].ws, made[0].main, 'conductor_spawn_session', {
          task: `Restyle part ${k + 1}.`,
          title: `Restyle part ${k + 1}`
        })
      if (made[1]) {
        for (let k = 0; k < 2; k++)
          await call(made[1].ws, made[1].main, 'conductor_spawn_session', {
            task: `Fix bug ${k + 1}.`,
            title: `Fix bug ${k + 1}`
          })
        void call(made[1].ws, made[1].chats[0], 'permission_prompt', {
          tool_name: 'Bash',
          input: { command: 'npm run build' }
        }).catch(() => undefined)
      }
      await page.reload()
      await page.waitForSelector('.sidebar', { timeout: 20_000 })
      const rows = page.getByTestId('sidebar-conductor-row')
      await expect(rows).toHaveCount(count, { timeout: 30_000 })
      // A working agent is a line with the breathing dot.
      await expect(page.locator('.sc-line.busy').first()).toBeVisible({ timeout: 20_000 })
      if (count > 1)
        await expect(page.getByTestId('sidebar-conductor')).toContainText(/needs? you/i, {
          timeout: 20_000
        })
      // A card is as tall as its lines, and never short of its tile.
      const heights = await rows.evaluateAll((els) =>
        els.map((e) => Math.round(e.getBoundingClientRect().height))
      )
      expect(Math.min(...heights)).toBeGreaterThanOrEqual(44)
      const tile = await rows.first().locator('.sidebar-conductor-icon').boundingBox()
      expect(tile!.width).toBeGreaterThanOrEqual(28)
      await rows
        .nth(count > 1 ? 1 : 0)
        .locator('.sidebar-conductor-name')
        .click()
      await expect(page.getByTestId('conductor-panel')).toBeVisible({ timeout: 15_000 })
      await page.mouse.move(700, 600)
      await page.waitForTimeout(800)
      mkdirSync(OUT!, { recursive: true })
      const take = async (name: string, dark: boolean, width = 244): Promise<void> => {
        await page.evaluate(
          ([d, w]) => {
            document.documentElement.setAttribute('data-theme', d ? 'dark' : 'light')
            document.documentElement.style.setProperty('--sidebar-width', `${w}px`)
          },
          [dark, width] as [boolean, number]
        )
        // The sidebar is see-through (vibrancy): give it the backdrop the window has.
        const style = await page.addStyleTag({
          content: `.sidebar{background:${dark ? '#26272e' : '#f1f1f4'}!important}`
        })
        await page.waitForTimeout(500)
        await page.locator('.sidebar').screenshot({ path: join(OUT!, name) })
        await style.evaluate((el) => el.remove())
      }
      await take(`sidebar-icons-${count}-light.png`, false)
      await take(`sidebar-icons-${count}-dark.png`, true)
      if (count === 4) {
        await take('sidebar-icons-4-wide-light.png', false, 340)
        // Wide enough: every line fits its card, nothing cut.
        const fits = (): Promise<boolean> =>
          rows.nth(1).evaluate((row) => {
            const edge = row.getBoundingClientRect().right
            return [...row.querySelectorAll('.sc-line, .sc-tail')].every(
              (e) => e.getBoundingClientRect().right <= edge + 0.5
            )
          })
        expect(await fits()).toBe(true)
        await take('sidebar-icons-4-narrow-dark.png', true, 200)
        // Narrow: "Needs you" stays whole, the agent's title is what gets the ellipsis.
        const ask = rows.nth(1).locator('.sc-line.ask').first()
        await expect(ask.locator('.sc-word')).toHaveText('Needs you')
        expect(
          await ask.locator('.sc-title').evaluate((e) => getComputedStyle(e).textOverflow)
        ).toBe('ellipsis')
        expect(await fits()).toBe(true)
      }
      if (count === 12) await take('sidebar-icons-12-narrow-light.png', false, 200)
      // Whatever the width, no card has a line past its edge: it fits or ends in an ellipsis.
      const spill = await rows.evaluateAll(
        (els) =>
          els.filter((row) => {
            const edge = row.getBoundingClientRect().right
            return [...row.querySelectorAll('.sc-line, .sc-tail')].some(
              (e) => e.getBoundingClientRect().right > edge + 0.5
            )
          }).length
      )
      expect(spill).toBe(0)
    } finally {
      await app.close()
      for (const d of [data, fake, home, ...projs]) rmSync(d, { recursive: true, force: true })
    }
  })
}
