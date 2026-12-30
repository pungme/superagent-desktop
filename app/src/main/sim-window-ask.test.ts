import { describe, it, expect, beforeEach, vi } from 'vitest'

/**
 * Apple's Simulator window is put out of sight while the pane mirrors, unless the person asked for
 * it. The ask was one switch that nothing turned off: one click on "open in Apple's Simulator" let
 * every window of every device stay on screen until Superagent was restarted.
 */
const ipc = vi.hoisted(() => new Map<string, (...a: unknown[]) => unknown>())
const scripts = vi.hoisted(() => [] as string[])
const DEVICES = vi.hoisted(() => ({
  devices: {
    'com.apple.CoreSimulator.SimRuntime.iOS-27-0': [
      { udid: 'PHONE', name: 'iPhone 17', state: 'Booted', isAvailable: true },
      { udid: 'PRO', name: 'iPhone 17 Pro', state: 'Booted', isAvailable: true },
      { udid: 'PAD', name: 'iPad Pro', state: 'Booted', isAvailable: true }
    ]
  }
}))

vi.mock('electron', () => ({
  app: { getPath: () => '/tmp/sa-sim-test', on: () => undefined },
  ipcMain: {
    handle: (c: string, f: (...a: unknown[]) => unknown) => ipc.set(c, f),
    on: () => undefined
  },
  BrowserWindow: { getAllWindows: () => [] },
  nativeImage: { createFromPath: () => ({ isEmpty: () => true }) },
  systemPreferences: {},
  shell: {}
}))
vi.mock('./sim-view', () => ({
  registerSimViewIpc: () => undefined,
  detachAllSimViews: () => undefined,
  isViewing: () => true
}))
vi.mock('./sim-device-menu', () => ({
  registerSimDeviceMenu: () => undefined,
  stopAllRecordings: () => undefined
}))
vi.mock('child_process', async (original) => ({
  ...(await original<typeof import('child_process')>()),
  execFile: (
    cmd: string,
    args: string[],
    opts: unknown,
    cb?: (e: Error | null, r?: { stdout: string; stderr: string }) => void
  ) => {
    const done = (cb ?? opts) as (e: Error | null, r?: { stdout: string; stderr: string }) => void
    if (cmd === 'osascript') scripts.push(args.join('\n'))
    if (cmd === 'xcrun' && args.includes('list'))
      done(null, { stdout: JSON.stringify(DEVICES), stderr: '' })
    else if (
      cmd === 'osascript' ||
      cmd === 'open' ||
      args.includes('boot') ||
      args.includes('shutdown')
    )
      done(null, { stdout: '', stderr: '' })
    else done(new Error('not in this test'))
  }
}))

const { registerSimulatorIpc, keepSimulatorHidden, noteSimulatorClosed, releaseSimulatorClaims } =
  await import('./simulator')
registerSimulatorIpc()

const call = (channel: string, ...a: unknown[]): unknown => ipc.get(channel)!({}, ...a)
/** What a hide of this device's window did: the script that moved it off screen, or nothing. */
const hide = async (udid: string): Promise<string | undefined> => {
  scripts.length = 0
  keepSimulatorHidden(udid)
  await new Promise((r) => setTimeout(r, 30))
  return scripts.find((s) => s.includes('-10000'))
}

describe("asking for Apple's Simulator window", () => {
  beforeEach(() => {
    for (const u of ['PHONE', 'PRO', 'PAD']) noteSimulatorClosed(u)
  })

  it('hides the window of a device nobody asked for', async () => {
    expect(await hide('PHONE')).toContain('"iPhone 17"')
  })

  it('leaves the window alone once the person asked for it', async () => {
    await call('sim:open-app', 'PRO')
    expect(await hide('PRO')).toBeUndefined()
  })

  it('still hides the window of another device', async () => {
    await call('sim:open-app', 'PRO')
    expect(await hide('PAD')).toContain('"iPad Pro"')
  })

  it('does not move the asked-for window through a shorter name in its title', async () => {
    await call('sim:open-app', 'PRO')
    expect(await hide('PHONE')).toContain('name does not contain "iPhone 17 Pro"')
  })

  it('still hides a longer-named device when the shorter one was asked for', async () => {
    await call('sim:open-app', 'PHONE')
    const script = await hide('PRO')
    expect(script).toContain('name contains "iPhone 17 Pro"')
    expect(script).not.toContain('does not contain')
  })

  it('is over when the device is released, even before its pane is closed', async () => {
    call('sim:note-open', 'chat-a', 'PRO')
    await call('sim:open-app', 'PRO')
    releaseSimulatorClaims('PRO')
    call('sim:note-closed', 'chat-a')
    expect(await hide('PRO')).toContain('"iPhone 17 Pro"')
  })

  it('is over when the pane is closed', async () => {
    call('sim:note-open', 'chat-a', 'PRO')
    await call('sim:open-app', 'PRO')
    call('sim:note-closed', 'chat-a')
    expect(await hide('PRO')).toContain('"iPhone 17 Pro"')
  })

  it('is over when the device goes off', async () => {
    await call('sim:open-app', 'PRO')
    noteSimulatorClosed('PRO')
    expect(await hide('PRO')).toContain('"iPhone 17 Pro"')
    await call('sim:open-app', 'PRO')
    await call('sim:shutdown', 'PRO')
    expect(await hide('PRO')).toContain('"iPhone 17 Pro"')
  })
})
