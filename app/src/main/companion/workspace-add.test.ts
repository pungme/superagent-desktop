import { beforeEach, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({
  projects: [] as { id: string; path: string; spaceId: string; groupId: string }[],
  created: [] as unknown[][]
}))
vi.mock('../store', () => ({
  getFullTree: () => ['hobby', 'elsewhere'].map((id) => ({
    id, workspaces: h.projects.filter((w) => w.groupId === id)
  })),
  listSpaces: () => [{ id: 'default' }, { id: 'wepush' }],
  createWorkspace: (groupId: string, name: string, path: string, spaceId?: string) => {
    h.created.push([groupId, name, path, spaceId])
    const id = `p-${h.created.length}`
    h.projects.push({ id, groupId, path, spaceId: spaceId ?? 'wepush' })
    return id
  }
}))
import { addPhoneWorkspace, workspaceAdd } from './workspace-add'

beforeEach(() => { h.projects = []; h.created = [] })
const ask = (extra: object = {}) => workspaceAdd.parse({
  groupId: 'hobby', name: 'Test mail', path: '/made-up/mail', spaceId: 'default', ...extra
})

it('keeps the phone workspace and group when the Mac shows another workspace', () => {
  const result = addPhoneWorkspace(ask(), '/made-up/mail')
  expect(result).toEqual({ workspaceId: 'p-1' })
  expect(h.created).toEqual([['hobby', 'Test mail', '/made-up/mail', 'default']])
  expect(h.projects[0]).toMatchObject({ groupId: 'hobby', spaceId: 'default' })
})

it('reuses a half-made project in another space and group without moving or duplicating it', () => {
  h.projects.push({ id: 'half-made', path: '/made-up/mail', spaceId: 'wepush', groupId: 'elsewhere' })
  for (let n = 0; n < 2; n++) expect(addPhoneWorkspace(ask(), '/made-up/mail')).toEqual({ workspaceId: 'half-made' })
  expect(h.created).toEqual([])
  expect(h.projects).toEqual([{ id: 'half-made', path: '/made-up/mail', spaceId: 'wepush', groupId: 'elsewhere' }])
})

it('a repeated add creates just one project', () => {
  const first = addPhoneWorkspace(ask(), '/made-up/mail')
  expect(addPhoneWorkspace(ask(), '/made-up/mail')).toEqual(first)
  expect(h.created).toHaveLength(1)
})

it('older phones keep the existing Mac-workspace default', () => {
  addPhoneWorkspace(ask({ spaceId: undefined }), '/made-up/mail')
  expect(h.projects[0].spaceId).toBe('wepush')
})

it('a deleted workspace or group gives an error without adding anything', () => {
  expect(addPhoneWorkspace(ask({ spaceId: 'gone' }), '/made-up/mail')).toHaveProperty('error')
  expect(addPhoneWorkspace(ask({ groupId: 'gone' }), '/made-up/mail')).toEqual({
    error: 'That project group no longer exists. Choose a group and try again.'
  })
  expect(h.created).toEqual([])
})
