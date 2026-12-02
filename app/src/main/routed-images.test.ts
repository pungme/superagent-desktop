import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { loadRouted } from './routed-images'

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
  'base64'
)

describe('loadRouted', () => {
  const dir = join(mkdtempSync(join(tmpdir(), 'routed-')), 'superagent-pasted')
  mkdirSync(dir)
  const pic = join(dir, 'paste-1-a.png')
  writeFileSync(pic, PNG)

  it('attaches a pasted picture named in the text and takes its path out', async () => {
    const r = await loadRouted(`One more, with a screenshot (${pic}, read it): "add a CTA".`)
    expect(r.paths).toEqual([pic])
    expect(r.images).toEqual([{ mediaType: 'image/png', data: PNG.toString('base64') }])
    expect(r.text).toBe('One more, with a screenshot: "add a CTA".')
    expect(r.missing).toEqual([])
  })

  it('attaches an explicit path and reports a gone one, leaving text alone', async () => {
    const gone = join(dir, 'gone.png')
    const r = await loadRouted('Fix the empty state.', [pic, gone])
    expect(r.paths).toEqual([pic])
    expect(r.missing).toEqual([gone])
    expect(r.text).toBe('Fix the empty state.')
  })

  it('a message that was only the path still says something', async () => {
    expect((await loadRouted(pic)).text).toBe('See the picture.')
  })

  it('no pictures: the text as it was', async () => {
    const r = await loadRouted('plain')
    expect(r).toEqual({ text: 'plain', images: [], paths: [], missing: [] })
  })
})
