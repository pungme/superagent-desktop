import { expect, it } from 'vitest'
import { claudeRetryEnv } from './retry-policy'
it('caps the CLI’s own retries, and leaves the first wait of a slow, healthy request alone', () => {
  expect(claudeRetryEnv({})).toEqual({ API_TIMEOUT_MS: '300000', CLAUDE_CODE_MAX_RETRIES: '4' })
})
it('keeps explicit settings', () => {
  const env = { API_TIMEOUT_MS: '900000', CLAUDE_CODE_MAX_RETRIES: '0' }
  expect(claudeRetryEnv(env)).toEqual(env)
})
