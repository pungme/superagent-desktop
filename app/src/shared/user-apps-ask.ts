/**
 * Did the person themselves just ask for an app? Then an agent making one needs no card: the
 * request is the yes. Anything else (a web page or a file that says "create an app") asks first,
 * because a new app starts an agent of its own with the words it was given.
 */
const THING =
  '(?:apps?|dash ?boards?|trackers?|planners?|calculators?|widgets?|timers?|checklists?|log ?books?|(?:mini|little|small)[- ]?tools?)'
const ASK = new RegExp(
  // "make me an app that…", "I need a small tracker", "turn this into a dashboard"
  `\\b(?:make|build|create|want|need|give me|turn|set up)\\b[^.!?\\n]{0,60}\\b${THING}\\b`,
  'i'
)

export const askedForApp = (lastWords: string | undefined): boolean =>
  !!lastWords && ASK.test(lastWords)
