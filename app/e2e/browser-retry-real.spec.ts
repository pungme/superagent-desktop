import { test, expect, _electron as electron } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { NO_KEYCHAIN, NO_REOPEN } from './stand-in'
const DATA = process.env.COVE_PERF_DATA
const SHOTS = resolve('../.superagent/brave-retry/round4')
test.skip(!DATA, 'needs data_copy')
test('explicit consent card and owner-only Done in a hidden real-data copy', async () => {
  test.setTimeout(240_000)
  const root = mkdtempSync(join(tmpdir(), 'brave-retry-real-'))
  const data = join(root, 'data'),
    home = join(root, 'home'),
    apps = join(root, 'apps'),
    project = join(root, 'project')
  for (const dir of [data, home, apps, project, SHOTS]) mkdirSync(dir, { recursive: true })
  for (const file of ['cove.db', 'transcripts.sqlite'])
    execFileSync('cp', ['-c', join(DATA!, file), join(data, file)])
  const sql = (q: string): string =>
    execFileSync('/usr/bin/sqlite3', [join(data, 'cove.db'), q], { encoding: 'utf8' }).trim()
  const [chatId, workspaceId] = sql(
    "select id,workspaceId from chats where title='Crew United Munich city check' limit 1"
  ).split('|')
  expect(chatId).toBeTruthy()
  console.log(
    'REAL DATA',
    sql('select count(*) from chats'),
    'chats;',
    execFileSync(
      '/usr/bin/sqlite3',
      [join(data, 'transcripts.sqlite'), 'select count(*) from transcript_items'],
      { encoding: 'utf8' }
    ).trim(),
    'messages'
  )
  sql(
    `update workspaces set path='${project}'; update chats set cwd='${project}',keepUntilDone=0; delete from routines; delete from queued_sends; delete from conductor_watches; delete from kv where key='restartResume.running' or key like 'conductor.wait:%' or key='sim.line';`
  )
  sql(
    `insert or replace into kv(key,value) values ('browserPreference:${chatId}','refused'), ('browserClarification:${chatId}','yes');`
  )
  const mcpFile = join(root, 'mcp-url.txt')
  const mode = join(root, 'mode'),
    launches = join(root, 'launches')
  writeFileSync(mode, 'fail')
  writeFileSync(launches, '')
  const fake = `#!${process.execPath}
const fs=require('fs'); fs.appendFileSync(${JSON.stringify(launches)}, 'start\\n');
if(!process.argv.includes('--remote-debugging-pipe')) { setInterval(()=>{},1000); return; }
if(fs.readFileSync(${JSON.stringify(mode)},'utf8')==='fail') process.exit(1);
const input=fs.createReadStream(null,{fd:3});const output=fs.createWriteStream(null,{fd:4});let pending='';
input.on('data', chunk=>{pending+=chunk;let at;while((at=pending.indexOf('\\0'))>=0){const raw=pending.slice(0,at);pending=pending.slice(at+1);if(!raw)continue;const m=JSON.parse(raw);let result={};
if(m.method==='Target.createTarget')result={targetId:'tab'};
if(m.method==='Target.getTargets')result={targetInfos:[{targetId:'tab',type:'page',url:'about:blank'}]};
if(m.method==='Target.attachToTarget')result={sessionId:'session'};
if(m.method==='Runtime.evaluate')result={result:{type:'string',value:'about:blank'}};
output.write(JSON.stringify({id:m.id,result})+'\\0');
if(m.method==='Target.createTarget')output.write(JSON.stringify({method:'Target.targetCreated',params:{targetInfo:{targetId:'tab',type:'page',url:'about:blank'}}})+'\\0');
if(m.method==='Browser.close')setTimeout(()=>process.exit(0),20);
}});input.on('end',()=>process.exit(0));`
  for (const [bundle, binary] of [
    ['Brave Browser.app', 'Brave Browser'],
    ['Google Chrome.app', 'Google Chrome'],
    ['Microsoft Edge.app', 'Microsoft Edge']
  ]) {
    const dir = join(apps, bundle, 'Contents', 'MacOS')
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, binary), fake)
    chmodSync(join(dir, binary), 0o755)
  }
  const agent = join(root, 'claude')
  writeFileSync(
    agent,
    `#!${process.execPath}
if(process.argv.includes('--version')){console.log('2.1.314 (Claude Code)');process.exit(0)}
if(process.argv.includes('auth')){console.log(JSON.stringify({loggedIn:true,email:'test@example.com',subscriptionType:'max'}));process.exit(0)}
const out=o=>console.log(JSON.stringify({session_id:'test-browser-retry',...o}));
out({type:'system',subtype:'init',model:'claude-opus-5-5',tools:[]});
require('readline').createInterface({input:process.stdin}).on('line',line=>{let m;try{m=JSON.parse(line)}catch{return}if(m.type!=='user')return;
out({type:'assistant',message:{id:'retry-test-output',role:'assistant',model:'claude-opus-5-5',content:[{type:'text',text:'Stand-in browser retry check. '+('Long output for the copied chat. ').repeat(300)+'\\n\\nStartup error: automatic retries are paused. No real browser was started.'}]}});
});
`
  )
  chmodSync(agent, 0o755)
  const entry = resolve('out/main/quiet-launch.cjs')
  copyFileSync(join(__dirname, 'quiet-launch.cjs'), entry)
  const app = await electron.launch({
    args: [
      ...NO_KEYCHAIN,
      '--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE localhost , EXCLUDE 127.0.0.1',
      entry,
      ...NO_REOPEN
    ],
    env: {
      ...process.env,
      HOME: home,
      COVE_USER_DATA: data,
      COVE_E2E_QUIET: '1',
      COVE_NO_GIT_FETCH: '1',
      COVE_E2E_CLAUDE_BIN: agent,
      COVE_E2E_CODEX_BIN: '/usr/bin/false',
      COVE_E2E_AGY_BIN: '/usr/bin/false',
      COVE_E2E_BROWSER_DIR: apps,
      COVE_E2E_MCP_URL_FILE: mcpFile,
      NODE_ENV: 'production'
    }
  })
  try {
    const page = await app.firstWindow()
    await page.waitForSelector('.sidebar', { timeout: 60_000 })
    await page.evaluate(() => {
      localStorage.setItem('cove.onboarded', '1')
      localStorage.setItem('cove.connectionsOffered', '1')
    })
    await page.reload()
    await page.waitForSelector('.sidebar')
    await page.evaluate(async (ws) => {
      for (const space of (await window.cove.spacesList()).spaces) {
        await window.cove.spacesSwitch(space.id)
        if ((await window.cove.storeTree()).flatMap((g) => g.workspaces).some((w) => w.id === ws))
          break
      }
    }, workspaceId)
    await app.evaluate(
      ({ BrowserWindow }, target) => {
        BrowserWindow.getAllWindows()[0].setSize(1500, 1000)
        BrowserWindow.getAllWindows()[0].webContents.send('dot:open-chat', target)
      },
      { workspaceId, chatId }
    )
    const chat = page.locator('.easy-chat:visible').first()
    await expect(chat.locator('textarea.easy-input')).toBeVisible({ timeout: 30_000 })
    await page.waitForTimeout(1000) // Let the restored chat's controls finish their fold animation.
    if (!(await chat.getByTestId('chat-settings-button').isVisible()))
      await chat.locator('.easy-input-agent').click()
    await expect(chat.getByTestId('chat-settings-button')).toBeVisible()
    await expect.poll(() => existsSync(mcpFile)).toBe(true)
    const mcp = readFileSync(mcpFile, 'utf8')
    const tool = async (caller: string, name: string, args: object): Promise<string> => {
      const response = await fetch(`${mcp}?ws=${workspaceId}&chat=${caller}`, {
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
      const body = await response.text()
      const json = JSON.parse(
        body.startsWith('{')
          ? body
          : body
              .split('\n')
              .find((line) => line.startsWith('data: '))!
              .slice(6)
      )
      if (json.error) throw new Error(json.error.message)
      return json.result.content.map((item: { text?: string }) => item.text ?? '').join('\n')
    }
    const request = tool(chatId, 'browser_use', { which: 'yours' })
    request.catch(() => {})
    await expect
      .poll(async () => (await page.evaluate(() => window.cove.guardrailPending())).length)
      .toBeGreaterThan(0)
    const mainChat = sql(`select conductorChatId from workspaces where id='${workspaceId}'`)
    const openChat = async (targetChat: string) =>
      app.evaluate(
        ({ BrowserWindow }, target) => {
          BrowserWindow.getAllWindows()[0].webContents.send('dot:open-chat', target)
        },
        { workspaceId, chatId: targetChat }
      )
    await openChat(mainChat)
    const card = page.getByTestId('conductor-escalations').filter({ visible: true })
    await expect(card).toContainText('Use Brave', { timeout: 20_000 })
    for (const theme of ['light', 'dark']) {
      await page.evaluate((t) => {
        document.documentElement.dataset.theme = t
      }, theme)
      await page.waitForTimeout(1000)
      await page.screenshot({ path: join(SHOTS, `consent-card-${theme}.png`) })
    }
    await card.getByTestId('approval-strip-deny').click()
    expect(await request).toContain('Not switched')
    expect(await tool(chatId, 'browser_use', { which: 'yours' })).toContain('Not switched')
    await expect(card).toHaveCount(0)
    expect(await page.evaluate(()=>window.cove.guardrailPending())).toHaveLength(0)
    await openChat(chatId)
    console.log(
      'CHECK: saved refusal shows one card; Deny keeps refusal and the next call shows no card'
    )
    const failure = await page.evaluate(
      ({ workspaceId, chatId }) => window.cove.browsersSet(`${workspaceId}::${chatId}`, 'brave'),
      { workspaceId, chatId }
    )
    expect(failure.ok).toBe(false)
    expect(readFileSync(launches, 'utf8').trim().split('\n')).toHaveLength(1)
    writeFileSync(mode, 'ready')
    for (const theme of ['light', 'dark']) {
      await page.evaluate((t) => {
        document.documentElement.dataset.theme = t
      }, theme)
      await page.screenshot({ path: join(SHOTS, `chat-${theme}.png`) })
      await chat.getByTestId('chat-settings-button').click()
      const browser = chat.getByTestId('setting-browser')
      await expect(browser).toHaveAttribute('data-value', 'brave')
      if (theme === 'light') {
        await browser.getByRole('button', { name: 'Brave', exact: true }).click()
        await expect.poll(() => readFileSync(launches, 'utf8').trim().split('\n').length).toBe(2)
        await expect(browser).toHaveAttribute('data-value', 'brave')
      }
      await page.screenshot({ path: join(SHOTS, `settings-${theme}.png`) })
      await chat.getByTestId('chat-settings-button').click()
    }
    // A real sign-in lifecycle, using only our Node stand-in and temporary profile.
    await tool(chatId, 'browser_navigate', { url: 'about:blank' })
    const pane = page.locator('.external-pane:visible').first()
    await expect(pane).toBeVisible({ timeout: 15_000 })
    await page.evaluate(() => {
      ;(window as any).__signInEvents = []
      window.cove.onBrowsersSigningIn((s) => (window as any).__signInEvents.push(s))
    })
    const help = tool(chatId, 'browser_ask_user', {
      what: 'Stand-in sign-in check; no account or credentials are used.',
      without_agent: true
    })
    await expect(chat.locator('.easy-handoff:visible')).toBeVisible({ timeout: 15_000 })
    await pane.getByRole('button', { name: 'Sign in yourself', exact: true }).click()
    await expect(pane.getByRole('button', { name: 'I’m signed in', exact: true })).toBeVisible({
      timeout: 15_000
    })
    const event = await page.evaluate(() => (window as any).__signInEvents.find((s: any) => s.on))
    expect(event.requestedByScope).toBe(`${workspaceId}::${chatId}`)
    expect(
      await page.evaluate(
        ({ event, workspaceId }) =>
          window.cove.browsersSignInDone(
            'brave',
            event.windowId,
            `${workspaceId}::other-chat::tab`
          ),
        { event, workspaceId }
      )
    ).toBe(false)
    await expect(pane.getByRole('button', { name: 'I’m signed in', exact: true })).toBeVisible()
    for (const theme of ['light', 'dark']) {
      await page.evaluate((t) => {
        document.documentElement.dataset.theme = t
      }, theme)
      await page.waitForTimeout(1000)
      await page.screenshot({ path: join(SHOTS, `owner-done-${theme}.png`) })
    }
    await pane.getByRole('button', { name: 'I’m signed in', exact: true }).click()
    await expect(pane.locator('.external-pane-signin')).toContainText('Saving your sign-in')
    await expect(pane.getByRole('button', { name: 'I’m signed in', exact: true })).toHaveCount(0)
    const handoff = chat.locator('.easy-handoff:visible')
    await handoff.getByRole('button', { name: 'Done', exact: true }).click()
    await help
    console.log(
      'CHECK: another chat Done refused by main; owner Done in the running hidden pane saves the sign-in'
    )
    await expect(pane.locator('.external-pane-signin')).toHaveCount(0, { timeout: 45_000 })
    expect(await tool(mainChat, 'conductor_set_browser', { chatId, which: 'built-in' })).toContain(
      'built-in browser pane'
    )
    expect(
      await page.evaluate((scope) => window.cove.browsersGet(scope), `${workspaceId}::${chatId}`)
    ).toBe('builtin')
    expect(await tool(chatId, 'browser_use', { which: 'yours' })).toContain(
      'Browser tools now drive'
    )
    expect(
      await page.evaluate((scope) => window.cove.browsersGet(scope), `${workspaceId}::${chatId}`)
    ).not.toBe('builtin')
    const otherChat = sql(`select id from chats where workspaceId!='${workspaceId}' limit 1`)
    expect(
      await tool(mainChat, 'conductor_set_browser', { chatId: otherChat, which: 'built-in' })
    ).toContain('No session of this project')
    console.log(
      'CHECK: Conductor switches its agent; agent switches itself; cross-project target refused'
    )
    // A real running stand-in agent, not a painted busy badge; the stores remain a disposable copy.
    const input = chat.locator('textarea.easy-input')
    if (process.env.BROWSER_RETRY_IMAGE) {
      await chat.locator('input[type=file]').setInputFiles(process.env.BROWSER_RETRY_IMAGE)
      await expect(chat.locator('.easy-attachment img').first()).toBeVisible()
    }
    await input.fill('Test this copied chat with the stand-in only.')
    await input.press('Enter')
    await expect(chat.locator('.easy-stop')).toBeVisible({ timeout: 30_000 })
    await expect(chat.getByText('Stand-in browser retry check.', { exact: false })).toBeVisible({
      timeout: 30_000
    })
    for (const theme of ['light', 'dark']) {
      await page.evaluate((t) => {
        document.documentElement.dataset.theme = t
      }, theme)
      await page.waitForTimeout(1000)
      await page.screenshot({ path: join(SHOTS, `running-${theme}.png`) })
    }
    await chat.locator('.easy-stop').click()
    await expect(chat.locator('.easy-stop')).toBeHidden({ timeout: 15_000 })
    console.log(
      'CHECK: clicking selected Brave = exactly one retry, still selected Brave; running stand-in rendered and stopped'
    )
  } catch (error) {
    const page = await app.firstWindow()
    await page.screenshot({ path: join(SHOTS, 'failure.png') }).catch(() => {})
    writeFileSync(
      join(SHOTS, 'failure.txt'),
      await page
        .locator('body')
        .innerText()
        .catch(() => '')
    )
    throw error
  } finally {
    await app.close()
  }
})
