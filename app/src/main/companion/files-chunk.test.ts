import { describe, it, expect } from 'vitest'
import { mkdtempSync, writeFileSync, rmSync } from 'fs'
import { join } from 'path'
import { tmpdir } from 'os'
import { FILE_CHUNK_BYTES, FILE_CHUNK_MAX_BYTES } from '../../shared/companion-protocol'
import { __testing, handleRpc } from './rpc'

const { readForPhone, readChunk } = __testing

/** A PDF big enough to need several chunks, with bytes that don't compress. */
function bigPdf(bytes: number): Buffer {
  const head = Buffer.from('%PDF-1.4\n')
  const body = Buffer.alloc(bytes - head.length)
  for (let i = 0; i < body.length; i++) body[i] = (i * 31 + 7) & 0xff
  return Buffer.concat([head, body])
}

describe('files.chunk', () => {
  it('describes a PDF by its chunk count and hands the bytes back unchanged', () => {
    const dir = mkdtempSync(join(tmpdir(), 'sa-pdf-'))
    const abs = join(dir, 'spec.pdf')
    const original = bigPdf(FILE_CHUNK_BYTES * 3 + 1234)
    writeFileSync(abs, original)
    try {
      const meta = readForPhone(abs, 'spec.pdf')
      expect(meta.kind).toBe('pdf')
      if (meta.kind !== 'pdf') return
      expect(meta.chunks).toBe(4)
      expect(meta.size).toBe(original.length)

      const parts: Buffer[] = []
      for (let i = 0; i < meta.chunks; i++) {
        const c = readChunk(abs, 'spec.pdf', i)
        expect(c).not.toBeNull()
        expect(c!.index).toBe(i)
        expect(c!.chunks).toBe(meta.chunks)
        // Each frame has to fit the relay's 1 MB ceiling once base64'd.
        expect(c!.data.length).toBeLessThan(1_048_576 - 4096)
        parts.push(Buffer.from(c!.data, 'base64'))
      }
      expect(Buffer.concat(parts).equals(original)).toBe(true)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('refuses a slice past the end, and never reads outside the file', () => {
    const dir = mkdtempSync(join(tmpdir(), 'sa-pdf-'))
    const abs = join(dir, 'small.pdf')
    writeFileSync(abs, bigPdf(1000))
    try {
      expect(readChunk(abs, 'small.pdf', 0)!.chunks).toBe(1)
      expect(readChunk(abs, 'small.pdf', 1)).toBeNull()
      expect(readChunk(join(dir, 'nope.pdf'), 'nope.pdf', 0)).toBeNull()
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('leaves a PDF too big to be worth pulling as a plain binary', () => {
    const dir = mkdtempSync(join(tmpdir(), 'sa-pdf-'))
    const abs = join(dir, 'huge.pdf')
    writeFileSync(abs, Buffer.alloc(FILE_CHUNK_MAX_BYTES + 1))
    try {
      expect(readForPhone(abs, 'huge.pdf').kind).toBe('binary')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('chat.upload', () => {
  const { takeUploadChunk } = __testing
  it('assembles slices in any order and hands back a path once whole', () => {
    const a = Buffer.from('hello ').toString('base64')
    const b = Buffer.from('world').toString('base64')
    expect(
      takeUploadChunk({ uploadId: 'u1', name: 'note.txt', index: 1, chunks: 2, data: b })
    ).toBeNull()
    const path = takeUploadChunk({ uploadId: 'u1', name: 'note.txt', index: 0, chunks: 2, data: a })
    expect(path).toBeTruthy()
    expect(readFileSyncSafe(path!)).toBe('hello world')
    expect(path).toContain('note.txt')
  })

  it('takes a video-sized upload (hundreds of slices) and joins it in order', () => {
    const n = 300
    let path: string | null = null
    for (let i = n - 1; i >= 0; i--) {
      path = takeUploadChunk({
        uploadId: 'big',
        name: 'clip.mp4',
        index: i,
        chunks: n,
        data: Buffer.from(String(i).padStart(3, '0')).toString('base64')
      })
    }
    expect(path).toBeTruthy()
    const body = readFileSyncSafe(path!)
    expect(body.length).toBe(n * 3)
    expect(body.startsWith('000001002')).toBe(true)
  })

  it('answers a final slice sent twice (link fell mid-answer) with the same path', async () => {
    const slice = (index: number): Record<string, unknown> => ({
      uploadId: 'again',
      name: 'clip.mp4',
      index,
      chunks: 2,
      data: Buffer.from(index ? 'b' : 'a').toString('base64')
    })
    await handleRpc('chat.upload', slice(0))
    const first = (await handleRpc('chat.upload', slice(1))) as {
      ok: true
      result: { path?: string; size?: number }
    }
    const again = (await handleRpc('chat.upload', slice(1))) as {
      ok: true
      result: { path?: string }
    }
    expect(first.result.path).toBeTruthy()
    expect(first.result.size).toBe(2)
    expect(again.result.path).toBe(first.result.path)
  })

  it('never lets a name walk the path', () => {
    const p = takeUploadChunk({
      uploadId: 'u2',
      name: '../../etc/passwd',
      index: 0,
      chunks: 1,
      data: Buffer.from('x').toString('base64')
    })
    expect(p).toBeTruthy()
    expect(p!).not.toContain('..')
  })
})

function readFileSyncSafe(p: string): string {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  return require('fs').readFileSync(p, 'utf8')
}
