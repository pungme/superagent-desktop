import { describe, expect, it } from 'vitest'
import { sizeFromHeader } from './picture-size'

describe('sizeFromHeader', () => {
  it('reads a PNG', () => {
    const b = Buffer.alloc(24)
    b.writeUInt32BE(0x89504e47, 0)
    b.write('IHDR', 12, 'latin1')
    b.writeUInt32BE(2880, 16)
    b.writeUInt32BE(1800, 20)
    expect(sizeFromHeader(b)).toEqual({ w: 2880, h: 1800 })
    expect(sizeFromHeader(b.subarray(0, 20))).toBeNull()
  })

  it('reads a JPEG past its other parts', () => {
    const app = Buffer.from([0xff, 0xe0, 0, 4, 1, 2])
    const table = Buffer.from([0xff, 0xc4, 0, 5, 9, 9, 9])
    const frame = Buffer.from([0xff, 0xc2, 0, 17, 8, 0x01, 0xe0, 0x02, 0x80, 3])
    expect(sizeFromHeader(Buffer.concat([Buffer.from([0xff, 0xd8]), app, table, frame]))).toEqual({ w: 640, h: 480 })
    expect(sizeFromHeader(Buffer.concat([Buffer.from([0xff, 0xd8]), app]))).toBeNull()
  })

  it('says nothing about anything else', () => {
    expect(sizeFromHeader(Buffer.from('GIF89a..................'))).toBeNull()
    expect(sizeFromHeader(Buffer.alloc(0))).toBeNull()
  })
})
