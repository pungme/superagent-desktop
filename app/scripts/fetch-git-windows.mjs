/* eslint-disable @typescript-eslint/explicit-function-return-type -- plain JS */
// Git for Windows, bundled in the Windows installer. Claude Code on Windows runs an
// agent's shell commands in git-bash, so without this every new Windows user would have
// to install Git by hand first. PortableGit is the smallest official package that has
// bash.exe (MinGit has none). Pinned version + checksum; downloaded in CI, never committed.
//
// Licence: Git is GPLv2 and bash GPLv3 (MSYS2 runtime LGPL). Redistribution is allowed;
// the licences ship inside (LICENSE.txt, usr/share/licenses) and the source is public at
// https://github.com/git-for-windows/git (this release, and MSYS2's packages). It is run
// as a separate program, never linked into SuperAgent.
//
//   node scripts/fetch-git-windows.mjs      Windows only; unpacks into native/git-windows
// Upgrade: bump TAG, FILE and SHA256 (the release page lists each file's sha256).
import { createHash } from 'crypto'
import { execFileSync } from 'child_process'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { dirname, join } from 'path'
import { fileURLToPath } from 'url'

const TAG = 'v2.56.1.windows.2'
const FILE = 'PortableGit-2.56.1.2-64-bit.7z.exe'
const SHA256 = '61c3b2828a05e801c8b0f70abfd6df3d8af8c25dfd117d96aadb28f6f326f391'
const URL = `https://github.com/git-for-windows/git/releases/download/${TAG}/${FILE}`

if (process.platform !== 'win32') {
  console.log('git-windows: not Windows, skipping')
  process.exit(0)
}
const here = dirname(fileURLToPath(import.meta.url))
const native = join(here, '..', 'native')
const dest = join(native, 'git-windows')
const stamp = join(dest, '.superagent-version')
if (existsSync(join(dest, 'bin', 'bash.exe')) && existsSync(stamp) && readFileSync(stamp, 'utf8').trim() === TAG) {
  console.log(`git-windows: ${TAG} already in native/`)
  process.exit(0)
}

const res = await fetch(URL)
if (!res.ok) throw new Error(`git-windows: ${res.status} for ${URL}`)
const buf = Buffer.from(await res.arrayBuffer())
const sum = createHash('sha256').update(buf).digest('hex')
if (sum !== SHA256) throw new Error(`git-windows: checksum mismatch for ${TAG}: got ${sum}, expected ${SHA256}`)

rmSync(dest, { recursive: true, force: true })
mkdirSync(dest, { recursive: true })
const sfx = join(native, FILE)
writeFileSync(sfx, buf)
// A 7-Zip self-extractor: -y answers yes, -o is the folder (no space after it).
execFileSync(sfx, ['-y', `-o${dest}`], { stdio: 'inherit' })
rmSync(sfx, { force: true })

// Documentation and the Tcl GUIs are dead weight in an installer.
for (const junk of ['mingw64/share/doc', 'ucrt64/share/doc', 'usr/share/doc', 'usr/share/man', 'mingw64/share/git-gui', 'ucrt64/share/git-gui', 'mingw64/share/gitk', 'ucrt64/share/gitk'])
  rmSync(join(dest, ...junk.split('/')), { recursive: true, force: true })

for (const must of ['bin/bash.exe', 'cmd/git.exe', 'LICENSE.txt'])
  if (!existsSync(join(dest, ...must.split('/')))) throw new Error(`git-windows: ${must} missing after unpacking`)
// A real run, not just a file: bash starts and git answers through it.
const out = execFileSync(join(dest, 'bin', 'bash.exe'), ['-c', 'echo bash-ok && git --version'], { encoding: 'utf8', env: { ...process.env, PATH: `${join(dest, 'cmd')};${process.env.PATH}` } })
if (!out.includes('bash-ok')) throw new Error(`git-windows: bash.exe did not run: ${out}`)
writeFileSync(join(dest, 'SOURCE.txt'), `Git for Windows ${TAG} (PortableGit), unmodified apart from removed documentation.\nSource and licences: https://github.com/git-for-windows/git/releases/tag/${TAG}\nIncluded as a separate program; see LICENSE.txt.\n`)
writeFileSync(stamp, TAG)
console.log(`git-windows: ${TAG} ready\n${out.trim()}`)
