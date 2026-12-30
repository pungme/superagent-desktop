import { execFileSync } from 'node:child_process'
import { mkdtempSync, readdirSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { markOf } from './invoice-files'
import { makeZip, ZIP_LIMIT, type Packed, type ZipJob } from './invoice-zip'

const made = (files: Record<string, string>, o: Partial<ZipJob> = {}): ZipJob => {
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'zip-')))
  for (const [n, s] of Object.entries(files)) writeFileSync(join(dir, n), s)
  return { dir, part: '.x.part', table: 'Table.csv', files: Object.entries(files).map(([name, s]) => ({ id: name, name, mark: markOf(Buffer.from(s)) })), old: [], limit: ZIP_LIMIT, ...o }
}
const go = async (job: ZipJob): Promise<{ packed: Packed; same: string[]; mark: string; inside: string[] }> => {
  let packed!: Packed
  const r = await makeZip(job, async (p) => ((packed = p), Buffer.from(`have ${p.have.length}`)))
  const inside = process.platform === 'win32' ? [] : execFileSync('/usr/bin/zipinfo', ['-1', join(job.dir, job.part)], { encoding: 'utf8' }).trim().split('\n').sort()
  return { packed, ...r, inside }
}

describe.skipIf(process.platform === 'win32')('the zip for the accountant (R9, R10)', () => {
  it('opens, holds every paper as it is, and its table last', async () => {
    const job = made({ 'Muller 1.pdf': 'one'.repeat(500), 'b.csv': 'a,b' })
    const r = await go(job)
    expect(r.inside).toEqual(['Muller 1.pdf', 'Table.csv', 'b.csv'].sort())
    execFileSync('/usr/bin/ditto', ['-xk', join(job.dir, job.part), join(job.dir, 'out')])
    expect(readFileSync(join(job.dir, 'out', 'Muller 1.pdf'), 'utf8')).toBe('one'.repeat(500))
    expect(readFileSync(join(job.dir, 'out', 'Table.csv'), 'utf8')).toBe('have 2')
    expect(r.mark).toBe(markOf(readFileSync(join(job.dir, job.part))))
  })
  it('a paper that is gone, changed or a link is named and not counted', async () => {
    const job = made({ a: 'one', b: 'two', c: 'three' })
    writeFileSync(join(job.dir, 'b'), 'another')
    symlinkSync(join(job.dir, 'a'), join(job.dir, 'd'))
    job.files.push({ id: 'd', name: 'd', mark: markOf(Buffer.from('one')) }, { id: 'e', name: 'e', mark: 'x' })
    const r = await go(job)
    expect(r.packed).toEqual({ have: ['a', 'c'], lost: ['b', 'd', 'e'], big: false })
    expect(r.inside).toEqual(['Table.csv', 'a', 'c'])
  })
  it('over the limit it says so, and still tells what is there', async () => {
    const r = await go(made({ a: 'x'.repeat(60), b: 'y'.repeat(60) }, { limit: { bytes: 100, files: 9 } }))
    expect(r.packed).toEqual({ have: ['a', 'b'], lost: [], big: true })
    expect((await go(made({ a: '1', b: '2' }, { limit: { bytes: 100, files: 1 } }))).packed.big).toBe(true)
  })
  it('knows which of ours from before is still ours', async () => {
    const job = made({ a: 'one', 'Old.zip': 'ours', 'Old.csv': 'theirs now' })
    job.files = job.files.slice(0, 1)
    job.old = [{ name: 'Old.zip', mark: markOf(Buffer.from('ours')) }, { name: 'Old.csv', mark: markOf(Buffer.from('ours')) }]
    expect((await go(job)).same).toEqual(['Old.zip'])
    expect(readdirSync(job.dir)).toContain('Old.csv')
  })
})
