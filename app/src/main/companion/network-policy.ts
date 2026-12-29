/** Test copies must never announce the installed Mac to an external service. */
export function isolatedCompanion(isPackaged: boolean, env: NodeJS.ProcessEnv): boolean {
  return (
    !isPackaged &&
    !!(
      env.COVE_USER_DATA ||
      env.COVE_PERF_DATA ||
      env.COVE_E2E_QUIET ||
      env.COVE_E2E_RELAY ||
      env.VITEST ||
      env.JEST_WORKER_ID ||
      env.TEST_WORKER_INDEX ||
      env.TEST_PARALLEL_INDEX ||
      env.NODE_ENV === 'test' ||
      Object.keys(env).some((key) => key.startsWith('COVE_E2E_') && env[key])
    )
  )
}

/** Only literal loopback hosts: no DNS aliases, LAN hosts or lookalike suffixes. */
export function localRelay(url: string | undefined): boolean {
  if (!url) return false
  try {
    const u = new URL(url)
    return (
      (u.protocol === 'ws:' || u.protocol === 'wss:') &&
      !u.username &&
      !u.password &&
      ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname)
    )
  } catch {
    return false
  }
}

export function companionNetworkAllowed(isPackaged: boolean, env: NodeJS.ProcessEnv): boolean {
  if (isolatedCompanion(isPackaged, env))
    return env.COVE_E2E_RELAY === '1' && localRelay(env.COVE_RELAY_URL)
  // Preserve the installed app's existing quiet-mode behaviour.
  return env.COVE_E2E_QUIET !== '1' || env.COVE_E2E_RELAY === '1'
}
