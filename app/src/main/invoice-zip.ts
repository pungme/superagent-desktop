import { createHash } from 'node:crypto'
import { constants } from 'node:fs'
import { open } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { promisify } from 'node:util'
import { crc32, deflateRaw } from 'node:zlib'
import { kindOf, markOf, zipName, type nameFor } from './invoice-files'
import { MAX_FILE } from './invoice-mime'
import { readIn } from './invoice-place'

/**
 * The zip for the accountant, written piece by piece in a worker (invoice-zip-worker.ts): one paper in memory at a
 * time, a limit for all together. Each paper is looked at again as it goes in: only the very bytes that were filed
 * count, and `have` is what is really in the zip. The table is made from that and goes in last. No Electron.
 */
export const ZIP_LIMIT = { bytes: 250 * 1024 * 1024, files: 400 }
export interface ZipJob {
  dir: string
  /** Its name while it is not finished, in `dir`. */
  part: string
  table: string
  /** `name` is how it is called in the folder, perhaps by a stranger; `of` is what its name in the zip is made from. */
  files: { id: string; name: string; mark: string; of: Parameters<typeof nameFor>[0] }[]
  /** Made by us before: may be replaced when it is still exactly that. */
  old: { name: string; mark: string }[]
  limit: { bytes: number; files: number }
}
export interface Packed {
  /** The rows whose paper is there, unchanged. */
  have: string[]
  /** What each of them is called in the zip. */
  names: Record<string, string>
  /** Gone, or not the paper that was filed. */
  lost: string[]
  /** Over the limit: the papers were looked at, but there is no zip. */
  big: boolean
}
const deflate = promisify(deflateRaw) as (b: Buffer) => Promise<Buffer>

/** The mark of a file of any size, read in pieces and never through a link. */
async function markOfFile(path: string): Promise<string | undefined> {
  const fd = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK).catch(() => undefined)
  if (!fd) return undefined
  try {
    if (!(await fd.stat()).isFile()) return undefined
    const hash = createHash('sha256')
    for await (const b of fd.createReadStream({ autoClose: false })) hash.update(b as Buffer)
    return hash.digest('hex').slice(0, 24)
  } finally {
    await fd.close()
  }
}

export async function makeZip(job: ZipJob, table: (p: Packed) => Promise<Buffer>, at = new Date()): Promise<{ mark: string; bytes: number; same: string[] }> {
  const time = (at.getHours() << 11) | (at.getMinutes() << 5) | (at.getSeconds() >> 1)
  const day = ((at.getFullYear() - 1980) << 9) | ((at.getMonth() + 1) << 5) | at.getDate()
  const fd = await open(join(job.dir, job.part), constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o644)
  const hash = createHash('sha256')
  const list: Buffer[] = []
  let offset = 0
  const put = async (...bs: Buffer[]): Promise<void> => {
    for (const b of bs) {
      for (let n = 0; n < b.length; ) n += (await fd.write(b, n)).bytesWritten
      hash.update(b)
      offset += b.length
    }
  }
  const add = async (name_: string, data: Buffer): Promise<void> => {
    if (/[/\\]|^\.|[\u0000-\u001f]/.test(name_)) throw new Error('Not a file name')
    const name = Buffer.from(name_, 'utf8')
    const body = await deflate(data)
    const h = Buffer.alloc(26)
    // Version 2.0, names in UTF-8, deflate.
    h.writeUInt16LE(20, 0)
    h.writeUInt16LE(0x0800, 2)
    h.writeUInt16LE(8, 4)
    h.writeUInt16LE(time, 6)
    h.writeUInt16LE(day, 8)
    h.writeUInt32LE(crc32(data), 10)
    h.writeUInt32LE(body.length, 14)
    h.writeUInt32LE(data.length, 18)
    h.writeUInt16LE(name.length, 22)
    const tail = Buffer.alloc(14)
    tail.writeUInt32LE(offset, 10)
    list.push(Buffer.from('PK\x01\x02\x14\x00', 'latin1'), h, tail, name)
    await put(Buffer.from('PK\x03\x04', 'latin1'), h, name, body)
  }
  try {
    const packed: Packed = { have: [], names: {}, lost: [], big: job.files.length > job.limit.files }
    const used = new Set([job.table.toLowerCase()])
    let read = 0
    for (const f of job.files) {
      const data = readIn(job.dir, basename(f.name), MAX_FILE)
      const kind = data && kindOf(data)
      if (!data || !kind || markOf(data) !== f.mark) {
        packed.lost.push(f.id)
        continue
      }
      packed.have.push(f.id)
      const name = (packed.names[f.id] = zipName(f.of, kind, f.name, used))
      read += data.length
      if (read > job.limit.bytes) packed.big = true
      if (!packed.big) await add(name, data)
    }
    await add(job.table, await table(packed))
    const dir = Buffer.concat(list)
    const count = list.length / 4
    const end = Buffer.alloc(18)
    end.writeUInt16LE(count, 4)
    end.writeUInt16LE(count, 6)
    end.writeUInt32LE(dir.length, 8)
    end.writeUInt32LE(offset, 12)
    await put(dir, Buffer.from('PK\x05\x06', 'latin1'), end)
    await fd.sync()
    const same: string[] = []
    for (const o of job.old) if ((await markOfFile(join(job.dir, basename(o.name)))) === o.mark) same.push(o.name)
    return { mark: hash.digest('hex').slice(0, 24), bytes: offset, same }
  } finally {
    await fd.close()
  }
}
