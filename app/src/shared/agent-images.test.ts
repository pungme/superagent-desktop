import { describe, expect, it } from 'vitest'
import { imagesInText, imagesInTexts, summaryLine } from './agent-images'

describe('pictures an agent sent', () => {
  it('finds markdown images and bare picture paths, once each, not in code', () => {
    const t =
      'Done. ![The live dashboard](/tmp/a.png) and /Users/me/Library/pasted-image-1.JPG, also ![w](https://x.io/s.webp).\n```\n/tmp/code.png\n```\n/tmp/a.png'
    expect(imagesInText(t)).toEqual([
      '/tmp/a.png',
      'https://x.io/s.webp',
      '/Users/me/Library/pasted-image-1.JPG'
    ])
  })
  it('takes a path with spaces in angle brackets', () => {
    expect(imagesInText('![s](</Users/me/App Support/shot.png>)')).toEqual([
      '/Users/me/App Support/shot.png'
    ])
  })
  it('caps across texts, newest first', () => {
    expect(imagesInTexts(['/a.png', '/b.png /c.gif'], 2)).toEqual(['/a.png', '/b.png'])
  })
  it('ignores non-pictures and data urls', () => {
    expect(imagesInText('see /tmp/notes.txt and ![x](data:image/png;base64,AAA)')).toEqual([])
  })
})

describe('the summary line without image syntax', () => {
  it('drops images and keeps the words', () => {
    expect(summaryLine('Reverted. ![The live dashboard after the revert](/tmp/x.png) Looks fine.')).toBe(
      'Reverted. Looks fine.'
    )
  })
  it('says what was sent when nothing else is left', () => {
    expect(summaryLine('![a](/tmp/1.png) ![b](/tmp/2.png)')).toBe('sent 2 screenshots')
    expect(summaryLine('/tmp/1.png', 1)).toBe('sent 1 screenshot')
  })
  it('copes with a summary cut inside the syntax', () => {
    expect(summaryLine('Reverted. ![The live dashboard after the rev')).toBe('Reverted.')
  })
})
