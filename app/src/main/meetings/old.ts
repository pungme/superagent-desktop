import { existsSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { FROM_AGENT } from '../../shared/app-catalog'
import type { Minutes, MinutesItem } from '../../shared/meetings'
import { waiting } from '../user-app-hand'
import { readData, type AppPaths } from '../user-app-files'
import type { MeetingStore } from './store'

/**
 * What the person kept in the Meetings page there was before (notes with marks): read into the new
 * list once, never written over. A meeting deleted here goes from the old file too, or "deleted"
 * would not be true.
 */
interface OldMeeting { id: string; title?: string; date?: string; notes?: string; recap?: string }
interface OldItem { id: string; meeting?: string; kind?: string; text?: string; who?: string; due?: string; quote?: string; done?: boolean }

const MARK = 'old-notes-read'
const LOOSE = 'old-todos'
const idOf = (old: string): string => `old-${old.toLowerCase().replace(/[^a-z0-9-]/g, '')}`.slice(0, 60)
const list = <T>(v: string | undefined): T[] => {
  try {
    const a = JSON.parse(v ?? '[]') as unknown
    return Array.isArray(a) ? (a.filter((x) => x && typeof x === 'object') as T[]) : []
  } catch {
    return []
  }
}

export function readOld(p: AppPaths, store: MeetingStore): number {
  const mark = join(p.dir, MARK)
  if (existsSync(mark)) return 0
  const d = readData(p)
  const meetings = list<OldMeeting>(d['d:meetings'])
  const items = list<OldItem>(d['d:items'])
  // Handed in by its agent and not taken by the page yet.
  for (const h of waiting(p)) {
    for (const m of (h.put.meetings ?? []) as unknown as OldMeeting[]) {
      const have = meetings.find((x) => x.id === m.id)
      if (have) have.recap ||= m.recap
      else if (m.id) meetings.push(m)
    }
    for (const i of (h.put.items ?? []) as unknown as OldItem[]) if (i.id && !items.some((x) => x.id === i.id)) items.push(i)
  }
  let n = 0
  const put = (id: string, title: string, at: number, notes: string, its: OldItem[], recap = ''): void => {
    if (!store.get(id)) {
      const lines = notes.split('\n').map((l) => l.trim()).filter(Boolean)
      for (const i of its) if (!lines.length || (i.quote && !notes.includes(i.quote))) lines.push(i.quote || i.text || '')
      const where = (i: OldItem): number => Math.max(0, lines.findIndex((l) => l.includes((i.quote || i.text || '\u0000').split('\n')[0])))
      const of = (kind: string): MinutesItem[] =>
        its.filter((i) => i.kind === kind && i.text).map((i) => ({
          id: i.id, text: i.text!, at: [where(i)],
          ...(i.who ? { who: i.who } : {}), ...(i.due ? { due: i.due, dueDay: i.due } : {}), ...(i.done ? { done: true } : {})
        }))
      const summary = recap.split('\n').map((t) => t.trim()).filter(Boolean).map((text, i) => ({ id: `r${i}`, text, at: [] }))
      const minutes: Minutes = { summary, decisions: of('decision'), todos: of('todo'), questions: of('question'), dropped: 0 }
      store.create({ title, titleBy: 'person', startedAt: at, seconds: 0, lang: '', source: 'notes', step: 'ready', heardTo: 0, levels: [], ...(its.length || summary.length ? { minutes } : {}) }, id)
      store.clearLines(id)
      for (const l of lines) store.addLine(id, { from: 0, to: 0, text: l })
      n++
    }
  }
  for (const m of meetings) {
    const at = Date.parse(`${m.date}T12:00:00`)
    if (m.id) put(idOf(String(m.id)), m.title || 'Notes', Number.isFinite(at) ? at : Date.now(), m.notes ?? '', items.filter((i) => i.meeting === m.id), String(m.recap ?? ''))
  }
  const loose = items.filter((i) => i.kind === 'todo' && i.text && !meetings.some((m) => m.id === i.meeting))
  if (loose.length) put(LOOSE, 'Other to-dos', Date.now(), '', loose)
  // Only after everything is on disk; failing earlier means it is read again, and nothing comes twice.
  writeFileSync(mark, new Date().toISOString())
  return n
}

export function forgetOld(p: AppPaths, id: string): void {
  if (!id.startsWith('old-')) return
  const d = readData(p)
  const meetings = list<OldMeeting>(d['d:meetings'])
  const gone = new Set(meetings.filter((m) => idOf(String(m.id)) === id).map((m) => m.id))
  d['d:meetings'] = JSON.stringify(meetings.filter((m) => !gone.has(m.id)))
  d['d:items'] = JSON.stringify(
    list<OldItem>(d['d:items']).filter((i) => (id === LOOSE ? !!i.meeting && meetings.some((m) => m.id === i.meeting) : !gone.has(i.meeting ?? '')))
  )
  writeFileSync(p.data, JSON.stringify(d))
  if (existsSync(join(p.files, FROM_AGENT))) writeFileSync(join(p.files, FROM_AGENT), '[]\n')
}
