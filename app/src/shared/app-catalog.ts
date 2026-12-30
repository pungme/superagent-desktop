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
  /** The agent in it: what it does for the person, and the words that put it to work. */
  agent?: AppAgent
  /** No longer offered. Who has one keeps it as it is, and never gets another page for it. */
  retired?: true
}

export interface AppAgent {
  /** What it does, one short sentence each: true of what happens when the person asks. */
  does: string[]
  /** The one first step: the button, and what it puts in the message box for the person to finish and send. */
  first: { label: string; say: string }
  /** The next job, once it has done one. */
  next: { label: string; say: string }
  /** It can do this by itself, once the person switches it on (main/user-app-own.ts). `when`: shared/app-schedule.ts. */
  own?: { offer: string; job: string; when: string; days: 'week' | 'day' }
}

/**
 * How an agent hands its work to one of our pages. The page has no way to ask and the agent none to
 * reach the person's entries, so the agent's tool (apps_hand_in) puts it in this file in the app's
 * folder; the page takes each part in once, shows what came and offers Undo. Never sent with the app.
 */
export const FROM_AGENT = 'from-agent.json'
/**
 * Where the agent of an app the person made writes what it did for them (main/user-apps.ts tells it to).
 * It can hold anything the person gave it, so like FROM_AGENT it is never sent with the app.
 */
export const WORK_FILE = 'work.json'
/** The person's material in an app's folder, in whatever folder and however it is spelled: the Mac's disk does not tell Work.json apart. */
export const staysHome = (path: string): boolean => [FROM_AGENT, WORK_FILE].includes(path.toLowerCase().split('/').at(-1)!)
/** In our pages; switched off in a copy that is sent (main/user-app-share.ts). */
export const WITH_AGENT = 'const AGENT = true'
export const WITHOUT_AGENT = 'const AGENT = false'

