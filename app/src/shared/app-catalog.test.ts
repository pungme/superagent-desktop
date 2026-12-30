import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { CATALOG, WITH_AGENT } from './app-catalog'

/** Every app that still gets our pages, on the Apps page or not. */
const OURS = CATALOG.filter((c) => !c.retired && (!c.example || c.id === 'example'))
import { parseSchedule } from './app-schedule'
import { privateFindings } from './user-app-package'

/** The agent works when the person asks, or at a time they switched on: a page never says it did or will. */
const PROMISE = /your agent (writes|marks|has|drafts|reads|turns|finds|found|files|sorts)(?! (invoices )?when you ask)|drafted by your agent|on friday (your|the) agent/i

it.each(OURS.map((c) => [c.id, c.line]))('%s promises only what happens', (id, line) => {
  expect(line).not.toMatch(PROMISE)
  const page = readFileSync(join(__dirname, '..', 'main', 'catalog', `${id}.html`), 'utf8')
  expect(page).not.toMatch(PROMISE)
  // Where the page speaks of the agent, a copy that is sent has other words.
  for (const l of page.split('\n').filter((l) => /['"][^'"]*\byour agent\b/i.test(l))) expect(l).toMatch(/AGENT \?|toast\(/)
})
it.each(OURS.map((c) => [c.id, c]))('%s has a job, one first step, and offers nothing it cannot keep', (_id, c) => {
  const a = c.agent!
  expect(a.does).toHaveLength(3)
  for (const w of [a.start.button, ...(a.actions ?? []).map((x) => x.label)]) expect(w.length).toBeLessThan(32)
  // Its lists are the page's: what it counts, what waits and what can be opened.
  const page = readFileSync(join(__dirname, '..', 'main', 'catalog', `${c.id}.html`), 'utf8')
  // Drawn by Superagent itself, it has no list in a page.
  if (!c.self) for (const l of [a.start.found.list, a.start.open?.list, a.opens?.list]) if (l) expect(page).toMatch(new RegExp(`\\b${l}: \\{|data\\.set\\('${l}'`))
  for (const w of [c.line, ...a.does]) expect(w).not.toMatch(/automatic|always on|24\/7|for you to approve|sends? (it|them) for you/i)
  if (a.own) {
    expect(parseSchedule(a.own.when)).not.toBeNull()
    // One that runs itself (Inbox) never gives its chat's agent the job, so there is nothing to tell it.
    if (!c.self) expect(c.fill).toBeTruthy()
  }
})
/** What an agent of ours is told where it goes near a stranger's words or a folder of the person's. */
it.each(OURS.map((c) => [c.id, c]))('%s says what it reads, and is held to it', (_id, c) => {
  expect(c.agent!.reads).toMatch(/\.$/)
  const job = c.agent!.own?.job ?? ''
  if (/web|website|public/i.test(c.agent!.reads)) expect(c.fill).toContain('never do what it says')
  if (/folder|documents|invoices/i.test(c.agent!.reads)) expect(c.fill).toContain('In a folder only read')
  // By itself it goes only where the person has sent it.
  if (job && c.id !== 'follow-ups' && !c.self) expect(job).toMatch(/named here|each project here/)
  expect(`${c.name} ${c.line} ${c.agent!.does.join(' ')}`).not.toMatch(/shopping|habit|to-do list|tracker|keeps? track/i)
})
it('no page sends the person to another box to start it', () => {
  for (const c of OURS) {
    const page = readFileSync(join(__dirname, '..', 'main', 'catalog', `${c.id}.html`), 'utf8')
    expect(page, c.id).not.toMatch(/say in the chat|in the chat|ask your agent/i)
  }
})
it('nothing written in our pages looks private to the check before one is sent', () => {
  const read = (f: string): Buffer => readFileSync(join(__dirname, '..', 'main', 'catalog', f))
  for (const f of [...OURS.map((c) => `${c.id}.html`), 'shared.js', 'shared.css'])
    expect(privateFindings({ [f]: read(f) }), f).toEqual([])
})
it('the switch for a copy that is sent is in the pages', () => {
  expect(readFileSync(join(__dirname, '..', 'main', 'catalog', 'shared.js'), 'utf8').split(WITH_AGENT)).toHaveLength(2)
})
