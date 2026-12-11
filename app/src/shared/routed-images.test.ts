import { describe, expect, it } from 'vitest'
import { imageMediaType, pastedImagePaths, routedImages, withoutImagePaths } from './routed-images'

// The real follow-up of 2026-12-02 (WD-79), as Main sent it.
const P =
  '/var/folders/4m/bs0jjr7x7732lftvpsxnvtm80000gn/T/superagent-pasted/paste-1796223025632-0b82998c.png'
const REAL = `One more from Pung, with a screenshot of the "Invite spencerx" dialog (${P}, read it): "if no campaign, have CTA for user to create campaign".\nWhen the advertiser has no running campaign to pick, the invite dialog shows a clear empty state.`

describe('routed images', () => {
  it('finds the pasted picture in the real brief', () => {
    expect(pastedImagePaths(REAL)).toEqual([P])
  })

  it('takes the path and its "read it" out of the shown text', () => {
    const t = withoutImagePaths(REAL, [P])
    expect(t).not.toContain('superagent-pasted')
    expect(t).not.toMatch(/read it/)
    expect(t).toContain('with a screenshot of the "Invite spencerx" dialog: "if no campaign')
  })

  it('handles a bare path, a path at a sentence end and a Screenshot: label', () => {
    expect(withoutImagePaths(`Look at ${P}. Then fix it.`, [P])).toBe('Look at. Then fix it.')
    expect(pastedImagePaths(`see ${P}.`)).toEqual([P])
    expect(withoutImagePaths(`Fix the header.\nScreenshot: ${P}`, [P])).toBe('Fix the header.')
  })

  it('puts the explicit list first, drops duplicates and non-images, caps at six', () => {
    const other = '/Users/me/shot.jpg'
    expect(routedImages(REAL, [other, P, '/Users/me/notes.txt', 'relative.png'])).toEqual([
      other,
      P
    ])
    const many = Array.from({ length: 9 }, (_, i) => `/tmp/superagent-pasted/p${i}.png`)
    expect(routedImages(many.join(' '))).toHaveLength(6)
  })

  it('ignores paths outside the paste folder in the text', () => {
    expect(pastedImagePaths('the icon is /Users/me/app/icon.png')).toEqual([])
  })

  it('knows the media type', () => {
    expect(imageMediaType('/a/b.JPG')).toBe('image/jpeg')
    expect(imageMediaType('/a/b.webp')).toBe('image/webp')
  })
})

describe('Windows paths', () => {
  it('finds a pasted picture under AppData and keeps .. out', async () => {
    const { pastedImagePaths, isRoutableImagePath } = await import('./routed-images')
    const p = 'C:\\Users\\a\\AppData\\Local\\Temp\\superagent-pasted\\paste-1.png'
    expect(pastedImagePaths(`look at ${p}, read it`)).toEqual([p])
    expect(isRoutableImagePath(p)).toBe(true)
    expect(isRoutableImagePath('C:\\x\\..\\y.png')).toBe(false)
    expect(isRoutableImagePath('relative\\y.png')).toBe(false)
  })
})
