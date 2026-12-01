/**
 * What the app writes to native/dictate's stdin: one byte for the kind, four
 * for the length (little-endian), then the payload. 'S' start (JSON), 'A'
 * audio (Float32 LE, 16 kHz mono), 'E' end, 'X' cancel.
 */
export function frame(kind: 'S' | 'A' | 'E' | 'X', payload?: Uint8Array): Buffer {
  const body = payload ?? new Uint8Array(0)
  const head = Buffer.alloc(5)
  head.write(kind, 0, 'ascii')
  head.writeUInt32LE(body.length, 1)
  return Buffer.concat([head, Buffer.from(body.buffer, body.byteOffset, body.byteLength)])
}
