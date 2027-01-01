import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({ dir: '' }))
vi.mock('electron', async () => {
  const { EventEmitter } = await import('node:events')
  return {
    app: Object.assign(new EventEmitter(), {
      getPath: () => h.dir, getVersion: () => '0.0.0', isPackaged: false,
      whenReady: () => new Promise(() => undefined)
    }),
    ipcMain: { handle: () => undefined, on: () => undefined },
    BrowserWindow: { getAllWindows: () => [] }, nativeImage: {}, shell: {}, dialog: {},
    powerMonitor: new EventEmitter()
  }
})
vi.mock('../transcripts', () => ({ initTranscripts: () => undefined }))
vi.mock('../companion', () => ({ pushChats: () => undefined, pushTree: () => undefined }))

const store = await import('../store')
const { addPhoneWorkspace } = await import('./workspace-add')
beforeAll(() => {
  h.dir = mkdtempSync(join(tmpdir(), 'phone-workspace-'))
  store.initStore()
})
afterAll(() => {
  store.getDb().close()
  rmSync(h.dir, { recursive: true, force: true })
})

it('persists the phone workspace and group without changing the Mac selection', () => {
  const phone = store.createSpace('Phone')
  const mac = store.createSpace('Mac')
  store.kvSet('space.active', mac)
  const group = store.createGroup('Phone group')
  const request = { groupId: group, name: 'Test mail', path: '/made-up/mail', spaceId: phone }
  const result = addPhoneWorkspace(request, request.path)
  expect(result).toHaveProperty('workspaceId')
  if (!('workspaceId' in result)) throw new Error(result.error)
  expect(store.getWorkspace(result.workspaceId)).toMatchObject({ groupId: group, spaceId: phone })
  expect(store.activeSpaceId()).toBe(mac)
  expect(addPhoneWorkspace(request, request.path)).toEqual(result)
  expect(store.getFullTree().flatMap((g) => g.workspaces).filter((w) => w.path === request.path)).toHaveLength(1)
})

it('keeps the existing default for callers that send no workspace', () => {
  const group = store.createGroup('Old phone group')
  const active = store.activeSpaceId()
  const id = store.createWorkspace(group, 'Old phone', '/made-up/old')
  expect(store.getWorkspace(id)?.spaceId).toBe(active)
})
