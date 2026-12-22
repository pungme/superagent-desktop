import { test, expect, _electron as electron, ElectronApplication, Page } from '@playwright/test'
import { join } from 'path'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { createServer, Server } from 'http'
import type { AddressInfo } from 'net'

/**
 * browser_upload_file on every kind of upload a site has, in the built-in pane and
 * in the person's own browser (Brave). Made-up files and local pages only.
 * No file window may open: a press on an upload button is held for the tool.
 * UPLOAD_SHOTS=<dir> keeps a picture of each page after its upload.
 */

const BRAVE = '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser'
const SHOTS = process.env.UPLOAD_SHOTS

let app: ElectronApplication
let window: Page
let userDataDir: string
let projectDir: string
let mcpUrl: string
let wsId: string
let chatId: string
let site: Server
let other: Server
let siteUrl: string
let otherUrl: string
let otherHost: string
let one: string
let two: string

const head = (
  title: string
): string => `<!doctype html><meta charset="utf-8"><title>${title}</title>
<style>body{font:15px system-ui;margin:24px} .zone{width:320px;height:110px;border:2px dashed #888;display:grid;place-items:center;margin:12px 0}
dialog{padding:20px}</style>
<script>
  const show = async (files, how) => { const o = [];
    for (const f of files) o.push(f.name + '=' + (await f.text()).trim());
    document.getElementById('out').textContent = how + ':' + o.join(',') };
</script><h2>${title}</h2>`
const out = '<p id="out">nothing yet</p>'

const pages: Record<string, string> = {
  plain: `${head('Plain input')}<label>Your file <input type="file" onchange="show(this.files,'plain')"></label>${out}`,
  hidden: `${head('Hidden input')}<button onclick="document.getElementById('f').click()">Upload</button>
    <input id="f" type="file" style="display:none" onchange="show(this.files,'hidden')">${out}`,
  // As the Firebase console does it: Upload opens a dialog, and only then is there an input.
  late: `${head('Made after a click')}<button onclick="setTimeout(() => { const d = document.getElementById('d');
      d.innerHTML = '<p>Upload a key</p><input type=file style=display:none><button>Browse</button>';
      d.querySelector('input').onchange = (e) => show(e.target.files,'late');
      d.querySelector('button').onclick = () => d.querySelector('input').click(); d.show() }, 300)">Upload</button>
    <dialog id="d"></dialog>${out}`,
  detached: `${head('File window, no input')}<button onclick="const i = document.createElement('input'); i.type = 'file'; i.multiple = true;
      i.onchange = () => show(i.files,'detached'); i.click()">Choose files</button>${out}`,
  picker: `${head('showOpenFilePicker')}<button onclick="showOpenFilePicker().then(async ([h]) => show([await h.getFile()], h.kind + (h instanceof FileSystemFileHandle)), (e) => { document.getElementById('out').textContent = e.name })">Open file</button>${out}`,
  drop: `${head('Drop area, no input')}<div class="zone" id="z">Drop files here</div>${out}
    <script>const z = document.getElementById('z'); z.ondragover = (e) => { e.preventDefault(); e.dataTransfer.dropEffect = 'copy' };
      z.ondrop = (e) => { e.preventDefault(); show(e.dataTransfer.files, 'drop' + e.isTrusted + !!e.dataTransfer.items[0].webkitGetAsEntry()) }</script>`,
  nothing: `${head('Not an upload')}<button>Just a button</button><div class="zone" id="z">Not a drop area</div>${out}`,
  shadow: `${head('Shadow DOM')}<my-up></my-up><shut-up></shut-up>${out}<script>
    const make = (mode, how) => class extends HTMLElement { connectedCallback() { const r = this.attachShadow({ mode });
      r.innerHTML = '<input type=file style=display:none><button>Upload ' + how + '</button>';
      r.querySelector('input').onchange = (e) => show(e.target.files, how);
      r.querySelector('button').onclick = () => r.querySelector('input').click() } };
    customElements.define('my-up', make('open', 'open')); customElements.define('shut-up', make('closed', 'closed'))</script>`,
  several: `${head('Several inputs')}<label>Photo <input type="file" accept="image/*" onchange="show(this.files,'photo')"></label>
    <label>Papers <input type="file" multiple onchange="show(this.files,'papers')"></label>${out}`,
  frame: `${head('Same-site frame')}<iframe src="/hidden" style="width:420px;height:200px"></iframe>`,
  foreign: `${head('Frame from another site')}<iframe src="OTHER" style="width:420px;height:200px;border:1px solid #888"></iframe>`
}

