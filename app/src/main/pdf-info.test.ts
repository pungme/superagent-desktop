import { describe, it, expect } from 'vitest'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pdfInfo } from './pdf-info'

/** A one-page PDF, written out by hand so no fixture file is needed. */
function minimalPdf(): string {
  const objs = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 400] >>'
  ]
  let out = '%PDF-1.4\n'
  const offs: number[] = []
  objs.forEach((o, i) => {
    offs.push(out.length)
    out += `${i + 1} 0 obj\n${o}\nendobj\n`
  })
  const xref = out.length
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`
  for (const o of offs) out += `${String(o).padStart(10, '0')} 00000 n \n`
  out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`
  return out
}

describe('pdfInfo', () => {
  const dir = mkdtempSync(join(tmpdir(), 'pdfinfo-test-'))
  it('is null for a file that is not there', async () => {
    expect(await pdfInfo(join(dir, 'nope.pdf'), 'nope.pdf')).toBeNull()
  })
  it('calls a text file named .pdf invalid', async () => {
    const f = join(dir, 'fake.pdf')
    writeFileSync(f, 'just some words')
    expect((await pdfInfo(f, 'fake.pdf'))?.state).toBe('invalid')
  })
  it.skipIf(process.platform !== 'darwin')('reads pages and a thumbnail', async () => {
    const f = join(dir, 'real.pdf')
    writeFileSync(f, minimalPdf())
    const r = await pdfInfo(f, 'real.pdf')
    expect(r?.state).toBe('ok')
    expect(r?.pages).toBe(1)
    expect(r?.thumb?.length).toBeGreaterThan(100)
  })
})
