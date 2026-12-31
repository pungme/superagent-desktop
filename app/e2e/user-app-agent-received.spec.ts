import { test, expect } from '@playwright/test'
import { readFileSync, writeFileSync, mkdirSync, copyFileSync } from 'node:fs'
import { join } from 'node:path'
import { execFileSync } from 'node:child_process'
import { inApp, onAppsPage, rig, shoot } from './_user-apps'
for (const theme of ['light','dark']) test(`received app stays Claude in menu and on direct backend requests ${theme}`, async () => {
 test.setTimeout(120000)
 const r=rig()
 if(process.env.COVE_PERF_DATA) {
  for(const f of ['cove.db','transcripts.sqlite']) execFileSync('cp',['-c',join(process.env.COVE_PERF_DATA,f),join(r.data,f)])
  const scratch=join(r.tmp,'proj')
  execFileSync('/usr/bin/sqlite3',[join(r.data,'cove.db'),`update chats set provider='claude', cwd=case when cwd is null then null else '${scratch}' end; update workspaces set path='${scratch}';`])
 }
 const bin=join(r.tmp,'home','.local','bin');mkdirSync(bin,{recursive:true})
 copyFileSync(join(r.tmp,'claude'),join(bin,'claude'))
 for(const name of ['codex','gemini','agy']) copyFileSync(join(r.tmp,'bin',name),join(bin,name))
 const file=join(r.tmp,'review.superagent-app')
 writeFileSync(file,JSON.stringify({superagentApp:1,name:'Review received',line:'A test app',icon:'leaf',color:'green',files:{'index.html':Buffer.from('<!doctype html><title>Review received</title><style>:root{color-scheme:light dark}body{font:18px system-ui;color:CanvasText;background:Canvas;padding:24px}</style><h1>Review received</h1>').toString('base64')}}))
 const {app,page}=await r.launch()
 try {
  test.skip(!await page.evaluate(()=>typeof (window.cove.userApps as {fileRead?:unknown}).fileRead === 'function'), 'Requires #703 received-app integration')
  await app.evaluate(({nativeTheme},t)=>{nativeTheme.themeSource=t as 'light'|'dark'},theme)
  await page.evaluate(t=>localStorage.setItem('cove.theme',t),theme)
  await page.reload()
  await page.evaluate(()=>{window.cove.kvSet('cove.provider','codex'); localStorage.setItem('cove.provider','codex')})
  const got=await page.evaluate(async path=>{const opened=await window.cove.userApps.fileRead(path);if(!opened||!('token' in opened))throw Error(JSON.stringify(opened));return window.cove.userApps.fileAdd(opened.token)},file)
  expect(got && 'id' in got).toBe(true)
  let a=await page.evaluate(async id=>(await window.cove.userApps.list()).find(a=>a.id===id)!, (got as {id:string}).id)
  await page.evaluate(id=>window.cove.userApps.open(id),a.id)
  await page.getByTestId('app-bar').getByRole('button',{name:'Change',exact:true}).click()
  const composer=page.locator('textarea.easy-input:visible').first();await expect(composer).toBeFocused()
  const settings=page.getByRole('button',{name:'Show the settings',exact:true});if(await settings.isVisible())await settings.click()
  const pill=page.locator('button[title="Which agent and account run this chat"]:visible')
  await expect(pill).toContainText('Claude')
  expect(await page.evaluate(async id=>(await window.cove.chatListAll()).find(c=>c.id===id)?.provider,a.chatId)).toBe('claude')
  expect(await page.evaluate(()=>localStorage.getItem('cove.provider'))).toBe('codex')
  await expect(composer).toHaveAttribute('placeholder',/Change this agent/)
  // Its page may not be open yet, and then nothing is written (25 of 32 runs): wait until it is.
  await expect.poll(async()=>{
   const said=await inApp(app,a.id,`superagent.data.set('retained',42); superagent.data.get('retained')`)
   return said
  }).toBe(42)
  const oldChat=a.chatId
  await page.evaluate(id=>window.cove.chatDelete(id),oldChat)
  await (await onAppsPage(page, a.id)).click({button:'right'})
  await page.getByRole('menuitem',{name:'Change',exact:true}).click()
  await expect(composer).toBeFocused()
  a=await page.evaluate(async id=>(await window.cove.userApps.list()).find(a=>a.id===id)!,a.id)
  expect(a.chatId).not.toBe(oldChat)
  expect(await page.evaluate(async id=>(await window.cove.chatListAll()).find(c=>c.id===id)?.provider,a.chatId)).toBe('claude')
  await expect.poll(()=>inApp(app,a.id,`superagent.data.get('retained')`)).toBe(42)
  if(await settings.isVisible())await settings.click()
  await expect(pill).toContainText('Claude')
  // What its agent may do is fixed, and said as it is: never the person's own mode.
  const said=page.locator('[data-testid="chat-settings-button"]:visible')
  await expect(said).toContainText('Only this agent')
  await expect(said).not.toContainText('Full access')
  await said.click()
  await expect(page.getByTestId('setting-mode')).toContainText('Somebody else made this agent')
  await expect(page.getByTestId('setting-mode').getByRole('button')).toHaveCount(0)
  await expect(page.getByTestId('setting-browser')).toHaveCount(0)
  await expect(page.getByTestId('chat-settings-panel')).not.toContainText('Full access')
  if(process.env.APPS_SHOTS) await shoot(app,page,a.id,join(process.env.APPS_SHOTS,`received-settings-${theme}.png`))
  await said.click()
  console.log('CHECK received creation and recreated chat: stored Claude; data preserved; default Codex unchanged')
  await pill.click()
  await expect(page.locator('.easy-agent-group:visible')).toHaveCount(1)
  await expect(page.locator('.easy-agent-group:visible')).toHaveAttribute('data-provider','claude')
  for(const width of [1440,800]) {
   await app.evaluate(({BrowserWindow},w)=>BrowserWindow.getAllWindows()[0].setSize(w,900),width)
   await page.waitForTimeout(700) // let the responsive split settle after resizing
   await page.getByTestId('app-bar').getByRole('button',{name:'Change',exact:true}).click()
   if(await settings.isVisible())await settings.click()
   if(!await page.locator('.easy-agent-group:visible').count())await pill.click()
   const menuBox=await page.locator('.easy-agent-menu:visible').boundingBox()
   expect(menuBox).toBeTruthy()
   expect(menuBox!.x+menuBox!.width).toBeLessThanOrEqual(await page.evaluate(()=>innerWidth))
   if(process.env.APPS_SHOTS) await shoot(app,page,a.id,join(process.env.APPS_SHOTS,`received-agent-${theme}-${width}.png`))
  }
  await pill.click()
  console.log('REVIEW received menu: Claude only')
  for(const provider of ['codex','antigravity'] as const){
   await page.evaluate(async ({chatId,provider})=>{await window.cove.chatUpdate(chatId,{provider,claudeSessionId:null})}, {chatId:a.chatId,provider})
   const lines=()=>readFileSync(r.log,'utf8').split('\n').filter(Boolean).map(l=>JSON.parse(l) as {start?:true;text?:string;pid:number;cwd:string;args:string[]})
   const before=lines().length
   const sid=await page.evaluate(({chatId,provider})=>window.cove.agentStart({chatId,provider,cwd:'/tmp',permissionMode:'bypassPermissions'}),{chatId:a.chatId,provider})
   // Other chats start agents too. Which process this request got: the one that is given its words, wherever it runs.
   const words=`who-got-this-${provider}`
   await page.evaluate(({sid,words})=>window.cove.agentSend(sid,words),{sid,words})
   await expect.poll(()=>lines().filter(l=>l.text?.includes(words)).length).toBe(1)
   const now=lines(),got=now.find(l=>l.text?.includes(words))!
   const started=now.slice(before).find(l=>l.start&&l.pid===got.pid)
   expect(started,'a new start, made by this request').toBeTruthy()
   expect(started!.cwd).toContain(`/apps/${a.id}/files`)
   expect(now.slice(before).filter(l=>/^(\/private)?\/tmp(\/|$)/.test(l.cwd)),'nothing runs in the folder it asked for').toEqual([])
   expect(started!.args).toEqual(expect.arrayContaining(['--restricted','--safe-mode','--strict-mcp-config']))
   console.log('REVIEW requested '+provider+': Claude stand-in started, confined flags and app folder verified')
   await page.evaluate(id=>window.cove.agentStop(id),sid)
   await page.reload()
   await page.evaluate(id=>window.cove.userApps.open(id),a.id)
   await page.getByTestId('app-bar').getByRole('button',{name:'Change',exact:true}).click()
   await expect.poll(async()=>page.evaluate(async id=>(await window.cove.chatListAll()).find(c=>c.id===id)?.provider,a.chatId)).toBe('claude')
   const settingsAgain=page.getByRole('button',{name:'Show the settings',exact:true});if(await settingsAgain.isVisible())await settingsAgain.click()
   await expect(pill).toContainText('Claude')
  }
 } finally {await app.close()}
})
