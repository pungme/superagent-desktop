import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it, vi } from 'vitest'

/** Started from Finder: a bare PATH while the files load; `gh` is in ~/.local/bin (or added to PATH later). */
const FINDER = '/usr/bin:/bin:/usr/sbin:/sbin'
const before = { PATH: process.env.PATH, HOME: process.env.HOME }
const root = mkdtempSync(join(tmpdir(), 'finder-gh-'))
afterAll(() => {
  Object.assign(process.env, before)
  rmSync(root, { recursive: true, force: true })
})

/** A stand-in `gh`: every release exists and is published, every run succeeded. */
function fakeGh(dir: string, asset: string): void {
  mkdirSync(dir, { recursive: true })
  writeFileSync(
    join(dir, 'gh'),
    `#!/bin/sh
if [ "$1" = run ]; then echo '{"status":"completed","conclusion":"success"}'; exit 0; fi
v="\${2##*/}"
echo '{"tag_name":"'$v'","draft":false,"published_at":"2027-01-01T10:00:00Z","html_url":"https://github.com/owner/desktop/releases/tag/'$v'","assets":[{"name":"${asset}","size":9,"state":"uploaded","browser_download_url":"https://github.com/owner/desktop/releases/download/'$v'/${asset}"}]}'
`
  )
  chmodSync(join(dir, 'gh'), 0o755)
}

describe.skipIf(process.platform === 'win32')('gh, for an app started from Finder', () => {
  it('is found in ~/.local/bin, which the PATH at start does not have', async () => {
    fakeGh(join(root, '.local/bin'), 'home.dmg')
    process.env.HOME = root
    process.env.PATH = FINDER
    vi.resetModules()
    const waits = await import('./conductor-waits')
    expect(await waits.desktopPublication('owner/desktop', '2.1.39-beta.1')).toMatchObject({
      state: 'published',
      artifact: expect.stringContaining('home.dmg')
    })
    expect(await waits.ciRunState('123456', undefined)).toBe('success')

    // The PATH counts as it is at the call, not as it was when the file loaded.
    fakeGh(join(root, 'later'), 'later.dmg')
    process.env.PATH = `${join(root, 'later')}:${FINDER}`
    expect(await waits.desktopPublication('owner/desktop', '2.1.40')).toMatchObject({
      artifact: expect.stringContaining('later.dmg')
    })
  })
})
