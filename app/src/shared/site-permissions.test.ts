import { describe, expect, it } from 'vitest'
import { askWords, parseGrants, permissionRule, siteOf, withGrant } from './site-permissions'

describe('permissionRule', () => {
  it('asks about what is the person’s', () => {
    for (const p of ['geolocation', 'notifications', 'clipboard-read', 'openExternal'])
      expect(permissionRule(p).do).toBe('ask')
    expect(permissionRule('media', { mediaTypes: ['audio'] })).toEqual({ do: 'ask', kind: 'microphone' })
    expect(permissionRule('fileSystem', { fileAccessType: 'writable' }).do).toBe('ask')
  })
  it('refuses the camera, the screen, devices and anything new', () => {
    expect(permissionRule('media', { mediaTypes: ['audio', 'video'] }).do).toBe('refuse')
    expect(permissionRule('media', {}).do).toBe('refuse')
    for (const p of ['display-capture', 'midi', 'midiSysex', 'usb', 'hid', 'serial', 'unknown', 'made-up',
      'deprecated-sync-clipboard-read', 'window-management', 'idle-detection'])
      expect(permissionRule(p).do).toBe('refuse')
  })
  it('lets full screen and copying through', () => {
    expect(permissionRule('fullscreen').do).toBe('allow')
    expect(permissionRule('clipboard-sanitized-write').do).toBe('allow')
  })
})

describe('kept answers', () => {
  const site = 'https://shop.example'
  it('keeps, changes and forgets', () => {
    const a = withGrant({}, site, 'location', 'allow')
    expect(parseGrants(JSON.stringify(a))).toEqual({ [site]: { location: 'allow' } })
    expect(withGrant(a, site, 'location', 'block')[site].location).toBe('block')
    expect(withGrant(a, site, 'location', null)).toEqual({})
  })
  it('never keeps a yes for files or other apps, nor reads one', () => {
    expect(withGrant({}, site, 'app', 'allow')).toEqual({})
    expect(parseGrants(JSON.stringify({ [site]: { app: 'allow', files: 'allow' } }))).toEqual({})
  })
  it('anything unreadable is no answer', () => {
    for (const raw of [null, '', 'x', '[]', '{"https://a.b/path":{"location":"allow"}}', '{"https://a.b":{"location":"yes"}}'])
      expect(parseGrants(raw)).toEqual({})
  })
})

it('names the site, port and all, and only websites are sites', () => {
  expect(askWords('https://www.shop.example', 'location').title).toBe('shop.example wants to know where you are')
  expect(askWords('http://127.0.0.1:4000', 'app', 'mailto:' + 'a'.repeat(99)).detail).toHaveLength(60)
  expect(siteOf('file:///etc/hosts')).toBeNull()
  expect(siteOf('data:text/html,x')).toBeNull()
})
