/**
 * Settle before you relay (2026-12-11, the person: "Conductor is so passive and ask everything all the
 * time"). #390's iOS agent asked "build a Conductor view?" from a stale local checkout; Main passed it
 * on instead of fetching and looking at origin/main. Pure helpers shared by the guards in act-now.ts
 * and boss-gate.ts; the safety floor (askRisk) is never loosened here: a risky ask is always the person's.
 */
import { askRisk } from './ask-answer'
import { jsonWords, tooLong, type ChoiceSpec } from './ask-block'

/** Questions only the person can settle by being there: a click, a sign-in, a code, a device. */
export const PERSON_ONLY =
  /\b(?:click|tap|sign[- ]?in|log[- ]?in|password|captcha|cloudflare|checkbox|passkey|one-time|code|your (?:phone|device|screen|mac))\b/i

/** Whether only the person can settle it, also when a field is JSON (`jsonWords`). */
export function personOnly(spec: ChoiceSpec): boolean {
  if (spec.unread || tooLong(spec)) return true
  const parts = [spec.question ?? '', spec.next ?? '', spec.cut ?? '', ...spec.options.flatMap((o) => [o.label, o.hint ?? '', o.cut ?? '']), spec.plain ?? '']
  return PERSON_ONLY.test(parts.join(' ')) || PERSON_ONLY.test(parts.map(jsonWords).join('\n'))
}

/** An option that names a step the Conductor could simply take ("Start the review", "Yes, run it"). */
const STEP_LABEL = /^\s*(?:yes\b|go ahead|do it|start|run|send|build|fix|review|verify|continue|carry on|proceed|ship it|kick off|begin)/i
/** A question that offers a step ("Want me to build X?", "Shall I start…", "Build a Conductor view?"). */
const STEP_QUESTION = /\b(?:want me to|shall i|should i|should we|go ahead|ok to|okay to|next step|would you like)\b|^\s*(?:build|start|run|add|create|fix|review|verify)\b/i

/**
 * True when an ask is only a menu of next steps and nothing in it touches the safety floor or needs the
 * person's presence: it is the Conductor's to decide (or to settle with checked facts), not to relay.
 */
export function isStepMenu(spec: ChoiceSpec): boolean {
  if (askRisk(spec)) return false
  if (personOnly(spec)) return false
  const q = (spec.question ?? '').replace(/^[^:]{0,60}:\s*/, '')
  return STEP_QUESTION.test(q) || spec.options.some((o) => STEP_LABEL.test(o.label))
}
