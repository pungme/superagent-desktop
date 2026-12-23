import { test, expect, _electron as electron } from '@playwright/test'
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/**
 * Opening a chat puts back a message that was really lost and nothing else (shared/lost-sends.ts;
 * the first rule wrote 7 copies of messages the app had resent, 2026-12-23). COVE_PERF_DATA: a
 * data_copy folder, cloned here. LOST_CHATS: chat ids, each opened in the built app; LOST_GAIN: how
 * many saved rows each gains (`<id>=<n>`, comma separated, 0 when not named). claude is a stand-in
 * that does nothing, every folder a scratch one.
 */
const DATA = process.env.COVE_PERF_DATA
const CHATS = (process.env.LOST_CHATS ?? '').split(',').filter(Boolean)
const GAIN = Object.fromEntries((process.env.LOST_GAIN ?? '').split(',').filter(Boolean).map((p) => p.split('=')))

test.skip(!DATA || !CHATS.length, 'needs COVE_PERF_DATA and LOST_CHATS')

test('opening the chats changes the saved rows by the really lost messages only', async () => {
  test.setTimeout(300_000)
  const tmp = mkdtempSync(join(tmpdir(), 'cove-lost-'))
  const [data, proj, home] = ['data', 'proj', 'home'].map((d) => join(tmp, d))
  for (const d of [data, proj, join(home, '.claude')]) mkdirSync(d, { recursive: true })
  writeFileSync(join(home, '.claude', 'settings.json'), '{}')
  writeFileSync(join(home, '.claude.json'), '{}')
  writeFileSync(join(tmp, 'claude'), '#!/bin/sh\n[ "$1" = --version ] && echo "2.1.314 (Claude Code)"\nexit 0\n')
  chmodSync(join(tmp, 'claude'), 0o755)
  for (const f of ['cove.db', 'transcripts.sqlite']) execFileSync('cp', ['-c', join(DATA!, f), join(data, f)])
  const sql = (file: string, q: string): string =>
    execFileSync('/usr/bin/sqlite3', [join(data, file), q], { maxBuffer: 1 << 28 }).toString().trim()
  sql(
    'cove.db',
    `update chats set provider='claude', cwd=case when cwd is null then null else '${proj}' end;
     update workspaces set path='${proj}';
     delete from conductor_watches; delete from routines; delete from queued_sends;`
  )
  const rows = (id: string): { all: number; person: string[] } => ({
    all: Number(sql('transcripts.sqlite', `select count(*) from transcript_items where chatId='${id}'`)),
    person: sql(
      'transcripts.sqlite',
      `select replace(substr(json_extract(data,'$.msg.text'),1,60),char(10),' ') || ' @' || json_extract(data,'$.msg.id')
       from transcript_items where chatId='${id}' and json_extract(data,'$.msg.role')='user' order by position`
    ).split('\n')
  })
  const before = Object.fromEntries(CHATS.map((id) => [id, rows(id)]))
  const entry = join(process.env.COVE_APP_OUT ?? join(__dirname, '..', 'out'), 'main', 'quiet-launch.cjs')
  copyFileSync(join(__dirname, 'quiet-launch.cjs'), entry)
  const app = await electron.launch({
    args: ['--use-mock-keychain', '--password-store=basic', entry],
    env: {
      ...process.env,
      COVE_E2E_QUIET: '1',
      COVE_NO_GIT_FETCH: '1',
      COVE_USER_DATA: data,
      COVE_E2E_CLAUDE_BIN: join(tmp, 'claude'),
      COVE_E2E_AGY_BIN: '/usr/bin/false',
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
    await page.reload()
    await page.waitForSelector('.sidebar', { timeout: 60_000 })
    for (const chatId of CHATS) {
      const workspaceId = sql('cove.db', `select workspaceId from chats where id='${chatId}'`)
      // A chat of another workspace: main shows that one first (open-request.ts), and so does this.
      const space = sql('cove.db', `select coalesce(nullif(spaceId,''),'default') from workspaces where id='${workspaceId}'`)
      await page.evaluate((id) => window.cove.spacesSwitch(id), space)
      await page.waitForTimeout(800)
      await app.evaluate(
        ({ BrowserWindow }, t) => BrowserWindow.getAllWindows()[0].webContents.send('dot:open-chat', t),
        { workspaceId, chatId }
      )
      console.log('opening', chatId.slice(0, 8))
      // The chat loaded and the put-back looked at it.
      await expect
        .poll(() => page.evaluate((id) => localStorage.getItem(`cove.lostSends:${id}`), chatId), { timeout: 40_000 })
        .toBe('1')
      await page.waitForTimeout(2500)
    }
  } finally {
    if (process.env.LOST_SHOT) await app.windows()[0]?.screenshot({ path: process.env.LOST_SHOT }).catch(() => undefined)
    await app.close().catch(() => undefined)
  }
  for (const id of CHATS) {
    const after = rows(id)
    const was = new Set(before[id].person)
    const added = after.person.filter((p) => !was.has(p))
    console.log(id.slice(0, 8), `rows ${before[id].all} -> ${after.all}`, `added: ${JSON.stringify(added)}`)
    expect.soft([id, after.all - before[id].all, added.length]).toEqual([id, Number(GAIN[id] ?? 0), Number(GAIN[id] ?? 0)])
  }
})
