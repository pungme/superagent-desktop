/** Defaults for a new Claude process; explicit account/environment settings still win. */
export function claudeRetryEnv(env: NodeJS.ProcessEnv): Record<string, string> {
  return {
    CLAUDE_STREAM_FIRST_BYTE_TIMEOUT_MS: env.CLAUDE_STREAM_FIRST_BYTE_TIMEOUT_MS ?? '60000',
    CLAUDE_CODE_MAX_RETRIES: env.CLAUDE_CODE_MAX_RETRIES ?? '2'
  }
}

/** A retry frame is evidence of a failed request, unlike mere silence while a tool runs. */
export function restartAfterClaudeRetry(event: Record<string, unknown>, workRunning: boolean): boolean {
  if (workRunning || event.type !== 'system' || event.subtype !== 'api_retry') return false
  // HTTP responses (including overloads) are not dropped connections. Keep the existing rules.
  if (typeof event.error_status === 'number') return false
  const noResponse = event.no_response as { waited_ms?: unknown } | undefined
  const waited = event.waited_ms ?? noResponse?.waited_ms
  return (typeof event.attempt === 'number' && event.attempt >= 2) ||
    (typeof waited === 'number' && waited >= 60_000)
}
