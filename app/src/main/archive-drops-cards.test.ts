import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'

/** Archiving a conversation or its project, or closing an agent, takes its open key cards along, as deleting does. */
const h = vi.hoisted(() => ({ dir: '' }))
vi.mock('electron', async () => {
  const { EventEmitter } = await import('node:events')
  return {
    app: Object.assign(new EventEmitter(), {
      getPath: () => h.dir,
      getVersion: () => '0.0.0',
      isPackaged: false,
      whenReady: () => new Promise(() => undefined)
    }),
    ipcMain: { handle: () => undefined, on: () => undefined },
    BrowserWindow: { getAllWindows: () => [] },
    nativeImage: {},
    shell: {},
    dialog: {},
    powerMonitor: new EventEmitter()
  }
})
vi.mock('./transcripts', async (actual) => ({
  ...(await actual<object>()),
  initTranscripts: () => undefined,
  transcriptRequest: async () => undefined
}))
vi.mock('./companion', () => ({ pushChats: () => undefined, pushTree: () => undefined }))

const store = await import('./store')
const { closeSession } = await import('./conductor-store')
const { askSecure } = await import('./secure-ask')

beforeAll(() => {
  h.dir = realpathSync(mkdtempSync(join(tmpdir(), 'archive-cards-')))
  store.initStore()
})
afterAll(() => {
  store.getDb().close()
  vi.unstubAllEnvs()
  rmSync(h.dir, { recursive: true, force: true })
})

/** A card that stays up until something takes it away. */
const card = (chatId: string, workspaceId: string): { ended: () => string | null } => {
  let r: string | null = null
  void askSecure(
    {
      chatId,
      workspaceId,
      mark: 'm',
      about: 'x',
      thenCall: 'x',
      open: (signal) => new Promise((f) => signal.addEventListener('abort', () => f('deny')))
    },
    new AbortController().signal,
    600_000
  ).then((x) => (r = x))
  return { ended: () => r }
}
const settle = (): Promise<void> => new Promise((f) => setTimeout(f, 20))

it('archived, its project archived, or closed: the open card goes, and nobody else’s', async () => {
  const ws = store.createWorkspace(store.createGroup('g'), 'p', h.dir)
  const ways: [string, (chat: string) => unknown][] = [
    ['archived', (c) => store.archiveChats([c], true)],
    ['closed', (c) => closeSession({ prepare: () => ({ run: () => ({ changes: 1 }) }) } as never, c)],
    ['its project archived', () => expect(store.archiveProject(ws, true)).toBe(true)]
  ]
  const other = card('elsewhere', 'other-project')
  for (const [what, go] of ways) {
    const id = store.createChat(ws)
    const mine = card(id, ws)
    store.archiveChats([id], false)
    await settle()
    expect(mine.ended(), what).toBeNull()
    go(id)
    await settle()
    expect(mine.ended(), what).toBe('cancelled')
  }
  expect(other.ended()).toBeNull()
})

it('an unused late “Allow once” goes with its project too, and nobody else’s', async () => {
  const ws = store.createWorkspace(store.createGroup('g2'), 'p2', h.dir)
  /** Says yes after the call had ended; the next same call then runs without a card, if the yes is still there. */
  const late = async (chatId: string, workspaceId: string): Promise<() => Promise<string>> => {
    let yes: (a: 'once') => void = () => undefined
    let cards = 0
    const ask = (wait: number): Promise<string> =>
      askSecure(
        {
          chatId,
          workspaceId,
          mark: 'late',
          about: 'x',
          thenCall: 'x',
          open: () => {
            cards++
            return new Promise((f) => (yes = f))
          }
        },
        new AbortController().signal,
        wait
      )
    expect(await ask(5)).toBe('waiting')
    yes('once')
    await settle()
    expect(cards).toBe(1)
    return () => ask(5)
  }
  const id = store.createChat(ws)
  const mine = await late(id, ws)
  const other = await late('elsewhere', 'other-project')
  store.archiveProject(ws, true)
  expect(await mine()).toBe('waiting')
  expect(await other()).toBe('once')
})
