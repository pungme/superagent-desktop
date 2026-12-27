import { rmSync } from 'fs'

/**
 * Removes this run's temp folder (playwright.config.ts points TMPDIR at it), so the copies of the data
 * specs make with mkdtemp (1.4 GB each) go with the run: 124 of them filled 100 GB on 2026-12-21. A run
 * that is killed leaves it behind; it is named cove-e2e-run-XXXXXX, so the app's temp cleanup takes it.
 */
export default function globalTeardown(): void {
  const dir = process.env.COVE_E2E_TMP
  if (dir && /cove-e2e-run-[A-Za-z0-9]{6}$/.test(dir)) rmSync(dir, { recursive: true, force: true })
}
