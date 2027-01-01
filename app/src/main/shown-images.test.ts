import { describe, it, expect, beforeEach, vi } from 'vitest'
import { mkdtempSync, readFileSync, utimesSync, readdirSync, statSync, writeFileSync, rmSync } from 'fs'
import { execFileSync } from 'child_process'
import { tmpdir } from 'os'
import { join } from 'path'
import {
  freshKeptShownImage,
  keepShownImage,
  keepShownImageAside,
  keptShownImage,
  mayKeepShown,
  neverKeepShown,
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

  it('makes no copy of a picture only an incognito chat showed, and one again once an ordinary chat shows it', () => {
    neverKeepShown('/tmp/secret.png')
    keepShownImage('/tmp/secret.png', 1000, () => Buffer.from('v1'))
    expect(keptShownImage('/tmp/secret.png')).toBeNull()
    keepShownImage('/tmp/plain.png', 1000, () => Buffer.from('v1'))
    expect(keptShownImage('/tmp/plain.png')).toBeTruthy()
    mayKeepShown('/tmp/secret.png')
    keepShownImage('/tmp/secret.png', 1000, () => Buffer.from('v1'))
    expect(keptShownImage('/tmp/secret.png')).toBeTruthy()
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

describe.runIf(process.platform === 'darwin')('copies made beside the main thread', () => {
  // A 2000 x 4 PNG, made by sips itself from a tiny one.
  const PNG =
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='
  let data: string
  let src: string
  beforeEach(() => {
    data = mkdtempSync(join(tmpdir(), 'shown-'))
    src = mkdtempSync(join(tmpdir(), 'shown-src-'))
    setShownImagesRoot(data)
  })
  const dir = (): string => join(data, 'attachments', 'shown')

  it('keeps a JPEG at most 1600 wide with its note, and leaves nothing else behind', async () => {
    const shot = join(src, 'a shot.png')
    writeFileSync(shot, Buffer.from(PNG, 'base64'))
    execFileSync('/usr/bin/sips', ['-z', '4', '2000', shot])
    expect(await keepShownImageAside(shot, 1)).toBe(true)
    const kept = keptShownImage(shot)!
    expect(readFileSync(kept).subarray(0, 2).toString('hex')).toBe('ffd8')
    expect(execFileSync('/usr/bin/sips', ['-g', 'pixelWidth', kept]).toString()).toContain('1600')
    expect(
      readdirSync(dir())
        .sort()
        .map((n) => n.slice(40))
    ).toEqual(['.jpg', '.src'])
  })

  it('still keeps the picture when the file is deleted as soon as the copy began', async () => {
    const shot = join(src, 'b.png')
    writeFileSync(shot, Buffer.from(PNG, 'base64'))
    const busy = [1, 2, 3].map((n) => {
      const p = join(src, `other${n}.png`)
      writeFileSync(p, Buffer.from(PNG, 'base64'))
      return keepShownImageAside(p, 1)
    })
    const mine = keepShownImageAside(shot, 1)
    await busy[0]
    rmSync(shot)
    expect(await mine).toBe(true)
    expect(keptShownImage(shot)).not.toBeNull()
    await Promise.all(busy)
  })

  it('a screenshot taken again while the first waits its turn never shows the old picture', async () => {
    const shot = join(src, 'again.png')
    writeFileSync(shot, Buffer.from(PNG, 'base64'))
    execFileSync('/usr/bin/sips', ['-z', '4', '2000', shot])
    // Others ahead of it in the queue: it is converted after the new one was written.
    const busy = [1, 2, 3, 4, 5].map((n) => {
      const p = join(src, `ahead${n}.png`)
      writeFileSync(p, Buffer.from(PNG, 'base64'))
      return keepShownImageAside(p, 1)
    })
    const first = keepShownImageAside(shot, statSync(shot).mtimeMs)
    // Its clone is the one with the size of the shot; seen, not guessed by time (a busy Mac is slow).
    const size = statSync(shot).size
    await vi.waitFor(
      () =>
        expect(
          readdirSync(dir()).filter(
            (n) => n.endsWith('-src') && statSync(join(dir(), n)).size === size
          )
        ).not.toEqual([]),
      { timeout: 4000, interval: 2 }
    )
    writeFileSync(shot, Buffer.from(PNG, 'base64'))
    expect(await first).toBe(true)
    await Promise.all(busy)
    const now = statSync(shot).mtimeMs
    expect(freshKeptShownImage(shot, now)).toBeNull()
    expect(await keepShownImageAside(shot, now)).toBe(true)
    expect(freshKeptShownImage(shot, now)).not.toBeNull()
  })

  it('what a quit left in the middle of a conversion is no kept copy, and goes', () => {
    keepShownImage('/tmp/x.png', 1, () => Buffer.from('x'))
    const left = join(dir(), '.tmp-1.jpg')
    writeFileSync(left, 'half')
    vi.useFakeTimers({ now: Date.now() + 2 * 60 * 60_000 })
    prune()
    vi.useRealTimers()
    expect(readdirSync(dir())).not.toContain('.tmp-1.jpg')
    expect(keptShownImage('/tmp/x.png')).not.toBeNull()
  })

  it('says no for what is not a picture or not there', async () => {
    const bad = join(src, 'c.png')
    writeFileSync(bad, 'not a picture')
    expect(await keepShownImageAside(bad, 1)).toBe(false)
    expect(await keepShownImageAside(join(src, 'none.png'), 1)).toBe(false)
    expect(readdirSync(dir())).toEqual([])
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
