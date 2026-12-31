import { expect, it, vi } from 'vitest'
import type { UserApp } from '../../../shared/user-apps'

vi.mock('../state', () => ({ useStore: { getState: () => ({}) } }))
import { refreshApps, useUserApps } from './user-apps'

it('a list that could not be read is not an empty one; asked again, it is there', async () => {
  const list = vi.fn<() => Promise<UserApp[]>>()
  vi.stubGlobal('window', { cove: { userApps: { list } } })
  vi.stubGlobal('localStorage', { getItem: () => null })
  const now = (): unknown[] => {
    const s = useUserApps.getState()
    return [s.loaded, s.failed, s.apps.length]
  }
  expect(now()).toEqual([false, false, 0])
  list.mockRejectedValueOnce(new Error('not now'))
  await refreshApps()
  expect(now()).toEqual([false, true, 0])
  list.mockResolvedValueOnce([{ id: 'a' } as UserApp])
  await refreshApps()
  expect(now()).toEqual([true, false, 1])
  // Known once, they stay on screen when a later look fails.
  list.mockRejectedValueOnce(new Error('not now'))
  await refreshApps()
  expect(now()).toEqual([true, true, 1])
})
