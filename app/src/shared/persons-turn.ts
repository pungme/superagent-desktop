/**
 * Whose turn it is after an agent's last words, for "Until done" (shared/keep-until-done.ts): is the
 * next step the person's? Read when nothing structural says so (an ask block, NEEDS YOU, an open
 * permission and a denial are facts and checked first). When in doubt it is the person's: a chat held
 * back for nothing says "Waiting for you: …" and costs one message, a go nobody gave can cost a
 * release or a payment (independent review 2026-12-27: "Shall I proceed with the payment run?" was
 * answered "Yes", and a question followed by its options was pushed past).
 */
import { openRequestIn } from './awaits-person'
import { statusLine, waitsOnPerson } from './conductor-state'
import { judgeIdle } from './conductor-keepgoing'

/** Only the end of a reply says why it stopped; long enough to hold a question and its options. */
const TAIL = 1200

/** The last sentences, oldest first; every line and list item is one of its own. */
export function lastSentences(reply: string, max = TAIL): string[] {
  const all = reply
    .replace(/```[\s\S]*?```/g, '\n')
    .split('\n')
    .map((l) => l.replace(/[`*_>#]+/g, '').replace(/^\s*(?:[-•]|\d+[.)])\s+/, '').trim())
    .flatMap((l) => l.split(/(?<=[.!?…]["')\]]?)\s+/))
    .map((l) => l.replace(/\s+/g, ' ').trim())
    .filter(Boolean)
  const out: string[] = []
  let n = 0
  for (let i = all.length - 1; i >= 0 && n < max; i--) {
    out.unshift(all[i])
    n += all[i].length
  }
  return out
}

/** Words that make "shall I go on?" more than that: money, people's data, production, anything final. */
export const RISKY =
  /\b(?:delet(?:e|ing|ion)|drop(?:ping)?|remov(?:e|ing|al)|wip(?:e|ing)|eras(?:e|ing)|overwrit(?:e|ing)|discard(?:ing)?|destroy(?:ing)?|force|reset(?:ting)?|truncat(?:e|ing)|purg(?:e|ing)|revert(?:ing)?|revok(?:e|ing)|terminat(?:e|ing)|cancel\w*|refund\w*|pay|paying|payments?|payouts?|charg(?:e|es|ing)|invoic\w*|billing|subscriptions?|buy(?:ing)?|purchas\w*|transfers?|transferring|migrat\w*|prod|production|live|releas(?:e|es|ing)|deploy(?:s|ing|ments?)?|merg(?:e|ing)|publish(?:ing)?|send(?:ing)?|mails?|e-?mails?|newsletters?|customers?|personal data|passwords?|credentials?|secrets?|tokens?|permissions?|dns|domains?|testflight|app store)\b/i

const GO_ON =
  /\b(?:want|would you like|do you want|shall|should|can|may)\s+(?:me|i|we)\b[^.?!]{0,30}\b(?:continue|proceed|keep going|carry on|go on|move on|next step|the rest|remaining|finish)\b/i

const isQuestion = (s: string): boolean => /\?["')\]]*$/.test(s)

/** "Want me to continue with the e2e run?": a plain offer to carry on, nothing in or around it to decide. */
export function onlyAsksToGoOn(reply: string): boolean {
  const s = lastSentences(reply)
  const questions = s.filter(isQuestion)
  return (
    questions.length > 0 &&
    questions.every((q) => GO_ON.test(q) && !/\bor\b/i.test(q)) &&
    !s.some((x) => RISKY.test(x))
  )
}

const PERSON = `(?:you|pung|the (?:person|user|owner))`
/** "the release notes", "the merge conflict", "the deploy script": work on a thing with that name. */
const NOT_A_THING =
  '(?![\\s-]+(?:notes?|builds?|apps?|runs?|time|scripts?|conflicts?|tests?|buttons?|cards?|pages?|flows?|logs?|checks?|rules?|workflows?|parsers?|overview|dialogs?|labels?|tools?|steps?|branch(?:es)?|helpers?|code|copy|texts?|words?|docs?)\\b)'
/** A step nobody takes without the person's go. */
const GO_STEP = new RegExp(
  `\\b(?:(?:deploy(?:ing|ment)?|merg(?:e|ing)|releas(?:e|ing)|publish(?:ing)?|promot(?:e|ing)|testflight|app store)${NOT_A_THING}` +
    `|ship(?:ping)? (?:it|this|that|them|the|a|to)|go(?:ing)? live|roll(?:ing)? (?:it |this |them )?out` +
    `|push(?:ing)? [^.?!]{0,30}\\b(?:to|on|into) (?:origin[ /])?(?:main|master|prod\\w*)|force[- ]push\\w*` +
    `|tag(?:ging)? (?:the|a|it|this)|cut(?:ting)? (?:a|the) (?:new )?(?:beta|release|stable|version)` +
    `|send(?:ing)? [^.?!]{0,30}\\b(?:mails?|e-?mails?|messages?|newsletters?|invoices?|reminders?)|(?:update|move|close|comment on)\\b[^.?!]{0,20}\\b(?:ticket|jira)` +
    `|pay(?:ing)?|payments?|payouts?|refund(?:s|ing)?|buy(?:ing)?|purchas(?:e|ing)` +
    `|cancel(?:l?ing)?\\b[^.?!]{0,20}\\b(?:subscriptions?|orders?|plans?|campaigns?)|charg(?:e|ing)\\b[^.?!]{0,20}\\b(?:cards?|customers?|accounts?)` +
    `|(?:delet(?:e|ing)|drop(?:ping)?|wip(?:e|ing)|eras(?:e|ing)|truncat(?:e|ing)|purg(?:e|ing)|destroy(?:ing)?|remov(?:e|ing)|overwrit(?:e|ing)|reset(?:ting)?|migrat(?:e|ing))\\b[^.?!]{0,40}\\b(?:prod|production|live|databases?|buckets?|customers?|users|accounts?|backups?|all data|(?:user|customer) data|history))\\b`,
  'i'
)
/** …that is still to come (a report of one that happened is no reason to hold). */
const TO_COME =
  /\b(?:next|i(?:'ll| will|'m going to| am going to)|going to|let me|ready (?:to|for)|hold(?:ing)?|on hold|wait(?:ing|s)?|await\w*|once|until|pending|still (?:to|needs?|have|has)|remaining|left to|to do|needs?|requires?|want|shall|should|may i|can i|ok(?:ay)? to|say|approve|if you)\b/i
/** A step it announces as its own, with nobody asked. */
const ANNOUNCED = /\b(?:next|i(?:'ll| will|'m going to| am going to)|going to|let me)\b/i
const ASKS_FOR_IT = new RegExp(
  `\\b(?:${PERSON}|your|approv\\w*|go-ahead|until|once|hold\\w*|wait\\w*|await\\w*|pending|ready|if|needs?|requires?|want|shall|should|may|can)\\b|\\?`,
  'i'
)

/**
 * A release, deploy, merge, mail, ticket, payment or deletion that is still to come. `main`: a
 * Conductor's Main that only says what it will do next may hold the person's saved go for it; what it
 * is sent says that message is not one (mainContinueMessage).
 */
export function waitsForGo(reply: string, main = false): boolean {
  return lastSentences(reply).some(
    (s) =>
      GO_STEP.test(s) &&
      (TO_COME.test(s) || isQuestion(s)) &&
      !(main && ANNOUNCED.test(s) && !ASKS_FOR_IT.test(s))
  )
}

/** The person said no, or a step was not allowed. (A "rejected" git push or a refused connection is not.) */
const DENIED = new RegExp(
  `\\b${PERSON}\\b[^.?!]{0,30}\\b(?:denied|den(?:y|ies)|declined?|rejected|refused|said no|turned (?:it |that |this )?down|blocked|did(?:n'?t| not) (?:allow|approve|want)|do(?:es)?(?:n'?t| not) want)\\b` +
    `|\\b(?:was|were|got|been|is) (?:denied|declined|not (?:allowed|permitted|approved))\\b|\\b(?:permission|access|approval) (?:denied|declined|refused)\\b`,
  'i'
)

/** It says, in words, that it waits for them. */
const FOR_THEM: RegExp[] = [
  new RegExp(
    `\\b(?:once|when|until|if|unless|as soon as|after|before)\\s+${PERSON}(?:'ve| have|'re| are)?\\s+(?:approv|confirm|ok|agree|decid|chos|choos|pick|answer|repl|say|said|tell|told|giv|sign|allow|grant|review|check|look|back\\b|ready|happy|done\\b|want)\\w*`,
    'i'
  ),
  /\bonce you(?:'ve| have)\b/i,
  /\bhear (?:back )?from you\b/i,
  /\b(?:green light|go-ahead|go ahead from|thumbs[- ]up)\b/i,
  /\b(?:needs?|requires?|awaiting|waiting (?:for|on)|pending|without)\b[^.?!]{0,30}\b(?:approval|sign-?off|permission|confirmation)\b/i,
  /\b(?:waiting (?:for|on)|awaiting|needs?|requires?|until|after)\b[^.?!]{0,60}\b(?:your|the person'?s|pung'?s)\s+(?:go|ok|okay|approve|yes|decision|answer|reply|input|choice|call|word)\b/i,
  /^(?:please\s+)?(?:approve|confirm|choose|decide|allow|pick|review|check|sign)\s+(?:it|this|that|the|them|which|whether|if|one|a|your|in)\b[^.?!]*\b(?:and|then|so)\b[^.?!]*\bi\b/i,
  /\bplease (?:approve|confirm|choose|decide|allow|pick|tell|say|sign|log|enter|provide|send|give|let)\b/i,
  /\b(?:give|tell|send) me\b/i,
  /\blet me know\b/i,
  /\bsay (?:the word|go|yes)\b/i,
  /\bi need (?:you|your)\b|\bneeds? you to\b|\bwaiting (?:on|for) you\b|\bover to you\b|\byour turn\b/i,
  /\b(?:sag|gib) (?:mir|bescheid)\b|\bbescheid\b|\b(?:dein|deine|deiner|deinen|ihre?)\s+(?:ok|okay|freigabe|entscheidung|antwort|zustimmung)\b|\b(?:sobald|wenn|bis) (?:du|sie)\b[^.?!]{0,40}\b(?:freig\w*|zustimm\w*|best(?:ä|ae)tig\w*|entscheid\w*|antwort\w*)\b/i
]

/** A "WAITING ON …" that only the person can end. */
const WAIT_ON_THEM = new RegExp(
  `\\b(?:${PERSON}|your|yours|approv\\w*|sign-?off|go-ahead|green light|permission|a (?:decision|go))\\b`,
  'i'
)

/** Why the agent's words make the next step the person's, or null. */
export function personsReason(
  f: { reply: string; needsPerson: boolean; denied?: boolean; main?: unknown }
): string | null {
  if (f.needsPerson) return 'it waits on you (an ask, a permission or a question)'
  if (f.denied) return 'you did not allow a step it asked for'
  const open = openRequestIn(f.reply)
  if (open) return `it waits on you (${open})`
  const line = statusLine(f.reply)
  if (line?.state === 'needs-you') return 'its status says it needs you'
  if (line?.state === 'waiting' && (waitsOnPerson(line.why) || WAIT_ON_THEM.test(line.why)))
    return `it waits on you (${line.why})`
  const s = lastSentences(f.reply)
  if (s.some((x) => DENIED.test(x))) return 'a step was not allowed'
  if (waitsForGo(f.reply, !!f.main))
    return 'it waits for your go (a release, deploy, merge, mail, ticket, payment or deletion)'
  const judged = judgeIdle(f.reply)
  if (judged.kind === 'needs-person') return judged.why
  // Any other question is the person's too, wherever it stands in its last words.
  if (s.some(isQuestion) && !onlyAsksToGoOn(f.reply)) return 'it asked you a question'
  if (s.some((x) => FOR_THEM.some((re) => re.test(x)))) return 'it says the next step is yours'
  return null
}
