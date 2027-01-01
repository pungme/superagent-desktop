import { afterEach, expect, it } from 'vitest'
import { spawn, type ChildProcess } from 'child_process'
import { mkdtempSync, rmSync, symlinkSync } from 'fs'
import { hostname, tmpdir } from 'os'
import { join } from 'path'
import { browserProfileOwner, browserProfileOwnerGone } from './browser-profile-owner'
const folders: string[] = []
const children: ChildProcess[] = []
afterEach(() => {
  for (const p of children) if (p.exitCode === null) p.kill()
  for (const f of folders) rmSync(f, { recursive: true, force: true })
})
it('identifies only a stand-in holding a temporary profile, and proves when it exits', async () => {
  const profile = mkdtempSync(join(tmpdir(), 'browser-owner-'))
  folders.push(profile)
  const proc = spawn(
    process.execPath,
    ['-e', 'process.stdin.resume()', '--', `--user-data-dir=${profile}`],
    { stdio: ['pipe', 'ignore', 'ignore'] }
  )
  children.push(proc)
  await new Promise<void>((resolve) => proc.once('spawn', resolve))
  symlinkSync(`${hostname()}-${proc.pid}`, join(profile, 'SingletonLock'))
  const owner = browserProfileOwner(profile)
  expect(owner).toBeTruthy()
  expect(browserProfileOwnerGone(owner!)).toBe(false)
  const exited = new Promise((resolve) => proc.once('exit', resolve))
  proc.stdin!.end()
  await exited
  expect(browserProfileOwnerGone(owner!)).toBe(true)
  expect(browserProfileOwner(profile)).toBeNull()
})
