/**
 * A run started by an agent (SUPERAGENT_AGENT_RUN=1, set in every agent's shell) or by a test
 * (COVE_USER_DATA, COVE_PERF_DATA, COVE_E2E_*): its errors go to stderr, never to a dialog (main/boot.ts).
 * Pure and import-free: boot.ts bundles it before anything else loads.
 */
export function quietRunFromEnv(env: NodeJS.ProcessEnv): boolean {
  return (
    env.SUPERAGENT_AGENT_RUN === '1' ||
    !!env.COVE_USER_DATA ||
    !!env.COVE_PERF_DATA ||
    Object.keys(env).some((k) => k.startsWith('COVE_E2E_'))
  )
}
