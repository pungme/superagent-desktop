import { execFileSync } from 'child_process'
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { afterAll, describe, expect, it } from 'vitest'
import { inTurn, lookAtPicture, pictureSizeNow, sizeFromHeader } from './picture-size'

describe('sizeFromHeader', () => {
  it('reads a PNG', () => {
    const b = Buffer.alloc(24)
    b.writeUInt32BE(0x89504e47, 0)
    b.write('IHDR', 12, 'latin1')
    b.writeUInt32BE(2880, 16)
    b.writeUInt32BE(1800, 20)
    expect(sizeFromHeader(b)).toEqual({ w: 2880, h: 1800 })
    expect(sizeFromHeader(b.subarray(0, 20))).toBeNull()
  })

  it('reads a JPEG past its other parts', () => {
    const app = Buffer.from([0xff, 0xe0, 0, 4, 1, 2])
    const table = Buffer.from([0xff, 0xc4, 0, 5, 9, 9, 9])
    const frame = Buffer.from([0xff, 0xc2, 0, 17, 8, 0x01, 0xe0, 0x02, 0x80, 3])
    expect(sizeFromHeader(Buffer.concat([Buffer.from([0xff, 0xd8]), app, table, frame]))).toEqual({ w: 640, h: 480 })
    expect(sizeFromHeader(Buffer.concat([Buffer.from([0xff, 0xd8]), app]))).toBeNull()
  })

  it('says nothing about anything else', () => {
    expect(sizeFromHeader(Buffer.from('GIF89a..................'))).toBeNull()
    expect(sizeFromHeader(Buffer.alloc(0))).toBeNull()
  })
})

describe('lookAtPicture', () => {
  const dir = mkdtempSync(join(tmpdir(), 'picture-size-'))
  afterAll(() => rmSync(dir, { recursive: true, force: true }))
  const png = (w: number, h: number): Buffer => {
    const b = Buffer.alloc(40)
    b.writeUInt32BE(0x89504e47, 0)
    b.write('IHDR', 12, 'latin1')
    b.writeUInt32BE(w, 16)
    b.writeUInt32BE(h, 20)
    return b
  }

  it('a picture, one that is gone, and one with an impossible size', async () => {
    writeFileSync(join(dir, 'a.png'), png(640, 480))
    writeFileSync(join(dir, 'b.png'), png(4_000_000_000, 3))
    expect(await lookAtPicture(join(dir, 'a.png'))).toEqual({ size: { w: 640, h: 480 } })
    expect(await lookAtPicture(join(dir, 'no.png'))).toEqual({ missing: true })
    expect(await lookAtPicture(join(dir, 'b.png'))).toBeNull()
    expect(pictureSizeNow(join(dir, 'a.png'))).toEqual({ w: 640, h: 480 })
    expect(pictureSizeNow(join(dir, 'no.png'))).toBeNull()
    expect(pictureSizeNow(dir)).toBeNull()
  })

  it('a file replaced by one of another shape has its new size at once; one that has gone keeps the one it had', () => {
    const f = join(dir, 'replaced.png')
    writeFileSync(f, png(100, 200))
    expect(pictureSizeNow(f)).toEqual({ w: 100, h: 200 })
    writeFileSync(f, png(200, 100))
    utimesSync(f, 1_900_000_000, 1_900_000_000)
    expect(pictureSizeNow(f)).toEqual({ w: 200, h: 100 })
    writeFileSync(f, 'no picture any more')
    expect(pictureSizeNow(f)).toBeNull()
    writeFileSync(f, png(30, 40))
    expect(pictureSizeNow(f)).toEqual({ w: 30, h: 40 })
    rmSync(f)
    expect(pictureSizeNow(f)).toEqual({ w: 30, h: 40 })
  })

  it('a folder is no picture, nor is text or an empty file', async () => {
    mkdirSync(join(dir, 'folder.png'))
    writeFileSync(join(dir, 'text.png'), 'hello')
    writeFileSync(join(dir, 'empty.jpg'), '')
    for (const n of ['folder.png', 'text.png', 'empty.jpg']) expect(await lookAtPicture(join(dir, n))).toBeNull()
  })

  it.skipIf(process.platform === 'win32')('a pipe is not opened, a device not read', async () => {
    execFileSync('mkfifo', [join(dir, 'pipe.png')])
    symlinkSync('/dev/zero', join(dir, 'zero.png'))
    expect(await lookAtPicture(join(dir, 'pipe.png'))).toBeNull()
    expect(await lookAtPicture(join(dir, 'zero.png'))).toBeNull()
  })

  it('no more than two at once, and nobody waits past the limit for one that hangs', async () => {
    let now = 0
    let most = 0
    const ends: (() => void)[] = []
    const job = (): Promise<string> => {
      most = Math.max(most, ++now)
      return new Promise((r) => ends.push(() => (now--, r('read'))))
    }
    const all = Array.from({ length: 6 }, () => inTurn(job, 'late', 40))
    expect(await Promise.all(all)).toEqual(Array(6).fill('late'))
    expect(most).toBe(2)
    expect(ends).toHaveLength(2) // the four that waited never began
    ends.forEach((end) => end())
    await new Promise((r) => setTimeout(r, 0))
    expect(await inTurn(async () => 'read', 'late', 1000)).toBe('read')
  })
})
