import { execFileSync } from 'child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

/** The real file, written before a boot; read back with Apple's own plutil. */
const kv = vi.hoisted(() => new Map<string, string>())
vi.mock('electron', () => ({ ipcMain: { handle: () => undefined } }))
vi.mock('./store', () => ({ kvGet: (k: string) => kv.get(k) ?? null, kvSet: (k: string, v: string) => kv.set(k, v) }))
vi.mock('./health', () => ({ healthLog: () => undefined }))
import { lighten } from './sim-light'
import { aboutToStart, onStarting, starting } from './sim-gate'

const U = 'AAAAAAAA-1111-4111-8111-AAAAAAAAAAAA'
let root = ''
let dir = ''
const read = (): Record<string, boolean> =>
  JSON.parse(execFileSync('/usr/bin/plutil', ['-convert', 'json', '-o', '-', join(dir, 'disabled.plist')]).toString())

beforeEach(() => {
  kv.clear()
  root = mkdtempSync(join(tmpdir(), 'sim-light-'))
  dir = join(root, `com.apple.CoreSimulator.SimDevice.${U}`)
})
afterEach(() => {
  onStarting(null)
  rmSync(root, { recursive: true, force: true })
})

it('the gate does it before the boot, for the app and for an agent, and a failure never stops a boot', async () => {
  const seen: string[] = []
  onStarting(async (u) => {
    seen.push(`light ${u}`)
    throw new Error('no')
  })
  await starting(U, async () => seen.push('boot'))
  await aboutToStart([U])
  expect(seen).toEqual([`light ${U}`, 'boot', `light ${U}`])
})

describe.runIf(process.platform === 'darwin')('the file', () => {
  it('a simulator never booted, then switched back on in Settings', async () => {
    await lighten(U.toLowerCase(), root)
    expect(read()).toEqual({ 'com.apple.PosterBoard': true })
    kv.set('sim.light', '0')
    await lighten(U, root)
    expect(read()).toEqual({})
    expect(kv.get('sim.light.mine')).toBe('{}')
  })
  it("keeps iOS's own entries, also from a binary file, and comes back after the Mac emptied the folder", async () => {
    mkdirSync(dir)
    writeFileSync(join(dir, 'disabled.plist'), '{"com.apple.pairedsyncd": false}')
    execFileSync('/usr/bin/plutil', ['-convert', 'binary1', join(dir, 'disabled.plist')])
    await lighten(U, root)
    expect(read()).toEqual({ 'com.apple.pairedsyncd': false, 'com.apple.PosterBoard': true })
    rmSync(dir, { recursive: true })
    await lighten(U, root)
    expect(read()).toEqual({ 'com.apple.PosterBoard': true })
  })
  it('leaves an unreadable file and a made-up device alone', async () => {
    mkdirSync(dir)
    writeFileSync(join(dir, 'disabled.plist'), 'not a plist <')
    await lighten(U, root)
    expect(readFileSync(join(dir, 'disabled.plist'), 'utf8')).toBe('not a plist <')
    await lighten('../../etc', root)
    expect(existsSync(join(root, 'etc'))).toBe(false)
  })
})
