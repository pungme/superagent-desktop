import { afterEach, expect, it, vi } from 'vitest'

/** Main's own refusal: a dictation from an incognito chat is never sent to be cleaned up. No network: fetch is a stand-in. */
const h = vi.hoisted(() => ({ ipc: new Map<string, (...a: unknown[]) => unknown>() }))
vi.mock('electron', () => ({
  app: { isPackaged: false, on: vi.fn() },
  ipcMain: { handle: (c: string, fn: (...a: unknown[]) => unknown) => h.ipc.set(c, fn), on: vi.fn() },
  systemPreferences: {}
}))
vi.mock('./accounts', () => ({
  accountEnv: () => ({ CLAUDE_CODE_OAUTH_TOKEN: 'made-up' }),
  claudeAccountToken: async () => null,
  listAccounts: () => [{ id: 'a', kind: 'token', isDefault: true }]
}))
const { registerDictationIpc } = await import('./dictation')
const { noteIncognito } = await import('./incognito-ids')
registerDictationIpc()

afterEach(() => vi.unstubAllGlobals())

it('sends an ordinary chat’s dictation, and nothing of an incognito one', async () => {
  const fetch = vi.fn(async (_url: string, _init: { body: string }) => ({
    ok: true,
    status: 200,
    json: async () => ({ content: [{ type: 'text', text: 'Water the garden.' }] })
  }))
  vi.stubGlobal('fetch', fetch)
  const clean = h.ipc.get('dictation:cleanup')!
  noteIncognito('hidden-1')
  const input = { raw: 'um water the garden', words: ['Superagent'], before: '', context: 'Person: Wexlobrand' }
  expect(await clean({}, { ...input, chatId: 'hidden-1' })).toMatchObject({ text: 'um water the garden', cleaned: false })
  expect(fetch).not.toHaveBeenCalled()

  expect(await clean({}, { ...input, chatId: 'plain-1' })).toMatchObject({ text: 'Water the garden.', cleaned: true })
  expect(fetch).toHaveBeenCalledTimes(1)
  // The chat's id is for the check only, never sent.
  expect(fetch.mock.calls[0][1].body).not.toContain('plain-1')
})
