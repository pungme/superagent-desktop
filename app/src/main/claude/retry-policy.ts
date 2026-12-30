/**
 * How long a Claude process may try by itself before it says the connection failed (2026-12-29). Measured on
 * CLI 2.1.358 against a local server, `.superagent/conductor-fills/dead/`:
 * - the first wait for an answer stays the CLI's own, 180 s. 60 s was tried and taken out: a large Conductor's
 *   healthy request can take longer to begin (one took 137 s), and nothing had measured the longest;
 * - the second wait is 10 minutes by default. 5 is more than twice that slowest one;
 * - a refused or reset connection is tried 4 times (10 s) instead of 10 (180 s): model-recovery.ts goes on from
 *   there with a new process.
 * In real life a silent connection took far longer than on that server: tries after 328, 554, 851 and 907 s and the
 * end after 962 s (2026-12-30). model-recovery.ts does not wait for that end (SILENT_RUN_MS).
 * `first-answer` in agents.log collects the real times. An account's or the person's own settings win.
 */
export function claudeRetryEnv(env: NodeJS.ProcessEnv): Record<string, string> {
  return {
    API_TIMEOUT_MS: env.API_TIMEOUT_MS ?? '300000',
    CLAUDE_CODE_MAX_RETRIES: env.CLAUDE_CODE_MAX_RETRIES ?? '4'
  }
}
