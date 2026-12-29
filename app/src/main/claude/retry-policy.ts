/** Defaults for a new Claude process; explicit account/environment settings still win. */
export function claudeRetryEnv(env: NodeJS.ProcessEnv): Record<string, string> {
  return {
    CLAUDE_STREAM_FIRST_BYTE_TIMEOUT_MS: env.CLAUDE_STREAM_FIRST_BYTE_TIMEOUT_MS ?? '60000',
    CLAUDE_CODE_MAX_RETRIES: env.CLAUDE_CODE_MAX_RETRIES ?? '2'
  }
}
