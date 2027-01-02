/**
 * Is a message of the person nothing but a plain order (or a plain yes)? The list says what IS one, not what
 * is not (2027-01-02: two rounds of adding forbidden words each left sentences through: "Merge #102. Only
 * when I say so.", "merge #102 is off", "Anna will merge #102"). The whole message has to be used up by the
 * phrases below; one word they do not know and it is no plain order, so the person is asked. Add a phrase
 * only when it can limit nothing, wherever it stands.
 */
import { agentsIn } from './answered-by'

/** A plain order is short. Longer: not looked at. */
const MAX = 600

// Agents are `@u` (the one asked about) and `@o` (any other) by the time these are read, all in lower case.
const SEP = String.raw`(?: ?(?:,|&|\+|\/|and\b|und\b)){0,2} ?`
const KIND = String.raw`(?:(?:the )?(?:agents?|tickets?|sessions?) )?`
const LIST = String.raw`${KIND}@[uo](?:${SEP}@[uo])*`
/** Others only: "hold #103 and #102" is not about others only. */
const OTHERS = String.raw`${KIND}@o(?:${SEP}@o)*(?!${SEP}@)`
const IT = String.raw`(?:(?:all|both) of )?(?:it|this|that|them|these|those|everything|all|both|es|das|alles|beide)(?: (?:all|both|one|ones|two))?`
const THINGS = String.raw`(?:the|this|these|those|your|its|all|all the) (?:changes|commits|work|branch|branches|agents?|sessions?)`
const MAIN = String.raw`(?:into|to|onto|on|in|nach|auf) (?:the |den |die )?(?:main|master)(?: branch| line)?`
const ORDER = String.raw`(?:(?:squash|rebase|close|release) and )?(?:merge|land)(?: and (?:close|release|ship|deploy|push|land))*(?: (?:${LIST}|${IT}|${THINGS}))?(?: ${MAIN})?|push (?:${LIST}|${IT}|${THINGS}) ${MAIN}|(?:release|ship) ${LIST}`
const TELL = String.raw`(?:(?:tell|ping|notify|message|text|update) (?:me|us)|let (?:me|us) know|report back|(?:sag|gib) (?:mir |kurz )?bescheid)`
const WHO = String.raw`(?:it|that|this|they|all|everything|you|@[uo])`
const DONE = String.raw`(?:done|merged|finished|landed|in|live|through|complete)`
const FAILS = String.raw`(?:fails|failed|breaks|broke|goes wrong|went wrong)`
const WHEN = String.raw`(?:(?:when|once|as soon as) (?:${WHO}(?:'s|'re)? )?(?:(?:is|are|has|have|been|all) ){0,3}${DONE}|if (?:it|that|this|something|anything) ${FAILS}|afterwards?|after that|danach|how it went|what happened)`
/** What follows ends a remark: "great, merge it" is praise, "great merge" is a noun. */
const ENDS = String.raw`(?= ?(?:[.,!;:–—-]|and\b|und\b|$))`

