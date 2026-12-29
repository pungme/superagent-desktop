import { spawn, type ChildProcess } from 'child_process'
import { existsSync, mkdtempSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { killProcessTreeForSure } from './kill-tree'
import { agentGone, deleteSettled, isBeingDeleted, stopAndWait, whileDeleting } from './chat-stop'

// Stand-ins for an agent: shells that lead their own process group, as the real ones do.
let dir: string
let procs: ChildProcess[]
const agent = async (script: string): Promise<ChildProcess> => {
  const p = spawn('/bin/bash', ['-c', `${script}`], { cwd: dir, detached: true, stdio: 'ignore' })
  procs.push(p)
  for (let i = 0; i < 100 && !existsSync(join(dir, 'up')); i++)
    await new Promise((r) => setTimeout(r, 50))
  expect(existsSync(join(dir, 'up'))).toBe(true)
  return p
}
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'sa-stop-'))
  procs = []
})
afterEach(() => {
  for (const p of procs)
    try {
      process.kill(-p.pid!, 'SIGKILL')
    } catch {
      // gone
    }
  rmSync(dir, { recursive: true, force: true })
})

describe.skipIf(process.platform === 'win32')('stopAndWait', () => {
  it('waits for the last thing the agent writes', async () => {
    const p = await agent(
      `trap 'sleep 0.6; echo x > last; exit 0' TERM; touch up; while :; do sleep 0.05; done`
    )
    expect(await stopAndWait('a', [p.pid!], () => killProcessTreeForSure(p))).toBe(true)
    expect(existsSync(join(dir, 'last'))).toBe(true)
  })

  it('waits for a command that outlives it, in a group of its own', async () => {
    const p = await agent(
      `set -m; (trap '' HUP; trap 'sleep 0.6; echo x > last; exit 0' TERM; touch up; while :; do sleep 0.05; done) & trap 'exit 0' TERM; while :; do sleep 0.05; done`
    )
    expect(await stopAndWait('b', [p.pid!], () => killProcessTreeForSure(p))).toBe(true)
    expect(existsSync(join(dir, 'last'))).toBe(true)
  })

  it('says so when it has not gone in time, and kills what ignores the request', async () => {
    const p = await agent(`trap '' TERM; touch up; while :; do sleep 0.05; done`)
    const stop = (): void => void process.kill(-p.pid!, 'SIGTERM')
    expect(await stopAndWait('c', [p.pid!], stop, 400, 10_000)).toBe(false)
    expect(await agentGone('c', 3000, 0)).toBe(true)
  })

  it('has nothing to wait for without an agent', async () => {
    expect(await stopAndWait('d', [], () => {})).toBe(true)
  })
})

describe('whileDeleting', () => {
  it('holds what asks meanwhile, turns away a second delete, and lets go also after a failure', async () => {
    let end = (): void => {}
    const first = whileDeleting('x', () => new Promise<string>((r) => (end = () => r('done'))))
    let through = false
    const held = deleteSettled('x').then(() => (through = true))
    expect(isBeingDeleted('x')).toBe(true)
    expect(isBeingDeleted('y')).toBe(false)
    expect(await whileDeleting('x', async () => 'second')).toBeNull()
    expect(through).toBe(false)
    end()
    expect(await first).toBe('done')
    await held
    expect(isBeingDeleted('x')).toBe(false)
    await expect(whileDeleting('x', () => Promise.reject(new Error('no')))).rejects.toThrow('no')
    expect(isBeingDeleted('x')).toBe(false)
  })
})
