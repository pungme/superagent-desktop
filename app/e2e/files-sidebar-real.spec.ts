import { test, expect, _electron as electron } from '@playwright/test'
import { join } from 'path'
import { mkdirSync, mkdtempSync, writeFileSync, chmodSync } from 'fs'
import { execFileSync } from 'child_process'
import { tmpdir } from 'os'

const source = process.env.COVE_PERF_DATA
const shots = process.env.FILES_SIDEBAR_SHOTS
const before = process.env.FILES_SIDEBAR_BEFORE === '1'
test.skip(!source || !shots, 'requires copied real stores and screenshot folder')
test('tool tabs keep the sidebar and composer at every requested width', async () => {
  test.setTimeout(300_000)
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
  console.log('real agents:', sql(`SELECT count(*) FROM chats WHERE conductorParentId='${main}'`))
  mkdirSync(shots!, { recursive: true })
  const app = await electron.launch({
    args: [
      '--use-mock-keychain',
      '--password-store=basic',
      join(__dirname, '../out/main/index.js')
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
    await page.evaluate(() => {
      localStorage.setItem('cove.onboarded', '1')
      localStorage.setItem('cove.connectionsOffered', '1')
      localStorage.removeItem('cove.sidebarCollapsed')
    })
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
    await page.waitForTimeout(1000)
    const buttons = [
      '.tile-files-btn',
      '.tile-todo-btn',
      '.tile-term-btn',
      'button.toolbar-btn:has(.toolbar-label:text-is("Browser"))'
    ]
    const button = (i: number) => page.locator(`.workspace-toolbar:visible ${buttons[i]}`).first()
    for (let i = 0; i < 4; i++)
      if (/\bon\b/.test((await button(i).getAttribute('class')) ?? '')) await button(i).click()
    await page.evaluate((id) => window.cove.conductorSend(id, 'layout verification'), agent)
    for (const opened of [false, true]) {
      await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1800, 950))
      if (opened) {
        await page
          .locator(`[data-testid=conductor-panel]:visible .cr[data-chat="${agent}"] .cr-open`)
          .first()
          .click()
        await expect(page.getByTestId('conductor-inspector').filter({ visible: true })).toHaveCount(
          1
        )
      }
      for (const width of [900, 1100, 1280, 1440, 1800]) {
        await app.evaluate(
          ({ BrowserWindow }, w) => BrowserWindow.getAllWindows()[0].setSize(w, 950),
          width
        )
        for (const theme of ['light', 'dark']) {
          await page.evaluate((t) => document.documentElement.setAttribute('data-theme', t), theme)
          if (opened) {
            if (
              !(await page.getByTestId('conductor-inspector').filter({ visible: true }).count())
            ) {
              await page
                .locator(`[data-testid=conductor-panel]:visible .cr[data-chat="${agent}"] .cr-open`)
                .first()
                .click()
            }
            await expect(
              page.getByTestId('conductor-inspector').filter({ visible: true })
            ).toHaveCount(1)
            await page.waitForTimeout(300)
            const slot = page.locator('.oa-chat-slot:visible').first()
            if (!before) expect((await slot.boundingBox())!.width).toBeGreaterThanOrEqual(439)
            await page.screenshot({
              path: join(shots!, `${before ? 'before' : 'after'}-inspector-${width}-${theme}.png`)
            })
          }
          const widths: number[] = []
          for (const [i, name] of ['files', 'todo', 'terminal', 'browser', 'none'].entries()) {
            if (i < 4) await button(i).click()
            else await button(3).click()
            await page.waitForTimeout(300)
            const r = await page.evaluate(() => {
              const visible = (e: Element) =>
                e.getBoundingClientRect().width > 0 &&
                e.getBoundingClientRect().height > 0 &&
                !!(e as HTMLElement).checkVisibility()
              const el = (s: string) => [...document.querySelectorAll(s)].find(visible)
              const chat = el('.split-side-chat')?.getBoundingClientRect()
              const agents = el('.cd-compact-col')?.getBoundingClientRect()
              const tool = el(
                '.files-side, .split-main:not(.conductor) > .desk'
              )?.getBoundingClientRect()
              const controls = [...document.querySelectorAll('.easy-input-row button')]
                .filter(visible)
                .map((b) => {
                  const r = b.getBoundingClientRect()
                  const a = b.closest('.easy-input-row')!.getBoundingClientRect()
                  return {
                    title: b.getAttribute('aria-label'),
                    left: r.left,
                    right: r.right,
                    within: r.left >= a.left - 1 && r.right <= a.right + 1
                  }
                })
              return {
                folded: document.querySelector('.app')!.classList.contains('sidebar-collapsed'),
                chat: chat?.width,
                tool: tool?.width,
                controls,
                overflow: chat
                  ? chat.right > Math.min(innerWidth, agents?.left ?? innerWidth) + 1
                  : false
              }
            })
            results.push({ opened, width, theme, name, ...r })
            if (i < 4) widths.push(r.tool ?? 0)
            if (width === 1100 || width === 1440)
              await page.screenshot({
                path: join(
                  shots!,
                  `${before ? 'before' : 'after'}-${opened ? 'opened' : 'list'}-${width}-${theme}-${name}.png`
                )
              })
            if (!before) {
              if (width >= 1100 && i < 4)
                expect.soft(r.folded, `${width} ${name} sidebar`).toBe(false)
              expect.soft(r.overflow, `${width} ${name} chat overflow`).toBe(false)
              if (r.chat) expect.soft(r.chat).toBeGreaterThanOrEqual(439)
              expect.soft(r.controls.length, 'composer controls measured').toBeGreaterThanOrEqual(3)
              for (const c of r.controls) {
                expect.soft(c.right, c.title ?? 'control').toBeLessThanOrEqual(width)
                expect.soft(c.within, c.title ?? 'control within composer').toBe(true)
              }
            }
          }
          if (!before)
            expect
              .soft(Math.max(...widths) - Math.min(...widths), 'tools share a width')
              .toBeLessThan(3)
        }
      }
    }
    // The person's explicit sidebar choice survives every tool switch.
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1440, 950))
    for (const collapsed of [true, false]) {
      await page.evaluate(() => window.dispatchEvent(new CustomEvent('cove:toggle-sidebar')))
      for (let i = 0; i < 4; i++) {
        await button(i).click()
        await page.waitForTimeout(300)
        if (!before) {
          expect(await page.evaluate(() => localStorage.getItem('cove.sidebarCollapsed'))).toBe(
            collapsed ? '1' : '0'
          )
          expect(
            await page.locator('.app').evaluate((e) => e.classList.contains('sidebar-collapsed'))
          ).toBe(collapsed)
        }
      }
      await button(3).click()
    }
  } finally {
    writeFileSync(
      join(shots!, `${before ? 'before' : 'after'}-measurements.json`),
      JSON.stringify(results, null, 2)
    )
    await app.close()
  }
})
