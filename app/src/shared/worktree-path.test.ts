import { describe, it, expect } from 'vitest'
import { inWorktree, worktreeProject, worktreeRest, worktreeRoot } from './worktree-path'

describe('agent copy paths, Mac and Windows', () => {
  it('reads a Mac path', () => {
    const p = '/Users/a/proj/.worktrees/wt-1/api/src'
    expect(inWorktree(p)).toBe(true)
    expect(worktreeProject(p)).toBe('/Users/a/proj')
    expect(worktreeRest(p)).toBe('wt-1/api/src')
    expect(worktreeRoot(p)).toBe('/Users/a/proj/.worktrees/wt-1')
  })
  it('reads a Windows path', () => {
    const p = 'C:\\Users\\a\\My Projects\\proj\\.worktrees\\wt-1\\api'
    expect(inWorktree(p)).toBe(true)
    expect(worktreeProject(p)).toBe('C:\\Users\\a\\My Projects\\proj')
    expect(worktreeRest(p)).toBe('wt-1\\api')
    expect(worktreeRoot(p)).toBe('C:\\Users\\a\\My Projects\\proj\\.worktrees\\wt-1')
    expect(inWorktree('C:/Users/a/proj/.worktrees/wt-1')).toBe(true)
  })
  it('is no copy otherwise', () => {
    for (const p of ['/Users/a/proj', 'C:\\proj', '/a/.worktrees', '/a/my.worktrees/x', '', null, undefined]) {
      expect(inWorktree(p)).toBe(false)
    }
    expect(worktreeProject('/Users/a/proj')).toBe('/Users/a/proj')
    expect(worktreeRest('/Users/a/proj')).toBeUndefined()
    expect(worktreeRoot('C:\\proj')).toBeNull()
  })
})
