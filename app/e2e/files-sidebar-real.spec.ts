import { test, expect, _electron as electron } from '@playwright/test'
import { join } from 'path'
import { mkdirSync, mkdtempSync, writeFileSync, chmodSync } from 'fs'
import { execFileSync } from 'child_process'
import { tmpdir } from 'os'

const source = process.env.COVE_PERF_DATA
const shots = process.env.FILES_SIDEBAR_SHOTS
const before = process.env.FILES_SIDEBAR_BEFORE === '1'
test.skip(!source || !shots, 'requires copied real stores and screenshot folder')
/**
 * One app per case, so the cases can run side by side: `--fully-parallel --workers=2`.
 * `tree` is the saved Files width; 532 is what cut the chat off in the review of 7901da53.
 */
const WIDTHS = [800, 900, 1100, 1280, 1440, 1800]
type Case = { sidebar: number; tree: number; opened: boolean; strip?: boolean }
const CASES: Case[] = [
  { sidebar: 244, tree: 532, opened: false },
  { sidebar: 300, tree: 532, opened: false },
  { sidebar: 244, tree: 220, opened: true },
  { sidebar: 300, tree: 220, opened: true }
]
for (const c of CASES)
  test(`tools never fold the sidebar or cut the chat: sidebar ${c.sidebar}, tree ${c.tree}, agent ${c.opened ? 'opened' : 'closed'}`, () =>
    sweep(c))

test('a strip icon is lit only while its tool shows', () =>
  sweep({ sidebar: 244, tree: 220, opened: false, strip: true }))