interface Phrase {
  re: RegExp
  /** Counts only after the order ("then close it", "and tell me when it is done"), or only before it. */
  side?: 'after' | 'before'
  order?: true
  asks?: true
  /** An order of its own beside the merge ("hold #103"). */
  other?: true
}
/** A phrase, as a whole: nothing of a longer word. */
const phrase = (body: string, more: Omit<Phrase, 're'> = {}): Phrase => ({
  re: new RegExp(String.raw`(?:${body})(?![\p{L}\p{N}_'@#-])`, 'uy'),
  ...more
})
const PHRASES: Phrase[] = [
  phrase(ORDER, { order: true }),
  // Harmless anywhere.
  phrase(
    String.raw`please do|please|pls|plz|ok|okay|yes|yep|yeah|yup|sure|go ahead|go for it|go|do it|ship it|send it|proceed|approved?|confirm(?:ed)?|thanks|thank you|thx|cheers|hey|hi|right now|right away|now|immediately|asap|as soon as possible|at once|when(?:ever)? you can|when you have (?:time|a minute|a moment)|when possible|already|just|also|too|once again|once more|again|don't wait|stop asking(?: me)?|(?:don't|do not) ask(?: me)?(?: again)?|lgtm|bitte|danke|jetzt|sofort|ja|jo|jep|klar|einfach|auch|nochmal|mach es|mach das|so schnell wie möglich`
  ),
  phrase(String.raw`(?:and|und|&)(?= ?[^ .,!;:–—-])`),
  phrase(String.raw`(?<!@[uo] )(?:looks good(?: to me)?|all good|passt|sieht gut aus)`),
  phrase(String.raw`(?:great|good|perfect|nice|cool|super|alright|gut)${ENDS}`),
  phrase(String.raw`(?:i want you to|i'd like you to|you can|you may|feel free to|let's)(?= (?:(?:now|just|please|go ahead and) )*(?:merge|land|push|release|close)\b)`),
  phrase(String.raw`(?:can|could) you`, { asks: true }),
  // Before the order: why it may go.
  phrase(
    String.raw`(?:(?:the |all )?(?:tests|checks) (?:pass|passed|are green)|(?:the )?ci (?:is green|passed|passes)|i(?:'ve| have)? (?:checked|tested|reviewed|looked at|read) (?:it|this|that|them|@u)|(?:(?:it|this|that|@u) is|it's|that's) (?:ready|good|fine|done)|(?:it|this|that|@u) looks good(?: to me)?)${ENDS}`,
    { side: 'before' }
  ),
  // "#102: merge it"; also the answer "yes, #102".
  phrase(String.raw`${KIND}@u`),
  // Other orders beside it. "Close #103, then merge #102" makes one wait for the other: no plain order.
  phrase(String.raw`(?<!@[uo] )(?:close|archive|schließe?)(?: (?:${LIST}|${IT}|(?:the |this |that )?(?:agent|chat|session)s?))?`, { side: 'after', other: true }),
  phrase(String.raw`(?<!@[uo] )close ${OTHERS}`, { other: true }),
  phrase(String.raw`(?<!@[uo] )(?:start|stop|hold|hold off on|pause|resume|continue with|wait with|keep|leave|(?:don't|do not) (?:merge|land|close|release|touch|start)) ${OTHERS}(?: open| alone| running)?`, { other: true }),
  phrase(String.raw`(?:but )?(?:not|except(?: for)?|instead of|nicht|außer|statt) ${OTHERS}`),
  phrase(String.raw`(?<!@[uo] )(?:release|ship|deploy) ${IT}`, { side: 'after' }),
  // "Merge #102 first", not "merge #102, stop #103 first".
  phrase('(?<=(?:@u|it|this|that) )first', { side: 'after' }),
  // Only before what comes next: "merge #102 afterwards" can mean "not yet".
  phrase(
    String.raw`(?:then|dann|afterwards)(?= (?:(?:please|just|also|bitte) )?(?:close|archive|schließe?|merge|land|release|ship|deploy|cut|publish|start|stop|hold|pause|resume|continue|carry on|go on|move on|wait|keep|leave|tell|let|ping|notify|message|text|update|report|sag|gib|don't|do not)(?![\p{L}\p{N}_'-]))`,
    { side: 'after' }
  ),
  phrase(MAIN, { side: 'after' }),
  phrase(String.raw`(?<!@[uo] )(?:continue with|start|go on with|move on to) the next(?: one| agent| ticket)?|continue|carry on`, { side: 'after' }),
  phrase(String.raw`(?:cut|release|ship|publish) (?:a |the |another )?(?:new |next )?(?:beta|release|version|build)(?:[ .]\d{1,4}(?:\.\d{1,4}){0,3})?`, { side: 'after', other: true }),
  phrase(String.raw`${TELL}(?: ${WHEN})?`, { side: 'after' })
]
const BETWEEN = /(?:[ .,!;:–—-]|\p{Extended_Pictographic}(?<=[👍👌🙏🚀🎉✅])[\u{1F3FB}-\u{1F3FF}\uFE0F]?)+/uy

