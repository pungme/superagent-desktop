/** The real thing, on the Windows CI job only: the pinned PortableGit comes over the network, passes its checksum, unpacks and bash runs. */
import { mkdtempSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { describe, expect, it } from 'vitest'
import { execFileSync } from 'child_process'
import { downloadGit } from './git-download'

describe.skipIf(process.env.REAL_GIT_DOWNLOAD !== '1' || process.platform !== 'win32')(
  'real PortableGit download',
  () => {
    it('downloads, verifies, unpacks and starts bash', async () => {
      const dest = join(mkdtempSync(join(tmpdir(), 'sa-git-')), 'git')
      await downloadGit(dest)
      const out = execFileSync(join(dest, 'bin', 'bash.exe'), ['-c', 'echo downloaded-bash-ok'], {
        encoding: 'utf8'
      })
      expect(out).toContain('downloaded-bash-ok')
    }, 600000)
  }
)
