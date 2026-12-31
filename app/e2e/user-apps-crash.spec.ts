import { expect, test, type ElectronApplication } from '@playwright/test'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { inApp, openPage, rig } from './_user-apps'

/**
 * No page of an app may take Superagent down (review of 2026-12-28). Electron 39 ends the whole app
 * when a page shows `<datalist>` suggestions in a window that is not on screen, which is every
 * window of a quiet run (see `disown`, main/user-app-lock.ts). On a build without it each of the
 * numbered steps here ends with it.
 */
const LIST = `<input id=field list=names><datalist id=names></datalist><script>
const field=document.querySelector('#field'),names=document.querySelector('#names')
const redraw=()=>names.replaceChildren(new Option('Review lift'))
window.times=0
setInterval(()=>{field.value='Review lift';field.focus();redraw();window.times++},150)
</script>`
const doc = (body: string): string =>
  `<!doctype html><meta charset="utf-8"><title>One</title><h1>One</h1>${body}`

const owned = (app: ElectronApplication, id: string): Promise<boolean> =>
  app.evaluate(({ webContents }, id) => {
    const wc = webContents.getAllWebContents().find((w) => w.getURL().startsWith(`sa-app://${id}/`))
    return !!(wc as unknown as { getOwnerBrowserWindow: () => unknown }).getOwnerBrowserWindow()
  }, id)

test('suggestions in a page, a frame of it, or the unseen check do not end Superagent', async () => {
  test.setTimeout(120_000)
  const r = rig()
  const { app, page } = await r.launch()
  let exit: unknown = null
  app.process().on('exit', (code, signal) => (exit = { code, signal }))
  const alive = async (): Promise<void> => {
    await new Promise((d) => setTimeout(d, 1500))
    expect(exit, 'Superagent ended').toBeNull()
    expect(await page.evaluate(() => !!window.cove)).toBe(true)
  }
  const add = async (body: string): Promise<{ id: string; chatId: string }> => {
    const file = join(r.tmp, 'page.superagent-app')
    const html = Buffer.from(doc(body)).toString('base64')
    writeFileSync(
      file,
      JSON.stringify({ superagentApp: 1, name: 'Sent', files: { 'index.html': html } })
    )
    return page.evaluate(async (file) => {
      const f = await window.cove.userApps.fileRead(file)
      if (!f || !('token' in f)) throw new Error('not read')
      const a = await window.cove.userApps.fileAdd(f.token)
      return (await window.cove.userApps.list()).find((x) => x.id === (a as { id: string }).id)!
    }, file)
  }
  try {
    // 1. The page itself.
    const one = await add(LIST)
    await expect.poll(() => inApp(app, one.id, 'window.times>3'), { timeout: 15_000 }).toBe(true)
    await alive()
    expect(await owned(app, one.id)).toBe(false)

    // 2. A frame with a process rule of its own.
    const two = await add(
      `<iframe sandbox="allow-scripts" srcdoc="${LIST.replaceAll('&', '&amp;').replaceAll('"', '&quot;')}"></iframe>`
    )
    await expect.poll(() => inApp(app, two.id, 'document.title'), { timeout: 15_000 }).toBe('One')
    await alive()

    // Taken off screen and put back: attaching it must not bring the owner back.
    await page.evaluate((id) => window.cove.userApps.open(id), one.id)
    await alive()
    expect(await owned(app, one.id)).toBe(false)

    // 3. The unseen window an app's own agent looks through.
    const ours = await page.evaluate(async () => {
      const a = await window.cove.userApps.addOurs('bills')
      return (await window.cove.userApps.list()).find((x) => x.id === a?.id)!
    })
    writeFileSync(join(r.data, 'apps', ours.id, 'files', 'index.html'), doc(LIST))
    await page.evaluate(
      (chatId) => window.cove.agentStart({ chatId, workspaceId: '__desktop_chat__' }),
      ours.chatId
    )
    let config = ''
    await expect
      .poll(() => {
        for (const l of readFileSync(r.log, 'utf8').split('\n').filter(Boolean)) {
          const args: string[] = JSON.parse(l).args ?? []
          if (args.includes('--mcp-config')) config = args[args.indexOf('--mcp-config') + 1]
        }
        return config
      })
      .not.toBe('')
    const servers = JSON.parse(readFileSync(config, 'utf8')).mcpServers as Record<
      string,
      { url: string }
    >
    const url = Object.values(servers)[0].url
    const res = await fetch(url, {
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
          name: 'apps_check',
          arguments: {
            id: ours.id,
            run: 'await new Promise(r=>setTimeout(r,1200));return window.times>3'
          }
        }
      })
    }).then((x) => x.text())
    expect(res).toContain('true')
    await alive()
  } finally {
    if (!exit) await app.close()
  }
})

test('a page still gets the file the person picks, and only then', async () => {
  test.setTimeout(60_000)
  const r = rig()
  const { app, page } = await r.launch()
  try {
    const ours = await page.evaluate(() => window.cove.userApps.addOurs('bills'))
    const id = ours!.id
    writeFileSync(
      join(r.data, 'apps', id, 'files', 'index.html'),
      doc(
        '<input type=file id=f accept=".csv" onchange="this.files[0].text().then(t=>window.got=t)">'
      )
    )
    await openPage(app, page, id)
    await page.evaluate((id) => window.cove.userApps.reload(id), id)
    await expect
      .poll(async () => {
        await app.evaluate(({ webContents }, id) => {
          const wc = webContents
            .getAllWebContents()
            .find((w) => w.getURL().startsWith(`sa-app://${id}/`))
          if (wc && wc.getTitle() !== 'One') wc.reload()
        }, id)
        return inApp(app, id, 'document.title')
      })
      .toBe('One')
    const csv = join(r.tmp, 'list.csv')
    writeFileSync(csv, 'milk,2')
    const asked = await app.evaluateHandle(({ dialog }, csv) => {
      const seen: unknown[] = []
      dialog.showOpenDialog = (async (_w: unknown, o: unknown) => {
        seen.push(o)
        return { canceled: false, filePaths: [csv] }
      }) as never
      return seen
    }, csv)
    // Not on screen: nothing is shown.
    await inApp(app, id, "document.querySelector('#f').click()")
    await page.waitForTimeout(700)
    expect(await asked.jsonValue()).toEqual([])
    await app.evaluate(({ BrowserWindow }) => {
      BrowserWindow.getAllWindows()[0].isVisible = () => true
    })
    await inApp(app, id, "document.querySelector('#f').click()")
    await expect.poll(() => inApp(app, id, 'window.got')).toBe('milk,2')
    expect(await asked.jsonValue()).toEqual([
      { properties: ['openFile'], filters: [{ name: 'Files', extensions: ['csv'] }] }
    ])
  } finally {
    await app.close()
  }
})
