import { describe, expect, it } from 'vitest'
import { parseZooms, withZoom, zoomSite } from './page-zoom'

describe("the person's zoom per site", () => {
  it('belongs to the host, a file, or our own pages', () => {
    expect(zoomSite('https://shop.example/a?b#c')).toBe('shop.example')
    expect(zoomSite('http://localhost:3000/')).toBe(zoomSite('http://localhost:5173/x'))
    expect(zoomSite('https://a.example/')).not.toBe(zoomSite('https://b.example/'))
    expect(zoomSite('file:///tmp/a.png?x#zoom')).toBe('file:///tmp/a.png')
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
  it('reads back only what can be a zoom', () => {
    expect(parseZooms(JSON.stringify({ a: 1.2, b: 'x', c: 99, d: null, e: 0 }))).toEqual({ a: 1.2 })
    for (const bad of [null, undefined, '', '{', '[1]', '3', 'null']) expect(parseZooms(bad)).toEqual({})
  })
})
