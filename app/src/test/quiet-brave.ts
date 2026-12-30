import { chmodSync, existsSync, mkdirSync, symlinkSync, writeFileSync } from 'fs'
import { join } from 'path'

export const BRAVE = '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser'

/** The real Brave, never touching the login keychain. Returns a folder for COVE_E2E_BROWSER_DIR. */
export function quietBrave(dir: string): string {
  const macos = join(dir, 'Brave Browser.app', 'Contents', 'MacOS')
  mkdirSync(macos, { recursive: true })
  const bin = join(macos, 'Brave Browser')
  writeFileSync(bin, `#!/bin/sh\nexec "${BRAVE}" --use-mock-keychain --password-store=basic "$@"\n`)
  chmodSync(bin, 0o755)
  // Its name and icon, as the pickers show them.
  for (const f of ['Info.plist', 'Resources'])
    if (existsSync(join(BRAVE, '..', '..', f)))
      symlinkSync(join(BRAVE, '..', '..', f), join(macos, '..', f))
  return dir
}
