import { describe, expect, it } from 'vitest'
import { parseZooms, withZoom, zoomIn, zoomSite } from './page-zoom'

describe("the person's zoom per site", () => {
  it('belongs to the host, a file, or our own pages', () => {
    expect(zoomSite('https://shop.example/a?b#c')).toBe('shop.example')
    expect(zoomSite('http://localhost:3000/')).toBe(zoomSite('http://localhost:5173/x'))
    expect(zoomSite('https://a.example/')).not.toBe(zoomSite('https://b.example/'))
    expect(zoomSite('file:///tmp/a.png?x#zoom')).toBe(zoomSite('file:///tmp/a.png'))
    expect(zoomSite('file:///Users/someone/Private/tax.png')).toMatch(/^file [0-9a-f]{16}$/)
    expect(zoomSite('file:///tmp/a.png')).not.toBe(zoomSite('file:///tmp/b.png'))
    for (const own of ['', 'data:text/html,x', 'about:blank']) expect(zoomSite(own)).toBe('own pages')
  })
  it('keeps one per site, forgets 100%, and stays short', () => {
    let z = withZoom(withZoom({}, 'a', 1.2), 'b', 0.5)
    expect(z).toEqual({ a: 1.2, b: 0.5 })
    expect(withZoom(z, 'a', 1)).toEqual({ b: 0.5 })
    for (let i = 0; i < 400; i++) z = withZoom(z, `s${i}.example`, 1.1)
    expect(Object.keys(z)).toHaveLength(300)
    expect(z['s399.example']).toBe(1.1)
  })
  it("finds a site's own zoom only, whatever the host is called", () => {
    for (const host of ['constructor', '__proto__', 'tostring', 'valueOf']) {
      expect(zoomIn({}, host)).toBeUndefined()
      expect(zoomIn(undefined, host)).toBeUndefined()
      const kept = parseZooms(JSON.stringify(withZoom({ a: 1.1 }, host, 1.3)))
      expect(zoomIn(kept, host)).toBe(1.3)
      expect(zoomIn(withZoom(kept, host, 1), host)).toBeUndefined()
      expect(zoomIn(kept, 'a')).toBe(1.1)
    }
  })
  it('reads back only what can be a zoom', () => {
    expect(parseZooms(JSON.stringify({ a: 1.2, b: 'x', c: 99, d: null, e: 0 }))).toEqual({ a: 1.2 })
    for (const bad of [null, undefined, '', '{', '[1]', '3', 'null']) expect(parseZooms(bad)).toEqual({})
  })
})
