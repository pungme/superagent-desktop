import { beforeEach, describe, expect, it, vi } from 'vitest'
import { execFileSync } from 'child_process'
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'

const onMain = vi.hoisted(() => vi.fn(() => ({ isEmpty: () => true })))
vi.mock('electron', () => ({ nativeImage: { createFromPath: onMain } }))

import { freshKeptShownImage, keepShownImageAside, setShownImagesRoot } from './shown-images'
import { pictureThumbnail, tinyThumbnail } from './thumbnail'

const PNG =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='

describe.runIf(process.platform === 'darwin')('pictures for the window', () => {
  let src: string
  let data: string
  beforeEach(() => {
    onMain.mockClear()
    data = mkdtempSync(join(tmpdir(), 'thumb-'))
    src = mkdtempSync(join(tmpdir(), 'thumb-src-'))
    setShownImagesRoot(data)
  })
  const picture = (name: string, w: number, h = Math.round(w / 2)): string => {
    const p = join(src, name)
    writeFileSync(p, Buffer.from(PNG, 'base64'))
    execFileSync('/usr/bin/sips', ['-z', String(h), String(w), p])
    return p
  }
  /** Width of what came back, and that it is a JPEG. */
  const widthOf = (r: unknown): number => {
    const { mediaType, data: b64 } = r as { mediaType: string; data: string }
    expect(mediaType).toBe('image/jpeg')
    const f = join(src, 'answer.jpg')
    writeFileSync(f, Buffer.from(b64, 'base64'))
    const said = execFileSync('/usr/bin/sips', ['-g', 'pixelWidth', '-g', 'format', f]).toString()
    expect(said).toContain('format: jpeg')
    return Number(/pixelWidth: (\d+)/.exec(said)![1])
  }

  it('scales every width beside the main thread and keeps a copy', async () => {
    const p = picture('shot.png', 2880)
    for (const w of [240, 640, 1600, 2400]) expect(widthOf(await pictureThumbnail(p, w))).toBe(w)
    expect(onMain).not.toHaveBeenCalled()
    expect(freshKeptShownImage(p, 1)).not.toBeNull()
  })

  it('never makes a small picture larger', async () => {
    expect(widthOf(await pictureThumbnail(picture('small.png', 300), 640))).toBe(300)
  })

  it('shows the kept copy at any width once the file has gone, and says when there is none', async () => {
    const p = picture('gone.png', 2880)
    await keepShownImageAside(p, 1)
    rmSync(p)
    expect(widthOf(await pictureThumbnail(p, 640))).toBe(640)
    expect(widthOf(await pictureThumbnail(p, 1600))).toBe(1600)
    expect(widthOf(await pictureThumbnail(p, 2400))).toBe(1600)
    expect(await pictureThumbnail(join(src, 'never.png'), 640)).toEqual({ missing: true })
    expect(onMain).not.toHaveBeenCalled()
  })

  it('makes a picture asked for twice at once only once', async () => {
    const p = picture('twice.png', 2000)
    const [a, b] = await Promise.all([pictureThumbnail(p, 640), pictureThumbnail(p, 640)])
    expect(a).toBe(b)
    expect(await pictureThumbnail(p, 640)).toBe(a)
  })

  it('shows the new picture when the file was written again', async () => {
    const p = picture('again.png', 2000)
    expect(widthOf(await pictureThumbnail(p, 640))).toBe(640)
    await new Promise((r) => setTimeout(r, 20))
    picture('again.png', 500)
    expect(widthOf(await pictureThumbnail(p, 640))).toBe(500)
  })

  it('leaves what sips cannot read, and other kinds of file, to the old way', async () => {
    const bad = join(src, 'bad.png')
    writeFileSync(bad, 'not a picture')
    expect(await pictureThumbnail(bad, 640)).toBeNull()
    expect(onMain).toHaveBeenCalledWith(bad)
    onMain.mockClear()
    const gif = join(src, 'a.gif')
    writeFileSync(gif, 'GIF89a')
    expect(await pictureThumbnail(gif, 640)).toBeNull()
    expect(onMain).toHaveBeenCalledWith(gif)
    expect(readdirSync(join(data, 'attachments', 'shown'))).toEqual([])
  })

  it('a preview is a PNG 128 on its longest side', async () => {
    const url = (await tinyThumbnail(picture('tall.png', 100, 400)))!
    expect(url.startsWith('data:image/png;base64,')).toBe(true)
    const png = Buffer.from(url.split(',')[1], 'base64')
    expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([32, 128])
    expect(onMain).not.toHaveBeenCalled()
    expect(await tinyThumbnail(join(src, 'never.png'))).toBeNull()
  })
})
