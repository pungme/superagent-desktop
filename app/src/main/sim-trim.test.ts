import { existsSync, mkdirSync, mkdtempSync, readdirSync, symlinkSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { dirname, join } from 'path'
import { beforeEach, describe, expect, it } from 'vitest'
import { emptyLeftTrash, emptyTrash, takeOut, trimmable } from './sim-trim'

/** A made-up device folder, laid out as the real ones are. */
const U = '11111111-1111-4111-8111-111111111111'
let root: string
let data: string
const put = (...rel: string[]): string => {
  const p = join(data, ...rel)
  mkdirSync(dirname(p), { recursive: true })
  writeFileSync(p, 'x')
  return p
}
const POSTER = ['Library', 'Application Support', 'PRBPosterExtensionDataStore', '61', 'Extensions', 'com.apple.MercuryPoster']
const CACHE = ['scratch', 'SnapshotCache.cachedb', 'PosterSnapshotCache.bundle']

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'sim-trim-'))
  data = join(root, 'Devices', U, 'data')
  mkdirSync(data, { recursive: true })
})
const devices = (): string => join(root, 'Devices')

describe('what is cleared inside a simulator', () => {
  it('takes the wallpaper previews and the system log, and leaves everything else', async () => {
    const preview = put(...POSTER, 'descriptors', 'A1', 'versions', '2', ...CACHE, 'SnapshotBundles', 'B', 'x.atx')
    const index = put(...POSTER, 'configurations', 'A2', 'versions', '0', ...CACHE, 'cache.db')
    const log = put('var', 'db', 'diagnostics', 'Persist', '0001.tracev3')
    const keep = [
      put(...POSTER, 'configurations', 'A2', 'versions', '0', 'contents.plist'),
      put(...POSTER, 'configurations', 'A2', 'providerInfo.plist'),
      put('Library', 'Application Support', 'PRBPosterExtensionDataStore', '61', 'db.sqlite3'),
      put('Containers', 'Data', 'Application', 'APP', 'Documents', 'mine.txt'),
      // an app that happens to use the same name is not the lock screen
      put('Containers', 'Data', 'Application', 'APP', 'Library', 'SnapshotCache.cachedb', 'x'),
      put('Library', 'Keychains', 'keychain-2-debug.db'),
      put('var', 'db', 'diagnostics', 'version.plist')
    ]
    const trash = join(root, 'trash')
    const out = takeOut(U, devices(), trash)
    expect(readdirSync(out!)).toHaveLength(3)
    for (const p of [preview, index, log]) expect(existsSync(p)).toBe(false)
    for (const p of keep) expect(existsSync(p), p).toBe(true)
    expect(await emptyTrash(trash)).toBeGreaterThan(0)
    expect(existsSync(trash)).toBe(false)
    expect(takeOut(U, devices(), trash)).toBeNull()
  })

  it('empties what a cut-off run left, never a folder this run is still deleting', async () => {
    put('var', 'db', 'diagnostics', 'Persist', '0001.tracev3')
    const trash = join(root, 'trash')
    const out = takeOut(U, devices(), trash)!
    mkdirSync(join(trash, 'left'), { recursive: true })
    await emptyLeftTrash(trash)
    expect([existsSync(out), existsSync(join(trash, 'left'))]).toEqual([true, false])
  })

  it('follows no link on the way to the logs or the previews either', () => {
    const outside = join(root, 'elsewhere')
    const logs = ['db', 'diagnostics', 'Persist']
    const poster = POSTER.slice(1)
    for (const d of [logs, [...poster, 'descriptors', 'A1', 'versions', '2', 'scratch', 'SnapshotCache.cachedb']]) mkdirSync(join(outside, ...d), { recursive: true })
    writeFileSync(join(outside, ...logs, '0001.tracev3'), 'x')
    symlinkSync(outside, join(data, 'var'))
    symlinkSync(outside, join(data, 'Library'))
    expect(trimmable(U, devices())).toEqual([])
    expect(takeOut(U, devices(), join(root, 'trash'))).toBeNull()
    expect(existsSync(join(outside, ...logs, '0001.tracev3'))).toBe(true)
  })

  it('follows no link out of the device, and takes only a real UDID', () => {
    const outside = join(root, 'outside', 'versions', '1', ...CACHE)
    mkdirSync(outside, { recursive: true })
    mkdirSync(join(data, ...POSTER, 'descriptors'), { recursive: true })
    symlinkSync(join(root, 'outside'), join(data, ...POSTER, 'descriptors', 'LINK'))
    expect(trimmable(U, devices())).toEqual([])
    expect(trimmable('../outside', devices())).toEqual([])
    // the device folder itself a link
    const V = '00000000-0000-0000-0000-000000000000'
    put(...POSTER, 'descriptors', 'A1', 'versions', '2', ...CACHE, 'cache.db')
    symlinkSync(join(devices(), U), join(devices(), V))
    expect(trimmable(U, devices())).toHaveLength(1)
    expect(trimmable(V, devices())).toEqual([])
  })
})