async function sweep({ sidebar, tree, opened, strip: icons }: Case): Promise<void> {
  const tag = icons ? 'icons' : `s${sidebar}-${opened ? 'opened' : 'list'}`
  test.setTimeout(180_000)
  const data = mkdtempSync(join(tmpdir(), 'files-sidebar-data-'))
  const home = mkdtempSync(join(tmpdir(), 'files-sidebar-home-'))
  const fake = join(home, 'claude')
  writeFileSync(
    fake,
    `#!${process.execPath}\nif(process.argv.includes('--version')) {console.log('2.1.314');process.exit(0)}\nif(process.argv.includes('auth')) {console.log(JSON.stringify({loggedIn:true,email:'test@example.com',subscriptionType:'max'}));process.exit(0)}\nconsole.log(JSON.stringify({type:'system',subtype:'init',session_id:'layout-test',model:'claude-opus-4-6',tools:[]}));\nlet started=false;process.stdin.on('data',()=>{if(started)return;started=true;setInterval(()=>console.log(JSON.stringify({type:'stream_event',event:{type:'content_block_delta',index:0,delta:{type:'text_delta',text:'Checking layout. '}}})),1000)});\n`
  )
  chmodSync(fake, 0o755)
  for (const f of ['cove.db', 'transcripts.sqlite'])
    execFileSync('cp', ['-c', join(source!, f), join(data, f)])
  const sql = (q: string) =>
    execFileSync('/usr/bin/sqlite3', [join(data, 'cove.db'), q], { encoding: 'utf8' }).trim()
  const main = sql(
    "SELECT conductorChatId FROM workspaces WHERE name='wepush' AND conductorChatId IS NOT NULL LIMIT 1"
  )
  // Every resumed chat in this isolated copy uses the stand-in, including older Codex chats.
  sql("UPDATE chats SET provider='claude', model='opus'")
  sql(`UPDATE chats SET conductorClosedAt=NULL WHERE conductorParentId='${main}'`)
  const agent = sql(`SELECT id FROM chats WHERE conductorParentId='${main}' LIMIT 1`)
  const wsId = sql(`SELECT id FROM workspaces WHERE conductorChatId='${main}'`)
  console.log('real agents:', sql(`SELECT count(*) FROM chats WHERE conductorParentId='${main}'`))
  mkdirSync(shots!, { recursive: true })
  const app = await electron.launch({
    args: [
      '--use-mock-keychain',
      '--password-store=basic',
      join(process.env.COVE_APP_OUT ?? join(__dirname, '../out'), 'main/index.js')
    ],
    env: {
      ...process.env,
      HOME: home,
      COVE_USER_DATA: data,
      COVE_E2E_CLAUDE_BIN: fake,
      COVE_E2E_QUIET: '1',
      NODE_ENV: 'production'
    }
  })
  const results: unknown[] = []
  try {
    const page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    await page.evaluate(
      ({ wsId, sidebar, tree }) => {
        localStorage.setItem('cove.sidebarWidth', String(sidebar))
        localStorage.setItem(`filesWidth:${wsId}`, String(tree))
        localStorage.setItem('cove.onboarded', '1')
        localStorage.setItem('cove.connectionsOffered', '1')
        localStorage.removeItem('cove.sidebarCollapsed')
      },
      { wsId, sidebar, tree }
    )
    await page.reload()
    await page.waitForSelector('.sidebar', { timeout: 60000 })
    await page.evaluate(async () => {
      const has = async () =>
        (await window.cove.storeTree())
          .flatMap((g) => g.workspaces)
          .some((w) => w.name === 'wepush')
      if (await has()) return
      const s = (await window.cove.spacesList()) as { spaces: { id: string }[] }
      for (const sp of s.spaces) {
        await window.cove.spacesSwitch(sp.id)
        if (await has()) return
      }
    })
    await page
      .getByTestId('sidebar-conductor-row')
      .filter({ hasText: 'wepush' })
      .first()
      .locator('.sidebar-conductor-name')
      .click()
    const strip = page.locator('.desk-tabs:visible')
    await strip.waitFor()
    const tab = (t: string) => strip.locator(`[data-tab="${t}"]`).first()
    const isOn = async (t: string): Promise<boolean> =>
      /\bon\b/.test((await tab(t).getAttribute('class')) ?? '')
    const closeAll = async (): Promise<void> => {
      for (const t of ['files', 'board', 'term', 'browser']) if (await isOn(t)) await tab(t).click()
    }
    const measure = () =>
      page.evaluate(() => {
        const vis = (e: Element) => {
          const r = e.getBoundingClientRect()
          return r.width > 0 && r.height > 0 && (e as HTMLElement).checkVisibility()
        }
        const box = (s: string) => {
          const e = [...document.querySelectorAll(s)].find(vis)
          if (!e) return null
          const r = e.getBoundingClientRect()
          return {
            left: Math.round(r.left),
            right: Math.round(r.right),
            top: Math.round(r.top),
            bottom: Math.round(r.bottom),
            w: Math.round(r.width),
            h: Math.round(r.height)
          }
        }
        const app = document.querySelector('.app')!
        return {
          win: { w: innerWidth, h: innerHeight },
          folded: app.classList.contains('sidebar-collapsed'),
          sidebar: box('.sidebar'),
          chat: box('.split-side-chat'),
          tool: box('.split-main:not(.conductor) > .desk'),
          tree: box('.file-tree'),
          file: box('.file-viewer'),
          agents: box('.cd-compact-col'),
          inspector: box('.oa-chat-slot'),
          controls: [...document.querySelectorAll('.split-side-chat .easy-input-row button')]
            // Main stepped aside for an opened agent: mounted at no width, not on screen.
            .filter((b) => vis(b) && !b.closest('[data-aside]'))
            .map((b) => {
              const r = b.getBoundingClientRect()
              const at = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)
              return {
                name: b.getAttribute('aria-label') ?? '',
                left: Math.round(r.left),
                right: Math.round(r.right),
                bottom: Math.round(r.bottom),
                reachable: !!at && (b.contains(at) || at.contains(b))
              }
            })
        }
      })
    /** The layout once it has held still for four looks in a row. */
    const settled = async (): Promise<Awaited<ReturnType<typeof measure>>> => {
      let last = ''
      let same = 0
      for (let i = 0; i < 80; i++) {
        const m = await measure()
        const now = JSON.stringify(m)
        same = now === last ? same + 1 : 0
        if (same >= 3) return m
        last = now
        await page.waitForTimeout(50)
      }
      throw new Error(`layout never settled: ${last}`)
    }
    const resize = (w: number) =>
      app.evaluate(({ BrowserWindow }, w) => BrowserWindow.getAllWindows()[0].setSize(w, 950), w)
    const openFile = async (): Promise<void> => {
      const file = page.locator('.file-tree-file:visible').filter({ hasText: '.md' }).first()
      await file.click()
      await page.locator('.file-viewer:visible').first().waitFor()
    }
    const openAgent = async (): Promise<void> => {
      if (await page.getByTestId('conductor-inspector').filter({ visible: true }).count()) return
      await page
        .locator(`[data-testid=conductor-panel]:visible .cr[data-chat="${agent}"] .cr-open`)
        .first()
        .click()
      await page.getByTestId('conductor-inspector').filter({ visible: true }).first().waitFor()
    }
    await closeAll()
    await page.evaluate((id) => window.cove.conductorSend(id, 'layout verification'), agent)
    // No tool open: the agents step aside, never the sidebar, and one picked there still opens.
    const inspector = page.getByTestId('conductor-inspector').filter({ visible: true })
    const look = async (width: number, theme: string, step: string) => {
      // Off the strip: an icon under the pointer has its hover tint, which reads as lit in a picture.
      await page.mouse.move(width - 200, 500)
      const m = await settled()
      results.push({ width, theme, step, ...m })
      if ([800, 900, 1100, 1440].includes(width))
        await page.screenshot({
          path: join(shots!, `${before ? 'before' : 'after2'}-${tag}-${width}-${theme}-${step}.png`)
        })
      if (before) return m
      const at = `${tag} ${width} ${theme} ${step}`
      expect.soft(m.folded, `${at}: sidebar folded`).toBe(false)
      expect.soft(m.sidebar?.w, `${at}: sidebar width`).toBeGreaterThanOrEqual(sidebar - 2)
      if (m.inspector) {
        expect.soft(m.inspector.right, `${at}: agent's right edge`).toBeLessThanOrEqual(m.win.w)
        expect
          .soft(m.inspector.w, `${at}: agent's chat`)
          .toBeGreaterThanOrEqual(Math.min(439, m.win.w - sidebar - 145))
      } else expect.soft(m.chat, `${at}: a chat on screen`).toBeTruthy()
      if (m.chat) {
        expect.soft(m.chat.right, `${at}: chat's right edge`).toBeLessThanOrEqual(m.win.w)
        expect
          .soft(m.chat.w, `${at}: chat width`)
          .toBeGreaterThanOrEqual(Math.min(439, m.win.w - sidebar - (m.inspector ? 145 : 105)))
        expect.soft(m.controls.length, `${at}: composer controls`).toBeGreaterThanOrEqual(3)
        for (const k of m.controls)
          expect.soft(k.reachable && k.right <= m.win.w, `${at}: ${k.name}`).toBe(true)
      }
      return m
    }
    const closed = async (width: number, theme: string): Promise<void> => {
      if (opened) {
        await inspector.first().waitFor()
        await look(width, theme, 'closed-agent')
        return
      }
      await look(width, theme, 'closed')
      if (before) return
      await page.getByTestId('sidebar-conductor-agent').filter({ visible: true }).first().click()
      await expect(inspector).toHaveCount(1)
      const m = await look(width, theme, 'picked-agent')
      expect.soft(!!m.inspector, `${tag} ${width} ${theme}: the picked agent's chat`).toBe(true)
      await page.locator('[aria-label="Back to all agents"]:visible').first().click()
      await expect(inspector).toHaveCount(0)
      await expect(page.locator('.split-side-chat .easy-input-row:visible').first()).toBeVisible()
    }
    const steps = ['files', 'preview', 'hide-tree', 'show-tree', 'board', 'term', 'browser']
    if (icons) {
      const lit = () =>
        page.evaluate(() => {
          const bar = [...document.querySelectorAll('.desk-tabs')].find((e) =>
            (e as HTMLElement).checkVisibility()
          )!
          return [...bar.querySelectorAll<HTMLElement>('button')].map((b) => ({
            tab: b.dataset.tab ?? b.title,
            on: b.classList.contains('on'),
            pressed: b.getAttribute('aria-pressed'),
            hover: b.matches(':hover'),
            background: getComputedStyle(b).backgroundColor
          }))
        })
      const clear = 'rgba(0, 0, 0, 0)'
      for (const width of [900, 1100])
        for (const theme of ['light', 'dark']) {
          await resize(width)
          await page.evaluate((t) => document.documentElement.setAttribute('data-theme', t), theme)
          for (const tool of ['files', 'browser', 'Contacts']) {
            const icon = tool === 'Contacts' ? strip.locator('[title="Contacts"]') : tab(tool)
            for (const step of ['open', 'closed-pointer-on-icon', 'closed']) {
              if (step !== 'closed') await icon.click()
              // The pointer goes to the chat, as when a person carries on.
              if (step !== 'closed-pointer-on-icon') await page.mouse.move(width - 200, 500)
              const m = await settled()
              // Past the buttons' own colour transition.
              await page.waitForTimeout(350)
              const now = await lit()
              results.push({ width, theme, tool, step, folded: m.folded, icons: now })
              await page.screenshot({
                path: join(shots!, `icons-${width}-${theme}-${tool}-${step}.png`)
              })
              const at = `${width} ${theme} ${tool} ${step}`
              expect.soft(m.folded, `${at}: sidebar folded`).toBe(false)
              expect.soft(now.length, at).toBeGreaterThanOrEqual(4)
              for (const b of now) {
                const want = step === 'open' && b.tab === tool
                expect.soft(b.on, `${at}: ${b.tab} lit`).toBe(want)
                if (b.pressed !== null) expect.soft(b.pressed, `${at}: ${b.tab}`).toBe(`${want}`)
                if (!want && !b.hover)
                  expect.soft(b.background, `${at}: ${b.tab} background`).toBe(clear)
              }
              if (step !== 'closed-pointer-on-icon')
                expect
                  .soft(
                    now.some((b) => b.hover),
                    `${at}: pointer away`
                  )
                  .toBe(false)
            }
          }
        }
      return
    }
    for (const width of WIDTHS) {
      if (opened) {
        await resize(1800)
        await openAgent()
      }
      await resize(width)
      for (const theme of ['light', 'dark']) {
        await page.evaluate((t) => document.documentElement.setAttribute('data-theme', t), theme)
        for (const step of steps) {
          if (step === 'preview') await openFile()
          else if (step === 'hide-tree' || step === 'show-tree') await tab('files').click()
          else await tab(step).click()
          const m = await settled()
          results.push({ width, theme, step, ...m })
          const at = `${tag} ${width} ${theme} ${step}`
          if (width === 900 || width === 1100 || width === 1440)
            await page.screenshot({
              path: join(
                shots!,
                `${before ? 'before' : 'after2'}-${tag}-${width}-${theme}-${step}.png`
              )
            })
          if (before) continue
          expect.soft(m.folded, `${at}: sidebar folded`).toBe(false)
          expect.soft(m.sidebar?.w, `${at}: sidebar width`).toBeGreaterThanOrEqual(sidebar - 2)
          expect.soft(m.chat?.w, `${at}: chat width`).toBeGreaterThanOrEqual(439)
          expect
            .soft(m.chat?.right, `${at}: chat's right edge`)
            .toBeLessThanOrEqual((m.agents?.left ?? m.win.w) + 1)
          expect.soft(m.chat?.bottom, `${at}: chat's bottom`).toBeLessThanOrEqual(m.win.h + 1)
          expect.soft(m.chat?.h, `${at}: chat height`).toBeGreaterThanOrEqual(259)
          expect.soft(m.tool?.w, `${at}: tool width`).toBeGreaterThanOrEqual(239)
          expect.soft(m.tool?.h, `${at}: tool height`).toBeGreaterThanOrEqual(159)
          const wantTree = step === 'files' || step === 'preview' || step === 'show-tree'
          const wantFile = step === 'preview' || step === 'hide-tree' || step === 'show-tree'
          expect.soft(!!m.tree, `${at}: tree`).toBe(wantTree)
          expect.soft(!!m.file, `${at}: file`).toBe(wantFile)
          for (const [name, b] of [
            ['tree', m.tree],
            ['file', m.file]
          ] as const) {
            if (!b || !m.tool) continue
            expect.soft(b.w, `${at}: ${name} width`).toBeGreaterThanOrEqual(158)
            expect
              .soft(b.right, `${at}: ${name} inside the tool`)
              .toBeLessThanOrEqual(m.tool.right + 1)
            expect
              .soft(b.bottom, `${at}: ${name} inside the tool`)
              .toBeLessThanOrEqual(m.tool.bottom + 1)
          }
          expect.soft(m.controls.length, `${at}: composer controls`).toBeGreaterThanOrEqual(3)
          for (const k of m.controls) {
            expect.soft(k.right, `${at}: ${k.name}`).toBeLessThanOrEqual(m.chat?.right ?? 0)
            expect.soft(k.bottom, `${at}: ${k.name}`).toBeLessThanOrEqual(m.win.h)
            expect.soft(k.reachable, `${at}: ${k.name} covered`).toBe(true)
          }
        }
        // Same place and size for every tool, a file open or not.
        const mine = results
          .slice(-steps.length)
          .map((r) => (r as { tool: { w: number } | null }).tool?.w ?? 0)
        if (!before)
          expect
            .soft(
              Math.max(...mine) - Math.min(...mine),
              `${tag} ${width} ${theme}: tool widths ${mine}`
            )
            .toBeLessThan(3)
        await closeAll()
        await closed(width, theme)
      }
    }
    // The person's explicit sidebar choice survives every tool switch.
    if (!before && !opened) {
      await resize(1100)
      for (const collapsed of [true, false]) {
        await page.evaluate(() => window.dispatchEvent(new CustomEvent('cove:toggle-sidebar')))
        for (const t of ['files', 'board', 'term', 'browser']) {
          await tab(t).click()
          expect((await settled()).folded, `sidebar ${collapsed}, ${t}`).toBe(collapsed)
          expect(await page.evaluate(() => localStorage.getItem('cove.sidebarCollapsed'))).toBe(
            collapsed ? '1' : '0'
          )
        }
        await closeAll()
        expect((await settled()).folded, `sidebar ${collapsed}, tools closed`).toBe(collapsed)
      }
    }
  } finally {
    writeFileSync(
      join(shots!, `${before ? 'before' : 'after2'}-${tag}-measurements.json`),
      JSON.stringify(results, null, 2)
    )
    await app.close()
  }
}
