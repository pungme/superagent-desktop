import { describe, expect, it, vi } from 'vitest'
vi.mock('../state', () => ({ useStore: { getState: () => ({}) } }))
vi.mock('./local-menu', () => ({ showLocalMenu: vi.fn() }))
import type { UserApp } from '../../../shared/user-apps'
import { appFills } from './user-apps'

const app = (catalogId: string): UserApp => ({ id: 'a', origin: 'ours', catalogId, working: false, agent: { blank: true } }) as unknown as UserApp
describe('the shared first screen', () => {
  it('stands in for a ready app’s page, and never for Inbox or Meetings, whatever is asked for', () => {
    expect(appFills(app('example-lines'), {})).toBe(true)
    for (const shows of [{}, { a: 'start' as const }, { a: 'page' as const }]) for (const c of ['inbox', 'meetings']) expect(appFills(app(c), shows)).toBe(false)
  })
})
