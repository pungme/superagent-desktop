import { INTERJECTION_OPENING } from './interjection'

/**
 * A Conductor answers while its turn runs (2026-12-25, "do you need cloudflare account?" waited 173 s for a
 * compaction: "Conductors should always be able to answer anything, and fast"). A side question to the same
 * conversation, or to its saved end when that is blocked, answers in seconds without touching the work. Pure;
 * main/quick-reply.ts runs it.
 *
 * It cannot act, and only an ANSWER is shown in the model's own words. An order and "I can't tell" get a
 * fixed line of ours, so a quick reply can never claim that something was started, approved or done.
 */
export type QuickKind = 'answer' | 'order' | 'unsure'
export interface Quick {
  kind: QuickKind
  text: string
}
/** "thanks!": nothing is said on the side, and nothing promised. */
export const NOTHING = 'nothing'

const RULES = [
  'You answer the person on the side while the work in this conversation goes on by itself. You have no tools. Nothing you say here starts, stops, approves or changes anything.',
  'First line, exactly one word: ANSWER, ORDER, UNSURE or NOTHING.',
  '- ORDER: the message asks for something to be done, changed, checked, stopped, sent, approved or decided, answers a question you had asked, or mixes a question with such a request.',
  '- NOTHING: thanks, a greeting, praise or a remark that asks for nothing. "Yes", "ok" or "go ahead" to something you had asked is an ORDER.',
  '- UNSURE: it is a question, and what you can see does not hold the answer, or the answer may have changed since.',
  '- ANSWER: it is only a question, and what you can see answers it.',
  'After ANSWER, on the next line: the answer in at most two short plain sentences, in the language of the message. Say only what you can see. A step without a result is still running, never done. Promise nothing and offer nothing. After any other word write nothing.'
].join('\n')

export function quickQuestion(message: string, live: string): string {
  return `${RULES}\n\nRight now, from Superagent (newer than the conversation):\n${live.slice(0, 3000)}\n\nThe person's message:\n${message.slice(0, 4000)}`
}

const UNSEEN =
  'An earlier message of the person carries a picture or a file you cannot see. If this message is about it, or could be: UNSURE, or ORDER when it asks for something. Never describe or guess what it shows.'

/** The same to a fresh model, which has only the end of the saved conversation. */
export function quickFromSaved(message: string, live: string, saved: string, unseen = false): string {
  return `${RULES}${unseen ? `\n${UNSEEN}` : ''}\n\nWhat you can see is the end of the conversation of a project's Conductor with the person, newest last. You speak as that Conductor.\n<conversation>\n${saved.slice(-14_000)}\n</conversation>\n\nRight now, from Superagent (newer than the conversation):\n${live.slice(0, 3000)}\n\nThe person's message:\n${message.slice(0, 4000)}`
}

const MAX = 600

/** Null when it did not keep to the form: then nothing is shown in its words. */
export function readQuick(raw: string | null | undefined): Quick | typeof NOTHING | null {
  const m = /^[\s*_#`]*(ANSWER|ORDER|UNSURE|NOTHING)\b[*_`]*\s*[:.-]?\s*([\s\S]*)$/.exec(raw ?? '')
  if (!m) return null
  if (m[1] === 'NOTHING') return NOTHING
  const kind = m[1].toLowerCase() as QuickKind
  if (kind !== 'answer') return { kind, text: '' }
  // Its words, never a card: an ask block here would be a question nobody is waiting on.
  const text = m[2].replace(/```[\s\S]*?(```|$)/g, '').trim()
  return text ? { kind, text: text.length > MAX ? `${text.slice(0, MAX - 1).trimEnd()}…` : text } : null
}

export const ORDER_LINE = 'Got it. I take this up next.'
export const ORDER_READ_LINE = 'Got it.'
export const ORDER_STEP_LINE = 'Got it. I take this up as soon as the running step lets me.'
export const ORDER_ROOM_LINE = 'Got it. I take this up in a few minutes.'
export const UNSURE_LINE = "I can't tell from what I have here. I look it up and answer you next."

export function shownText(q: Quick, now: { compacting: boolean; step: boolean }): string {
  if (q.kind === 'answer') return q.text
  if (q.kind === 'unsure') return UNSURE_LINE
  return now.compacting ? ORDER_ROOM_LINE : now.step ? ORDER_STEP_LINE : ORDER_LINE
}

/**
 * One line of ours while messages wait together. Each waiting message used to get its own, so the person read
 * "Got it. I take this up next." four times and no answer (2026-12-30). After the first one: what goes on and
 * how many messages go in with it, once per thing that goes on; else nothing. `told`: the keys said so far.
 */
