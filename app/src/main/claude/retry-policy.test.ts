import { expect, it } from 'vitest'
import { claudeRetryEnv } from './retry-policy'
it('bounds first-byte silence and transport retries for new sessions', () => {
  expect(claudeRetryEnv({})).toEqual({ CLAUDE_STREAM_FIRST_BYTE_TIMEOUT_MS: '60000', CLAUDE_CODE_MAX_RETRIES: '2' })
})
it('keeps explicit provider settings, including a buffering proxy timeout', () => {
  expect(claudeRetryEnv({ CLAUDE_STREAM_FIRST_BYTE_TIMEOUT_MS: '180000', CLAUDE_CODE_MAX_RETRIES: '0' })).toEqual({ CLAUDE_STREAM_FIRST_BYTE_TIMEOUT_MS: '180000', CLAUDE_CODE_MAX_RETRIES: '0' })
})
