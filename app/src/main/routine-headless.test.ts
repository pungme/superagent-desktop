import { expect, it } from 'vitest'
import { ROUTINE_SYSTEM_PROMPT } from './routines'
import { HEADLESS_RULE } from '../shared/headless'

// A routine of any agent gets this text, not the chats' briefing (prompts.ts).
it('a routine is told to work headless', () => {
  expect(ROUTINE_SYSTEM_PROMPT).toContain(HEADLESS_RULE)
})
