/**
 * Whether the API host resolves now (a DNS lookup, 3 s): the Mac is online. Cheap enough to ask
 * every few seconds, which a CLI relaunch is not (each failed relaunch also wrote an error line
 * into the chat). `COVE_E2E_OFFLINE=1` stands in for an outage in tests, `COVE_E2E_OFFLINE_FILE` for one that ends.
 */
export async function apiReachable(): Promise<boolean> {
  if (process.env.COVE_E2E_OFFLINE === '1') return false
  // A test's outage that can end: offline while this file exists.
  const flag = process.env.COVE_E2E_OFFLINE_FILE
  if (flag) {
    const { existsSync } = await import('node:fs')
    return !existsSync(flag)
  }
  const { lookup } = await import('node:dns/promises')
  return await Promise.race([
    lookup('api.anthropic.com').then(
      () => true,
      () => false
    ),
    new Promise<boolean>((r) => setTimeout(() => r(false), 3_000).unref?.())
  ])
}
