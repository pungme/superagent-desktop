import { beforeEach, expect, it, vi } from 'vitest'

/** folder-use.ts on a Mac: a drive that is gone is a missing /Volumes/<name>; the root is always there. */
const h = vi.hoisted(() => ({ there: [] as string[] }))
vi.mock('path', async (actual) => {
  const { posix } = await actual<typeof import('path')>()
  return { ...posix, default: posix }
})
vi.mock('fs', async (actual) => {
  const native = (p: string): string => {
    if (h.there.includes(p)) return p
    throw Object.assign(new Error('not there'), { code: 'ENOENT' })
  }
  return { ...(await actual<object>()), realpathSync: Object.assign(native, { native }) }
})
const { folderUse } = await import('./folder-use')

const COPY = '/Volumes/Share-1/P/.worktrees/x'
const use = (cwd: string): object =>
  folderUse(
    {
      prepare: () => ({
        all: () => [{ id: 'c', title: 'Chat', incognito: 0, cwd, project: '/Volumes/Share-1/P' }]
      })
    } as never,
    COPY
  )
beforeEach(() => {
  h.there = ['/', '/Volumes', '/Volumes/Share-1', '/Volumes/Share-1/P', '/Volumes/Share-1/P/.worktrees', COPY]
  vi.spyOn(console, 'log').mockImplementation(() => undefined)
})

it('the same copy under the name its share had before: it cannot tell', () =>
  expect(use('/Volumes/Share/P/.worktrees/x')).toEqual({ state: 'unknown' }))

it('another folder on a drive that is gone, or the same name on one that is there: free', () => {
  expect(use('/Volumes/Usb/other')).toEqual({ state: 'free' })
  h.there.push('/Volumes/Usb')
  expect(use('/Volumes/Usb/P/.worktrees/x')).toEqual({ state: 'free' })
  expect(use('/Users/me/P/.worktrees/x')).toEqual({ state: 'free' })
})
