import { describe, expect, it, vi } from 'vitest'

// The tool file pulls in the store and Electron; only the folder rule is under test here.
vi.mock('./store', () => ({}))
vi.mock('./hooks', () => ({ requestApproval: vi.fn() }))
vi.mock('./util', () => ({ broadcastToWindows: vi.fn() }))
vi.mock('./dot-projects', () => ({ allProjects: () => [] }))

import { refusedProjectFolder } from './app-tools-manage'

const home = '/Users/someone'

describe('refusedProjectFolder', () => {
  it('refuses the whole disk, the home folder and system places', () => {
    for (const p of ['/', home, '/System/Library', '/usr/local', '/etc', '/private/var/db', '/var/folders/x/T'])
      expect(refusedProjectFolder(p, home), p).toBeTruthy()
  })
  it('refuses the Library folder, which holds app data', () => {
    expect(refusedProjectFolder(`${home}/Library/Application Support/x`, home)).toBeTruthy()
    expect(refusedProjectFolder(`${home}/Library`, home)).toBeTruthy()
  })
  it('lets an ordinary project folder through', () => {
    for (const p of [`${home}/HOBBY/superagent`, `${home}/code/app`, '/Users/other/work', '/opt/work/app'])
      expect(refusedProjectFolder(p, home), p).toBeNull()
  })
})
