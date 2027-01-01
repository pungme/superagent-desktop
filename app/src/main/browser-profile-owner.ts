import { readlinkSync } from 'fs'
import { execFileSync } from 'child_process'
import { hostname } from 'os'
import { join } from 'path'

/** Read-only identity of a Chromium profile holder. Never signal it or remove its lock. */
export function browserProfileOwner(profile: string): string | null {
  try {
    const lock = readlinkSync(join(profile, 'SingletonLock'))
    const prefix = `${hostname()}-`
    if (!lock.startsWith(prefix)) return null
    const pid = lock.slice(prefix.length)
    if (!/^[1-9]\d*$/.test(pid)) return null
    const process = execFileSync('ps', ['-p', pid, '-o', 'lstart=,args='], {
      encoding: 'utf8',
      timeout: 2000,
      stdio: ['ignore', 'pipe', 'ignore']
    }).trim()
    // The lock alone may be stale, or its PID reused by an unrelated process.
    return process.includes(`--user-data-dir=${profile}`) ? `${pid}:${process}` : null
  } catch {
    return null
  }
}

/** Check the identity recorded at failure, even if its lock was removed in the meantime. */
export function browserProfileOwnerGone(owner: string): boolean {
  const pid = owner.split(':', 1)[0]
  try {
    const process = execFileSync('ps', ['-p', pid, '-o', 'lstart=,args='], {
      encoding: 'utf8',
      timeout: 2000,
      stdio: ['ignore', 'pipe', 'ignore']
    }).trim()
    return `${pid}:${process}` !== owner
  } catch (error) {
    // ps reports 1 when that PID no longer exists. Timeout and other errors prove nothing.
    return (error as { status?: number }).status === 1
  }
}
