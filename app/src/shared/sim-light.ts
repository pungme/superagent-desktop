/**
 * Light simulators (2026-12-27, "whenever i worked on simulator it crush the cpu so much"). Pure: which of a
 * simulator's own background services stay off, and what its list of switched-off services becomes.
 *
 * Every boot of a stock simulator draws the whole lock-screen wallpaper gallery again (PosterBoard and a dozen
 * poster programs, several copies each), minutes after it looks ready. No app under test uses any of it.
 * docs/agent-notes/light-simulators.md has the measurements.
 *
 * Only services an app under test cannot call belong here. Not here on purpose: widgets and Live Activities
 * (chronod, liveactivitiesd), push (apsd), Siri and App Intents, Health, Photos, Contacts, StoreKit, links, search.
 */
export const LIGHT_OFF: readonly string[] = ['com.apple.PosterBoard']

/** A simulator's switched-off list: true = off, false = on by explicit choice (iOS writes some of these itself). */
export type OffList = Record<string, boolean>

/**
 * The list for the next boot. `mine`: what Superagent switched off in this simulator before. Only those are ever
 * switched on again, and one somebody switched back on by hand (`launchctl enable` writes false) stays on.
 */
export function nextOffList(
  now: OffList,
  mine: readonly string[],
  light: boolean
): { list: OffList; mine: string[]; changed: boolean } {
  const list = { ...now }
  const kept: string[] = []
  if (light) {
    for (const label of LIGHT_OFF) {
      if (list[label] === undefined) list[label] = true
      else if (!mine.includes(label)) continue // off or on already, and not by us
      kept.push(label)
    }
  }
  for (const label of mine) if (!kept.includes(label) && list[label] === true) delete list[label]
  const changed =
    Object.keys(list).length !== Object.keys(now).length || Object.keys(list).some((k) => list[k] !== now[k])
  return { list, mine: kept, changed }
}

const esc = (s: string): string => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

/** The file as the simulator's launchd writes it. */
export function offListPlist(list: OffList): string {
  const rows = Object.keys(list)
    .sort()
    .map((k) => `\t<key>${esc(k)}</key>\n\t<${list[k] ? 'true' : 'false'}/>\n`)
  return (
    '<?xml version="1.0" encoding="UTF-8"?>\n' +
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n' +
    `<plist version="1.0">\n<dict>\n${rows.join('')}</dict>\n</plist>\n`
  )
}

/**
 * A `log stream` nobody reads any more: whoever started it is gone (its parent is launchd) and nothing holds the
 * other end of the pipe it writes to. While one runs at debug level, macOS and every simulator pass on every log
 * line. With a filter that matches nothing it never writes, so it never notices and runs for days.
 */
export function isLogStream(r: { ppid: number; args: string }): boolean {
  return r.ppid === 1 && /^(?:\/usr\/bin\/)?log\s+stream(?:\s|$)/.test(r.args)
}

/**
 * From `lsof -a -d 1 -FptnP -p …`: the processes whose output is a pipe with no other end. A living pipe names its
 * other end ("->0x16058ef24f4f6a58"); a file, a terminal or anything unknown counts as read.
 */
export function pipesNobodyReads(lsof: string): number[] {
  const out: number[] = []
  let pid = 0
  let type = ''
  for (const l of lsof.split('\n')) {
    if (l.startsWith('p')) {
      pid = parseInt(l.slice(1), 10)
      type = ''
    } else if (l.startsWith('t')) type = l.slice(1)
    else if (l.startsWith('n') && pid && type === 'PIPE' && l.slice(1).trim() === '') out.push(pid)
  }
  return out
}
