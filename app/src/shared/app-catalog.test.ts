import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { OFFERED, WITH_AGENT } from './app-catalog'
import { privateFindings } from './user-app-package'

/** Nothing runs by itself: the agent works when the person asks, and the words say so. */
const PROMISE = /your agent (writes|marks|has|drafts|reads|turns|finds|found|files|sorts)(?! (invoices )?when you ask)|drafted by your agent|on friday (your|the) agent/i

it.each(OFFERED.map((c) => [c.id, c.line]))('%s promises only what happens', (id, line) => {
  expect(line).not.toMatch(PROMISE)
  const page = readFileSync(join(__dirname, '..', 'main', 'catalog', `${id}.html`), 'utf8')
  expect(page).not.toMatch(PROMISE)
  // Where the page speaks of the agent, a copy that is sent has other words.
  for (const l of page.split('\n').filter((l) => /['"][^'"]*\byour agent\b/i.test(l))) expect(l).toMatch(/AGENT \?|toast\(/)
})
it('nothing written in our pages looks private to the check before one is sent', () => {
  const read = (f: string): Buffer => readFileSync(join(__dirname, '..', 'main', 'catalog', f))
  for (const f of [...OFFERED.map((c) => `${c.id}.html`), 'shared.js', 'shared.css'])
    expect(privateFindings({ [f]: read(f) }), f).toEqual([])
})
it('the switch for a copy that is sent is in the pages', () => {
  expect(readFileSync(join(__dirname, '..', 'main', 'catalog', 'shared.js'), 'utf8').split(WITH_AGENT)).toHaveLength(2)
})
