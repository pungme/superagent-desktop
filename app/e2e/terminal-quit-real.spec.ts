import { test, expect } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { rig } from './_user-apps'

const DATA = process.env.COVE_PERF_DATA
const OUT = process.env.PTY_REPORT
test.skip(!DATA || !OUT, 'set COVE_PERF_DATA to a data_copy folder and PTY_REPORT')

test('real stores: terminals, a running stand-in, large chats and restart persistence', async () => {
  test.setTimeout(180_000)
  const r = rig()
  mkdirSync(OUT!, { recursive: true })
  for (const f of ['cove.db', 'transcripts.sqlite'])
    execFileSync('/bin/cp', ['-c', join(DATA!, f), join(r.data, f)])
  const sql = (db: string, query: string): string =>
    execFileSync('/usr/bin/sqlite3', [join(r.data, db), query], { encoding: 'utf8' }).trim()
  // Only the disposable copy: all processes use the stand-in and scratch project.
  sql(
    'cove.db',
    `update chats set provider='claude', cwd='${join(r.tmp, 'proj')}', conductorKeepOff=1, keepUntilDone=0;
    update workspaces set path='${join(r.tmp, 'proj')}'; update routines set enabled=0;
    delete from kv where key in ('restartResume.running','resumeAfterUpdate');`
  )
  const shape = JSON.parse(
    sql(
      'transcripts.sqlite',
      `select json_object('items',count(*),'longest',max(length(data)),
    'errors',sum(data like '%"error"%'),'images',sum(data like '%"images"%')) from transcript_items;`
    )
  )
  expect(shape.items).toBeGreaterThan(1000)
  expect(shape.longest).toBeGreaterThan(10000)
  expect(shape.errors).toBeGreaterThan(0)
  expect(shape.images).toBeGreaterThan(0)
  const largeChat = sql(
    'transcripts.sqlite',
    'select chatId from transcript_items group by chatId order by count(*) desc limit 1'
  )
  const { app, page } = await r.launch({ SHELL: '/bin/sh', FAKE_MS: '600000' })
  try {
    await page.evaluate(() => window.cove.spacesSwitch('default'))
    await page.reload()
    const project = await page.evaluate(async () => {
      const ws = (await window.cove.storeTree())
        .flatMap((g) => g.workspaces)
        .find((w) => w.name === 'superagent')!
      const sessions = (await window.cove.conductorGet(ws.id))!.sessions
      return {
        id: ws.id,
        agents: sessions.length,
        chat: sessions.find((s) => s.status !== 'closed')!.chatId
      }
    })
    expect(project.agents).toBeGreaterThanOrEqual(17)
    await page.evaluate(
      (id) => window.cove.conductorSend(id, 'Keep working until stopped.'),
      project.chat
    )
    await expect.poll(() => readFileSync(r.log, 'utf8')).toContain('"start":true')
    await page
      .getByTestId('sidebar-conductor-row')
      .filter({ hasText: 'superagent' })
      .first()
      .locator('.sidebar-conductor-name')
      .click()
    await expect(page.getByTestId('conductor-panel').filter({ visible: true })).toBeVisible()
    for (const theme of ['light', 'dark']) {
      await app.evaluate(({ BrowserWindow }, theme) => {
        BrowserWindow.getAllWindows()[0].webContents.send('app:set-theme', { theme })
      }, theme)
      await page.waitForTimeout(500)
      await page.screenshot({ path: join(OUT!, `conductor-${theme}.png`) })
    }
    await page.evaluate((id) => window.cove.dotOpen(id), largeChat)
    await expect(page.locator('.tile-term-btn:visible').first()).toBeVisible()
    await page.locator('.tile-term-btn:visible').first().click()
    await expect(page.getByTestId('terminal-pane')).toBeVisible()
    for (let i = 0; i < 4; i++) await page.getByLabel('New terminal tab').click()
    await expect(page.locator('.term-tab')).toHaveCount(5)
    const desk = await page.getByTestId('terminal-pane').getAttribute('data-desk')
    await page.evaluate(
      async ({ desk, cwd }) => {
        for (const tab of await window.cove.termList(desk!))
          window.cove.termWrite(
            tab.id,
            "trap '' HUP; echo READY-$$; while :; do echo terminal-output; sleep 0.02; done\r"
          )
      },
      { desk, cwd: join(r.tmp, 'proj') }
    )
    await page.waitForTimeout(500)
    for (const theme of ['light', 'dark']) {
      await app.evaluate(({ BrowserWindow }, theme) => {
        BrowserWindow.getAllWindows()[0].webContents.send('app:set-theme', { theme })
      }, theme)
      await page.waitForTimeout(500)
      await page.screenshot({ path: join(OUT!, `terminals-${theme}.png`) })
    }
    const proc = app.process()
    const exited = new Promise((resolve) =>
      proc.once('exit', (code, signal) => resolve({ code, signal }))
    )
    await app.evaluate(({ app }) => {
      setImmediate(() => app.quit())
    })
    expect(await exited).toEqual({ code: 0, signal: null })
    const after = Number(sql('transcripts.sqlite', 'select count(*) from transcript_items'))
    expect(after).toBeGreaterThanOrEqual(shape.items)
    writeFileSync(
      join(OUT!, 'real-data.json'),
      JSON.stringify(
        { ...shape, agents: project.agents, itemsAfter: after, quit: 'exit 0' },
        null,
        2
      )
    )
  } finally {
    if (app.process().exitCode === null && app.process().signalCode === null) await app.close()
  }
})
