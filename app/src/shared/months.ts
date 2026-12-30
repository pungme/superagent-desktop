/** Months as "2026-12", for an app that starts for one (AppStart.month) and for what it files. */
export const isMonth = (s: unknown): s is string => typeof s === 'string' && /^20\d{2}-(0[1-9]|1[0-2])$/.test(s)
export const monthOf = (d: Date): string => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`
export function monthAfter(month: string, by: number): string {
  const n = Number(month.slice(0, 4)) * 12 + Number(month.slice(5)) - 1 + by
  return `${Math.floor(n / 12)}-${String((n % 12) + 1).padStart(2, '0')}`
}
/** The month asked for most likely now: the one that is nearly over, else the last one. */
export const likelyMonth = (now: Date): string => (now.getDate() >= 25 ? monthOf(now) : monthAfter(monthOf(now), -1))
export const monthWords = (month: string, locale = 'en-GB'): string =>
  new Date(Number(month.slice(0, 4)), Number(month.slice(5)) - 1, 1).toLocaleDateString(locale, { month: 'long', year: 'numeric' })
