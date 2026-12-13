/**
 * Ready to check that is really done (2026-12-02, the person: the Conductor should clear finished
 * tickets itself). A report that ends DONE but was read as "Ready to check" because one of its sentences
 * names a check ("Not done: no real-data check", "README pushed") is Done as soon as the fact it
 * waited on is true: its commits are on main and, when it said it ships in the next beta, that beta is
 * out. Only a check for the PERSON (a device, a screen, "try it", "you") keeps it Ready. Pure.
 */
import { statusLine } from './conductor-state'

/** Words that make the open item the person's own to check. */
const PERSON_CHECK =
  /\b(?:you|your|you'd|try|install(?:ed)?|look(?:s|ed)?\s+at|on screen|by hand|dark mode|light mode)\b|\b(?:verif\w*|check\w*|test\w*|tr(?:y|ied)|seen|see)\b[^.;]{0,40}\b(?:devices?|phone|ipad|iphone|duo|simulator|postures?|testflight)\b/i
/** The agent says it could not verify something: a release does not verify it. */
const UNVERIFIED =
  /\bnot (?:yet )?(?:been )?(?:checked|verified|tested|confirmed|seen|tried)\b|\b(?:haven'?t|hasn'?t|have not|has not) (?:been )?(?:seen|tried|checked|verified|tested)\b|\b(?:unverified|untested)\b/i
/** The report says the work waits on the next beta / release / build. */
const NEXT_RELEASE = /\b(?:next|upcoming|following)\s+(?:beta|release|build|testflight|version)\b/i

export interface ReadyFacts {
  /** Why it reads Ready to check (the saved reason). */
  why: string
  /** Its latest report. */
  reply: string
  /** Git facts are known (ship-facts) and its commits not on main. */
  shipKnown: boolean
  unmerged: number
  /** "in beta.87", "in TestFlight 233", "ships next beta", "on main", "live". */
  words?: string
}

/** Whether a Ready to check agent is done after all: a reason for the card, or null. */
export function readySatisfied(f: ReadyFacts): string | null {
  if (!f.shipKnown || f.unmerged > 0) return null
  // Only a report that itself ends DONE: a READY TO CHECK line is the agent's own ask for eyes.
  if (statusLine(f.reply)?.state !== 'done') return null
  if (PERSON_CHECK.test(f.why) || UNVERIFIED.test(f.why)) return null
  if (NEXT_RELEASE.test(f.why) || NEXT_RELEASE.test(f.reply.slice(-600))) {
    // "ships in the next beta": satisfied once a beta / TestFlight build contains it.
    if (!f.words || !/^in\s/i.test(f.words)) return null
    return f.words
  }
  return f.words ?? 'on main'
}

/** A check only a real device can do (the person's phone, an iPad, the Duo, TestFlight): not an agent's job. */
const DEVICE_ONLY =
  /\b(?:real|physical)\s+(?:devices?|phones?|iphones?|ipads?)\b|\b(?:on|with|from)\s+(?:a|the|your)\s+(?:real\s+)?(?:devices?|phones?|iphones?|ipads?|duo)\b|\b(?:testflight|install(?:ed)? (?:it|the build)|camera|biometric|face id|touch id)\b|\b(?:devices?|phone|ipad|iphone|duo)\b[^.;]{0,30}\b(?:check|verif\w*|test\w*|untested|not (?:yet )?(?:checked|verified|tested))\b|\b(?:check|verif\w*|test\w*)\b[^.;]{0,30}\b(?:devices?|phone|ipad|iphone|duo)\b/i
/** Anything else that wants the person's eyes: a screen to look at, "try it", a decision. */
const OTHER_PERSON_CHECK = /\b(?:look(?:s|ed)?\s+at|try it|have a look|your (?:call|go|decision|choice)|approve|sign[- ]?off)\b/i

/**
 * A Ready to check agent whose ONLY open item is a real-device check (2026-12-13): its work is on main, so it is
 * Done with a short "device check" note and closes; the check itself is the person's to-do, not an open agent.
 * Returns the note, or null (it needs more than a device, or its work is not on main).
 */
export function readyDeviceOnly(f: ReadyFacts): string | null {
  if (!f.shipKnown || f.unmerged > 0) return null
  const st = statusLine(f.reply)?.state
  if (st !== 'done' && st !== 'ready') return null
  const text = `${f.why} ${f.reply.slice(-600)}`
  if (!DEVICE_ONLY.test(f.why) && !DEVICE_ONLY.test(f.reply.slice(-600))) return null
  if (OTHER_PERSON_CHECK.test(f.why)) return null
  void text
  return 'device check'
}
