import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { execFileSync } from 'child_process'
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'

vi.mock('electron', () => ({
  app: { isPackaged: false, on: () => undefined, getPath: () => tmpdir() },
  ipcMain: { handle: () => undefined, on: () => undefined },
  BrowserWindow: { getAllWindows: () => [] },
  nativeImage: {},
  systemPreferences: {},
  shell: {}
}))

import { jpegSize } from './jpeg-size'
import { grabThumb } from './simulator'

const PNG =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='

/** The real grab with the real sips; only simctl is a stand-in that "takes" a picture of a given size. */
describe.runIf(process.platform === 'darwin')('a card picture has the shape of its device', () => {
  let dir: string
  const path = process.env.PATH
  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'sim-thumb-'))
    writeFileSync(
      join(dir, 'xcrun'),
      `#!/bin/sh\nfor last; do :; done\ncase "$*" in *screenshot*) cp '${dir}/shot.jpg' "$last";; esac\n`
    )
    chmodSync(join(dir, 'xcrun'), 0o755)
    process.env.PATH = `${dir}:${path}`
  })
  afterAll(() => {
    process.env.PATH = path
    rmSync(dir, { recursive: true, force: true })
  })
  beforeEach(() => rmSync(join(dir, 'shot.jpg'), { force: true }))

  const screen = (w: number, h: number): void => {
    const png = join(dir, 'one.png')
    writeFileSync(png, Buffer.from(PNG, 'base64'))
    const out = ['-s', 'format', 'jpeg', '--out', join(dir, 'shot.jpg')]
    execFileSync('/usr/bin/sips', ['-z', String(h), String(w), png, ...out])
  }

  it.each([
    ['iPad portrait', 1668, 2420],
    ['iPad landscape', 2420, 1668],
    ['iPhone', 1206, 2622],
    ['iPhone Duo folded', 1398, 2034],
    ['iPhone Duo open', 2796, 1968]
  ])('%s', async (name, w, h) => {
    screen(w, h)
    const f = await grabThumb(`${name.replace(/\W/g, '')}-test`)
    expect(f!.width).toBe(200)
    expect(Math.abs(f!.height - (200 * h) / w)).toBeLessThanOrEqual(1)
  })

  it('claims no size, so no iPhone, when the picture does not say', async () => {
    screen(1668, 2420)
    const sips = join(dir, 'sips')
    writeFileSync(sips, '#!/bin/sh\nfor last; do :; done\necho unreadable > "$last"\n')
    chmodSync(sips, 0o755)
    try {
      expect(await grabThumb('odd-test')).toMatchObject({ width: 0, height: 0 })
    } finally {
      rmSync(sips)
    }
  })

  it('has no picture, rather than an iPhone-shaped one, when there is no screenshot', async () => {
    expect(await grabThumb('none-test')).toBeNull()
  })
})

describe('jpegSize', () => {
  const sof = [0xff, 0xc0, 0, 11, 8, 0x01, 0x22, 0x00, 0xc8, 1, 0, 0, 0]
  const exif = (o: number): number[] => {
    const body = [
      ...Buffer.from('Exif\0\0MM\0\x2a\0\0\0\x08\0\x01\x01\x12\0\x03\0\0\0\x01', 'latin1')
    ]
    body.push(0, o, 0, 0, 0, 0, 0, 0)
    return [0xff, 0xe1, 0, body.length + 2, ...body]
  }
  const jpeg = (...parts: number[][]): Buffer => Buffer.from([0xff, 0xd8, ...parts.flat()])

  it('reads the size, whatever comes before it', () => {
    expect(jpegSize(jpeg([0xff, 0xe0, 0, 4, 1, 2], sof))).toEqual({ width: 200, height: 290 })
  })
  it('gives the size as shown when the picture is stored on its side', () => {
    expect(jpegSize(jpeg(exif(1), sof))).toEqual({ width: 200, height: 290 })
    expect(jpegSize(jpeg(exif(6), sof))).toEqual({ width: 290, height: 200 })
  })
  it('says nothing for a header it cannot read', () => {
    for (const b of [Buffer.alloc(0), Buffer.from('not a jpeg'), jpeg(), jpeg(sof.slice(0, 7))])
      expect(jpegSize(b)).toBeNull()
    expect(jpegSize(jpeg([0xff, 0xda, 0, 2], sof))).toBeNull()
  })
})
