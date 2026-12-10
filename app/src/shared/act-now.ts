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
    /\b(?:can we just|just (?:do|send|start|fix|make|merge|ship|put)\b|tired of (?:typing|asking|saying|repeating)|i (?:already |just )?(?:said|told you|asked)|how many times|again\b|still (?:not|nothing|no|broken|doesn)|why (?:didn['’]?t|don['’]?t|haven['’]?t|won['’]?t|is(?:n['’]?t)? it not|have i to)|what about (?:the|that|this)\b|for fuck|wtf|what the (?:fuck|hell)|fucking hell|oh my god|come on|do it now)\b/i.exec(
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
  `THE PERSON IS REPEATING OR ESCALATING ("${why}"): your last turn did not do what they asked. This turn: act first. Start or send the job NOW (conductor_spawn_session / conductor_send_to_session), apply any standing rule or saved decision they already gave instead of asking again, and make your reply one line of what you did. No explanation, no new question, no options menu, no "queued behind" or "once X is live".`

/** Tools that DO something for the person's request (start, send, answer, merge, review, free…). */
const ACT_TOOLS =
  /conductor_(?:spawn_session|send_to_session|start_held|answer_ask|merge_session|close_session|review|mark_session|set_account|tidy|free_simulator|delete_sessions|rename_session|group)$/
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
  const quote = defer
    .slice(0, 2)
    .map((s) => `"${s}"`)
    .join(' ')
  if (!acted)
    return `YOU DESCRIBED INSTEAD OF DOING: your last reply put work off (${quote}) but that turn made no spawn / send / start call. Do it now: whatever can start now starts now, in its own agent if it is a different job (conflicts are settled at merge time). Only a real named dependency (a file conflict, a live backend it needs) may wait, with the reason in one line and what you did meanwhile. Self-check before every reply: did I do the thing, or only describe it?`
  if (!hasPromise || !hasWatch)
    return `YOU PROMISED LATER WORK WITHOUT RECORDING IT: your last reply said ${quote} but that turn did not call both conductor_promise and conductor_watch. Do both now, next to the work you already started.`
  return ''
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
  if (/```ask\b/.test(text)) return ''
  if (/\bnothing (?:is |else |more )?(?:left|to do|pending)\b/i.test(text)) return ''
  return 'YOUR FINISH REPORT ONLY REPORTED: that turn ended with no next step done and no ask. After an agent finishes, a turn ends with the NEXT step already done or asked: verify (conductor_verify, open the screenshots), route a fix back to the agent, or ask the person for the go to land or release, now, with an ask block. Landing on main, a release, a deploy, anything destructive, mail and ticket changes stay ask-first, but you ask immediately. For Ready to check agents with nothing pending from the person, say what is left and do what can be done now. Do that now, then say in the report what you did.'
}
