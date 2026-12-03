import { describe, it, expect, beforeEach } from 'vitest'
import { mkdtempSync, readFileSync, utimesSync, readdirSync, writeFileSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import {
  keepShownImage,
  keptShownImage,
  prune,
  replyImageTargets,
  setShownImagesRoot
} from './shown-images'

describe('copies of pictures an agent showed', () => {
  let data: string
  beforeEach(() => {
    data = mkdtempSync(join(tmpdir(), 'shown-'))
    setShownImagesRoot(data)
  })

  it('keeps a copy the first time, and finds it when the file is gone', () => {
    expect(keptShownImage('/tmp/mockup.png')).toBeNull()
    keepShownImage('/tmp/mockup.png', 1000, () => Buffer.from('v1'))
    const kept = keptShownImage('/tmp/mockup.png')!
    expect(readFileSync(kept, 'utf8')).toBe('v1')
    expect(keptShownImage('/tmp/other.png')).toBeNull()
  })

  it('does not rewrite a copy on every render, only when the file has changed since', () => {
    let made = 0
    const jpeg = (v: string) => () => {
      made++
      return Buffer.from(v)
    }
    keepShownImage('/tmp/a.png', 1000, jpeg('v1'))
    const kept = keptShownImage('/tmp/a.png')!
    utimesSync(kept, 2, 2) // the copy was written at t=2000ms
    keepShownImage('/tmp/a.png', 1500, jpeg('again'))
    expect(made).toBe(1)
    keepShownImage('/tmp/a.png', 3000, jpeg('v2'))
    expect(made).toBe(2)
    expect(readFileSync(kept, 'utf8')).toBe('v2')
    expect(
      readdirSync(join(data, 'attachments', 'shown')).filter((n) => n.endsWith('.jpg'))
    ).toHaveLength(1)
  })

  it('never lets a failure to keep a copy throw', () => {
    expect(() =>
      keepShownImage('/tmp/b.png', 1, () => {
        throw new Error('decode failed')
      })
    ).not.toThrow()
  })

  it('the cap never removes a copy whose file is gone: it is the only picture left', () => {
    const src = mkdtempSync(join(tmpdir(), 'shown-src-'))
    const still = join(src, 'still.png')
    const gone = join(src, 'gone.png')
    writeFileSync(still, 'x')
    writeFileSync(gone, 'x')
    keepShownImage(gone, 1, () => Buffer.from('g'))
    keepShownImage(still, 1, () => Buffer.from('s'))
    utimesSync(keptShownImage(gone)!, 1, 1) // the older of the two
    utimesSync(keptShownImage(still)!, 2, 2)
    rmSync(gone)
    prune(1)
    expect(keptShownImage(gone)).not.toBeNull()
    expect(keptShownImage(still)).toBeNull()
    prune(0)
    expect(keptShownImage(gone)).not.toBeNull()
  })
})

describe('the pictures a reply names', () => {
  it('reads the targets of the real Conductor message that lost its pictures', () => {
    const text =
      'The rectangle is fixed (#296) and on main.\n\n' +
      '![After, light](/Users/me/proj/.worktrees/wt-mx7mzrmk/.superagent/spine/zoom-stopped-after-light.png) ' +
      '![After, dark](/Users/me/proj/.worktrees/wt-mx7mzrmk/.superagent/spine/zoom-stopped-after-dark.png)\n\n' +
      'It goes into the next beta.'
    expect(replyImageTargets(text)).toEqual([
      '/Users/me/proj/.worktrees/wt-mx7mzrmk/.superagent/spine/zoom-stopped-after-light.png',
      '/Users/me/proj/.worktrees/wt-mx7mzrmk/.superagent/spine/zoom-stopped-after-dark.png'
    ])
  })

  it('takes angle brackets, titles and relative paths, once each, and skips plain links', () => {
    const text =
      '![a](<shots/with space.png>) ![b](shots/b.png "title") ![b again](shots/b.png) ' +
      '[not a picture](/x/y.png) ![web](https://example.com/c.png)'
    expect(replyImageTargets(text)).toEqual([
      'shots/with space.png',
      'shots/b.png',
      'https://example.com/c.png'
    ])
  })
})
