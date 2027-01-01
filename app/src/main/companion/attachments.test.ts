import { describe, it, expect, vi, beforeEach } from 'vitest'
import { mkdtempSync, readdirSync, utimesSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'

const userData = mkdtempSync(join(tmpdir(), 'sa-attach-'))

/** A tiny stand-in for nativeImage: records the resize, returns fixed bytes. */
const resized: { width?: number; height?: number }[] = []
vi.mock('electron', () => {
  const makeImage = (empty: boolean, w = 2000, h = 1000): unknown => ({
    isEmpty: () => empty,
    getSize: () => ({ width: w, height: h }),
    resize: (opts: { width?: number; height?: number }) => {
      resized.push(opts)
      return makeImage(false, opts.width ?? 600, opts.height ?? 300)
    },
    toJPEG: () => Buffer.from('jpeg-bytes')
  })
  return {
    app: { getPath: () => userData },
    nativeImage: {
      createFromBuffer: (b: Buffer) => makeImage(b.length === 0)
    }
  }
})

const { keepThumbnails, readThumbnail, prune } = await import('./attachments')

describe('message attachments', () => {
  beforeEach(() => {
    resized.length = 0
  })

  it('keeps a thumbnail per image and hands it back by index', () => {
    keepThumbnails('u-1', [
      { mediaType: 'image/png', data: Buffer.from('a').toString('base64') },
      { mediaType: 'image/png', data: Buffer.from('b').toString('base64') }
    ])
    const first = readThumbnail('u-1', 0)
    const second = readThumbnail('u-1', 1)
    expect(first?.mediaType).toBe('image/jpeg')
    expect(Buffer.from(first!.data, 'base64').toString()).toBe('jpeg-bytes')
    expect(second).not.toBeNull()
    expect(readThumbnail('u-1', 2)).toBeNull()
    expect(readThumbnail('nope', 0)).toBeNull()
  })

  it('scales the long edge down, and only when it is too long', () => {
    keepThumbnails('u-wide', [{ mediaType: 'image/png', data: 'AAAA' }])
    expect(resized).toEqual([{ width: 600 }])
  })

  it('never throws on a message id that is a path', () => {
    expect(() =>
      keepThumbnails('../../etc/passwd', [{ mediaType: 'image/png', data: 'AAAA' }])
    ).not.toThrow()
    // written somewhere inside the store, not up the tree
    expect(readThumbnail('../../etc/passwd', 0)).not.toBeNull()
  })

  it('ignores a message with no images, and an image that will not decode', () => {
    expect(() => keepThumbnails('u-2', [])).not.toThrow()
    keepThumbnails('u-3', [{ mediaType: 'image/png', data: '' }])
    expect(readThumbnail('u-3', 0)).toBeNull()
  })

  it('lets the folder grow a little past its size, then takes the oldest out in one go', () => {
    const dir = join(userData, 'attachments')
    const start = readdirSync(dir).length
    for (let i = 0; i < 10; i++) {
      writeFileSync(join(dir, `old-${i}-0.jpg`), 'x')
      utimesSync(join(dir, `old-${i}-0.jpg`), 1000 + i, 1000 + i)
    }
    prune(start + 6, 4)
    expect(readdirSync(dir)).toHaveLength(start + 10)
    prune(start + 5, 4)
    const left = readdirSync(dir)
    expect(left).toHaveLength(start + 5)
    expect(left).toEqual(expect.arrayContaining(['old-5-0.jpg', 'old-9-0.jpg']))
    expect(left).not.toContain('old-4-0.jpg')
  })

  it('an incognito chat’s thumbnail is never a file, and goes when the chat does', async () => {
    const { endIncognito } = await import('../incognito-ids')
    const files = (): string[] => readdirSync(join(userData, 'attachments'))
    const img = [{ mediaType: 'image/png', data: Buffer.from('a').toString('base64') }]
    keepThumbnails('plain-1', img)
    const before = files()
    keepThumbnails('secret-1', img, 'secret-chat')
    expect(files()).toEqual(before)
    expect(readThumbnail('secret-1', 0)).toBeTruthy()
    endIncognito('secret-chat')
    expect(readThumbnail('secret-1', 0)).toBeNull()
    expect(readThumbnail('plain-1', 0)).toBeTruthy()
  })
})
