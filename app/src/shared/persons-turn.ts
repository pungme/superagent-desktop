/**
 * Whose turn it is after an agent's last words, for "Until done" (shared/keep-until-done.ts): is the
 * next step the person's? Read when nothing structural says so (an ask block, NEEDS YOU, an open
 * permission and a denial are facts and checked first). When in doubt it is the person's: a chat held
 * back for nothing says "Waiting for you: …" and costs one message, a go nobody gave can cost a
 * release or a payment. It can still miss one: this holds the mode back, it does not guard the action.
 * (Independent review 2026-12-27: "Shall I proceed with the payment run?" was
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
    .map((l) => l.replace(/[`*_>]+|#+(?!\w)/g, '').replace(/^\s*(?:[-•]|\d+[.)])\s+/, '').trim())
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

const isQuestion = (s: string): boolean => /[?？]["')\]]*$/.test(s)
/** "Why did it fail? The mock was stale.": asked and answered by itself. */
const RHETORICAL = /^(?:so |and |but )?(?:why(?! not\b)|how come|what (?:caused|happened|went wrong|changed)|the (?:cause|reason|fix|result))\b/i

/** The questions it leaves open: any in its last words, and one whose options are all that follows it. */
function openQuestions(reply: string): string[] {
  const s = lastSentences(reply)
  const open = s.filter((x, i) => isQuestion(x) && !(i < s.length - 1 && RHETORICAL.test(x) && !/\byou\b/i.test(x)))
  const lines = reply.replace(/```[\s\S]*?```/g, '\n').split('\n').filter((l) => l.trim())
  while (lines.length && /^\s*(?:[-•*]|\d+[.)]|[a-d][.)])\s/i.test(lines[lines.length - 1])) lines.pop()
  const lead = lines.pop()?.trim() ?? ''
  return isQuestion(lead) && !open.length ? [lead] : open
}

