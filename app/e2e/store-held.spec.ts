import { test, expect, _electron as electron, ElectronApplication, Page } from '@playwright/test'
import { join } from 'path'
import { existsSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { spawn, type ChildProcess } from 'child_process'

/**
 * Another program on the app's own store while it runs (2026-12-01: an agent's
 * `sqlite3 <live cove.db> .backup …` and the app said "could not open its data"). The app keeps
 * writing while `sqlite3 .backup` and a long read transaction run on its cove.db, starts while they
 * hold it, and never shows the fatal dialog (a dialog would block main, so every call here would
 * hang). Prereq: `npm run build`.
 */

const SQLITE = '/usr/bin/sqlite3'
let userDataDir: string
let projectDir: string
let backupDir: string
const kids: ChildProcess[] = []

const launch = (): Promise<ElectronApplication> =>
  electron.launch({
    args: [join(__dirname, '..', 'out', 'main', 'index.js')],
    env: {
      ...process.env,
      COVE_USER_DATA: userDataDir,
      COVE_E2E_PROJECT: projectDir,
      // If it does give up, quit instead of waiting on a dialog nobody answers.
      COVE_E2E_STORE_ANSWER: 'quit',
      NODE_ENV: 'production'
    }
  })

/** A long read transaction from another process, until killed. */
function holdRead(db: string): ChildProcess {
  const p = spawn(SQLITE, [db], { stdio: ['pipe', 'ignore', 'ignore'] })
  p.stdin!.write('BEGIN; SELECT count(*) FROM sqlite_master; SELECT count(*) FROM chats;\n')
  kids.push(p)
  return p
}
function backup(db: string, dest: string): Promise<number | null> {
  const p = spawn(SQLITE, [db, `.backup ${dest}`], { stdio: 'ignore' })
  kids.push(p)
  return new Promise((r) => p.on('exit', r))
}

async function writesKeepGoing(window: Page, ms: number): Promise<number> {
  return window.evaluate(async (ms) => {
    const tree = await window.cove.storeTree()
    const ws = tree.flatMap((g) => g.workspaces).find((w) => w.name === 'e2e-project')!
    let n = 0
    const until = Date.now() + ms
    while (Date.now() < until) {
      await window.cove.chatCreate(ws.id)
      window.cove.kvSet('e2e.held', String(n))
      n++
      await new Promise((r) => setTimeout(r, 20))
    }
    return n
  }, ms)
}

test.skip(!existsSync(SQLITE), 'needs /usr/bin/sqlite3')

test.beforeAll(() => {
  userDataDir = mkdtempSync(join(tmpdir(), 'cove-e2e-held-'))
  projectDir = mkdtempSync(join(tmpdir(), 'cove-e2e-held-proj-'))
  backupDir = mkdtempSync(join(tmpdir(), 'cove-e2e-held-bak-'))
  mkdirSync(projectDir, { recursive: true })
  writeFileSync(join(projectDir, 'README.md'), '# held\n')
})
test.afterAll(() => {
  for (const k of kids) k.kill('SIGKILL')
  for (const d of [userDataDir, projectDir, backupDir]) rmSync(d, { recursive: true, force: true })
})

test('keeps writing while sqlite3 .backup and a long read hold its cove.db, and starts while they do', async () => {
  test.setTimeout(120_000)
  let app = await launch()
  let window = await app.firstWindow()
  await window.waitForLoadState('domcontentloaded')
  expect(await writesKeepGoing(window, 500)).toBeGreaterThan(3)

  const db = join(userDataDir, 'cove.db')
  const reader = holdRead(db)
  const done = backup(db, join(backupDir, 'one.db'))
  const n = await writesKeepGoing(window, 4000)
  expect(n).toBeGreaterThan(20)
  reader.kill('SIGKILL')
  expect(await done).toBe(0)

  // A restart while another program holds the file.
  await app.close()
  const reader2 = holdRead(db)
  const done2 = backup(db, join(backupDir, 'two.db'))
  app = await launch()
  window = await app.firstWindow()
  await window.waitForLoadState('domcontentloaded')
  expect(await writesKeepGoing(window, 2000)).toBeGreaterThan(10)
  reader2.kill('SIGKILL')
  await done2
  await app.close()
})
