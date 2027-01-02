import { mkdirSync, mkdtempSync, realpathSync, rmSync, truncateSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'

/** The phone asks for a question's picture: the window's own limit holds, and nothing above it is decoded. */
const h = vi.hoisted(() => ({ dir: '', read: [] as string[] }))
vi.mock('electron', async () => {
  const { EventEmitter } = await import('node:events')
  return {
    app: Object.assign(new EventEmitter(), { getPath: () => h.dir, getVersion: () => '0.0.0', isPackaged: false, whenReady: () => new Promise(() => undefined) }),
    safeStorage: { isEncryptionAvailable: () => true, encryptString: (t: string) => Buffer.from(t), decryptString: (b: Buffer) => b.toString() },
    ipcMain: { handle: () => undefined, on: () => undefined },
    BrowserWindow: { getAllWindows: () => [] },
    nativeImage: { createFromPath: (p: string) => (h.read.push(p), { isEmpty: () => false, getSize: () => ({ width: 10, height: 10 }), toJPEG: () => Buffer.from('J') }) },
    shell: {},
    dialog: {},
    powerMonitor: new EventEmitter()
  }
})
vi.mock('../transcripts', async (actual) => ({ ...(await actual<object>()), initTranscripts: () => undefined, transcriptRequest: async () => undefined }))
const store = await import('../store')
const { handleRpc } = await import('./rpc')
const tools = await import('../conductor-tools')
const { PICTURE_MAX_BYTES } = await import('../picture-size')

let main = ''
let proj = ''
beforeAll(async () => {
  h.dir = realpathSync(mkdtempSync(join(tmpdir(), 'picture-limit-')))
  await store.registerStoreIpc()
  store.ensureDesktopWorkspace()
  tools.registerConductorIpc()
  tools.setGeneratingProbe(() => false)
  proj = join(h.dir, 'p')
  mkdirSync(proj)
  const db = store.getDb()
  db.prepare("INSERT INTO devices (id, name, secret, tokenHash, createdAt) VALUES ('ph','ph',x'00','',1)").run()
  const group = (db.prepare('SELECT id FROM groups LIMIT 1').get() as { id: string }).id
  const row: Record<string, unknown> = { id: 'w1', path: proj, name: 'w1' }
  for (const c of db.prepare('PRAGMA table_info(workspaces)').all() as { name: string; notnull: number; dflt_value: unknown; type: string }[])
    if (!(c.name in row) && c.notnull && c.dflt_value === null) row[c.name] = /INT|REAL/i.test(c.type) ? 1 : c.name === 'groupId' ? group : 'app'
  const k = Object.keys(row)
  db.prepare(`INSERT INTO workspaces (${k.join(',')}) VALUES (${k.map(() => '?').join(',')})`).run(...k.map((x) => row[x]))
  expect(await handleRpc('conductor.enable', { workspaceId: 'w1' }, 'ph')).toMatchObject({ ok: true })
  main = (db.prepare("SELECT conductorChatId c FROM workspaces WHERE id='w1'").get() as { c: string }).c
}, 60_000)
afterAll(async () => {
  ;(await import('../session-git')).setGitUpdateHandler(null)
  store.getDb().close()
  rmSync(h.dir, { recursive: true, force: true })
})

it('a picture as large as the limit is sent, a larger one is refused before it is read', async () => {
  const at = (n: string, bytes: number): string => {
    writeFileSync(join(proj, n), 'x')
    truncateSync(join(proj, n), bytes)
    return join(proj, n)
  }
  const fits = at('fits.png', PICTURE_MAX_BYTES)
  const over = at('over.png', PICTURE_MAX_BYTES + 1)
  const ask = '```ask\n' + JSON.stringify({ question: 'Which?', options: [{ label: 'A' }, { label: 'B' }] }) + '\n```'
  const text = `![A](${fits})\n![B](${over})\n![C](https://x.test/c.png)\n\n${ask}`
  store.getDb().prepare("INSERT INTO chat_events(chatId,seq,ts,kind,data) VALUES(?,1,?,'assistant',?)").run(main, Date.now() - 1000, JSON.stringify({ kind: 'assistant', text }))
  await vi.waitFor(() => expect(tools.decisionsFor('w1')?.open[0]?.askImages?.map((im) => im.src)).toEqual([fits, over]), { timeout: 15_000, interval: 200 })
  const get = (path: string): Promise<unknown> => handleRpc('conductor.image', { workspaceId: 'w1', chatId: main, path }, 'ph')
  h.read.length = 0
  expect(await get(fits)).toMatchObject({ ok: true, result: { kind: 'image' } })
  expect(await get(over)).toMatchObject({ ok: false, error: { message: 'that picture is too large to send' } })
  expect(h.read).toEqual([fits])
}, 30_000)
