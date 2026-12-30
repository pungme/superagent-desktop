/**
 * Windows-shaped paths through the app's real worktree code: a project in a
 * folder with spaces and a long name, a git-ignored node_modules linked into
 * the copy (a junction on Windows: no Developer Mode needed), and the copy
 * removed again. Runs on every OS; the Windows CI job is where it matters.
 */
import { describe, expect, it } from 'vitest'
import { execFileSync, spawn, spawnSync } from 'child_process'
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'fs'
import { createServer } from 'http'
import { tmpdir } from 'os'
import { join } from 'path'
import { createWorktree, removeWorktree } from './files'
import { hookCommand, HOOK_SCRIPT_PS1 } from './hooks'
import { linkPath, listeningPids, shellCall } from './platform-shell'

const git = (cwd: string, ...args: string[]): string =>
  execFileSync('git', args, { cwd, encoding: 'utf8' })

describe('worktrees on paths with spaces', () => {
  it('cuts a copy, links node_modules into it and removes it', async () => {
    const root = mkdtempSync(join(tmpdir(), 'sa win paths '))
    const project = join(root, 'My Projects', 'a rather long project folder name for windows')
    mkdirSync(join(project, 'node_modules', 'left-pad'), { recursive: true })
    writeFileSync(join(project, 'node_modules', 'left-pad', 'index.js'), 'module.exports = 1\n')
    writeFileSync(join(project, '.gitignore'), 'node_modules/\n')
    writeFileSync(join(project, 'README.md'), '# hi\n')
    git(project, 'init', '-q', '-b', 'main')
    git(project, '-c', 'user.email=t@t', '-c', 'user.name=t', 'add', '-A')
    git(project, '-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qm', 'init')
    try {
      const wt = await createWorktree(project)
      expect(wt).not.toBeNull()
      expect(existsSync(join(wt!.path, 'README.md'))).toBe(true)
      // The dependency folder reads through the link.
      expect(
        readFileSync(join(wt!.path, 'node_modules', 'left-pad', 'index.js'), 'utf8')
      ).toContain('module.exports')
      expect(lstatSync(join(wt!.path, 'node_modules')).isSymbolicLink()).toBe(true)
      // The link is never committed from the copy.
      expect(git(wt!.path, 'status', '--porcelain')).toBe('')
      expect(await removeWorktree(project, wt!.path, { mayGo: () => true })).toBe(true)
      expect(existsSync(wt!.path)).toBe(false)
      // Removing the copy leaves the original's node_modules alone.
      expect(existsSync(join(project, 'node_modules', 'left-pad', 'index.js'))).toBe(true)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  }, 60_000)

  it('links a folder and a file', () => {
    const root = mkdtempSync(join(tmpdir(), 'sa link '))
    try {
      mkdirSync(join(root, 'src dir'))
      writeFileSync(join(root, 'src dir', 'a.txt'), 'A')
      writeFileSync(join(root, 'file one.txt'), 'B')
      linkPath(join(root, 'src dir'), join(root, 'dir link'))
      linkPath(join(root, 'file one.txt'), join(root, 'file link.txt'))
      expect(readFileSync(join(root, 'dir link', 'a.txt'), 'utf8')).toBe('A')
      expect(readFileSync(join(root, 'file link.txt'), 'utf8')).toBe('B')
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})

describe('a shell command the way agents are found', () => {
  it('runs and answers', () => {
    const call = shellCall('git --version')
    const out = execFileSync(call.file, call.args, { encoding: 'utf8' })
    expect(out).toMatch(/git version/)
    const where = shellCall('command -v git')
    const found = execFileSync(where.file, where.args, { encoding: 'utf8' }).trim()
    expect(found.length).toBeGreaterThan(0)
  })
})

// The PowerShell hook against a stand-in app: it forwards the event and body,
// prints the verdict for a decision event, and fails open when nothing listens.
describe.runIf(process.platform === 'win32')('the Windows hook script', () => {
  it('forwards, answers and fails open', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'sa hook '))
    const script = join(dir, 'cove-hook.ps1')
    writeFileSync(script, HOOK_SCRIPT_PS1)
    const seen: { path: string; body: string; ws: string }[] = []
    const server = createServer((req, res) => {
      let body = ''
      req.on('data', (d) => (body += d))
      req.on('end', () => {
        seen.push({ path: req.url ?? '', body, ws: String(req.headers['x-cove-workspace'] ?? '') })
        res.end(req.url?.endsWith('/PreToolUse') ? '{"decision":"block"}' : '')
      })
    })
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
    const port = (server.address() as { port: number }).port
    // Claude Code hands the hook line to a shell: Git Bash when it has it, else cmd.
    // Both must run the same line the same way.
    const gitBash = ['C:\\Program Files\\Git\\bin\\bash.exe'].find((p) => existsSync(p))
    // Asynchronous: the stand-in app answers from this same process.
    const run = (event: string, url: string, via: 'cmd' | 'bash' = 'cmd'): Promise<string> =>
      new Promise((resolve, reject) => {
        const cmd = hookCommand(script, event, 'win32')
        const env = { ...process.env, COVE_HOOK_URL: url, COVE_WORKSPACE_ID: 'ws1' }
        const child =
          via === 'bash' && gitBash
            ? spawn(gitBash, ['-c', cmd], { env })
            : spawn(cmd, { env, shell: true })
        let out = ''
        let err = ''
        child.stdout.on('data', (d) => (out += d))
        child.stderr.on('data', (d) => (err += d))
        const timer = setTimeout(() => child.kill(), 60_000)
        child.on('error', reject)
        child.on('close', (code) => {
          clearTimeout(timer)
          if (code === 0) resolve(out)
          else reject(new Error(`hook exited ${code}: ${err}`))
        })
        child.stdin.end('{"tool_name":"Bash"}')
      })
    try {
      const base = `http://127.0.0.1:${port}/hook/secret`
      expect(await run('PreToolUse', base)).toBe('{"decision":"block"}')
      expect(await run('Stop', base)).toBe('')
      expect(seen.map((s) => s.path).slice(0, 2)).toEqual([
        '/hook/secret/PreToolUse',
        '/hook/secret/Stop'
      ])
      expect(seen[0].body).toBe('{"tool_name":"Bash"}')
      expect(seen[0].ws).toBe('ws1')
      if (gitBash) expect(await run('PreToolUse', base, 'bash')).toBe('{"decision":"block"}')
      // Nothing listening: allowed, silently.
      expect(await run('PreToolUse', 'http://127.0.0.1:9/hook/x')).toBe('')
      // And the port shows up in netstat as ours.
      const ns = execFileSync('netstat', ['-ano', '-p', 'tcp'], { encoding: 'utf8' })
      expect(listeningPids(ns, port)).toContain(process.pid)
    } finally {
      server.close()
      rmSync(dir, { recursive: true, force: true })
    }
  }, 120_000)
})

// Once a question went out, silence is a no (security review, 2026-12-27): the app quit, broke or hung
// while a person may have been looking at the card. Anywhere with a `powershell.exe`, so on Windows.
const hasPowerShell =
  spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', 'exit 0']).status === 0
it.runIf(process.platform === 'win32')('has the PowerShell the hook needs', () => {
  expect(hasPowerShell).toBe(true)
})
describe.runIf(hasPowerShell)('the Windows hook script when the app fails', () => {
  it('refuses a decision, stays quiet for the rest, and allows only when nothing listens', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'sa hook no '))
    const script = join(dir, 'cove-hook.ps1')
    writeFileSync(script, HOOK_SCRIPT_PS1)
    const quick = join(dir, 'quick.ps1')
    const short = HOOK_SCRIPT_PS1.replace('{ 590 }', '{ 3 }')
    expect(short).not.toBe(HOOK_SCRIPT_PS1)
    writeFileSync(quick, short)
    let asked = 0
    const server = createServer((req, res) => {
      req.resume().on('end', () => {
        asked++
        const how = req.url?.split('/')[1]
        if (how === 'quit') req.socket.destroy()
        else if (how === 'half') {
          res.writeHead(200, { 'content-length': '100' })
          res.write('{"decision"')
          setTimeout(() => req.socket.destroy(), 50)
        } else if (how === 'error') res.writeHead(500).end('{"decision":"approve"}')
        else if (how === 'other') res.writeHead(404).end()
        else if (how === 'allow') res.end('')
        // 'hang': never
      })
    })
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
    const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`
    const run = (event: string, url: string, file = script): Promise<string> =>
      new Promise((resolve, reject) => {
        const child = spawn(hookCommand(file, event, 'win32'), {
          env: { ...process.env, COVE_HOOK_URL: url, COVE_WORKSPACE_ID: 'ws1' },
          shell: true
        })
        let out = ''
        let err = ''
        child.stdout.on('data', (d) => (out += d))
        child.stderr.on('data', (d) => (err += d))
        const timer = setTimeout(() => child.kill(), 60_000)
        child.on('error', reject)
        child.on('close', (code) => {
          clearTimeout(timer)
          if (code === 0 && !err) resolve(out)
          else reject(new Error(`hook exited ${code}: ${err}`))
        })
        child.stdin.end('{"tool_name":"Bash"}')
      })
    const why = expect.stringMatching(/was not run\. Do not run it again: tell the person/)
    const no = {
      PreToolUse: { permissionDecision: 'deny', permissionDecisionReason: why },
      PermissionRequest: { decision: { behavior: 'deny', message: why } }
    }
    try {
      await Promise.all(
        (['PreToolUse', 'PermissionRequest'] as const).flatMap((event) =>
          ['quit', 'half', 'error', 'other', 'hang'].map(async (how) => {
            const out = await run(event, `${base}/${how}`, how === 'hang' ? quick : script)
            expect(JSON.parse(out), `${event} ${how}`).toEqual({
              hookSpecificOutput: { hookEventName: event, ...no[event] }
            })
          })
        )
      )
      expect(asked).toBe(10)
      // An answer without words is the app's yes; an event that decides nothing says nothing.
      expect(await run('PreToolUse', `${base}/allow`)).toBe('')
      expect(await run('Stop', `${base}/quit`)).toBe('')
      // Not running: nothing was asked, nobody is stopped.
      expect(await run('PreToolUse', 'http://127.0.0.1:9/hook/x')).toBe('')
      expect(await run('PermissionRequest', 'http://127.0.0.1:9/hook/x')).toBe('')
    } finally {
      server.closeAllConnections()
      server.close()
      rmSync(dir, { recursive: true, force: true })
    }
  }, 180_000)
})

describe.runIf(process.platform === 'win32')('browsers on Windows', () => {
  it('finds Edge where Windows installs it', async () => {
    const { windowsBrowserCandidates } = await import('./external-browser')
    expect(windowsBrowserCandidates('edge', process.env).some((p) => existsSync(p))).toBe(true)
  })
})
