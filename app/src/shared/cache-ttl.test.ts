import { describe, expect, it } from 'vitest'
import { CACHE_TTL_ENV, cacheTtlEnv } from './cache-ttl'

describe('cacheTtlEnv', () => {
  it('asks for the one-hour cache for the conversation and its sub-agents', () => {
    expect(cacheTtlEnv({ PATH: '/usr/bin' })).toEqual({
      CLAUDE_CODE_PROMPT_CACHE_TTL: '1h',
      CLAUDE_CODE_SUBAGENT_PROMPT_CACHE_TTL: '1h'
    })
  })

  it('uses only values Claude Code accepts (5m or 1h)', () => {
    for (const v of Object.values(CACHE_TTL_ENV)) expect(['5m', '1h']).toContain(v)
  })

  it('keeps what the person set themselves', () => {
    expect(cacheTtlEnv({ CLAUDE_CODE_PROMPT_CACHE_TTL: '5m' })).toEqual({ CLAUDE_CODE_SUBAGENT_PROMPT_CACHE_TTL: '1h' })
    expect(cacheTtlEnv({ CLAUDE_CODE_SUBAGENT_PROMPT_CACHE_TTL: '5m' })).toEqual({ CLAUDE_CODE_PROMPT_CACHE_TTL: '1h' })
  })

  it('an empty value counts as unset', () => {
    expect(cacheTtlEnv({ CLAUDE_CODE_PROMPT_CACHE_TTL: ' ' }).CLAUDE_CODE_PROMPT_CACHE_TTL).toBe('1h')
  })

  it('adds nothing when the person forces five minutes', () => {
    expect(cacheTtlEnv({ FORCE_PROMPT_CACHING_5M: '1' })).toEqual({})
    expect(cacheTtlEnv({ FORCE_PROMPT_CACHING_5M: 'true' })).toEqual({})
  })

  it('a FORCE_PROMPT_CACHING_5M of 0 or false is off', () => {
    expect(cacheTtlEnv({ FORCE_PROMPT_CACHING_5M: '0' }).CLAUDE_CODE_PROMPT_CACHE_TTL).toBe('1h')
    expect(cacheTtlEnv({ FORCE_PROMPT_CACHING_5M: 'false' }).CLAUDE_CODE_PROMPT_CACHE_TTL).toBe('1h')
  })
})
