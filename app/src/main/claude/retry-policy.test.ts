import { expect, it } from 'vitest'
import { claudeRetryEnv } from './retry-policy'
it('bounds first-byte silence and transport retries for new sessions', () => {
  expect(claudeRetryEnv({})).toEqual({ CLAUDE_STREAM_FIRST_BYTE_TIMEOUT_MS: '60000', CLAUDE_CODE_MAX_RETRIES: '2' })
})
it('keeps explicit provider settings, including a buffering proxy timeout', () => {
  expect(claudeRetryEnv({ CLAUDE_STREAM_FIRST_BYTE_TIMEOUT_MS: '180000', CLAUDE_CODE_MAX_RETRIES: '0' })).toEqual({ CLAUDE_STREAM_FIRST_BYTE_TIMEOUT_MS: '180000', CLAUDE_CODE_MAX_RETRIES: '0' })
})

import { restartAfterClaudeRetry } from './retry-policy'
it('replaces a failed transport after two retries or a first-byte timeout, never a busy tool or client refusal', () => {
  const retry = { type: 'system', subtype: 'api_retry', attempt: 2 }
  expect(restartAfterClaudeRetry(retry, false)).toBe(true)
  expect(restartAfterClaudeRetry({ ...retry, attempt: 1 }, false)).toBe(false)
  expect(restartAfterClaudeRetry({ ...retry, attempt: 1, no_response: { waited_ms: 60000 } }, false)).toBe(true)
  expect(restartAfterClaudeRetry(retry, true)).toBe(false)
  for (const error_status of [400, 401, 403, 429, 500, 503, 529]) expect(restartAfterClaudeRetry({ ...retry, error_status }, false)).toBe(false)
})
