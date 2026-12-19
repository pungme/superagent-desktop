import { describe, expect, it } from 'vitest'
import rows from './fixtures/stale-title-2026-12-11.json'
import { jobFollowUps, staleTitleLines, staleTitleOf, STALE_TITLES_HEADER, taskKey, type TitleFacts } from './stale-title'
import { buildStateBlock } from './conductor-state-block'

const brief380 =
  'Release the desktop beta 2.1.5-beta.2: bump the version on main, run the release workflow and check the beta is a prerelease on GitHub.'
const signIn =
  'Write the Claude sign-in step: the installer finds the CLI, opens the login page and comes back when the token arrives.'

describe('stale titles judge the task, never the activity', () => {
  it('the screenshot: a beta title while a follow-up asks for the stable', () => {
    const s = staleTitleOf({
      name: '#380',
      title: 'Desktop beta 2.1.5-beta.2 release',
      open: true,
      task: brief380,
      followUps: ['Now ship the stable 2.1.6 to everyone: bump main, run the release and check 2.1.6 is Latest, not a prerelease.']
    })
    expect(s?.why).toMatch(/2\.1\.6/)
  })
  it('a title that misses the task is flagged; one that names (part of) it is not', () => {
    expect(
      staleTitleOf({
        name: '#377',
        title: 'Seamless Windows first run',
        open: true,
        task: 'Make the first run on Windows seamless: the installer should set everything up without a terminal.',
        followUps: ['Switch to the Claude sign-in step: the installer finds the CLI, opens the login page and returns once the token arrives.']
      })
    ).toBeNull()
    expect(staleTitleOf({ name: '#377', title: 'Seamless Windows first run', open: true, task: signIn })?.why).toMatch(/its task/)
  })
  it('#544: a good task title is never flagged for what the agent is doing now', () => {
    const f: TitleFacts = {
      name: '#544',
      title: 'Nine-agent check sweep',
      open: true,
      task: 'Check the work of the nine open agents: open each result, compare it with the ask, send weak work back.',
      byConductor: true
    }
    expect(staleTitleOf(f)).toBeNull()
    // Follow-ups that carry no job ("continue", a short ok) never change the task.
    expect(staleTitleOf({ ...f, followUps: ['continue', 'ok go on'] })).toBeNull()
  })
  it('vague titles and raw first messages are flagged', () => {
    const task = 'can you check WD-470? the export button on the campaign list does nothing for advertisers since yesterday'
    expect(staleTitleOf({ name: '#1', title: 'WD-470 Check ticket', open: true, task, byConductor: true })?.why).toMatch(/generic/)
    expect(staleTitleOf({ name: '#1', title: 'can you check WD-470?', open: true, task })?.why).toMatch(/raw first message/)
  })
  it('after a rename it stays quiet until the task changes again', () => {
    const f: TitleFacts = { name: '#527', title: 'Onboarding polish pass', open: true, task: signIn }
    expect(staleTitleOf(f)).not.toBeNull()
    const acked = { ...f, ackedTask: taskKey(f.task, f.followUps) }
    expect(staleTitleOf(acked)).toBeNull()
    expect(staleTitleOf({ ...acked, followUps: ['thanks, keep going'] })).toBeNull()
    expect(
      staleTitleOf({ ...acked, followUps: ['Now also add the Windows installer step that downloads git before the CLI is set up for the person.'] })
    ).not.toBeNull()
  })
  it('never a title the person set, a closed agent or too little to judge', () => {
    const f: TitleFacts = {
      name: '#1',
      title: 'Desktop beta 2.1.5-beta.2 release',
      open: true,
      task: brief380,
      followUps: ['Ship the stable 2.1.6 release of the desktop app to everyone now please, and check it.']
    }
    expect(staleTitleOf(f)).not.toBeNull()
    expect(staleTitleOf({ ...f, byPerson: true })).toBeNull()
    expect(staleTitleOf({ ...f, open: false })).toBeNull()
    expect(staleTitleOf({ ...f, task: 'go', followUps: [] })).toBeNull()
  })
  it('a title that names its task stays', () => {
    expect(
      staleTitleOf({ name: '#2', title: 'Onboarding: drop dot, add skip', open: true, task: 'In onboarding, drop the dot slide and add a skip button on every step of setup.' })
    ).toBeNull()
  })
  it('jobFollowUps keeps only messages that carry a job', () => {
    expect(jobFollowUps(['continue', 'Now also add the Windows installer step that downloads git before the CLI is set up.'])).toHaveLength(1)
  })
  it('real agent list (60 agents): what they are doing now never flags a title', () => {
    // The fixture's `summary` is each agent's activity line; it is not part of the facts any more.
    const facts = rows.map((r): TitleFacts => ({ name: `#${r.n}`, title: r.title, open: !r.closed, task: '' }))
    expect(staleTitleLines(facts)).toEqual([])
  })
  it('reaches Main on every message through the state block, whole', () => {
    const block = buildStateBlock({
      manifest: '',
      groups: [],
      staleTitles: ['#380 "Desktop beta 2.1.5-beta.2 release": its task is 2.1.6 now'],
      memory: [],
      message: 'hello'
    } as never)
    expect(block.text).toContain(STALE_TITLES_HEADER.slice(0, 30))
    expect(block.text).toContain('the line under it says what it is doing')
    expect(block.text).toContain('#380')
  })
})
