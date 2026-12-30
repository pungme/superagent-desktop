import { describe, expect, it } from 'vitest'
import {
  binDir,
  installCommand,
  joinPath,
  listeningPids,
  nativeBehindShim,
  needsShell,
  pickWindowsBinary,
  shellCall,
  windowsBinaryCandidates
} from './platform-shell'
import { hookCommand, hookScriptFor, mergeCoveHooks, removeCoveHooks } from './hooks'

describe('shellCall', () => {
  it('runs through the login shell on a Mac', () => {
    expect(shellCall('claude --version', false, 'darwin', { SHELL: '/bin/bash' })).toEqual({
      file: '/bin/bash',
      args: ['-lic', 'claude --version']
    })
    expect(shellCall('codex login status', true, 'darwin', {}).args[1]).toBe(
      '{ codex login status\n} 2>&1'
    )
  })

  it('uses cmd.exe on Windows and translates the POSIX idioms', () => {
    const env = { ComSpec: 'C:\\Windows\\system32\\cmd.exe', Path: 'C:\\a;C:\\b' }
    expect(shellCall('command -v claude', false, 'win32', env)).toEqual({
      file: 'C:\\Windows\\system32\\cmd.exe',
      args: ['/d', '/s', '/c', 'where claude']
    })
    expect(shellCall('printf %s "$PATH"', false, 'win32', env).answer).toBe('C:\\a;C:\\b')
    expect(shellCall('codex login status', true, 'win32', env).args).toEqual([
      '/d',
      '/s',
      '/c',
      'codex login status 2>&1'
    ])
  })
})

describe('Windows binaries', () => {
  it('prefers an .exe, then a .cmd shim, over the bare npm script', () => {
    const where = 'C:\\Users\\a\\AppData\\Roaming\\npm\\codex\r\nC:\\Users\\a\\AppData\\Roaming\\npm\\codex.cmd\r\n'
    expect(pickWindowsBinary(where)).toBe('C:\\Users\\a\\AppData\\Roaming\\npm\\codex.cmd')
    expect(pickWindowsBinary('C:\\x\\claude.cmd\nC:\\y\\claude.exe')).toBe('C:\\y\\claude.exe')
    expect(pickWindowsBinary('')).toBeUndefined()
  })

  it('knows where the installers put them', () => {
    const c = windowsBinaryCandidates('claude', {
      USERPROFILE: 'C:\\Users\\a',
      APPDATA: 'C:\\Users\\a\\AppData\\Roaming'
    })
    expect(c).toEqual([
      'C:\\Users\\a\\.local\\bin\\claude.exe',
      'C:\\Users\\a\\AppData\\Roaming\\npm\\claude.cmd'
    ])
  })

  it('finds the real codex.exe behind npm\'s shim', () => {
    expect(nativeBehindShim('C:\\npm\\codex.cmd')[0]).toBe(
      'C:\\npm\\node_modules\\@openai\\codex\\vendor\\x86_64-pc-windows-msvc\\codex\\codex.exe'
    )
    expect(nativeBehindShim('C:\\npm\\claude.cmd')).toEqual([])
    expect(needsShell('C:\\npm\\codex.cmd', 'win32')).toBe(true)
    expect(needsShell('/usr/local/bin/codex', 'darwin')).toBe(false)
  })

  it('joins PATH with the platform separator, case-insensitively on Windows', () => {
    expect(joinPath(['C:\\a', 'c:\\A;C:\\b', ''], 'win32')).toBe('C:\\a;C:\\b')
    expect(joinPath(['/a', '/a:/b'], 'darwin')).toBe('/a:/b')
    expect(binDir('C:\\x\\claude.exe', 'win32')).toBe('C:\\x')
    expect(binDir('claude', 'win32')).toBe('')
  })

  it('has an installer for Claude and Codex on Windows, none for Antigravity', () => {
    expect(installCommand('claude', 'win32')?.file).toBe('powershell.exe')
    expect(installCommand('codex', 'win32')?.args.at(-1)).toBe('npm install -g @openai/codex')
    expect(installCommand('antigravity', 'win32')).toBeNull()
    expect(installCommand('claude', 'darwin')?.args[1]).toContain('install.sh')
  })

  it("reads the listening pids out of netstat", () => {
    const out = [
      '  Proto  Local Address          Foreign Address        State           PID',
      '  TCP    0.0.0.0:5173           0.0.0.0:0              LISTENING       4242',
      '  TCP    [::]:5173              [::]:0                 LISTENING       4242',
      '  TCP    127.0.0.1:51730        0.0.0.0:0              LISTENING       9',
      '  TCP    127.0.0.1:5173         127.0.0.1:60000        ESTABLISHED     77'
    ].join('\r\n')
    expect(listeningPids(out, 5173)).toEqual([4242])
  })
})

describe('the hook on Windows', () => {
  const ps1 = 'C:\\Users\\a b\\AppData\\Roaming\\SuperAgent\\cove-hook.ps1'

  it('is a PowerShell script started the same way from bash or cmd', () => {
    expect(hookScriptFor('win32').name).toBe('cove-hook.ps1')
    expect(hookCommand(ps1, 'PreToolUse', 'win32')).toBe(
      'powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "C:/Users/a b/AppData/Roaming/SuperAgent/cove-hook.ps1" PreToolUse'
    )
    // Like the sh one: it always exits 0, and stays silent (allowed) only when the connection was
    // refused, so nothing was asked. Any other failure of a decision event is a no.
    const body = hookScriptFor('win32').body
    const rescue = /\n\} catch \{\n([\s\S]*)\n\}\nexit 0\n$/.exec(body)?.[1] ?? ''
    expect(rescue).toMatch(/^ {2}\$closed = \$false$/m)
    expect(rescue.match(/\$closed = \$true/g)).toHaveLength(1)
    expect(rescue).toMatch(
      /if \(\(\$e -is \[System\.Net\.Sockets\.SocketException\]\) -and \(\$e\.SocketErrorCode -eq \[System\.Net\.Sockets\.SocketError\]::ConnectionRefused\)\) \{ \$closed = \$true \}/
    )
    expect(rescue).toContain('if ($decision -and $sent -and -not $closed) {')
    expect(rescue.match(/"deny"/g)).toHaveLength(2)
    expect(body.match(/\bexit\b/g)).toHaveLength(2) // no app at all, and the end
  })

  it('merges and removes like the Mac one', () => {
    const merged = mergeCoveHooks({ hooks: { Stop: [{ keep: 1 }] } }, ps1, 'win32')
    const pre = JSON.stringify(merged.hooks!.PreToolUse)
    expect(pre).toContain('cove-hook.ps1')
    expect(pre).toContain('Bash|Write|Edit')
    // Re-merging from a Mac-era settings file replaces the sh entry instead of adding one.
    const both = mergeCoveHooks(mergeCoveHooks({}, '/x/cove-hook.sh', 'darwin'), ps1, 'win32')
    expect((both.hooks!.Stop as unknown[]).length).toBe(1)
    expect(removeCoveHooks(merged).hooks).toEqual({ Stop: [{ keep: 1 }] })
  })
})
