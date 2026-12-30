import { expect, it } from 'vitest'
import { spawn } from 'node:child_process'
import { killProcessTreeAndWait, killProcessTree, DETACH_FOR_TREE_KILL } from './kill-tree'

it.skipIf(process.platform === 'win32')('waits for a surviving child even after its parent exits, then forces the group down', async () => {
  // Only test-owned stand-ins. The child ignores TERM; the parent does not.
  const proc = spawn('sh', ['-c', '(trap "" TERM; echo ready; exec sleep 30) & wait'], {
    detached: DETACH_FOR_TREE_KILL
  })
  try {
    await new Promise<void>(resolve => proc.stdout.once('data', () => resolve()))
    const exited = new Promise<void>(resolve => proc.once('exit', () => resolve()))
    let completed = false
    const termination = killProcessTreeAndWait(proc, 500).then(gone => { completed = true; return gone })
    await exited
    expect(completed).toBe(false)
    expect(await termination).toBe(true)
    expect(() => process.kill(-proc.pid!, 0)).toThrow()
  } finally { killProcessTree(proc, 'SIGKILL') }
}, 10_000)
