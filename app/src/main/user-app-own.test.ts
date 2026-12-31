import { beforeEach, describe, expect, it } from 'vitest'
import Database from 'better-sqlite3'
import { agentOf } from '../shared/app-catalog'
import { describeNotice, isSystemNotice } from '../shared/system-notice'
import { dropOwnTime, ownTime, ownWords, runOwnJob, setOwnTime, type OwnDeps } from './user-app-own'
import type { AppRow } from './user-apps-store'

const app = (o: Partial<AppRow> = {}): AppRow => ({
  id: 'a1b2c3d4e5f6', name: 'Weekly report', icon: 'list', color: 'graphite', chatId: 'c1', spaceId: null, position: 0,
  createdAt: 1, origin: 'ours', catalogId: 'weekly-report', version: 1, sourceHash: null, ...o
})
const home = { workspaceId: 'w', cwd: '/tmp/w' }
const t = (s: string): number => new Date(s).getTime()

describe('the switch', () => {
  let db: Database.Database
  beforeEach(() => {
    db = new Database(':memory:')
    db.exec(`CREATE TABLE routines (id TEXT PRIMARY KEY, workspaceId TEXT, workspacePath TEXT, prompt TEXT, intervalMs INTEGER,
      enabled INTEGER, nextRunAt INTEGER, lastRunStatus TEXT, lastRunSummary TEXT, chatId TEXT, appId TEXT, schedule TEXT);
      CREATE TABLE routine_runs (id TEXT, routineId TEXT)`)
  })
  it('is off until somebody switches it on, and one press stops it', () => {
    expect(ownTime(db, app().id)).toBeUndefined()
    expect(setOwnTime(db, app(), home, 'fri 15:00', t('2026-12-30T10:00'))).toBe(true)
    expect(ownTime(db, app().id)).toEqual({ when: 'fri 15:00', on: true, next: t('2027-01-01T15:00') })
    setOwnTime(db, app(), home, null)
    expect(ownTime(db, app().id)!.on).toBe(false)
  })
  it('one routine per app, at the time picked last', () => {
    setOwnTime(db, app(), home, 'fri 15:00', t('2026-12-30T10:00'))
    setOwnTime(db, app(), home, 'thu 09:00', t('2026-12-30T10:00'))
    expect(db.prepare('SELECT count(*) n FROM routines').get()).toEqual({ n: 1 })
    expect(ownTime(db, app().id)).toMatchObject({ when: 'thu 09:00', next: t('2026-12-31T09:00') })
    dropOwnTime(db, app().id)
    expect(ownTime(db, app().id)).toBeUndefined()
  })
  it('never for an app somebody sent, one the person had made, or a job that is not offered', () => {
    for (const a of [app({ origin: 'received' }), app({ origin: 'made', catalogId: null }), app({ catalogId: 'research' })])
      expect(setOwnTime(db, a, home, 'fri 15:00')).toBe(false)
    expect(setOwnTime(db, app(), home, 'every minute')).toBe(false)
    expect(db.prepare('SELECT count(*) n FROM routines').get()).toEqual({ n: 0 })
  })
})

describe('a run', () => {
  const rig = (o: Partial<OwnDeps> = {}): { d: OwnDeps; sent: string[]; clock: { now: number } } => {
    const clock = { now: t('2027-01-01T15:00:20') }
    const sent: string[] = []
    const d: OwnDeps = {
      app: () => ({ catalogId: 'weekly-report', chatId: 'c1', origin: 'ours' }),
      working: () => false,
      waits: () => null,
      send: async (_c, text) => (sent.push(text), { ok: true }),
      latest: () => (sent.length ? { text: 'The report is ready.', at: clock.now } : undefined),
      now: () => clock.now,
      given: () => undefined,
      sleep: async (ms) => void (clock.now += ms),
      ...o
    }
    return { d, sent, clock }
  }
  const job = { prompt: agentOf(app())!.own!.job, appId: 'a', schedule: 'fri 15:00', nextRunAt: t('2027-01-01T15:00') }

  it('is a message in the app’s own chat, and ends with what the agent said', async () => {
    const { d, sent } = rig()
    expect(await runOwnJob(job, d)).toEqual({ status: 'ok', summary: 'The report is ready.' })
    expect(sent).toHaveLength(1)
    expect(sent[0]).toContain('Friday, 2027-01-01')
    expect(sent[0]).toContain('send, post, pay and delete nothing')
  })
  it('opened again on Monday, it is still for Friday; pressed on Wednesday, it is for Wednesday', async () => {
    const late = rig()
    late.clock.now = t('2027-01-04T09:00')
    await runOwnJob(job, late.d)
    expect(late.sent[0]).toContain('Friday, 2027-01-01')
    const now = rig()
    now.clock.now = t('2027-01-06T09:00')
    await runOwnJob({ ...job, nextRunAt: t('2027-01-08T15:00') }, now.d)
    expect(now.sent[0]).toContain('Wednesday, 2027-01-06')
  })
  it('never talks over the person: a chat at work or with an open question is left alone, and tried again', async () => {
    for (const o of [{ working: () => true }, { waits: () => 'an open ask block' }]) {
      const { d, sent, clock } = rig(o)
      const r = await runOwnJob(job, d)
      expect(r.status).toBe('skipped')
      expect(r.again).toBeGreaterThan(clock.now)
      expect(sent).toEqual([])
    }
  })
  it('says when nothing came of it', async () => {
    expect((await runOwnJob(job, rig({ latest: () => ({ text: 'old', at: 5 }) }).d)).status).toBe('error')
    expect(await runOwnJob(job, rig({ send: async () => ({ ok: false, error: 'signed out' }) }).d)).toMatchObject({ status: 'error', summary: expect.stringContaining('signed out') })
    expect(await runOwnJob(job, rig({ app: () => undefined }).d)).toMatchObject({ gone: true })
    expect(await runOwnJob(job, rig({ app: () => ({ catalogId: 'weekly-report', chatId: 'c', origin: 'received' }) }).d)).toMatchObject({ gone: true })
  })
  it('is shown as Superagent’s message, not as the person’s', () => {
    const text = ownWords('Weekly report', 'Write it.', t('2027-01-01T15:00'))
    expect(isSystemNotice({ text })).toBe(true)
    expect(describeNotice(text).label).toBe('Weekly report works by itself: its job for Friday')
  })
})
