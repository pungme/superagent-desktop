/**
 * Do it yourself first (2026-12-10, the person: "the default should be that the agent trying to do
 * it for the user!"). A worker asked the person to delete its own test row in the back office
 * ("it needs a login"), assumed, never tried; asked "why cant u do it for me?" it did the whole thing
 * in six steps. The rule goes in every worker's system prompt; `handoffsIn` is the check the finish
 * report runs: a report that hands a step to the person while the turn's tool calls show no attempt
 * is sent back to try. Pure.
 */

export const DO_IT_YOURSELF_RULE =
  'Do it yourself first. Never ask the person to do a step you could try. Before you say you cannot, try: the built-in browser, any saved login (logins_list, then sign_in), the person\'s real browser through the ask-first switch (browser_use \'yours\', in the same turn) when a signed-in session is the only blocker, and every other tool you have. Putting a file on a site is yours too (browser_upload_file). "Needs a login" or "I can\'t" must come from an actual attempt, and your report says what you tried. Deleting your OWN test data (the row, campaign or file your test created) is yours to do and expected. The limits stay: never type a password, card number or one-time code and never approve a payment or a permission dialog for the person (ask them for exactly that part); anything destructive on data that is not your own test data still asks first; never touch a real person\'s rows.'

/** Sentences in which the report hands a step to the person. */
const HANDOFF =
  /\b(?:you(?:['’]ll| will)? (?:need|have|must) (?:to )?(?:log ?in|sign ?in|delete|remove|run|press|enable|turn|set|add|create|update|restart|install|upload|send)|(?:please|pls) (?:log ?in|sign ?in|delete|remove|run|press|enable|turn|set|add|create|update|restart|install|upload)|can you (?:please )?(?:log|sign|delete|remove|run|enable|turn|set|add|create|update|restart|install|upload)|could you (?:please )?(?:log|sign|delete|remove|run|enable|turn|set|add|create|update|restart|install|upload)|(?=[^.]*\bI\b)[^.]*\b(?:needs?|requires?) (?:a |an )?(?:log ?in|sign[- ]?in|authenticated session)|i (?:can(?:['’]t|not)|am unable to) (?:log ?in|sign ?in)|i (?:didn['’]t try|did not try|never tried))\b/i

/** A real blocker or a go the person owns: never sent back (the ask-first limits). */
const REAL_BLOCKER =
  /\b(?:password|passcode|2fa|two[- ]factor|one[- ]time|otp|verification code|captcha|passkey|touch id|face id|payment|pay\b|purchase|card number|billing|approv\w*|go[- ]ahead|permission dialog|decide|decision|which (?:option|one)|prefer|release|deploy|merge|test ?flight|real (?:person|user|customer|people)|someone else|their (?:data|rows?)|production|prod\b)/i

const LOGIN_WORDS = /\b(?:log ?in|sign ?in|signed in|login|session|authenticated|back office|admin)\b/i

/** Tool names that count as an attempt at a step that needs a page or an account. */
const PAGE_TOOLS = /(?:^|__)(?:browser_|sign_in$|logins_list$|computer_|sim_)/
/** Any tool that does something (not a pure status call or a read of the person's own notes). */
const DOING_TOOLS = /(?:^|__)(?:browser_|sign_in$|logins_list$|computer_|sim_|Bash$|Edit$|Write$|NotebookEdit$)|^(?:Bash|Edit|Write)$/

const sentences = (t: string): string[] =>
  t
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .split(/(?<=[.!?])\s+|\n+/)
    .map((s) => s.replace(/^[-*•\d.)\s]+/, '').replace(/\*\*/g, '').trim())
    .filter((s) => s.length > 8 && !s.startsWith('>'))

/**
 * The sentences of a report that hand a step to the person without an attempt in `tools` (the names
 * of the tools called in the turn). Empty when the report hands nothing over, hands over a real
 * blocker (password, payment, a go, someone else's data), or the transcript shows an attempt.
 */
export function handoffsIn(reply: string, tools: string[] = []): string[] {
  const found = sentences(reply).filter((s) => HANDOFF.test(s) && !REAL_BLOCKER.test(s))
  if (!found.length) return []
  const tried = (s: string): boolean =>
    tools.some((t) => (LOGIN_WORDS.test(s) ? PAGE_TOOLS : DOING_TOOLS).test(t))
  return [...new Set(found.filter((s) => !tried(s)))].slice(0, 3).map((s) => s.slice(0, 240))
}

/** The note for Main about those sentences. */
export function handoffNote(h: string[]): string {
  if (!h.length) return ''
  return (
    'It handed a step to the person with no attempt at it in its transcript: ' +
    h.map((s) => `"${s}"`).join(' ') +
    ' Do NOT relay that to the person. Send it back now with conductor_send_to_session: "Do it yourself first. Try it (the built-in browser, a saved login, the person\'s real browser through the ask-first switch if a signed-in session is the only blocker), and report what you tried. Come back to the person only for a password or code they must type, a payment, a permission dialog, or someone else\'s data."'
  )
}

/**
 * "I can't / there is no tool for that" (2026-12-11: the person asked a chat to rename a project; it
 * said it could not, and the request sat there while another agent (#370) had just built the tools
 * for it). A finish report that says so is never relayed as the answer: Main finds the agent that owns
 * the feature, or starts one. Real blockers (a password, a payment, the person's own go) are not
 * "cannots".
 */
const CANT =
  /\b(?:i (?:can(?:not|['’]t)|am (?:not able|unable) to|do(?:n['’]t| not) have (?:a|any|the) (?:tool|way|access|permission))|there(?:['’]s| is) no (?:tool|way|api|command|function) (?:for|to)|no tool for|not possible (?:from|for|with)|(?:not|isn['’]t) something i can|(?:you(?:['’]ll| will)? (?:have|need) to|you can) do (?:that|it|this) (?:yourself|by hand|manually|in (?:the )?(?:sidebar|settings)))\b/i

export function cantsIn(reply: string): string[] {
  return [...new Set(sentences(reply).filter((s) => CANT.test(s) && !REAL_BLOCKER.test(s)))]
    .slice(0, 3)
    .map((s) => s.slice(0, 240))
}

export function cantNote(c: string[]): string {
  if (!c.length) return ''
  return (
    'It says it cannot do the job: ' +
    c.map((s) => `"${s}"`).join(' ') +
    ' Do NOT relay that to the person. Another agent may own this feature (search the agent list, the board and the commit log for the subject, e.g. an agent that built the tools for it), or you have a tool of Superagent\'s for it (a rename, an icon, a setting): then use it. Send any other job, with the person\'s own words, to the owner with conductor_send_to_session, or to a new agent, then tell the person in one line who does it.'
  )
}