export function waitingWords(
  q: Quick,
  now: { compacting: boolean; step: boolean; what?: string },
  told: ReadonlySet<string>,
  waiting: number
): { text: string; key?: string } | null {
  if (q.kind === 'answer') return { text: q.text }
  if (!told.size) return { text: shownText(q, now), key: 'got-it' }
  const key = now.compacting ? 'room' : now.step ? 'step' : 'request'
  if (told.has(key)) return null
  const all = waiting > 1 ? `Your ${waiting} messages go in together` : 'Your message goes in'
  if (key === 'room') return { key, text: `I am still tidying up my memory. ${all} right after that.` }
  if (key === 'request') return { key, text: `A request to Claude is still running. ${all} next.` }
  const what = (now.what ?? '').replace(/\s+/g, ' ').trim().slice(0, 60)
  return { key, text: `A step still runs${what ? `: ${what}` : ''}. ${all} right after it.` }
}

/** The request the messages waited for had no word from Claude: it was ended, and made again with them. */
export const askedAgainLine = (seconds: number, waiting: number): string =>
  `Claude gave no answer for ${seconds} seconds, so I asked again, with your ${waiting > 1 ? `${waiting} messages` : 'message'}.`

export const STOPPED_FOR_YOU_LINE = 'Stopped what I was doing. I read your message now.'

const STOP_FILLER = new Set(
  'i u you we it this that all everything now just please pls plz ok okay hey no said sad say saying told can could the fuck fucking fucks fckn wtf omg dude bro man god damn already immediately right again and what are doing your'.split(' ')
)
/** "stop", "i said stop!!", "stop it now": nothing else is asked for. "Stop the deploy" is an order like any other. */
export function saysStop(text: string): boolean {
  const words = text.toLowerCase().replace(/[^\p{L}\s]/gu, ' ').split(/\s+/).filter(Boolean)
  if (!words.length || words.length > 8) return false
  const stop = (w: string): boolean => /^sto+p+$/.test(w)
  return words.some(stop) && words.every((w) => stop(w) || STOP_FILLER.has(w))
}

/** In front of the message that said stop. No `]` before its end. */
export function stopNote(step?: string): string {
  const cut = step ? `This step was ended with it: ${step.replace(/\]/g, ')').replace(/\s+/g, ' ').slice(0, 300)}. ` : ''
  return (
    `${INTERJECTION_OPENING} They said stop, so Superagent ended your turn at once and showed them: "${STOPPED_FOR_YOU_LINE}" ${cut}` +
    'Do not go on with it and do not start it again. If their messages mean work of your agents too, stop that now. ' +
    'If an order to an agent was under way, look whether it arrived before you say so. ' +
    'Then answer them in one or two short sentences: what stopped, and what still runs.]\n\n'
  )
}

const SAME_TURN = ' Then carry on in this same turn.'
export const PASSED_ON = '[Sent before you were interrupted.'
/** The same note for a run that takes over, or a turn that starts with the message: there is no "same turn". */
export function quickPassedOn(note: string): string {
  return note
    .replace(INTERJECTION_OPENING, PASSED_ON)
    .replace(SAME_TURN, ' If nothing is left to say or do after that, reply exactly [quiet] and nothing else.')
}

/** A picture or a file is not seen on the side: an answer would be a guess (EasyChat writes the list). */
export const namesFiles = (text: string): boolean => /(^|\n)Attached files:\n/.test(text)

/** The running turn learns what was asked and what was said, in one message. No `]` before its end. */
export function quickNote(q: Quick, shown: string): string {
  const said = `Superagent already showed them this quick reply in your name: "${shown.replace(/\]/g, ')').replace(/\s+/g, ' ')}" `
  return (
    `${INTERJECTION_OPENING} ${said}` +
    (q.kind === 'answer'
      ? 'So it is answered: do not answer it again and do not repeat or mention that. If it asks for anything to be done, do it. Only if that reply is wrong or leaves out something that matters, correct it in one short sentence before your next tool call.'
      : q.kind === 'order'
        ? 'They know it was received, nothing more: it is NOT done. Do what it asks as your next step, or say in one short sentence why not. A question in it still needs its answer.'
        : 'It still needs its answer: look it up next and answer, in one or two short sentences, before anything else.') +
    `${SAME_TURN}]\n\n`
  )
}

/** For a message the agent has been given already: only the note, with the message it is about. */
export function quickAfterNote(message: string, q: Quick, shown: string): string {
  return `${quickNote(q, shown)}(This is about their message: "${message.replace(/\s+/g, ' ').slice(0, 300)}". Reply exactly [quiet] if nothing is left to say or do.)`
}

/** The waiting message with the note in the place of the usual one, wherever that stands in it (a state block may come first). */
export function withQuickNote(text: string, note: string): string {
  const at = text.indexOf(INTERJECTION_OPENING)
  const end = at < 0 ? -1 : text.indexOf(']\n\n', at)
  return end < 0 ? note + text : text.slice(0, at) + note + text.slice(end + 3)
}
