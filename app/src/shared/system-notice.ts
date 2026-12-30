/**
 * Messages Superagent itself sends to an agent ("[Superagent] The session … went idle…",
 * "[Conductor] Yes, continue…"). They travel as user messages because that is the only way in,
 * but they are not the person talking: they are marked `source: 'superagent'` at the source
 * (main/agent.ts → the event log → the saved transcript → the phone) and drawn as a quiet notice.
 * Old transcripts carry no mark, so the prefix is the fallback (`isSystemNotice`).
 */

export type NoticeKind =
  | 'needs-you'
  | 'stopped'
  | 'ready'
  | 'no-evidence'
  | 'review-needed'
  | 'verdict'
  | 'overlap'
  | 'promise'
  | 'finished'
  | 'keep-going'
  | 'watch'
  | 'heartbeat'
  | 'stalled-work'
  | 'resume'
  | 'other'

export interface NoticeView {
  kind: NoticeKind
  /** The agent it is about, when the text names one. */
  title?: string
  ticket?: number
  /** One short phrase that follows the agent: "went idle and needs a decision". */
  label: string
  /** The raw instruction, for the "details" disclosure. */
  detail: string
}

import { parseFinishHead } from './conductor-finish'
import { RESTART_MARK } from './restart-resume'

const PREFIX = /^\s*\[(Superagent|Conductor)\]\s*/

/** Marked by the sender, or (older transcripts) opening with the sender's bracket. */
export function isSystemNotice(m: { text?: string; source?: string }): boolean {
  return m.source === 'superagent' || PREFIX.test(m.text ?? '')
}

/**
 * Superagent only telling an agent to go on ("[Conductor] Yes, continue…", a restart's resume). It
 * carries nothing new, so it is pointless once the person has said something else. Only these wordings
 * (conductor-keepgoing.ts, conductor-stall.ts, keep-until-done.ts, restart-resume.ts): everything else a
 * Conductor sends (its check failed, work not finished off, a report asked for, news) must arrive.
 */
const GO_ON =
  /^\s*\[Conductor\] (?:Yes, continue\b|Continue (?:with what you said comes next|from where you stopped)\b|Keep going until the task is done\b|If that question is one the task, the code or the docs settle\b)|^\s*\[Superagent\] Until done is on in this chat:/
export function isNudge(text: string): boolean {
  return RESTART_MARK.test(text) || GO_ON.test(text)
}

const num = (s?: string): number | undefined => (s ? Number(s) : undefined)
const trimDot = (s: string): string => s.replace(/[.\s]+$/, '')
const plural = (n: number, w: string): string => `${n} ${w}${n === 1 ? '' : 's'}`

