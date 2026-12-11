import { describe, expect, it } from 'vitest'
import { bundledGitRoot, findGitBash, installedGitRoots, withGitBash } from './git-bash'

const RES = 'C:\\Users\\Ann\\AppData\\Local\\Programs\\superagent\\resources'
const has =
  (...files: string[]) =>
  (p: string) =>
    files.includes(p)
const BUNDLED_BASH = `${RES}\\git\\bin\\bash.exe`
const BUNDLED_RAW = `${RES}\\git\\usr\\bin\\bash.exe`
const SYSTEM_BASH = 'C:\\Program Files\\Git\\bin\\bash.exe'

describe('finding git-bash', () => {
  it('the bundled Git sits under resources/git', () => {
    expect(bundledGitRoot(RES)).toBe(`${RES}\\git`)
  })
  it('prefers the bundled bash over a Git the person installed', () => {
    const env = { ProgramFiles: 'C:\\Program Files' }
    expect(findGitBash(env, RES, has(BUNDLED_BASH, SYSTEM_BASH))).toBe(BUNDLED_BASH)
  })
  it('falls back to the raw usr/bin bash of the bundle', () => {
    expect(findGitBash({}, RES, has(BUNDLED_RAW))).toBe(BUNDLED_RAW)
  })
  it('falls back to Git for Windows already on the PC', () => {
    expect(findGitBash({ ProgramFiles: 'C:\\Program Files' }, RES, has(SYSTEM_BASH))).toBe(
      SYSTEM_BASH
    )
    const local = 'D:\\Users\\Ann\\AppData\\Local\\Programs\\Git\\bin\\bash.exe'
    expect(findGitBash({ LOCALAPPDATA: 'D:\\Users\\Ann\\AppData\\Local' }, RES, has(local))).toBe(
      local
    )
  })
  it('finds a Git that is only on PATH', () => {
    const env = { Path: 'C:\\Windows;E:\\tools\\Git\\cmd' }
    expect(installedGitRoots(env)).toContain('E:\\tools\\Git')
    expect(findGitBash(env, RES, has('E:\\tools\\Git\\bin\\bash.exe'))).toBe(
      'E:\\tools\\Git\\bin\\bash.exe'
    )
  })
  it('keeps a CLAUDE_CODE_GIT_BASH_PATH that exists, and ignores one that does not', () => {
    const mine = 'Z:\\mybash\\bash.exe'
    expect(findGitBash({ CLAUDE_CODE_GIT_BASH_PATH: mine }, RES, has(mine, BUNDLED_BASH))).toBe(
      mine
    )
    expect(findGitBash({ CLAUDE_CODE_GIT_BASH_PATH: mine }, RES, has(BUNDLED_BASH))).toBe(
      BUNDLED_BASH
    )
  })
  it('is null when there is no Git anywhere', () => {
    expect(findGitBash({}, RES, () => false)).toBeNull()
    expect(findGitBash({}, undefined, () => false)).toBeNull()
  })
})

describe('handing Git to agents', () => {
  const exists = has(BUNDLED_BASH, `${RES}\\git\\cmd\\git.exe`)
  it('sets the bash and puts the bundled git first on PATH', () => {
    const env = withGitBash({ Path: 'C:\\Windows' }, RES, 'win32', exists)
    expect(env.CLAUDE_CODE_GIT_BASH_PATH).toBe(BUNDLED_BASH)
    expect(env.PATH).toBe(`${RES}\\git\\cmd;C:\\Windows`)
    expect(env.Path).toBeUndefined()
  })
  it('does not add the bundled git to PATH twice', () => {
    const once = withGitBash({ PATH: 'C:\\Windows' }, RES, 'win32', exists)
    expect(withGitBash(once, RES, 'win32', exists).PATH).toBe(once.PATH)
  })
  it('only sets the bash for a Git the person installed (nothing bundled)', () => {
    const env = withGitBash({ Path: 'C:\\Windows' }, RES, 'win32', has(SYSTEM_BASH))
    expect(env.CLAUDE_CODE_GIT_BASH_PATH).toBeUndefined()
    const sys = withGitBash(
      { Path: 'C:\\Windows', ProgramFiles: 'C:\\Program Files' },
      RES,
      'win32',
      has(SYSTEM_BASH)
    )
    expect(sys.CLAUDE_CODE_GIT_BASH_PATH).toBe(SYSTEM_BASH)
    expect(sys.Path).toBe('C:\\Windows')
  })
  it('changes nothing on a Mac or with no Git', () => {
    const env = { PATH: '/usr/bin' }
    expect(withGitBash(env, RES, 'darwin', exists)).toBe(env)
    expect(withGitBash(env, RES, 'win32', () => false)).toBe(env)
  })
})
