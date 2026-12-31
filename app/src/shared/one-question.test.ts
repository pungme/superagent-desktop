import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { idleRepeatNote } from './boss-gate'
import { IN_DECISION_CARD } from './decisions'
import { CHECK_BEFORE_REPORTING_SHORT } from './finish-audit'
import { mainContinueMessage } from './keep-until-done'
import { FIXED } from '../main/session-fields'
import { SELF_OFF } from '../main/ask-answerer'

/** An agent's question stands once, in the decision card: no notice of ours has the Conductor ask it again. */
describe('no notice tells the Conductor to repeat an agent’s question', () => {
  it.each([
    ['until done', mainContinueMessage('x', 1)],
    ['a repeated stop', idleRepeatNote(2)],
    ['a finish', CHECK_BEFORE_REPORTING_SHORT],
    ['the ask field', FIXED.ask?.why ?? ''],
    ['a refused self answer', SELF_OFF]
  ])('%s', (_n, words) => expect(words).toContain(IN_DECISION_CARD))

  it('nor any other text of main', () => {
    const files = (d: string): string[] =>
      readdirSync(d, { withFileTypes: true }).flatMap((e) =>
        e.isDirectory() ? files(join(d, e.name)) : /\.ts$/.test(e.name) && !/\.test\./.test(e.name) ? [join(d, e.name)] : []
      )
    const bad = [join(__dirname), join(__dirname, '../main')]
      .flatMap(files)
      .filter((f) => /relay (?:that|the|its) (?:ask )?(?:block|question)|relay it(?: once)?, (?:as|or)|as your own clickable ask|its ask block word for word|asked by the agent, relay/i.test(readFileSync(f, 'utf8').replace(/^\s*(?:\*|\/\/|\/\*).*$/gm, '')))
    expect(bad).toEqual([])
  })
})