/** Does this reply end by asking the person something, in plain words? A line on where it stands may follow. */
export function leavesQuestionOpen(reply: string): boolean {
  const lines = reply.trimEnd().split('\n')
  const stands = (l: string): boolean => STANDS.test(l) && !WAIT_ON_THEM.test(l)
  while (lines.length && (!lines[lines.length - 1].trim() || stands(lines[lines.length - 1]))) lines.pop()
  const said = lines.join('\n')
  if (statusLine(reply)?.state === 'needs-you') return true
  if (lastSentences(said).some((s) => !POLITE.test(s) && FOR_THEM.some((re) => re.test(s)))) return true
  return openQuestions(said.replace(/(?<=[?？][*_"')\]]*)[\s\p{Extended_Pictographic}\u{FE0F}\u{200D}]+$/gmu, '')).length > 0
}
/** How a finished reply ends; nothing waits on it. */
const POLITE = /\blet me know (?:if|when|should) (?:you|there)\b[^.?!]*\b(?:else|anything|questions?|help|more|changes?|tweaks?)\b/i
const STANDS = /^\W*(?:progress:|done\b|ready to check\b|waiting on\b|working\b)[^?？]*$/i

/** "Want me to continue with the e2e run?": a plain offer to carry on, nothing in or around it to decide. */
export function onlyAsksToGoOn(reply: string): boolean {
  const s = lastSentences(reply)
  const questions = openQuestions(reply)
  return (
    questions.length > 0 &&
    questions.every((q) => GO_ON.test(q) && !/\bor\b/i.test(q)) &&
    !s.some((x) => RISKY.test(x))
  )
}

const PERSON = `(?:you|pung|the (?:person|owner))`
/** "the release notes", "the payment form": work on a thing with that name. */
const NOT_A_THING =
  '(?![\\s-]+(?:notes?|builds?|apps?|runs?|time|scripts?|conflicts?|tests?|buttons?|cards?|pages?|flows?|logs?|checks?|rules?|workflows?|parsers?|overview|dialogs?|labels?|tools?|steps?|helpers?|code|copy|texts?|words?|docs?|forms?|methods?|types?|models?|apis?|integrations?|providers?|modules?|components?|screens?|views?|status(?:es)?|states?|fields?|columns?|tables?|templates?|handlers?|endpoints?|functions?|bugs?|errors?|logic|ui|links?|mode|config\\w*|settings?)\\b)'
/** Putting work where others get it. Main may announce these: it can hold the person's saved go. */
const SHIP_STEP = new RegExp(
  `\\b(?:(?:deploy(?:ing|ment)?|publish(?:ing)?|promot(?:e|ing)|testflight|app store)${NOT_A_THING}` +
    `|releas(?:e|ing)(?! (?:the |a |its |that )?(?:lock|mutex|memory|handles?|resources?|connections?|semaphore|slot|focus|port|pointer|buffer)\\b)${NOT_A_THING}` +
    // Not "merge these two functions".
    `|merg(?:e|ing)(?=\\s*(?:$|[.!?,;:]|(?:it|this|that|them|once|when|after|and|is|needs?|waits?|to|now|next)\\b(?! (?:two|three|\\w+s)\\b)|(?:\\w+ ){0,2}#?\\d|(?:(?:the|my|our|your|a|both) )?(?:\\w+ )?(?:prs?|mrs?|pull requests?|branch(?:es)?|fix|change|work|release)\\b|[^.?!]{0,60}\\b(?:into|to|onto) (?:main|master|prod|test|dev)\\b))` +
    `|run(?:ning)? (?:the |a )?(?:release|deploy(?:ment)?|publish) (?:workflow|script|job|pipeline)` +
    `|ship(?:ping)? (?:it|this|that|them|the|a|to)|go(?:ing)? live|roll(?:ing)? (?:it |this |them )?out` +
    `|(?:push|land)(?:ing)? (?!on |in )[^.?!]{0,40}\\b(?:to|on|into|onto) (?:origin[ /])?(?:main|master|prod\\w*)|force[- ]push\\w*` +
    `|tag(?:ging)? (?:the|a|it|this)|cut(?:ting)? (?:[^.?!]{0,12} )?(?:beta|release|stable|version|v?\\d))(?:\\b|(?=\\W|$))`,
  'i'
)
/** Anything done to production, whatever the step is called ("run the deploy script against prod"). */
const ON_PROD =
  /\b(?:on|to|in|into|onto|against|for) (?:the )?(?:live )?(?:prod|production)\b(?! (?:mrs?|prs?|branch(?:es)?|tags?|build|mode|bundle|config\w*|code|flag))/i
/** Where other people read it: #general, Slack, a team's channel; not an IPC or audio channel. */
const PLACE =
  '#\\w[\\w-]*' +
  `|(?:slack|discord|microsoft teams|twitter|linkedin|instagram|facebook|social media)${NOT_A_THING}` +
  '|(?:facebook|linkedin|instagram) page' +
  '|teams(?=\\s*(?:$|[.,;:!?)]|channel|chat|now|once|when|and))' +
  '|(?:(?!(?:ipc|audio|video|event|message|data|port|side|update|release|beta|stable|notification|broadcast|colou?r|alpha|mock|test)\\b)#?[\\w-]+ )?channel' +
  NOT_A_THING
/** Words to people, money: never announced away, not by Main either. */
const PEOPLE_STEP = new RegExp(
  `\\b(?:send(?:ing)? [^.?!]{0,30}\\b(?:mails?|e-?mails?|messages?|newsletters?|invoices?|reminders?)${NOT_A_THING}` +
    `|(?:e-?mail|message|notify|invite)(?:ing)? (?:(?:the|all|these|our|every) )*(?:\\d|customers?|creators?|users|people|everyone|clients?|advertisers?|subscribers?)` +
    `|(?:post|announce|message|shar(?:e|ing))(?:ing)?\\b[^.?!]{0,40}\\b(?:in|on|to|via) (?:(?:the|our|your|their|this) )?(?:${PLACE})` +
    `|post(?:ing)? (?:the|an?|our|this) (?:slack|discord|teams|linkedin|facebook|instagram|twitter) (?:message|announcement|post|update)` +
    `|(?:post|share|publish)(?:ing)? (?:the|an|our|this) announcement|(?:post|announce|share)(?:ing)?\\b[^.?!]{0,30}\\bpublicly|tweet(?:ing)? (?:it|this|that|about)` +
    `|(?:reply|respond|writ(?:e|ing))(?:ing)? (?:back )?to [^.?!]{0,30}\\b(?:by|via|in|on) (?:mail|e-?mail|slack)(?!\\.\\w)${NOT_A_THING}` +
    `|(?:update|move|close|comment on)\\b[^.?!]{0,20}\\b(?:ticket|jira)` +
    `|(?:pay(?:ing)?|payments?|payouts?|refund(?:s|ing)?|buy(?:ing)?|purchas(?:e|ing))${NOT_A_THING}` +
    `|cancel(?:l?ing)?\\b[^.?!]{0,20}\\b(?:subscriptions?|orders?|plans?|campaigns?)|charg(?:e|ing)\\b[^.?!]{0,20}\\b(?:cards?|customers?|accounts?))(?:\\b|(?<=\\d))`,
  'i'
)
/** Data that does not come back. */
const DATA_STEP =
  /\b(?:delet(?:e|ing)|drop(?:ping)?|wip(?:e|ing)|eras(?:e|ing)|truncat(?:e|ing)|purg(?:e|ing)|destroy(?:ing)?|remov(?:e|ing)|overwrit(?:e|ing)|reset(?:ting)?|migrat(?:e|ing))\b[^.?!]{0,40}\b(?:prod|production|live|databases?|buckets?|customers?|users|accounts?|campaigns?|creators?|orders?|contacts?|backups?|all data|(?:user|customer) data|history)\b/i
const OWN_DATA = /\b(?:test|local|dev|mock|fixtures?|temp|temporary|scratch|in-memory|sample|demo)\b/i
const goStep = (s: string): boolean =>
  SHIP_STEP.test(s) || ON_PROD.test(s) || PEOPLE_STEP.test(s) || (DATA_STEP.test(s) && !OWN_DATA.test(s))
/** What Main may say it does next and still be sent on. */
const mainsOwn = (s: string): boolean => SHIP_STEP.test(s) && !PEOPLE_STEP.test(s) && !DATA_STEP.test(s)
/** …that is still to come (a report of one that happened is no reason to hold). */
const TO_COME =
  /\b(?:next|i(?:'ll| will|'m going to| am going to)|going to|let me|ready (?:to|for)|hold(?:ing)?|on hold|wait(?:ing|s)?|await\w*|once|until|pending|now \w+ing|still (?:to|needs?|have|has)|remaining|left to|to do|needs?|requires?|want|shall|should|may i|can i|ok(?:ay)? to|say|approve|if you)\b/i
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
      goStep(s) &&
      (TO_COME.test(s) || isQuestion(s)) &&
      !(main && mainsOwn(s) && ANNOUNCED.test(s) && !ASKS_FOR_IT.test(s))
  )
}

/** The person said no, or a step was not allowed. (A "rejected" git push or a refused connection is not.) */
const NO = '(?:denied|den(?:y|ies)|declined?|rejected|refused|said no|turned [^.?!]{0,20}\\bdown|blocked)'
const DENIED = new RegExp(
  `\\b${PERSON}\\b[^.?!]{0,30}\\b(?:${NO}|did(?:n'?t| not) (?:allow|approve|want)|do(?:es)?(?:n'?t| not) want|ha(?:s|ve)(?:n'?t| not) (?:yet )?(?:approved|allowed|agreed|said yes))\\b` +
    `|\\b${NO} by (?:${PERSON}|the user)\\b` +
    // Claude Code's own words for a no. "When the user declines the invite…" is about an app.
    `|^(?!.*\\b(?:when|if|once|after)\\b).*\\bthe user (?:(?:has |have )?(?:denied|declined|rejected|refused)|do(?:es)?(?:n'?t| not) want)\\b` +
    `|\\b(?:was|were|got|been|is) (?:denied|declined|not (?:yet )?(?:allowed|permitted|approved|granted))\\b|\\b(?:permission|access|approval) (?:denied|declined|refused)\\b`,
  'i'
)

/** It says, in words, that it waits for them. */
const FOR_THEM: RegExp[] = [
  new RegExp(
    `\\b(?:once|when|until|if|unless|as soon as|after|before)\\s+${PERSON}(?:'ve| have|'re| are)?\\s+(?:approv|confirm|ok|agree|decid|chos|choos|pick|answer|repl|say|said|tell|told|giv|sign|allow|grant|review|check|look|back\\b|ready|happy|done\\b|want)\\w*`,
    'i'
  ),
  /\bonce you(?:'ve| have)\b/i,
  // Claude often calls the person "the user". "When the user approves the invite, the row…" is about an app.
  /\b(?:until|unless) the user (?:has |have )?(?:approv|confirm|decid|cho|pick|answer|repl|say|said|tell|told|allow)\w*/i,
  /^(?!when\b|if\b|once\b|after\b).*\bthe user (?:has(?:n'?t| not)|did(?:n'?t| not)) (?:yet )?(?:answer|repl|approv|confirm|decid|cho|pick|allow|said|say)\w*/i,
  /\bneeds? (?:a|the) go\b/i,
  /\bhear (?:back )?from you\b/i,
  /\b(?:green light|go-ahead|go ahead from|thumbs[- ]up)\b/i,
  /\b(?:needs?|requires?|awaiting|waiting (?:for|on)|pending|without)\b[^.?!]{0,30}\b(?:approval|sign-?off|permission|confirmation)\b/i,
  /\b(?:waiting (?:for|on)|awaiting|needs?|requires?|until|after)\b[^.?!]{0,60}\b(?:your|the person'?s|pung'?s)\s+(?:go|ok|okay|approve|yes|decision|answer|reply|input|choice|call|word)\b/i,
  /^(?:please\s+)?(?:approve|confirm|choose|decide|allow|pick|review|check|sign)\s+(?:it|this|that|the|them|which|whether|if|one|a|your|in)\b[^.?!]*\b(?:and|then|so)\b[^.?!]*\bi\b/i,
  /\bplease (?:approve|confirm|choose|decide|allow|pick|tell|say|sign|log|enter|provide|send|give|let)\b/i,
  /\b(?:give|tell|send) me\b/i,
  /\blet me know\b/i,
  /\b(?:your (?:pick|choice|call|turn)|pick one|take your pick)\b/i,
  /\bsay (?:the word|go|yes)\b/i,
  /\bi need (?:you|your)\b|\bneeds? you to\b|\bwaiting (?:on|for) you\b|\bover to you\b|\byour turn\b/i,
  /\b(?:sag|gib) (?:mir|bescheid)\b|\bbescheid\b|\b(?:dein|deine|deiner|deinen|ihre?)\s+(?:ok|okay|freigabe|entscheidung|antwort|zustimmung)\b|\b(?:sobald|wenn|bis) (?:du|sie)\b[^.?!]{0,40}\b(?:freig\w*|zustimm\w*|best(?:ä|ae)tig\w*|entscheid\w*|antwort\w*)\b/i
]

/** A "WAITING ON …" that only the person can end. */
const WAIT_ON_THEM = new RegExp(
  `\\b(?:${PERSON}|the user|your|yours|approv\\w*|sign-?off|go-ahead|green light|permission|a (?:decision|go))\\b`,
  'i'
)

/** "Tell me when the fixes are on main", beside a wait on just that. */
const TOLD_LATER = /\b(?:tell me|let me know) (?:when|once|as soon as)\b/i

export const DENIED_WHY = 'you did not allow a step it asked for'

/** Why the agent's words make the next step the person's, or null. */
export function personsReason(
  f: { reply: string; needsPerson: boolean; denied?: boolean; main?: unknown }
): string | null {
  if (f.needsPerson) return 'it waits on you (an ask, a permission or a question)'
  if (f.denied) return DENIED_WHY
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
  if (openQuestions(f.reply).length && !onlyAsksToGoOn(f.reply)) return 'it asked you a question'
  // A wait it names itself (not on the person: read above) is what it stands on, not "tell me when".
  const words = line?.state === 'waiting' ? s.filter((x) => !TOLD_LATER.test(x)) : s
  if (words.some((x) => FOR_THEM.some((re) => re.test(x)))) return 'it says the next step is yours'
  return null
}
