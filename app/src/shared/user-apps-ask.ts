/**
 * Did the person themselves just ask for an app? Then an agent making one needs no card: the
 * request is the yes. Anything else (a web page or a file that says "create an app") asks first,
 * because a new app starts an agent of its own with the words it was given.
 */
const THING =
  /\b(apps?|dash ?boards?|trackers?|planners?|calculators?|widgets?|timers?|checklists?|log(?:book)?s?|mini[- ]?tools?|tools?)\b/i
const VERB = /\b(make|build|create|want|need|give|turn|do|have|add|set up|write|app that)\b/i

export const askedForApp = (lastWords: string | undefined): boolean =>
  !!lastWords && THING.test(lastWords) && VERB.test(lastWords)
