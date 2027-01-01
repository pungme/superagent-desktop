import { extractAsk } from './ask-block'
import { isStepMenu } from './settle-first'
import { handOverIn } from './who-builds'

/**
 * Acting, not describing (2026-12-10, wepush: the person asked for a frontend change; Main said it
 * was "queued behind #225's release step" and would check later; the person had to write "what
 * about the slide over? its a fucking frontend", "can we just do it?????", "im tired of typing",
 * "oh my god you fucking deep shit" before it sent the jobs, and Main admitted "I should have sent
 * both frontend jobs the moment you asked, not after you asked three times"). Pure rules; the
 * wiring is in main/conductor-tools.ts (turn end → note on Main's next turn prefix).
 */

/** The person repeating or escalating: proof that the last turn did not do the thing. */
export function escalationIn(message: string): string | null {
  const t = message.trim()
  if (!t || /^\[(?:Superagent|Conductor)\]/.test(t)) return null
  const m =
    /\b(?:can we just|just (?:do|send|start|fix|make|merge|ship|put)\b|tired of (?:typing|asking|saying|repeating)|i (?:already |just )?(?:said|told you|asked)|how many times|again\b|still (?:not|nothing|no|broken|doesn)|why (?:didn['’]?t|don['’]?t|haven['’]?t|won['’]?t|is(?:n['’]?t)? it not|have i to)|what about (?:the|that|this)\b|so many times|why are you (?:ignoring|so (?:bad|useless|slow))|you(?:['’]re| are) (?:ignoring|useless)|i hate (?:the )?conductor|useless|for fuck|wtf|what the (?:fuck|hell)|fucking hell|oh my god|come on|do it now)\b/i.exec(
      t
    )
  const marks = /\?{3,}|!{3,}/.test(t)
  const caps = (t.match(/\b[A-Z]{3,}\b/g) ?? []).length >= 3
  if (m) return m[0]
  if (marks) return 'repeated question marks'
  if (caps) return 'shouting'
  return null
}

export const ESCALATION_NOTE = (why: string): string =>
  `THE PERSON IS REPEATING OR ESCALATING ("${why}"): your last turn did not do what they asked. This turn: act first. Start or send the job NOW (conductor_spawn_session / conductor_send_to_session), apply any standing rule or saved decision they already gave instead of asking again, and make your reply one line of what you did. Anything an agent is waiting to be told that their words settle (an open ask, a release kind) is answered or sent now (if the job already runs, one line with what you just looked at that proves it). No explanation, no new question, no options menu, no "queued behind" or "once X is live".`

/**
 * A release order in the person's own words (2026-12-11: "Release a beta", then "just cut the stable
 * release", then "i told you to always release it why are you ignoring me": Main kept the beta, asked
 * again, and did not start it). The NEWEST kind word in the message wins (stable beats beta only when
 * it comes last); a message with a release word but no kind ("always release it") keeps the kind of
 * their last order. Returns null when the message is not a release order.
 */
export function releaseOrderIn(message: string): { kind: 'stable' | 'beta' | null } | null {
  const t = message.trim()
  if (!t || /^\[(?:Superagent|Conductor)\]/.test(t)) return null
  if (t.length > 400) return null
  if (!/\b(?:release|ship it|cut (?:a |the |it)|stable|beta|testflight|go live|publish)\b/i.test(t)) return null
  if (/\b(?:don['’]?t|do not|no|never|not yet|hold|wait)\b[^.?!]{0,20}\b(?:release|ship|cut|publish)\b/i.test(t)) return null
  const hits = [...t.matchAll(/\b(stable|beta)\b/gi)]
  const last = hits.length ? hits[hits.length - 1][1].toLowerCase() : null
  return { kind: last === 'stable' ? 'stable' : last === 'beta' ? 'beta' : null }
}

export const releaseOrderNote = (o: { kind: 'stable' | 'beta' | null }): string =>
  `THE PERSON GAVE A RELEASE ORDER${o.kind ? ` (kind: ${o.kind.toUpperCase()}, the newest kind they named)` : ' (no kind named: use the kind of their last release order; if none, a beta)'}. That order IS the go for ONE release of exactly that kind from main: start it in THIS turn (send it to the agent that owns the release, or spawn one), do not ask what kind or whether, do not keep an older kind, and answer in one line of what you started. Only a scope you cannot see (commits the person did not know of) may be mentioned, after it is running.`

/** Tools that DO something for the person's request (start, send, answer, merge, review, free…). */
const ACT_TOOLS =
  /conductor_(?:spawn_session|send_to_session|start_held|answer_ask|merge_session|close_session|review|mark_session|set_account|tidy|free_simulator|join_simulator_tests|delete_sessions|rename_session|group)$/
const PLAN_TOOLS = /conductor_(?:promise|watch)$/

export const isActTool = (name: string): boolean => ACT_TOOLS.test(name)

const DEFER =
  /\b(?:i['’]?ll|i will)\s+(?:check|report|message|tell|send|start|build|do|follow|update|come back|ping|show|let you know|write|look)\b|\bqueued behind\b|\bbehind #\d+|\bonce (?:#\d+|it|they|that|the [\w ]{2,30}) (?:is|are|has|have|finish(?:es)?|ships?|lands?|goes?)\b|\bstill has to\b|\bwaits? (?:for|on) #\d+|\bafter #\d+\b|\bwhen (?:it['’]?s|it is|each one is) live\b/i

/** The sentences in which Main puts work off to later. */
export function deferralsIn(text: string): string[] {
  return text
    .replace(/```[\s\S]*?```/g, ' ')
    .split(/(?<=[.!?])\s+|\n+/)
    .map((s) => s.replace(/\*\*/g, '').trim())
    .filter((s) => s.length > 8 && DEFER.test(s))
    .map((s) => s.slice(0, 200))
}

/**
 * The note for Main's next turn about a reply that promised work without doing or recording it.
 * `tools` are the names of the tools it called in that turn.
 */
export function actNote(text: string, tools: string[]): string {
  const defer = deferralsIn(text)
  if (!defer.length) return ''
  const acted = tools.some((t) => ACT_TOOLS.test(t))
  const planned = tools.filter((t) => PLAN_TOOLS.test(t))
  const hasPromise = planned.some((t) => /promise$/.test(t))
  const hasWatch = planned.some((t) => /watch$/.test(t))
  // 2026-12-11: "I'll check the live page myself when #373 reports" after a watch (and a look) was
  // flagged "described instead of doing" three times in ten minutes, and each flag forced another
  // visible reply that repeated the status. A recorded watch or promise IS the doing for a wait; a
  // lookup (inspect / verify) in the same turn is the doing for "I'll check".
  const looked = tools.some((t) => /conductor_(?:inspect_session|verify)$/.test(t))
  const recorded = hasPromise || hasWatch
  const quote = defer
    .slice(0, 2)
    .map((s) => `"${s}"`)
    .join(' ')
  if (recorded) return ''
  if (!acted && !looked)
    return `YOU DESCRIBED INSTEAD OF DOING: your last reply put work off (${quote}) but that turn made no spawn / send / start call and set no watch. Do it now: whatever can start now starts now, in its own agent if it is a different job (conflicts are settled at merge time). Only a real named dependency (a file conflict, a live backend it needs) may wait, with the reason in one line and what you did meanwhile, and then you set the watch in the same call. Self-check before every reply: did I do the thing, or only describe it? Reply with only what is NEW since your last message; if nothing is new, reply exactly [quiet].`
  return `YOU PROMISED LATER WORK WITHOUT RECORDING IT: your last reply said ${quote} but that turn set no conductor_watch or conductor_promise. Set the watch now, next to the work you already did. Say nothing new to the person unless something changed: reply exactly [quiet] when the watch is all that was missing.`
}

/**
 * A finish report that only reports (2026-12-10, "it should be more active on pushing things forward
 * to finish line"): a turn that answers `[Superagent] Finished:` must end with the next step done
 * (verify, route a fix, merge or review, start the follow-up) or asked (an ask block for the go to
 * land or release, which stays the person's). Empty when it did something, asked, or says nothing is left.
 */
export function pushForwardNote(text: string, tools: string[], wasFinish: boolean): string {
  if (!wasFinish) return ''
  if (tools.some((t) => ACT_TOOLS.test(t) || /conductor_verify$/.test(t))) {
    // Verified or routed: still needs to end on the next step, not on a recap, when nothing was acted on.
    if (tools.some((t) => ACT_TOOLS.test(t))) return ''
  }
  if (/```ask\b/.test(text)) {
    // An ask is the legitimate end only when it is the person's (release, deploy, merge, taste, ...). A menu of
    // low-risk next steps ("Start the review?") is an offer: the next step is DONE, not offered.
    const spec = extractAsk(text)
    if (!spec || !isStepMenu(spec)) return ''
    return 'YOUR FINISH REPORT OFFERED THE NEXT STEP INSTEAD OF DOING IT: it ended on buttons for a step that is yours (start the review, verify, route the fix, build the follow-up, run the check). Next steps after a finish report are done, not offered: do it now with the tools (conductor_review, conductor_send_to_session, conductor_spawn_session, conductor_verify) and report in one line what you started. Only a release, deploy, merge to main, delete, mail, ticket change or a real choice of taste or money gets an ask block.'
  }
  if (/\bnothing (?:is |else |more )?(?:left|to do|pending)\b/i.test(text)) return ''
  return 'YOUR FINISH REPORT ONLY REPORTED: that turn ended with no next step done and no ask. After an agent finishes, a turn ends with the NEXT step already done or asked: verify (conductor_verify, open the screenshots), route a fix back to the agent, or ask the person for the go to land or release, now, with an ask block. Landing on main, a release, a deploy, anything destructive, mail and ticket changes stay ask-first, but you ask immediately. For Ready to check agents with nothing pending from the person, say what is left and do what can be done now. Do that now, then say in the report what you did.'
}

/**
 * The Conductor is the boss, not the messenger (2026-12-11, the person with another project's Conductor
 * as the model: "133 pages? are you insane?" -> "You're right, that's on me… the book grew from 103 to
 * 133 pages… I'm sending #112 back to cut it hard"). A turn that answers a `[Superagent] Finished:`
 * message must have LOOKED at the result (done check, the agent's session, a picture, a review) before
 * it tells the person anything; a report forwarded unjudged is sent back to be judged.
 */
const JUDGING_TOOLS =
  /(?:conductor_(?:verify|inspect_session|review|recall|send_to_session|spawn_session)|(?:^|__)(?:Read|Bash|Grep)$|browser_screenshot)$/

export function unjudgedNote(text: string, allTools: string[], wasFinish: boolean): string {
  if (!wasFinish) return ''
  const said = text.replace(/```[\s\S]*?```/g, ' ').trim()
  if (!said || /^\[quiet\]/.test(said)) return ''
  if (allTools.some((t) => JUDGING_TOOLS.test(t))) return ''
  return "YOU FORWARDED A REPORT YOU HAD NOT JUDGED: that turn answered a finished agent but looked at nothing (no done check, no read of its work or pictures). You are the boss, not the messenger. Now: compare the RESULT with the person's own words (size, scope, quality, what they asked, what the pictures really show), and if it falls short send it back to that agent yourself with the person's words and take the blame in ONE line to the person (\"That's on me: it grew from 103 to 133 pages; I sent #112 back to cut it.\"); if it meets the ask, say in one line what you checked. Never relay a report you have not judged."
}

/** A reply that ends by offering a read-only or implied step instead of doing it ("if you want, I'll…"). */
const OFFER =
  /\b(?:if you(?:'d)? (?:want|like|wish|prefer)[^.?!\n]{0,40}\b(?:i['’]?ll|i can|i could|i will)\b|(?:do you )?want me to\b|shall i\b|should i\b|would you like me to\b|let me know if you(?:'d)? like|(?:just |simply )?(?:say|reply|tell me|type|answer|send me|give me the go)\b[^.?!\n]{0,50}\b(?:and )?(?:i['’]?ll|i will|i can)\s+(?:start|do|run|kick|send|begin|take|build|fix|go)\b|i can (?:have|get|ask|start|send)\b[^.?!\n]{0,60}\b(?:if you|, if))/i

/** "I can't confirm / not in my memory / I have no record": an answer that must be followed by lookups. */
const CANT_CONFIRM =
  /\b(?:i can['’]?t (?:confirm|tell|say|find)|cannot confirm|not in my (?:memory|notes|list)|isn['’]t in my (?:memory|notes|agent list)|i have no record|no record of|would be a guess|i don['’]?t (?:know|have)\b[^.]{0,40}\b(?:yet|record|memory))/i

/** Read-only lookups that count as going to find the answer. */
const LOOKUP =
  /(?:conductor_(?:inspect_session|verify|recall|list_sessions)|board_list|browser_|mail_search|contacts_list|Read|Grep|Glob|Bash|Terminal|WebFetch|WebSearch|app_find_chats)$/

export function offerIn(text: string): string | null {
  const tail = text.replace(/```[\s\S]*?```/g, ' ').trim().split(/\n{2,}/).slice(-2).join(' ')
  const m = OFFER.exec(tail)
  return m ? tail.slice(m.index, m.index + 140).trim() : null
}

/**
 * Note for Main's next turn: the reply offered a step instead of doing it, or said it could not
 * confirm without looking further than `lookups` (the number of read-only tool calls it made after
 * recall and board_list). An ask block is the legitimate way to ask, so one silences the offer check.
 */
export function offerNote(text: string, tools: string[]): string {
  const hasAsk = /```ask\b/.test(text)
  const out: string[] = []
  const offer = hasAsk ? null : offerIn(text)
  if (offer)
    out.push(
      `YOU OFFERED INSTEAD OF DOING: your last reply ended "${offer}". A read-only or clearly implied step is never offered: do it, then answer with what you found. Ask (with an ask block) only for ask-first actions (release, deploy, landing on main, destructive, mail, ticket changes) and a genuinely ambiguous target.`
    )
  const looked = tools.filter((t) => LOOKUP.test(t) && !/conductor_recall$|board_list$/.test(t)).length
  if (CANT_CONFIRM.test(text) && looked === 0)
    out.push(
      `YOU SAID YOU COULD NOT CONFIRM WITHOUT LOOKING FURTHER: memory and the board are not the end. In the same turn read the ticket (portal or tracker tools), the agent list, the branches and the commits on main, then answer with what you found. Start a worker only if the lookup is really big, and say so in one line.`
    )
  return out.join('\n\n')
}

/**
 * "just merge directly to main!!!!", "NO STUPID PR!!!", "FUCKING HELL", "FIX IT NOW" (2026-12-11, wepush
 * WD-513): four messages in a row and the Conductor each time only wrote "I told #240 to push… I'll send
 * the screenshots when it reports" and waited. An order to push or merge a fix straight to main is the
 * person's explicit go for that one merge; the Conductor checks git itself and lands the finished commit itself;
 * what still has to be built or repaired goes to an agent (shared/who-builds.ts).
 */
export function mainOrderIn(message: string): boolean {
  const t = message.trim()
  if (!t || t.length > 400 || /^\[(?:Superagent|Conductor)\]/.test(t)) return false
  if (/\b(?:don['’]?t|do not|never|not yet|wait|hold)\b[^.?!]{0,25}\b(?:merge|push)\b/i.test(t)) return false
  // a question, a condition or talk about the Conductor's design is not an order
  if (/\?|^(?:did|does|do|is|are|if|when|conductor|can we|should)\b|\bask (?:the )?user\b/i.test(t)) return false
  return (
    /\b(?:merge|push|land|ship|put)\b[^.?!]{0,40}\b(?:directly|straight|right)?\s*(?:to|into|on)\s+(?:the\s+)?(?:\w+\s+)?(?:main|master)\b/i.test(t) ||
    /\b(?:no|without|skip|forget|not)\b(?:\s+\w+){0,2}\s+(?:prs?|pull requests?)\b/i.test(t) ||
    /\bdirectly (?:to|into) (?:main|master)\b/i.test(t)
  )
}

/** The person's recent order, still open, and this message pushes on it ("FIX IT NOW"): the order stands. */
export function mainOrderOpen(message: string, earlier: { text: string; at: number }[], now: number): boolean {
  // "dont do it yourself" is no push on an earlier order: it hands the work over.
  if (handOverIn(message)) return false
  if (mainOrderIn(message)) return true
  const t = message.trim()
  const pushing = !!escalationIn(t) || /\b(?:fix|do|push|merge|land|ship|finish|make)\b[^.?!]{0,15}\b(?:it|this|that|now)\b/i.test(t) || /^[^a-z]*[A-Z][A-Z\s!?']{6,}$/.test(t)
  if (!pushing || t.length > 80) return false
  return earlier.some((e) => now - e.at < 3 * 3_600_000 && mainOrderIn(e.text))
}

export const MAIN_ORDER_NOTE =
  'THE PERSON ORDERED A FIX STRAIGHT ONTO MAIN (no PR, no waiting for a staging build). Their words ARE the go for that one merge, and every later push of theirs ("fix it now") repeats it: do not ask again and do not wait for the agent to report. This turn, yourself: (1) git fetch and check whether the fix commit is already on origin/main (git branch -r --contains, or the done check); if it is, check the live page or the changed files and report the checked result in one line; (2) if it is not, and the owning agent is not mid-push, land its finished commit: only that one, a fast-forward or cherry-pick onto main, never a force, never other work, then verify it landed; a conflict, or a fix that is not built yet, goes to the agent now, never written by you; if the agent is mid-push, read its terminal output and its branch, and land the commit when its push did not go; (3) only then answer, in one or two lines, with what you checked (the commit on main, the page). "I told X to do it and I will report when it does" is not an answer: it is the failure the person is shouting about.'

const DELEGATED =
  /\b(?:i(?:['’]ve| have)? (?:told|asked|sent|messaged|set)\b[^.\n]{0,80}|(?:as soon as|once|when) (?:it|they|#?\d+|the agent)[^.\n]{0,30}(?:reports?|finish(?:es)?|goes idle|is done|lands?)|i['’]ll (?:send|open|come back|show|report)[^.\n]{0,60}(?:when|as soon as|once|after)|(?:i )?(?:already )?have a (?:promise|watch)\b)/i

/**
 * A reply that only hands the step to an agent and waits ("I told #240 … I'll send the screenshots when
 * it reports") to a person who is repeating or shouting. `pressed` is set when their message escalated,
 * repeated or was an order to push to main; `tools` are every tool Main called in the turn.
 */
export function delegatedOnlyNote(text: string, tools: string[], pressed: boolean): string {
  if (!pressed) return ''
  const said = text.replace(/```[\s\S]*?```/g, ' ').trim()
  if (!said || /^\[quiet\]/.test(said) || !DELEGATED.test(said)) return ''
  if (tools.some((t) => /(?:^|__)Bash$/.test(t) || /conductor_(?:verify|merge_session)$/.test(t))) return ''
  return 'YOU HANDED IT TO AN AGENT AND WAITED, TO A PERSON WHO HAS ALREADY REPEATED THEMSELVES: your last reply said you told an agent and would report when it does, and that turn ran no git, no done check and no merge of your own. A person who says it again, or shouts, wants it DONE, not delegated again. This turn: look at the real state yourself (git fetch, is the commit on origin/main, is the page live), land a finished commit the person already ordered onto main, send on whatever still has to be built, and answer with the checked result in two lines. Never "I told X" twice in a row.'
}

const NOT_YET =
  /\b(?:it|that|this|the (?:fix|build|release|change|push|merge)|#?\d+)\b[^.\n]{0,30}\b(?:isn['’]?t|is not|hasn['’]?t|has not|not|wasn['’]?t)\b[^.\n]{0,20}\b(?:live|landed|merged|on main|pushed|deployed|shipped|released|there)(?: yet)?\b|\bi haven['’]?t (?:confirmed|seen|checked) (?:it|that|the|if|whether)\b[^.\n]{0,40}\b(?:land|live|merged|main|push|deploy)/i

const STATE_CHECK = /(?:^|__)Bash$|conductor_verify$|browser_(?:navigate|screenshot|read_page|evaluate)$|WebFetch$/

/** "It isn't live yet" said without looking at git or the page in this turn. */
export function unseenStateNote(text: string, tools: string[]): string {
  const said = text.replace(/```[\s\S]*?```/g, ' ').trim()
  if (!said || /^\[quiet\]/.test(said) || !NOT_YET.test(said)) return ''
  if (tools.some((t) => STATE_CHECK.test(t))) return ''
  return 'YOU SAID IT IS NOT LIVE / LANDED YET WITHOUT LOOKING: that turn ran no git, no done check and no page check, so "not yet" and "I have not confirmed" were a guess (reading an agent\'s chat is not looking at the result). Look now: git fetch and whether the commit is on origin/main, the done check, the live page. Correct what you told the person if it was wrong, and if it really is not there, get the next step going now (its agent, or a new one) instead of waiting.'
}