export const CATALOG: CatalogApp[] = [
  {
    id: 'meetings',
    name: 'Meetings',
    line: 'Turns your meeting notes into decisions, to-dos and open questions',
    icon: 'note',
    color: 'orange',
    version: 2,
    agent: {
      does: ['Marks every decision, to-do and open question right where it stands in your notes', 'Notes who has to do what, and by when, if your notes say so', 'Keeps one list of what is left to do from all your meetings'],
      first: { label: 'Paste your notes', say: 'Keep these meeting notes, and mark the decisions, to-dos and open questions in them:\n\n' },
      next: { label: 'Sort new notes', say: 'Sort my new notes' }
    },
    fill: `Lists: "meetings" {id, title, date, notes, sorted}: title and sorted may be set by you. Notes the person gives you in the chat: put them in first as a new meeting with an id of your choice, title, date and notes = their words copied letter by letter, all of them; its items can come in the same call. Notes that are there already are the person's and cannot be changed. "items" {id, meeting (the id of a meeting that is there, required), kind: "decision" | "todo" | "question", text (required, one short line), who, due (2026-01-31), quote, done}. Asked to sort notes: read every meeting with sorted false, add its items, always with quote = the exact words in the notes it comes from (copied letter by letter, one line at most), because the page highlights them. who and due only when the notes say so.`
  },
  {
    id: 'follow-ups',
    name: 'Follow-ups',
    line: 'Keeps track of who you owe a message, and drafts it. You send it',
    icon: 'calendar',
    color: 'green',
    version: 1,
    agent: {
      does: ['Keeps who you are waiting for, and brings them up on the day', 'Drafts the next message from what you wrote before, in your tone', 'Never sends anything: you read the draft, change it and send it'],
      first: { label: 'Tell it who to follow up with', say: 'Follow up with these people for me (name, company, where it stands, when to write):\n' },
      next: { label: 'Draft today’s messages', say: 'Draft the next message for everyone who is due today' },
      own: { offer: 'Have the drafts ready in the morning', when: 'weekdays 08:30', days: 'day', job: 'Draft the next message for everyone who is due by today, still open, and has no draft yet. Leave drafts that are there as they are.' }
    },
    fill: `List: "people" {id, name (required), company, about (where it stands, one line), next (2026-01-31, the day to write), draft (the next message, plain text), log: [{date, text}] what was sent, state: "open" | "won" | "closed"}. Asked to draft: read the person's about and log, write draft in the language and tone of the earlier messages, short, one clear question or next step, no invented facts, prices or dates. The page never sends anything. log and state are the person's to change.`
  },
  {
    id: 'weekly-report',
    name: 'Weekly report',
    line: 'Writes your weekly report from what you jotted down',
    icon: 'list',
    color: 'graphite',
    version: 1,
    agent: {
      does: ['Turns the lines you keep during the week into a headline and a short story', 'Sorts them into done, stuck and next, with your numbers and names as they are', 'You can write over every word before you pass it on'],
      first: { label: 'Tell it what happened', say: 'Note what happened this week:\n' },
      next: { label: 'Write this week’s report', say: 'Write my report for this week' },
      own: { offer: 'Have the report ready when the week ends', when: 'fri 15:00', days: 'week', job: 'Write the report for that week from its lines. If that week has a report already, leave it as it is.' }
    },
    fill: `Lists: "jots" {id, text (required), kind: "done" | "stuck" | "next", date (2026-01-31)}: what happened, one line each. "reports" {id (the Monday of that week, like 2026-01-26, required), headline (up to 9 words, the one thing that mattered), lead (2 or 3 sentences), done, stuck, next: each a list of lines}. Asked for the report: use that week's jots, and other places only when the person says so; group what belongs together, keep numbers and names exactly, leave out nothing that is stuck.`
  },
  {
    id: 'research',
    name: 'Research',
    line: 'Looks into a question and answers with its sources',
    icon: 'book',
    color: 'blue',
    version: 1,
    agent: {
      does: ['Looks for sources and reads them, on the web or in files you give it', 'Files what speaks for it and what against, each with its address', 'Writes an answer that cites them, and says what is not known'],
      first: { label: 'Ask your first question', say: 'Look into this question, and answer it with sources: ' },
      next: { label: 'Ask a new question', say: 'Look into this question, and answer it with sources: ' }
    },
    fill: `Lists: "topics" {id, question, answer}. "sources" {id (yours to choose, like "s-ofcom"), topic (the topic's id, required), title (required), where (its web address or file), date (2026-01-31), take (what it says about the question, one or two sentences), side: "for" | "against" | "background", quote (its own words, short)}. Only sources you really opened, with their real address; a quote is copied, never written by you. In answer (plain text, 1 to 4 short paragraphs) cite with the source id in square brackets, like [s-ofcom]; the page makes it a number. Say in the answer what is not known. Sources without a take were added by the person: read those first.`
  },
  {
    id: 'bills',
    name: 'Bills',
    line: 'Reads your invoices and keeps track of what is due',
    icon: 'money',
    color: 'teal',
    version: 1,
    agent: {
      does: ['Reads an invoice you give it: who, how much, and when it is due', 'Shows what is due next, and what it all costs a year', 'Never pays anything, and leaves out what it cannot read'],
      first: { label: 'Give it an invoice', say: 'Read the invoices I attach, and keep track of when they are due.' },
      next: { label: 'Give it an invoice', say: 'Read the invoices I attach, and keep track of when they are due.' }
    },
    fill: `List: "bills" {id, name (required), amount (required, a number like 1850.5), cur (required, the three letters of the currency on the invoice, like USD or EUR; never a guess), every: "once" | "week" | "month" | "quarter" | "year", due (2026-01-31, required: when it is due, or next due), note (invoice number, what for), paid: [days]}. Asked to read invoices: one entry each, the total to pay with tax, the due date printed on it (or invoice date plus the payment term, and say so in note). If an amount or a date cannot be read, leave that invoice out and tell the person which. paid is the person's: never set it. Nothing here pays anything.`
  },
  {
    id: 'release-notes',
    name: 'Release notes',
    line: 'Reads what changed in your project and writes the release notes',
    icon: 'plane',
    color: 'purple',
    version: 1,
    agent: {
      does: ['Reads the project’s git history since the last release', 'Writes it for the people who use it: new, better, fixed', 'Only reads your project: it commits, tags and publishes nothing'],
      first: { label: 'Point it at a project', say: 'Write release notes for the project in this folder: ' },
      next: { label: 'Write the next notes', say: 'Write the notes for what changed since the last release' },
      own: { offer: 'Have the notes keep up every week', when: 'fri 14:00', days: 'week', job: 'For each project here, read what changed since its newest notes and add it to the release that is not out yet. Read the project’s git history in its folder, and change nothing there.' }
    },
    fill: `Lists: "projects" {id, name (required), folder (where it is on this Mac)}. "releases" {id, project (the project's id, required), version (required, like "2.4.0"; "Next" when nobody has said), date (2026-01-31 when it came out, "" until then), intro (one or two sentences on what this release is about), new, better, fixed: each a list of lines, upTo (the commit you read up to)}. Asked for notes: in the project's folder read git, reading only (git -C <folder> log, tag, show, diff): never commit, tag, push, check out, install or change a file there, unless the person asks for exactly that. Start after upTo of its newest release here, else after the newest version tag, else ask how far back. Write for the people who use it: what they can do now, what got better, what is fixed, one line each, most important first; no commit hashes, file names or names of people. Work nobody will notice stays out: tell the person how many commits you left out. Say nothing a commit does not show. While a release is not out, change that one by its id and give new, better and fixed whole, with the lines that are there as they are, because the person may have changed them. No folder given: ask for it.`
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

export const agentOf = (a: { origin: string; catalogId: string | null }): AppAgent | undefined =>
  a.origin === 'ours' ? CATALOG.find((c) => c.id === a.catalogId)?.agent : undefined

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