/** The words as the phrases read them: lower case, names as `@u` / `@o`, a new line as a stop. */
function readable(words: string, isOurs: (agent: string) => boolean): string {
  let text = words.replace(/@/g, '§')
  const names = agentsIn(text).sort((a, b) => b.length - a.length)
  for (const n of names) text = text.replace(new RegExp(String.raw`(?<![\w-])${n}(?![\w-])`, 'g'), isOurs(n) ? '@u' : '@o')
  return text
    .toLowerCase()
    .replace(/[‘’]/g, "'")
    .replace(/\bdont\b/g, "don't")
    .trim()
    .replace(/\s*\n\s*/g, ' ; ')
    .replace(/\s+/g, ' ')
}

const MERGE_QUESTION = new RegExp(
  String.raw`^(?:(?:shall|should|can|may) i |(?:do you )?want me to |(?:is it )?ok(?:ay)? to )?(?:(?:now|please) )?(?:${ORDER})(?: now)?(?: and close (?:it|them|@[uo]|the agents?))?(?: \(\d+ commits?\))?\?$`,
  'u'
)

/**
 * Is a question, whole, nothing but "shall I merge it?" ("Merge #102 into main (3 commits)?")? Only then is a yes
 * to it a go: "Is it risky to merge #102?" and "Should Anna merge #102?" hold the same words (2027-01-02).
 */
export function isMergeQuestion(question: string, isOurs: (agent: string) => boolean): boolean {
  return question.length <= MAX && MERGE_QUESTION.test(readable(question, isOurs))
}

const UNDER_WAY = new RegExp(
  String.raw`^(?:(?:on it|ok|okay|sure|will do|got it|understood|right away|now|alles klar|mach ich|(?:i am |i'm )?(?:merging|landing) (?:it|@u)(?: now)?(?: ${MAIN})?(?: now)?)(?:[ .,!;:–—-]+|$))+$`,
  'u'
)

/** Words of the Conductor that say nothing but "it is being done": "On it, merging #102 now." */
export const isUnderWay = (said: string, isOurs: (agent: string) => boolean): boolean =>
  said.length <= MAX && UNDER_WAY.test(readable(said, isOurs))

const STATE = String.raw`(?:ready|done|finished|merged|landed|in|live|green|red|closed|released|open|running|working|waiting|blocked|stuck|paused|stopped|on hold|in review|up to date|fertig|bereit)`
/** One whole sentence that only reports on other agents: "#103 is ready.", "Merged #103 into main.", "I will hold #103 until Anna has looked." */
const OTHERS_ONLY = new RegExp(
  String.raw`^(?:${OTHERS}(?: (?:is|are|was|were|has been|have been|ist|sind)(?: (?:already|now|still|not|not yet|also|all))* ${STATE}(?: ${MAIN})?| (?:asks?|has a question|have questions|fragt))|(?:(?:i|we) (?:have |just |have just )?|i've )?(?:merged|landed|closed|released|stopped|started|paused) ${OTHERS}(?: ${MAIN})?|(?:(?:i|we) (?:will |am |are )?|i'll |i'm )?(?:hold|holding) ${OTHERS}(?: for now)?(?: (?:until|till) \p{L}+ (?:has|have) (?:looked|answered|finished|checked it|reviewed it|approved it))?)[ .!:]*$`,
  'u'
)