async function tool(name: string, args: Record<string, unknown> = {}): Promise<string> {
  const res = await fetch(
    `${mcpUrl}?ws=${encodeURIComponent(wsId)}&chat=${encodeURIComponent(chatId)}`,
    {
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
    }
  )
  const text = await res.text()
  const json = text.startsWith('{')
    ? text
    : text
        .split('\n')
        .find((l) => l.startsWith('data: '))!
        .slice(6)
  const msg = JSON.parse(json) as {
    result?: { isError?: boolean; content: { text?: string; data?: string }[] }
    error?: { message: string }
  }
  if (msg.error) throw new Error(msg.error.message)
  const said = msg.result!.content.map((c) => c.text ?? c.data ?? '').join('\n')
  if (msg.result!.isError) throw new Error(said)
  return said
}
const js = async (expression: string): Promise<unknown> =>
  JSON.parse((await tool('browser_evaluate', { expression })).split('\n')[0])

const listen = async (s: Server): Promise<number> => {
  await new Promise<void>((r) => s.listen(0, '127.0.0.1', () => r()))
  return (s.address() as AddressInfo).port
}

test.describe.configure({ mode: 'serial' })

test.beforeAll(async () => {
  userDataDir = mkdtempSync(join(tmpdir(), 'cove-upload-data-'))
  projectDir = mkdtempSync(join(tmpdir(), 'cove-upload-proj-'))
  writeFileSync(join(projectDir, 'README.md'), '# e2e\n')
  one = join(projectDir, 'made-up.txt')
  two = join(projectDir, 'second.txt')
  writeFileSync(one, 'first words\n')
  writeFileSync(two, 'more words\n')
  if (SHOTS) mkdirSync(SHOTS, { recursive: true })
  const html = { 'Content-Type': 'text/html' }
  other = createServer((_q, res) => res.writeHead(200, html).end(pages.hidden))
  // "localhost" beside "127.0.0.1": another site, so a process of its own.
  otherHost = `localhost:${await listen(other)}`
  otherUrl = `http://${otherHost}/`
  site = createServer((q, res) =>
    res.writeHead(200, html).end((pages[q.url!.slice(1)] ?? '').replace('OTHER', otherUrl))
  )
  siteUrl = `http://127.0.0.1:${await listen(site)}/`

  const urlFile = join(userDataDir, 'mcp-url.txt')
  app = await electron.launch({
    args: [join(__dirname, '..', 'out', 'main', 'index.js')],
    env: {
      ...process.env,
      COVE_USER_DATA: userDataDir,
      COVE_E2E_PROJECT: projectDir,
      COVE_E2E_MCP_URL_FILE: urlFile,
      NODE_ENV: 'production'
    }
  })
  window = await app.firstWindow()
  await window.waitForLoadState('domcontentloaded')
  await window.evaluate(() => {
    localStorage.setItem('cove.onboarded', '1')
    localStorage.setItem('cove.connectionsOffered', '1')
  })
  await window.reload()
  await window.waitForSelector('.sidebar', { timeout: 20_000 })
  await expect.poll(() => existsSync(urlFile)).toBe(true)
  mcpUrl = readFileSync(urlFile, 'utf8')
  const made = await window.evaluate(async () => {
    const tree = await window.cove.storeTree()
    const ws = tree.flatMap((g) => g.workspaces).find((w) => w.name === 'e2e-project')!
    return { wsId: ws.id, chatId: await window.cove.chatCreate(ws.id) }
  })
  wsId = made.wsId
  chatId = made.chatId
  await window.click('.sidebar-item:has-text("e2e-project")')
  await window.click('.workspace-toolbar:visible .toolbar-btn:has-text("Browser")')
  await expect(window.locator('.browser-address:visible')).toBeVisible({ timeout: 10_000 })
})

