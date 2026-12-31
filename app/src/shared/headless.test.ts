import { describe, expect, it } from 'vitest'
import { RUN_HEADLESS } from './headless'
import { combinedRequestText, reviewRequestText, reviewerBrief } from './conductor-review'
import { withRole, withoutRole } from './conductor-roles'
import { VERIFY_BRIEF, conductorPrompt } from './conductor'
import { SELF_VERIFY_RULE, failedCheckText } from './ready-check'

/** No brief may order the opposite of HEADLESS_RULE (the review of e78dba32: every reviewer was told "run it", "open it"). */
describe('briefs that have an agent run the app say headless', () => {
  it.each([true, false])('a reviewer, UI work %s', (ui) => {
    const t = reviewerBrief({ asked: 'a', claims: '', criteria: 'c', target: 'branch', ui, title: 'x' })
    const step = (n: number): string => t.split('\n').find((l) => l.startsWith(`${n}. `)) ?? ''
    expect(step(2)).toContain(`run it ${RUN_HEADLESS}`)
    expect(step(3)).toMatch(/headless, and LOOK at them/)
    expect(step(3)).toContain('What cannot be seen headless you do not open: report it as NOT VERIFIED')
    expect(step(4)).toContain('headless')
    expect(t).not.toMatch(/run it\.|open it and LOOK/)
  })
  it('the requests and rules around it', () => {
    const request = reviewRequestText({ title: 'x', ticket: 1, unmerged: 1, files: ['a.tsx'], ui: true, round: 1 })
    for (const t of [
      request,
      combinedRequestText({ titles: ['a', 'b'], shared: ['x.css'] }),
      withRole('builder', 't'),
      withRole('reviewer', 't'),
      VERIFY_BRIEF,
      SELF_VERIFY_RULE,
      failedCheckText('x')
    ])
      expect(t).toContain('headless')
    expect(conductorPrompt('auto')).toContain('run it headless and look at pictures of the screens')
  })
  it('a role is taken off a brief kept from an older version too', () => {
    expect(withoutRole(withRole('builder', 'Do x.\n\nThen y.'))).toBe('Do x.\n\nThen y.')
    expect(withoutRole('ROLE: reviewer. Run the checks, open the real result.\n\nDo x.')).toBe('Do x.')
    expect(withoutRole('Do x.')).toBe('Do x.')
  })
})
