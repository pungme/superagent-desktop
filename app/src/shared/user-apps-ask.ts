/**
 * Did the person themselves just ask for a new app, in words that mean nothing else? Then the
 * request is the yes and an agent making it needs no card. Everything else asks first: a new app
 * starts an agent of its own with the words it was given, so a page or a file that says "create an
 * app" must not get one. When in doubt it is a card, which costs the person one press.
 *
 * Only the first sentence counts, and it has to open with the request: "make me a(n) … app",
 * "I need an app …". Not a "don't", not a quote further down, not work on code ("the app", "a timer
 * component", "in the repo").
 */
const THING =
  '(?:apps?|dash ?board|tracker|planner|calculator|widget|timer|checklist|log ?book|(?:mini|little|small)[- ]?tool)'
const HELLO = '(?:(?:hey|hi|hello|ok|okay|so|now|please|pls|superagent|claude)[,!]?\\s+)*'
// What kind of app, in a few words; "an icon for my app" and "a list of apps" ask for something else.
const A =
  "\\s+(?:an?|another|one)\\s+(?:(?!(?:for|of|to|from|in|on|with|about|that|and|or|my|your|our|the|this|an?)\\s)[\\w'-]+\\s+){0,4}?"
// The thing ends the request or is told more about: not "an app icon", "an app store listing".
const END =
  '(?=\\s*$|\\s*[,:;(]|\\s+[-–—]\\s|\\s+(?:for|that|to|which|where|with|from|about|like|please|called|named|showing)\\b)'
const MAKE = `(?:(?:can|could|would|will) you\\s+(?:please\\s+)?)?(?:make|build|create)\\s+(?:me|us)${A}${THING}${END}`
const WANT = `I(?:'d| would)?\\s+(?:want|need|like)${A}app${END}`
const ASK = new RegExp(`^\\s*${HELLO}(?:${MAKE}|${WANT})`, 'i')
const NOT = /\b(?:not|never|without|instead|\w+n['’]t)\b/i
const CODE =
  /\b(?:component|page|screen|header|footer|module|function|class|hook|endpoint|api|repo|repository|codebase|branch|commit|pull request|pr|npm|react|swift|ios|android)\b/i

export function askedForApp(lastWords: string | undefined): boolean {
  if (!lastWords) return false
  const first = lastWords.replace(/’/g, "'").trim().split(/[.!?](?:\s|$)|\n/)[0]
  return ASK.test(first) && !NOT.test(first) && !CODE.test(first)
}
