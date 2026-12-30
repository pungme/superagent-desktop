import { execFileSync } from 'node:child_process'
import { mkdtempSync, readdirSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { markOf } from './invoice-files'
import { makeZip, ZIP_LIMIT, type Packed, type ZipJob } from './invoice-zip'

const PDF = (s: string): string => `%PDF-1.4\nmade up\n${s}\n%%EOF\n`
const made = (files: Record<string, string>, o: Partial<ZipJob> = {}): ZipJob => {
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'zip-')))
  for (const [n, s] of Object.entries(files)) writeFileSync(join(dir, n), s)
  return { dir, part: '.x.part', table: 'Table.csv', files: Object.entries(files).map(([name, s]) => ({ id: name, name, mark: markOf(Buffer.from(s)), of: { month: '2026-12', company: name.replace(/^2026-12 /, '').replace(/\W.*/, ''), number: name.replace(/^2026-12 /, '').replace(/\D/g, '') } })), old: [], limit: ZIP_LIMIT, ...o }
}
const go = async (job: ZipJob): Promise<{ packed: Packed; same: string[]; mark: string; inside: string[] }> => {
  let packed!: Packed
  const r = await makeZip(job, async (p) => ((packed = p), Buffer.from(`have ${p.have.length}`)))
  const inside = process.platform === 'win32' ? [] : execFileSync('/usr/bin/zipinfo', ['-1', join(job.dir, job.part)], { encoding: 'utf8' }).trim().split('\n').sort()
  return { packed, ...r, inside }
}

describe.skipIf(process.platform === 'win32')('the zip for the accountant (R9, R10)', () => {
  it('opens, holds every paper as it is, and its table last', async () => {
    const job = made({ '2026-12 Muller 1.pdf': PDF('one'.repeat(500)), 'b.csv': 'a,b\n1,2\n3,4\n5,6\n7,8\n' })
    const r = await go(job)
    expect(r.inside).toEqual(['2026-12 Muller 1.pdf', 'Table.csv', '2026-12 b.csv'].sort())
    execFileSync('/usr/bin/ditto', ['-xk', join(job.dir, job.part), join(job.dir, 'out')])
    expect(readFileSync(join(job.dir, 'out', '2026-12 Muller 1.pdf'), 'utf8')).toBe(PDF('one'.repeat(500)))
    expect(readFileSync(join(job.dir, 'out', 'Table.csv'), 'utf8')).toBe('have 2')
    expect(r.mark).toBe(markOf(readFileSync(join(job.dir, job.part))))
  })
  it('a paper that is gone, changed or a link is named and not counted', async () => {
    const job = made({ a: PDF('one'), b: PDF('two'), c: PDF('three') })
    writeFileSync(join(job.dir, 'b'), 'another')
    symlinkSync(join(job.dir, 'a'), join(job.dir, 'd'))
    job.files.push({ id: 'd', name: 'd', mark: markOf(Buffer.from(PDF('one'))), of: job.files[0].of }, { id: 'e', name: 'e', mark: 'x', of: job.files[0].of })
    const r = await go(job)
    expect(r.packed).toMatchObject({ have: ['a', 'c'], lost: ['b', 'd', 'e'], big: false })
    expect(r.inside).toEqual(['2026-12 a.pdf', '2026-12 c.pdf', 'Table.csv'])
  })
  it('over the limit it says so, and still tells what is there', async () => {
    const r = await go(made({ a: PDF('x'.repeat(60)), b: PDF('y'.repeat(60)) }, { limit: { bytes: 100, files: 9 } }))
    expect(r.packed).toMatchObject({ have: ['a', 'b'], lost: [], big: true })
    expect((await go(made({ a: PDF('1'), b: PDF('2') }, { limit: { bytes: 100, files: 1 } }))).packed.big).toBe(true)
  })
  it('knows which of ours from before is still ours', async () => {
    const job = made({ a: PDF('one'), 'Old.zip': 'ours', 'Old.csv': 'theirs now' })
    job.files = job.files.slice(0, 1)
    job.old = [{ name: 'Old.zip', mark: markOf(Buffer.from('ours')) }, { name: 'Old.csv', mark: markOf(Buffer.from('ours')) }]
    expect((await go(job)).same).toEqual(['Old.zip'])
    expect(readdirSync(job.dir)).toContain('Old.csv')
  })
  it('whatever a file is called in the folder, in the zip it has our name and the ending of what it is (N3)', async () => {
    const hostile = ['Harbor invoice.hta', '..\\..\\evil.pdf', 'run.bat', 'Northwind.pdf.exe', 'a\\..\\..\\x.pdf', '2026-12 Harbor 7.pdf.exe', '2026-12 Harbor 7 (2).pdf']
    const job = made(Object.fromEntries(hostile.map((n, i) => [n, PDF(`paper ${i}`)])))
    for (const f of job.files) f.of = { month: '2026-12', company: '../..\\Harbor', number: '../7' }
    const r = await go(job)
    // The last one is ours by its name already; the first four took theirs before it.
    expect(r.inside).toEqual(['2026-12 Harbor 7.pdf', ...[2, 3, 4, 5, 6, 7].map((i) => `2026-12 Harbor 7 (${i}).pdf`), 'Table.csv'].sort())
    expect(Object.values(r.packed.names).sort()).toEqual(r.inside.filter((n) => n !== 'Table.csv'))
    expect(r.packed.lost).toEqual([])
  })
})