test.afterAll(async () => {
  await app?.close()
  site?.close()
  other?.close()
  for (const d of [userDataDir, projectDir]) rmSync(d, { recursive: true, force: true })
})

for (const where of ['built-in', 'yours'] as const) {
  test.describe(where, () => {
    test.skip(where === 'yours' && !existsSync(BRAVE), 'Brave is not installed')

    const open = async (name: string): Promise<void> => {
      await tool('browser_navigate', { url: siteUrl + name })
      await expect.poll(() => js('window.innerWidth > 200')).toBe(true)
    }
    const said = (): Promise<unknown> => js("document.getElementById('out').textContent")
    const shot = async (name: string): Promise<void> => {
      if (!SHOTS) return
      writeFileSync(
        join(SHOTS, `${where}-${name}.png`),
        Buffer.from(await tool('browser_screenshot'), 'base64')
      )
    }
    /** A point as a screenshot shows it: device pixels. */
    const point = async (expr: string): Promise<{ x: number; y: number }> =>
      (await js(
        `(() => { const r = (${expr}).getBoundingClientRect(), d = devicePixelRatio; return { x: (r.x + r.width / 2) * d, y: (r.y + r.height / 2) * d } })()`
      )) as { x: number; y: number }

    test('which browser', async () => {
      const use = await tool('browser_use', { which: where, site: '127.0.0.1' }).catch((e) =>
        String(e)
      )
      if (where === 'yours') expect(use).toContain('Brave')
    })

    test('a plain input, and a hidden one behind a button', async () => {
      await open('plain')
      expect(await tool('browser_upload_file', { paths: [one] })).toContain('attached made-up.txt')
      await expect.poll(said).toBe('plain:made-up.txt=first words')
      await shot('plain')
      await open('hidden')
      await tool('browser_upload_file', { paths: [one] })
      await expect.poll(said).toBe('hidden:made-up.txt=first words')
      // Named by its button instead.
      await tool('browser_upload_file', { paths: [two], text: 'Upload' })
      await expect.poll(said).toBe('hidden:second.txt=more words')
    })

    test('an input that is only there after a click', async () => {
      await open('late')
      await expect(tool('browser_upload_file', { paths: [one] })).rejects.toThrow(
        /no file input on this page yet.*with that button/s
      )
      await tool('browser_upload_file', { paths: [one], text: 'Upload' })
      await expect.poll(said).toBe('late:made-up.txt=first words')
      await shot('late')
    })

    test('a button that opens the file window: held, reported, then answered', async () => {
      await open('detached')
      expect(await tool('browser_click', { text: 'Choose files' })).toMatch(
        /asked for files\. No file window was opened: call browser_upload_file/
      )
      // The page is not stuck behind anything.
      expect(await js('1 + 1')).toBe(2)
      // The input has no other holder than its own handler: it must still be there later.
      await new Promise((r) => setTimeout(r, 6000))
      await tool('browser_upload_file', { paths: [one, two] })
      await expect.poll(said).toBe('detached:made-up.txt=first words,second.txt=more words')
      await shot('detached')
      await tool('browser_upload_file', { paths: [two], text: 'Choose files' })
      await expect.poll(said).toBe('detached:second.txt=more words')
    })

    test('a button that opens showOpenFilePicker', async () => {
      await open('picker')
      const has = await js('typeof showOpenFilePicker')
      console.log(`${where}: showOpenFilePicker is ${has}`)
      // Brave ships without it: nothing there to hold back.
      test.skip(has === 'undefined', 'this browser has no showOpenFilePicker')
      await tool('browser_upload_file', { paths: [one], text: 'Open file' })
      await expect.poll(said).toBe('filetrue:made-up.txt=first words')
      await expect
        .poll(() => js('String(showOpenFilePicker).includes("[native code]")'), { timeout: 10_000 })
        .toBe(true)
    })

    test('a drop area, and a place that takes nothing', async () => {
      await open('drop')
      const z = await point("document.getElementById('z')")
      expect(await tool('browser_upload_file', { paths: [one, two], ...z })).toContain('dropped')
      await expect.poll(said).toBe('droptruetrue:made-up.txt=first words,second.txt=more words')
      await shot('drop')
      await open('nothing')
      const n = await point("document.getElementById('z')")
      await expect(tool('browser_upload_file', { paths: [one], ...n })).rejects.toThrow(
        /takes no files dropped there/
      )
      // Not replaced by the file itself.
      expect(await js('location.pathname')).toBe('/nothing')
    })

    test('inside web components, open and closed', async () => {
      await open('shadow')
      await tool('browser_upload_file', { paths: [one], text: 'Upload open' })
      await expect.poll(said).toBe('open:made-up.txt=first words')
      const shut = await point("document.querySelector('shut-up')")
      await tool('browser_upload_file', { paths: [two], ...shut })
      await expect.poll(said).toBe('closed:second.txt=more words')
    })

    test('several inputs are told apart', async () => {
      await open('several')
      await expect(tool('browser_upload_file', { paths: [one] })).rejects.toThrow(
        /2 file inputs.*0: Photo.*1: Papers/s
      )
      await tool('browser_upload_file', { paths: [one, two], input: 1 })
      await expect.poll(said).toBe('papers:made-up.txt=first words,second.txt=more words')
      await expect(tool('browser_upload_file', { paths: [one, two], input: 0 })).rejects.toThrow(
        /one file/
      )
      await tool('browser_upload_file', { paths: [one], text: 'Photo' })
      await expect.poll(said).toBe('photo:made-up.txt=first words')
    })

    test('a frame on the same site', async () => {
      await open('frame')
      await expect
        .poll(() => js("!!document.querySelector('iframe').contentDocument?.getElementById('out')"))
        .toBe(true)
      await tool('browser_upload_file', { paths: [one] })
      await expect
        .poll(() =>
          js("document.querySelector('iframe').contentDocument.getElementById('out').textContent")
        )
        .toBe('hidden:made-up.txt=first words')
    })

    test('a frame from another site: held, refused until its site is named', async () => {
      await open('foreign')
      await tool('browser_wait_for', { text: 'Frame from another site' })
      await new Promise((r) => setTimeout(r, 500))
      // The button in the frame, by where it is: the page itself cannot see it.
      const f = (await js(
        "(() => { const r = document.querySelector('iframe').getBoundingClientRect(), d = devicePixelRatio; return { x: (r.x + 55) * d, y: (r.y + 78) * d } })()"
      )) as { x: number; y: number }
      expect(await tool('browser_click', f)).toContain(`frame: "${otherHost}"`)
      await expect(tool('browser_upload_file', { paths: [one] })).rejects.toThrow(
        new RegExp(`Not sent.*another site, ${otherHost}`, 's')
      )
      await expect(
        tool('browser_upload_file', { paths: [one], frame: 'elsewhere.test' })
      ).rejects.toThrow(/Not sent/)
      await shot('foreign-refused')
      expect(await tool('browser_upload_file', { paths: [one], frame: otherHost })).toContain(
        `in the frame from ${otherHost}`
      )
      await shot('foreign-sent')
      if (where === 'built-in') {
        const read = await tool('browser_read_page')
        expect(read).toContain('hidden:made-up.txt=first words')
        const button = Number(/"index":(\d+),"tag":"button"/.exec(read)![1])
        await expect(tool('browser_upload_file', { paths: [two], index: button })).rejects.toThrow(
          /Not sent/
        )
        await tool('browser_upload_file', { paths: [two], index: button, frame: otherHost })
        expect(await tool('browser_read_page')).toContain('hidden:second.txt=more words')
      }
    })
  })
}
