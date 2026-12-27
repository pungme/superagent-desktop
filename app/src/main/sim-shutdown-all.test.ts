import { describe, it, expect, beforeEach, vi } from 'vitest'

/**
 * "Turn off every simulator" is for an agent the person asked to, and nothing
 * is turned off unless the person says yes in the app's own dialog.
 */
const h = vi.hoisted(() => ({
  calls: [] as string[][],
  released: [] as string[],
  devices: [] as { udid: string; name: string; state: string }[]
}))

vi.mock('electron', () => ({
  ipcMain: { handle: () => undefined },
  dialog: { showMessageBox: async () => ({ response: 0 }) },
  BrowserWindow: { getFocusedWindow: () => null, getAllWindows: () => [] }
}))
vi.mock('child_process', async () => {
  const { promisify } = await import('util')
  const execFile = (): void => undefined
  ;(execFile as unknown as Record<symbol, unknown>)[promisify.custom] = async (
    _cmd: string,
    args: string[]
  ) => {
    h.calls.push(args)
    if (args[1] === 'list')
      return { stdout: JSON.stringify({ devices: { 'iOS 26': h.devices } }), stderr: '' }
    return { stdout: '', stderr: '' }
  }
  return { execFile }
})
vi.mock('./store', () => ({ kvGet: () => null, kvSet: () => undefined, getChat: () => undefined }))
vi.mock('./simulator', () => ({
  chatHoldingSimulator: () => null,
  isMirroring: () => false,
  chatsOnSimulator: () => [],
  openSimulators: () => [],
  releaseSimulatorHelpers: (udid: string) => h.released.push(udid)
}))
vi.mock('./health', () => ({ healthLog: () => undefined }))

const { shutDownAllSimulators, shutDownAllSimulatorsForUser, planShutDownAll } =
  await import('./sim-cleanup')

describe('sim_shutdown_all policy', () => {
  const dev = (udid: string, name = udid): { udid: string; name: string } => ({ udid, name })
  it('leaves a running agent’s simulator alone, takes own, idle agents’ and unowned', () => {
    const holders: Record<string, string[]> = {
      A: ['me'],
      B: ['other-running'],
      C: ['other-idle'],
      D: []
    }
    const p = planShutDownAll(
      [dev('A'), dev('B', 'iPhone Duo'), dev('C'), dev('D')],
      'me',
      (u) => holders[u],
      (c) => c === 'other-running' || c === 'me'
    )
    expect(p.mine.map((d) => d.udid)).toEqual(['A', 'C', 'D'])
    expect(p.blocked).toEqual([{ name: 'iPhone Duo', chats: ['other-running'] }])
  })
})

describe('shutDownAllSimulators', () => {
  beforeEach(() => {
    h.calls.length = 0
    h.released.length = 0
    h.devices = [
      { udid: 'A', name: 'iPhone 17', state: 'Booted' },
      { udid: 'B', name: 'iPhone 17e', state: 'Shutdown' },
      { udid: 'C', name: 'iPad', state: 'Booted' }
    ]
  })
  const shutdowns = (): string[] => h.calls.filter((a) => a[1] === 'shutdown').map((a) => a[2])

  it('never asks and turns off the running unowned devices', async () => {
    const r = await shutDownAllSimulators('me')
    expect(shutdowns()).toEqual(['A', 'C'])
    expect(r).toEqual({ done: ['iPhone 17', 'iPad'], skipped: [], kept: [] })
  })

  it('the person’s button still asks, and declining turns off nothing', async () => {
    let asked: string[][] = []
    const r = await shutDownAllSimulatorsForUser(async (n, a) => ((asked = [n, a]), false))
    expect(asked).toEqual([['iPhone 17', 'iPad'], []])
    expect(shutdowns()).toEqual([])
    expect(r.declined).toBe(true)
  })

  it('the button does not ask when nothing is running', async () => {
    h.devices = [{ udid: 'B', name: 'iPhone 17e', state: 'Shutdown' }]
    let asked = false
    const r = await shutDownAllSimulatorsForUser(async () => ((asked = true), true))
    expect(asked).toBe(false)
    expect(r).toEqual({ done: [], declined: false })
  })
})