/** Does a sentence of the Conductor speak of other agents only, and say nothing that puts this one behind them? Else it may ("only #103", "#103 first"). */
export function isAboutOthers(said: string, isOurs: (agent: string) => boolean): boolean {
  if (said.length > MAX) return false
  const text = readable(said.replace(/[*_`]|^\s*[-•]\s+/g, ''), isOurs)
  return text.includes('@o') && !text.includes('@u') && (OTHERS_ONLY.test(text) || MERGE_QUESTION.test(text))
}

const NEXT_STEP = new RegExp(String.raw`^(?:then )?(?:i |i will |i'll )?(?:${ORDER})(?: and close (?:it|@o))?[ .!]*$`, 'u')
const DECLINES = /^(?:no|nope|nein|not yet|not now|noch nicht|cancel)[ .!]*$/
/** A commit, a version or a number, each whole: any run with a digit in it let "header-parked-v2" and JSON without spaces through (check of 3fdc1457). */
const REVISION_WORD =
  /^(?:commits?|branch|version|build|main|master|@o|(?=[a-f]*\d)[\da-f]{7,40}|v?\d+(?:\.\d+)*(?:-(?:alpha|beta|rc)\.?\d+)?)$/

/** Word by word, never one pattern over the whole text: "1.2.3.4 1.2.3.4 …" could be cut up in so many ways that it took seconds (check of 0604ef0d). */
function isRevision(text: string): boolean {
  const words = text.split(/[ ,;:()→]+/).flatMap((w) => w.replace(/^\.+|\.+$/g, '') || [])
  return /^[^ .,;:()→]/.test(text) && words.every((w) => REVISION_WORD.test(w))
}

/** "No", "Not yet": nothing but a no. */
export const isPlainNo = (said: string): boolean => DECLINES.test(said.toLowerCase().trim())

/** A short text of another agent's ask block (`scope`, `next`, a button, a hint) that plainly means that agent's merge, a no, or a revision. */
export function isPlainBlockText(said: string, isOurs: (agent: string) => boolean): boolean {
  if (said.length > MAX) return false
  const text = readable(said, isOurs)
  return !text.includes('@u') && (!text || DECLINES.test(text) || isRevision(text) || NEXT_STEP.test(text) || isPlainOrder(said, isOurs, true))
}

/**
 * `isOurs`: whether a name ("#102", "WD-231") is the agent asked about. `yes`: the words answer a question that
 * held the order ("ok, and tell me when it is done"), so nothing has to wait for one in them.
 */
export const isPlainOrder = (words: string, isOurs: (agent: string) => boolean, yes = false): boolean =>
  phrasesIn(words, isOurs, yes) !== null

const THANKS = /^(?:thanks|thank you|thx|cheers|danke|hey|hi|and|und|&|don't wait|stop asking.*|(?:don't|do not) ask.*)$/
const FILLER = /^(?:please|pls|plz|bitte|now|jetzt|just|also|too|auch|einfach)$/

/**
 * May plain words (`isPlainOrder`) agree to what was said before them ("ok", "go ahead", "👍", "please", "continue")?
 * Not when they only thank, or order something of their own ("please hold #103"). "Ok, hold #103" may.
 */
export function mayAgree(words: string, isOurs: (agent: string) => boolean): boolean {
  const said = phrasesIn(words, isOurs, true)
  if (!said?.length) return true
  const own = said.some((x) => x.other)
  return said.some((x) => !x.other && !THANKS.test(x.text) && !(own && FILLER.test(x.text)))
}

/** The phrases that use up the whole message, or null when something is left over. */
function phrasesIn(words: string, isOurs: (agent: string) => boolean, yes: boolean): { text: string; other: boolean }[] | null {
  if (words.length > MAX) return null
  const found: { text: string; other: boolean }[] = []
  const text = readable(words, isOurs)
  // "merge #102 …": trailing off is not a plain order.
  if (/\.\s?\./.test(text)) return null
  let at = 0
  let ordered = false
  let asks = false
  while (at < text.length) {
    BETWEEN.lastIndex = at
    if (BETWEEN.test(text)) {
      at = BETWEEN.lastIndex
      continue
    }
    if (text[at] === '?') {
      // "Can you merge it?" is an order, "merge it?" is a question.
      if (!asks) return null
      asks = false
      at++
      continue
    }
    const hit = PHRASES.find((p) => {
      if (!yes && p.side && (p.side === 'after') !== ordered) return false
      p.re.lastIndex = at
      return p.re.test(text)
    })
    if (!hit) return null
    const said = text.slice(at, hit.re.lastIndex)
    if (hit.order && (said.includes('@u') || !said.includes('@o'))) ordered = true
    if (hit.asks) asks = true
    found.push({ text: said, other: !!hit.other || (!!hit.order && said.includes('@o') && !said.includes('@u')) })
    at = hit.re.lastIndex
  }
  return found
}
