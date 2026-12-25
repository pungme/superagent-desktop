import { execFileSync } from 'child_process'
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import type { ReadOpts } from './git-read'

/** Git reads through the worker: the answers are execFile's own, writes never go there. */
let dir: string
let repo: string
beforeAll(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), 'git-read-')))
  repo = join(dir, 'repo')
  execFileSync('git', ['init', '-q', '-b', 'main', repo])
  execFileSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'one'])
  // The worker as built: its source, turned into plain JavaScript.
  execFileSync(join(__dirname, '../../node_modules/.bin/esbuild'), [
    join(__dirname, 'git-read-worker.ts'), '--bundle', '--platform=node', `--outfile=${join(dir, 'worker.js')}`
  ], { stdio: 'ignore' })
  writeFileSync(join(dir, 'broken.js'), 'process.exit(1)')
})
afterAll(() => rmSync(dir, { recursive: true, force: true }))

let mod: typeof import('./git-read')
beforeEach(async () => {
  vi.resetModules()
  mod = await import('./git-read')
})
const run = (args: string[], opts: ReadOpts = {}, input?: string): Promise<{ code: unknown; out: string; stderr: string; killed?: boolean }> =>
  new Promise((r) =>
    mod.execGit('git', ['-C', repo, ...args], opts, (err, out, stderr) =>
      r({ code: err ? err.code : 0, out, stderr, killed: (err as { killed?: boolean } | null)?.killed }), input)
  )

it('gives the same answer, error code and stderr as a direct start', async () => {
  const asks: [string[], ReadOpts?, string?][] = [
    [['rev-parse', 'HEAD']],
    [['log', '--format=%s']],
    [['rev-parse', '--verify', '--quiet', 'nope']],
    [['log', 'nope']],
    [['log', '--format=%H%H%H'], { maxBuffer: 10 }],
    [['rev-parse', 'HEAD'], { cwd: join(dir, 'gone') }],
    [['patch-id', '--stable'], {}, 'diff --git a/a b/a\n--- a/a\n+++ b/a\n@@ -1 +1 @@\n-x\n+y\n']
  ]
  const direct = await Promise.all(asks.map((a) => run(...a)))
  mod.startGitReads(join(dir, 'worker.js'))
  expect(await Promise.all(asks.map((a) => run(...a)))).toEqual(direct)
  expect(direct[0].out).toHaveLength(41)
  expect(direct[4].code).toBe('ERR_CHILD_PROCESS_STDIO_MAXBUFFER')
})

it('a worker that dies loses no answer', async () => {
  mod.startGitReads(join(dir, 'broken.js'))
  for (let i = 0; i < 5; i++) expect((await run(['log', '--format=%s'])).out).toBe('one\n')
})

it('a running read can be ended (quit ends the cleanup looks)', async () => {
  mod.startGitReads(join(dir, 'worker.js'))
  const t = Date.now()
  const err = await new Promise<{ signal?: string } | null>((r) => {
    // cat-file --batch waits for its input for good.
    const h = mod.execGit('git', ['-C', repo, 'cat-file', '--batch'], {}, (e) => r(e as never))
    h.kill('SIGKILL')
  })
  expect(err?.signal).toBe('SIGKILL')
  expect(Date.now() - t).toBeLessThan(10_000)
})

it('a read run again after the worker died can be ended too', async () => {
  // Says a process id (one that is long gone) and dies with the read unanswered.
  writeFileSync(
    join(dir, 'dies.js'),
    "require('worker_threads').parentPort.on('message', (m) => { require('worker_threads').parentPort.postMessage({ id: m.id, pid: 999999 }); setTimeout(() => process.exit(1), 50) })"
  )
  mod.startGitReads(join(dir, 'dies.js'))
  const err = await new Promise<{ signal?: string } | null>((r) => {
    const h = mod.execGit('git', ['-C', repo, 'cat-file', '--batch'], {}, (e) => r(e as never))
    const end = setInterval(() => h.kill('SIGKILL') && clearInterval(end), 100)
    setTimeout(() => clearInterval(end), 4000)
  })
  expect(err?.signal).toBe('SIGKILL')
})

it('only reads count as reads', () => {
  const yes = ['status --porcelain', '-C /x -c a=b rev-parse HEAD', 'worktree list --porcelain', 'tag --list v*', 'symbolic-ref --short -q HEAD', 'symbolic-ref HEAD']
  const no = ['commit -m x', 'add -A', 'worktree remove /x', 'worktree prune', 'branch -D x', 'reset --hard', 'stash create', 'update-ref a b', 'fetch', 'tag v1', 'symbolic-ref HEAD refs/heads/x', 'symbolic-ref -d HEAD', 'config a b', 'merge x', 'diff --output=/x', '']
  for (const c of yes) expect(mod.isGitRead('git', c.split(' ')), c).toBe(true)
  for (const c of no) expect(mod.isGitRead('git', c.split(' ')), c).toBe(false)
  expect(mod.isGitRead('nice', ['-n', '19', 'git', '-C', '/x', 'status'])).toBe(true)
  expect(mod.isGitRead('nice', ['-n', '19', 'git', '-C', '/x', 'add', '-u'])).toBe(false)
  expect(mod.isGitRead('gh', ['status'])).toBe(false)
})
