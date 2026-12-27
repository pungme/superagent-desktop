import { describe, expect, it } from 'vitest'
import { isModelFailure } from './model-failure'

describe('model failure recovery boundary', () => {
  it.each([
    "The 'opus[1m]' model is not supported when using Codex with a ChatGPT account.",
    'invalid model selection',
    'model_not_found',
    'The model claude-retired does not exist',
    'Could not select an available Antigravity model.'
  ])('stops automatic retries for %s', (reason) => {
    expect(isModelFailure(reason)).toBe(true)
  })
  it.each(['rate limit reached', 'stream disconnected', 'verify your account', undefined])(
    'does not reset models for unrelated failure %s',
    (reason) => {
      expect(isModelFailure(reason)).toBe(false)
    }
  )
})
