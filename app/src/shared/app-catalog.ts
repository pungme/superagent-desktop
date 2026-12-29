/**
 * The apps we ship, for the Apps page. The small ones are a page in main/catalog/, copied into the
 * person's own apps when added (main/user-app-catalog.ts); raise `version` when a page changes and
 * copies nobody edited follow. "Builds" is a feature of a project, shown here to explain and hide it.
 */
import type { AppColor, AppIcon } from './user-apps'

export interface CatalogApp {
  id: string
  name: string
  line: string
  icon: AppIcon
  color: AppColor
  version: number
  /** Its agent does part of the work: what it is told about putting things in (main/user-apps.ts). */
  fill?: string
  /** No longer offered. Who has one keeps it as it is, and never gets another page for it. */
  retired?: true
}

/**
 * How an agent hands its work to one of our pages. The page has no way to ask and the agent none to
 * reach the person's entries, so the agent's tool (apps_hand_in) puts it in this file in the app's
 * folder; the page takes each part in once, shows what came and offers Undo. Never sent with the app.
 */
export const FROM_AGENT = 'from-agent.json'
/** In our pages; switched off in a copy that is sent (main/user-app-share.ts). */
export const WITH_AGENT = 'const AGENT = true'
export const WITHOUT_AGENT = 'const AGENT = false'

export const CATALOG: CatalogApp[] = [
  {
    id: 'meetings',
    name: 'Meetings',
    line: 'Paste your notes, then ask your agent to mark decisions, to-dos and questions',
    icon: 'note',
    color: 'orange',
    version: 1,
    fill: `Lists: "meetings" {id, title, date, notes, sorted}: title and sorted may be set by you, notes are the person's. "items" {id, meeting (the id of a meeting that is there, required), kind: "decision" | "todo" | "question", text (required, one short line), who, due (2026-01-31), quote, done}. Asked to sort notes: read every meeting with sorted false, add its items, always with quote = the exact words in the notes it comes from (copied letter by letter, one line at most), because the page highlights them. who and due only when the notes say so.`
  },
  {
    id: 'follow-ups',
    name: 'Follow-ups',
    line: 'Who to write to today. Ask your agent to draft the next message',
    icon: 'calendar',
    color: 'green',
    version: 1,
    fill: `List: "people" {id, name (required), company, about (where it stands, one line), next (2026-01-31, the day to write), draft (the next message, plain text), log: [{date, text}] what was sent, state: "open" | "won" | "closed"}. Asked to draft: read the person's about and log, write draft in the language and tone of the earlier messages, short, one clear question or next step, no invented facts, prices or dates. The page never sends anything. log and state are the person's to change.`
  },
  {
    id: 'weekly-report',
    name: 'Weekly report',
    line: 'Jot down what happened, then ask your agent for the week’s report',
    icon: 'list',
    color: 'graphite',
    version: 1,
    fill: `Lists: "jots" {id, text (required), kind: "done" | "stuck" | "next", date (2026-01-31)}: what happened, one line each. "reports" {id (the Monday of that week, like 2026-01-26, required), headline (up to 9 words, the one thing that mattered), lead (2 or 3 sentences), done, stuck, next: each a list of lines}. Asked for the report: use that week's jots, and other places only when the person says so; group what belongs together, keep numbers and names exactly, leave out nothing that is stuck.`
  },
  {
    id: 'research',
    name: 'Research',
    line: 'Ask your agent to look into a question: sources, and an answer that cites them',
    icon: 'book',
    color: 'blue',
    version: 1,
    fill: `Lists: "topics" {id, question, answer}. "sources" {id (yours to choose, like "s-ofcom"), topic (the topic's id, required), title (required), where (its web address or file), date (2026-01-31), take (what it says about the question, one or two sentences), side: "for" | "against" | "background", quote (its own words, short)}. Only sources you really opened, with their real address; a quote is copied, never written by you. In answer (plain text, 1 to 4 short paragraphs) cite with the source id in square brackets, like [s-ofcom]; the page makes it a number. Say in the answer what is not known. Sources without a take were added by the person: read those first.`
  },
  {
    id: 'bills',
    name: 'Bills',
    line: 'What is due, and what it costs a year. Your agent reads invoices when you ask',
    icon: 'money',
    color: 'teal',
    version: 1,
    fill: `List: "bills" {id, name (required), amount (required, a number like 1850.5), cur (required, the three letters of the currency on the invoice, like USD or EUR; never a guess), every: "once" | "week" | "month" | "quarter" | "year", due (2026-01-31, required: when it is due, or next due), note (invoice number, what for), paid: [days]}. Asked to read invoices: one entry each, the total to pay with tax, the due date printed on it (or invoice date plus the payment term, and say so in note). If an amount or a date cannot be read, leave that invoice out and tell the person which. paid is the person's: never set it. Nothing here pays anything.`
  },

  // The first five, for home. Not offered any more; the copies people have stay exactly as they are.
  { id: 'freezer', name: 'Freezer', line: 'What’s in the freezer, and what to use up first', icon: 'food', color: 'blue', version: 1, retired: true },
  { id: 'reading-list', name: 'Reading list', line: 'Books to read, reading and finished', icon: 'book', color: 'orange', version: 1, retired: true },
  { id: 'workout-log', name: 'Workout log', line: 'Sets and weights, and how each exercise is going', icon: 'run', color: 'red', version: 1, retired: true },
  { id: 'birthdays', name: 'Birthdays', line: 'Whose birthday is next, and how old they turn', icon: 'gift', color: 'pink', version: 1, retired: true },
  { id: 'habits', name: 'Habits', line: 'One tick a day for the things you want to keep up', icon: 'check', color: 'green', version: 1, retired: true }
]
/** What the Apps page and the agents' tool offer. */
export const OFFERED = CATALOG.filter((c) => !c.retired)

/** Its chat is for asking, not only for changing the page. */
export const doneByAgent = (a: { origin: string; catalogId: string | null }): boolean =>
  a.origin === 'ours' && !!CATALOG.find((c) => c.id === a.catalogId)?.fill

/** What every small app may touch, said before it is added (main/user-app-view.ts holds it to this). */
export const APP_TOUCHES =
  'Only what you type into it and what its agent puts there. The app itself can’t go online, and it can’t see your files, mail or projects.'

export const BUILDS = {
  name: 'Builds',
  line: 'What’s out, and what waits to ship',
  touches:
    'It reads the release history of your projects, from git and GitHub. It can’t release or change anything.'
}

/** The window's own switch for hiding Builds (localStorage). */
export const BUILDS_HIDDEN_KEY = 'apps.buildsHidden'
