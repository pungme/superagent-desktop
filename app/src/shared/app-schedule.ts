/**
 * When an app's agent works by itself: "fri 15:00", "weekdays 08:30", "daily 08:30", "day-1 08:00" (the 1st of each month). Clock time of
 * this Mac, so a change to summer time keeps 15:00 at 15:00 (main/user-app-own.ts runs it).
 */
/** Said to an agent, or to the phone: this is not a routine like the others. */
export const OWN_TIME_WORDS =
  'This is one of the person’s own agents (the Agents page) working by itself. What it does and when is only for the person to switch on or change, in the line above its page. Tell them that.'
/** Why it went off: a newer Superagent words the job differently than the person agreed to. */
export const OWN_JOB_CHANGED = 'Its job is worded differently now. Look at it and switch it on again.'

export const DAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'] as const
export interface Slot {
  days: number[]
  /** The day of the month, 1 to 28: every month has it. */
  date?: number
  hour: number
  minute: number
}

export function parseSchedule(s: unknown): Slot | null {
  const mo = /^day-([1-9]|1\d|2[0-8]) ([01]\d|2[0-3]):([0-5]\d)$/.exec(String(s ?? ''))
  if (mo) return { days: [0, 1, 2, 3, 4, 5, 6], date: Number(mo[1]), hour: Number(mo[2]), minute: Number(mo[3]) }
  const m = /^(sun|mon|tue|wed|thu|fri|sat|weekdays|daily) ([01]\d|2[0-3]):([0-5]\d)$/.exec(String(s ?? ''))
  if (!m) return null
  const days =
    m[1] === 'daily' ? [0, 1, 2, 3, 4, 5, 6] : m[1] === 'weekdays' ? [1, 2, 3, 4, 5] : [DAYS.indexOf(m[1] as (typeof DAYS)[number])]
  return { days, hour: Number(m[2]), minute: Number(m[3]) }
}

const at = (s: Slot, from: Date, shift: number): Date =>
  new Date(from.getFullYear(), from.getMonth(), from.getDate() + shift, s.hour, s.minute)

const on = (s: Slot, d: Date): boolean => (s.date ? d.getDate() === s.date : s.days.includes(d.getDay()))
/** The first time after `now`. */
export function nextSlot(s: Slot, now: number): number {
  for (let i = 0; i <= 32; i++) {
    const d = at(s, new Date(now), i)
    if (d.getTime() > now && on(s, d)) return d.getTime()
  }
  return now + 7 * 864e5
}
/** The latest time that has come: what a run that starts late is for. */
export function lastSlot(s: Slot, now: number): number {
  for (let i = 0; i <= 32; i++) {
    const d = at(s, new Date(now), -i)
    if (d.getTime() <= now && on(s, d)) return d.getTime()
  }
  return now
}
/** About how long from one to the next, for what a routine costs a week. */
export const nominalMs = (s: Slot): number => (s.date ? 30.4 : s.days.length === 1 ? 7 : s.days.length === 7 ? 1 : 1.4) * 864e5

const NAMES = ['Sundays', 'Mondays', 'Tuesdays', 'Wednesdays', 'Thursdays', 'Fridays', 'Saturdays']
/** "Fridays at 15:00", the hour as this person writes it. */
export function scheduleWords(schedule: string, locale?: string): string {
  const s = parseSchedule(schedule)
  if (!s) return ''
  const time = new Date(2026, 0, 5, s.hour, s.minute).toLocaleTimeString(locale, { hour: 'numeric', minute: '2-digit' })
  if (s.date) return `On the ${s.date}${[11, 12, 13].includes(s.date) ? 'th' : (['th', 'st', 'nd', 'rd'][s.date % 10] ?? 'th')} of each month at ${time}`
  return `${s.days.length === 7 ? 'Every day' : s.days.length === 5 ? 'Workdays' : NAMES[s.days[0]]} at ${time}`
}