/** Turns one of those messages into what a person wants to know: which agent, and what happened. */
export function describeNotice(text: string): NoticeView {
  const detail = text.replace(PREFIX, '').trim()
  const view = (v: Omit<NoticeView, 'detail'>): NoticeView => ({ ...v, detail })
  let m: RegExpExecArray | null

  if (RESTART_MARK.test(text))
    return view({ kind: 'resume', label: 'Superagent restarted: resumed it where it stopped' })
  if (/^\s*\[Conductor\] What you (?:waited for happened|were waiting on can no longer happen)/.test(text))
    return view({ kind: 'keep-going', label: 'told it what it waited for already happened' })
  if (/^\s*\[Conductor\] Still waiting on /.test(text))
    return view({ kind: 'keep-going', label: 'asked whether it still waits' })
  if (/^\s*\[Conductor\] Keep going until the task is done|^\s*\[Superagent\] Until done is on in this chat/.test(text))
    return view({ kind: 'keep-going', label: 'Until done: sent on, not finished yet' })
  if (/^\s*\[Conductor\] Continue from where you stopped/.test(text))
    return view({ kind: 'keep-going', label: 'resumed it after it stalled' })
  if (/^\s*\[Conductor\]/.test(text))
    return view({ kind: 'keep-going', label: 'kept this agent going' })

  if (
    (m =
      /^The session "(.+?)" went idle and Conductor did not send it on\. (Needs you|Stopped): (.+?)\. Tell the person/s.exec(
        detail
      ))
  ) {
    const why = trimDot(m[3])
    return view({
      kind: m[2] === 'Needs you' ? 'needs-you' : 'stopped',
      title: m[1],
      label:
        m[2] === 'Needs you'
          ? `went idle and needs you: ${why}`
          : `went idle and Conductor stopped sending it on: ${why}`
    })
  }

  if ((m = /^"(.+?)"(?: \(#(\d+)\))? finished and is ready to land: (\d+) commits?/.exec(detail))) {
    const n = Number(m[3])
    return view({
      kind: 'ready',
      title: m[1],
      ticket: num(m[2]),
      label: `finished and is ready to land (${plural(n, 'commit')})`
    })
  }

  if (
    (m = /^"(.+?)"(?: \(#(\d+)\))? finished a UI change but its report shows no test/.exec(detail))
  )
    return view({
      kind: 'no-evidence',
      title: m[1],
      ticket: num(m[2]),
      label: 'finished a UI change without testing it on real data'
    })

  if (
    (m =
      /^The reviewer's verdict on "(.+?)"(?: \(#(\d+)\))?( \(the combined result on main\))?: ([A-Z ]+)\./.exec(
        detail
      ))
  )
    return view({
      kind: 'verdict',
      title: m[1],
      ticket: num(m[2]),
      label: `review of ${m[3] ? 'the combined result on main' : 'its work'}: ${m[4].toLowerCase()}`
    })

  if (
    (m = /^"(.+?)"(?: \(#(\d+)\))? finished \(\d+ commits?, \d+ files?\)\. Before you propose/.exec(
      detail
    ))
  )
    return view({
      kind: 'review-needed',
      title: m[1],
      ticket: num(m[2]),
      label: 'finished and needs an independent review before it lands'
    })

  if ((m = /^Review findings to settle: (\d+) cards?\./.exec(detail)))
    return view({
      kind: 'verdict',
      label:
        m[1] === '1'
          ? 'an agent has answered its review, so the Conductor checks the findings'
          : `${m[1]} agents have answered their reviews, so the Conductor checks the findings`
    })

  const fin = parseFinishHead(detail)
  if (fin)
    return view({
      kind: 'finished',
      label:
        fin.count === 1
          ? `${fin.names} finished, so the Conductor reports it`
          : `${fin.count} agents finished, so the Conductor reports them`
    })

  if ((m = /^"(.+?)"(?: \(#(\d+)\))? just finished a turn\. You promised/.exec(detail)))
    return view({
      kind: 'promise',
      title: m[1],
      ticket: num(m[2]),
      label: 'finished a turn that a promise was waiting on'
    })

  if ((m = /^Watch "(.+?)" fired: (.+?)\. You said/s.exec(detail)))
    return view({
      kind: 'watch',
      label: `⏱ ${m[1]}: ${trimDot(m[2])}, so the Conductor carries on`
    })

  if ((m = /^Watch(?:es)? (.+?) never came true/.exec(detail)))
    return view({ kind: 'watch', label: `⏱ ${m[1]} never came true and was removed` })

  if ((m = /^stalled: (?:work|(\d+) pieces of work) went quiet/.exec(detail)))
    return view({
      kind: 'stalled-work',
      label: m[1]
        ? `${m[1]} pieces of work went quiet with something unfinished, the Conductor looks`
        : 'Work went quiet with something unfinished, the Conductor looks'
    })

  if ((m = /^heartbeat: nothing happened for (\d+) min\./.exec(detail)))
    return view({
      kind: 'heartbeat',
      label: `Heartbeat: quiet for ${m[1]} min, the Conductor checks what waits`
    })

  if ((m = /^The Mac is free now \(load ([\d.]+)\)/.exec(detail)))
    return view({ kind: 'resume', label: `The Mac is free (load ${m[1]}): sent on with its run` })

  if (/^"[^"]+"(?: and "[^"]+")+ all changed /.test(detail))
    return view({
      kind: 'overlap',
      label: 'Several agents changed the same files; the combined result gets checked'
    })

  if ((m = /^The reviewer of "(.+?)" ended twice without a verdict/.exec(detail)))
    return view({
      kind: 'other',
      title: m[1],
      label: 'the review ended without a verdict, so the work is not verified'
    })

  if ((m = /^"(.+?)"(?: \(#(\d+)\))? was held while the Mac was busy, and its brief could not be sent/.exec(detail)))
    return view({
      kind: 'other',
      title: m[1],
      ticket: num(m[2]),
      label: 'was held while the Mac was busy, and its brief could not be sent'
    })

  if ((m = /^"(.+?)"(?: \(#(\d+)\))? answered its own question: it picked "(.+?)"/.exec(detail)))
    return view({
      kind: 'needs-you',
      title: m[1],
      ticket: num(m[2]),
      label: `answered its own question (picked "${m[3]}") without your answer`
    })

  // main/conductor-tools.ts: an agent stopped on an expired sign-in (shared/auth-expired.ts).
  if ((m = /^(.+?) stopped: (.+?)'s sign-in expired/.exec(detail)))
    return view({
      kind: 'needs-you',
      ticket: num(/#(\d+)/.exec(m[1])?.[1]),
      label: `${m[1]} needs a sign-in: ${m[2]}'s sign-in expired`
    })

  // main/conductor-tools.ts closeIfSafe: an agent with unsaved work it could not settle (close-guard).
  if ((m = /^(.+?) was not closed: (.+?), so it stays open/.exec(detail)))
    return view({
      kind: 'needs-you',
      ticket: num(/#(\d+)/.exec(m[1])?.[1]),
      title: /^"(.+?)"/.exec(m[1])?.[1],
      label: `was not closed: ${m[2]}, so it stays open`
    })

  // main/user-app-own.ts: an app's agent at the time the person set.
  if ((m = /^(.+?) works by itself now, as the person set it up\. This is the job for (\w+)/.exec(detail)))
    return view({ kind: 'other', label: `${m[1]} works by itself: its job for ${m[2]}` })

  if (/^Your review ended without a verdict line/.test(detail))
    return view({ kind: 'other', label: 'The reviewer was asked for its verdict line' })

  const first = detail.split(/(?<=[.!?])\s/)[0] ?? detail
  return view({ kind: 'other', label: first.length > 140 ? first.slice(0, 137) + '…' : first })
}
