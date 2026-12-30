import { afterAll, vi } from 'vitest'
import { existsSync, mkdtempSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { BRAVE, quietBrave } from './quiet-brave'

/**
 * What the sign-ins*.test.ts files share: a Brave of their own (headless, its own data folder per file).
 * Three files because two of the tests wait up to 30 s for Brave to save its cookies, which cannot be
 * hurried: they wait side by side instead of one after the other.
 */
process.env.COVE_E2E_QUIET ??= '1'

const dataDir = mkdtempSync(join(tmpdir(), 'sa-sign-ins-'))
process.env.COVE_E2E_BROWSER_DIR ??= quietBrave(join(dataDir, 'apps'))
vi.mock('electron', () => ({
  app: { getPath: () => dataDir },
  ipcMain: { handle: vi.fn(), on: vi.fn() },
  BrowserWindow: { getAllWindows: () => [] }
}))
vi.mock('../main/store', () => ({
  kvGet: () => undefined,
  kvSet: vi.fn(),
  DESKTOP_WORKSPACE_ID: '__desktop_chat__'
}))

afterAll(() => rmSync(dataDir, { recursive: true, force: true }))

export const haveBrave = existsSync(BRAVE)
export type Cookie = { name: string; value: string; domain: string }
