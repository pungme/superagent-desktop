import { describe, it, expect } from 'vitest'
import { filterNonVersionEntries } from './update-feed'

const entry = (tag: string): string =>
  `<entry>\n<id>tag:github.com,2008:Repository/1/${tag}</id>\n<link rel="alternate" type="text/html" href="https://github.com/pungme/superagent-desktop/releases/tag/${tag}"/>\n<title>${tag}</title>\n</entry>\n`
const feed = (...tags: string[]): string =>
  `<?xml version="1.0"?><feed>\n<title>Releases</title>\n${tags.map(entry).join('')}</feed>`

describe('filterNonVersionEntries', () => {
  it('drops the windows-beta release so it cannot shadow latest-mac.yml', () => {
    const out = filterNonVersionEntries(feed('windows-beta', 'v2.1.6', 'v2.1.5'))
    expect(out).not.toContain('windows-beta')
    expect(out).toContain('releases/tag/v2.1.6')
    expect(out).toContain('releases/tag/v2.1.5')
    expect(out.match(/<entry>/g)).toHaveLength(2)
  })
  it('keeps betas and plain versions, in order', () => {
    const out = filterNonVersionEntries(feed('v2.1.7-beta.1', 'v2.1.6'))
    expect(out.indexOf('v2.1.7-beta.1')).toBeLessThan(out.indexOf('v2.1.6'))
  })
  it('keeps the feed header and drops every non-version tag', () => {
    const out = filterNonVersionEntries(feed('latest', 'nightly', 'v2.1.6'))
    expect(out).toContain('<title>Releases</title>')
    expect(out.match(/<entry>/g)).toHaveLength(1)
  })
})
