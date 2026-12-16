import { describe, expect, it } from 'vitest'
import { appendKept, clampSize, pickShell, shellArgs, tabTitle, termEnv } from './terminal'

describe('terminal rules', () => {
  it('runs the person’s $SHELL when it is an absolute path, else the Mac default', () => {
    expect(pickShell({ SHELL: '/opt/homebrew/bin/fish' }, 'darwin')).toBe('/opt/homebrew/bin/fish')
    expect(pickShell({ SHELL: 'fish' }, 'darwin')).toBe('/bin/zsh')
    expect(pickShell({ SHELL: '/bin/zsh -c evil' }, 'darwin')).toBe('/bin/zsh')
    expect(pickShell({}, 'linux')).toBe('/bin/bash')
  })
  it('opens a login shell', () => {
    expect(shellArgs('/bin/zsh', 'darwin')).toEqual(['-l'])
    expect(shellArgs('/usr/local/bin/nu', 'darwin')).toEqual([])
  })
  it('leaves the app’s and the agents’ variables out of the shell', () => {
    const e = termEnv(
      {
        PATH: '/usr/bin',
        HOME: '/Users/x',
        COVE_USER_DATA: '/tmp/x',
        ELECTRON_RUN_AS_NODE: '1',
        CLAUDE_CODE_OAUTH_TOKEN: 'secret',
        ANTHROPIC_API_KEY: 'secret',
        NODE_OPTIONS: '--inspect'
      },
      'darwin'
    )
    expect(e.PATH).toBe('/usr/bin')
    expect(e.TERM).toBe('xterm-256color')
    for (const k of [
      'COVE_USER_DATA',
      'ELECTRON_RUN_AS_NODE',
      'CLAUDE_CODE_OAUTH_TOKEN',
      'ANTHROPIC_API_KEY',
      'NODE_OPTIONS'
    ])
      expect(e[k]).toBeUndefined()
  })
  it('keeps the newest output and starts on a line', () => {
    const k = appendKept('a\nb\nc\n', 'd\ne\n', 8)
    expect(k.length).toBeLessThanOrEqual(8)
    expect(k.endsWith('e\n')).toBe(true)
    expect(appendKept('x', 'y', 10)).toBe('xy')
  })
  it('clamps sizes and titles tabs', () => {
    expect(clampSize(0, 99999)).toEqual({ cols: 2, rows: 500 })
    expect(clampSize('a', NaN)).toEqual({ cols: 100, rows: 28 })
    expect(tabTitle('/Users/x/proj', '/Users/x', 1)).toBe('proj')
    expect(tabTitle('/Users/x', '/Users/x', 2)).toBe('~ 2')
  })
})
