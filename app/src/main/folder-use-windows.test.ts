import { beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * folder-use.ts with Windows paths, on any OS: a chat on a drive or share that is gone must not keep every
 * folder of the app for ever (review of 2026-12-28). Only paths are compared; nothing is on disk.
 */
const h = vi.hoisted(() => ({ there: [] as string[], refused: [] as string[] }))
vi.mock('path', async (actual) => {
  const { win32 } = await actual<typeof import('path')>()
  return { ...win32, default: win32 }
})
vi.mock('fs', async (actual) => {
  const native = (p: string): string => {
    const is = (x: string): boolean => x.toLowerCase() === p.toLowerCase()
    if (h.refused.some(is)) throw Object.assign(new Error('refused'), { code: 'EPERM' })
    const real = h.there.find(is)
    if (!real) throw Object.assign(new Error('not there'), { code: 'ENOENT' })
    return real
  }
  return { ...(await actual<object>()), realpathSync: Object.assign(native, { native }) }
})
const { folderUse } = await import('./folder-use')

const COPY = 'C:\\P\\.worktrees\\x'
const use = (...cwds: string[]): object =>
  folderUse(
    {
      prepare: () => ({
        all: () => cwds.map((cwd, i) => ({ id: `c${i}`, title: `Chat ${i}`, incognito: 0, cwd, project: 'C:\\P' }))
      })
    } as never,
    COPY
  )

describe('folderUse on Windows', () => {
  beforeEach(() => {
    h.there = ['C:\\', 'C:\\P', 'C:\\P\\.worktrees', COPY]
    h.refused = []
  })

  it.each(['D:\\usb\\project', '\\\\nas\\share\\project', 'D:\\'])(
    'a chat on %s, which is gone, does not hold a folder on C:',
    (gone) => expect(use(gone)).toEqual({ state: 'free' })
  )

  it('one in the folder still does, however it is spelled', () => {
    expect(use('D:\\gone', 'c:\\p\\.WORKTREES\\X\\')).toEqual({ state: 'used', title: 'Chat 1' })
    expect(use('C:\\P\\.worktrees\\x\\deleted\\sub')).toMatchObject({ state: 'used' })
  })

  // A drive letter mapped to a share: the letter is gone, the share is not.
  it.each(['Z:\\p\\.worktrees\\x', 'Z:\\.WORKTREES\\X\\app', '\\\\old\\share\\x'])(
    'a chat on %s, which is gone and may be this very folder: it cannot tell',
    (gone) => {
      const log = vi.spyOn(console, 'log').mockImplementation(() => undefined)
      expect(use(gone)).toEqual({ state: 'unknown' })
      expect(use(gone, COPY)).toMatchObject({ state: 'used' })
      expect(log).toHaveBeenCalledWith(expect.stringContaining('may be the same folder'))
      log.mockRestore()
    }
  )

  it('the same name on a drive that is there is another folder', () => {
    h.there.push('E:\\')
    expect(use('E:\\q\\.worktrees\\x')).toEqual({ state: 'free' })
  })

  it('a folder that is there but unreadable keeps it, and the log names chat and path once', () => {
    h.refused = ['E:\\locked']
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined)
    expect(use('E:\\locked')).toEqual({ state: 'unknown' })
    expect(use('E:\\locked')).toEqual({ state: 'unknown' })
    expect(log.mock.calls).toEqual([[expect.stringMatching(/E:\\locked \(chat c0\): EPERM/)]])
    log.mockRestore()
  })
})
