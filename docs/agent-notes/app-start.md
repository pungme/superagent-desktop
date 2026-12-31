# Ready apps start by themselves: the contract of the shared piece (2026-12-30)

What a ready app declares, what it gets for it, and how its agent reports back. Read this before you
build one (Ship check, Inbox, Get my invoices, Meetings, Monday report).

**The rule.** Giving an app the thing starts it: words and Return, a project, a folder, a file, or a
button. Never "Say in the chat: …". The chat beside it is for talking about the result.

**Who may start it.** Only the person's own action in Superagent's panel above the app. The app's page has
no way to start, ask or send anything, and the lock (`user-app-view.ts`, `-guard.ts`, `-lock.ts`) is as it
was. A job is a message in the app's chat, with that chat's agent and that chat's permissions.

## The five states

The panel draws them, for every app the same; a page never draws its own "loading", and nothing is ever only grey bars.

| State | What the person sees | What is true |
|---|---|---|
| Starting | The button says "Starting…", then the job in its own words with Stop | Pressed twice is one job. If it could not start: why, in one line, and what was typed is still there |
| Half way | The step in plain words, the steps before it ticked off, how much is there, the time, Stop; the page fills in | Only counted entries and real steps. No percentage |
| Finished | "Done, 8 bills" and the agent's first sentence, the app's buttons, the box to go on | |
| Failed | One plain line and one button that helps | What came in stays and is counted ("What it found so far is kept: 3 bills") |
| Stopped | "You stopped it." and Start again | The same |

The first screen's main button always does something: with nothing written it opens the picker, or puts the cursor in the box.

## Add an app: four files

| File | What |
|---|---|
| `src/shared/app-catalog.ts` | One entry in `CATALOG` |
| `src/main/catalog/<id>.html` | The result page. `/* shared.css */` and `/* shared.js */` are put in for you |
| `src/renderer/src/assets/app-icons/<id>.svg` | Its icon |
| `src/renderer/src/assets/app-pictures/<id>-light.jpg`, `-dark.jpg` | The store's big picture: show a finished result |

They are found by their name; nothing else has to list them. The smallest one is `example` (the entry in
`app-catalog.ts` and `catalog/example.html`), which only the tests can add.

Flags: `featured: true` puts it first on the store page (one app: Monday report until the new Meetings takes it); `left: true` takes it off the page (who has it keeps it, it
still starts and gets fixes); `retired: true` is the old kind that never changes again.

## What it declares (`agent` in the entry)

```ts
agent: {
  does: ['…', '…', '…'],          // the store's "What it does"
  uses: ['web', 'files', 'projects', 'mail', 'microphone'],  // the store's "What it may use"; only what is true
  never: 'I write drafts. You send.',  // one short promise, in the store and on the first screen
  reads: 'One sentence.',         // what it reads outside the app, and that it changes nothing there
  start: {
    title: 'What happened this week?',      // large on its first screen; without it, the entry's `line`
    many: true,                             // optional: several projects make one job, ticked; the button starts it
    hint: 'What should it look at?',        // in the empty field
    button: 'Count it',
    say: 'Count what is here:',             // told to the agent; the words and paths follow
    choose: ['project', 'folder', 'files', 'pages'], // the picker (pages: web pages kept as projects); dropping works for the same things
    found: { list: 'things', one: 'thing', many: 'things' },   // counted while it works: "4 things"
    open: { list, text, done, button, say, typed }             // optional, below
  },
  actions: [                                // buttons under a result
    { label: 'Count again', say: 'Count it again' },
    { label: 'Save as PDF…', say: 'Save the result as a PDF in this folder:', choose: 'folder' },
    { label: 'Save as PDF…', pdf: true },                      // or Superagent prints the page as it stands, no agent
    { label: 'Open the folder', show: { list: 'things', where: 'file' } }   // no agent either, below
  ],
  follow: 'Ask about these, or say what to change',            // in the follow-up box
  opens: { list: 'things', text: 'name', where: 'where' }      // optional, below
}
```

- **`open`: one entry, one button.** Entries of `list` whose `done` field is still empty get `button` above the
  app ("Fix this" on a problem, "Get it" on a missing invoice). `say` is told with the entry's text and id. The entry
  picked in the page comes first: the page only does `superagent.data.set('picked', id)`. With `typed: true`
  what the person types becomes such an entry at once.
- **`before`** (in `start`): a short text above the month until the first start: what leaves this Mac, what stays (`offer.first`).
- **`open.month`** names the entry's month field: the bar then says "Kestrel Mobile, December".
- **`over: { list, field, is }`**: when the newest entry of `list` says so as the job ends, the bar says that it was stopped, never "Done".
- **`opens`: proof one click away.** The picked entry's `where` (a web address or a file's path) is offered as "Open
  the page" or "Show the file". Nothing else is opened, and the page itself cannot.
- **`open.apart: true`**: the button starts a conversation of its own in the project (Ship check's "Fix this"), not a job here.
- **`tiles: 'release'`**: one press on a project starts it; each says one true line (`lines`, below), with its icon and the button's words.
- **`month: true`** (in `start`): the start is a month and a folder in place of the box: `‹ December 2026 ›`, "Into <folder> Change". `offer` (below) says
  which to begin with. The job gets `say`, then "December 2026" and the folder. Month sums are in `shared/months.ts`: use those, do not write your own.
- **`found.having`**: only entries with this field filled in are counted ("12 invoices", not the ones still missing).
- **`own.days: 'month'`** with `when: 'day-1 08:00'`: by itself once a month (`day-1` to `day-28`).
- **`next`**: the page may set this key (`superagent.data.set('next', 'Write it up')`) to the label of the action that should stand out now. It only orders buttons that are there.
- **`show`: the folder of what was saved.** The newest entry of the list whose file is still there is shown in its folder. Nothing is opened
  or run, and with no file left it says so. The entry must keep the whole path.
- **`fill`** (beside `agent`) tells the agent the lists and their fields, and what it must never do.

## Steps of its own (`main/user-app-steps.ts`)

An app that needs code around the start registers it once, from its own file; the shared start knows no app by name:

```ts
registerAppSteps('your-app', { ready, begin, apart, over, offer, lines })   // each one optional
```

| Step | When | Gives back |
|---|---|---|
| `ready` | Before every start, also "Try again" | nothing, or `{ why }` to stop there in one line; `mail: true` adds "Connect Apple Mail", which goes on by itself once connected |
| `begin` | A new job, after `ready` | its own `what` (the panel's line) and `text` (to the agent), `done` once the agent has it; nothing = the catalog's `say` |
| `over` | `ready` let it through and it still did not start | puts back what `ready` set |
| `apart` | The button of an entry with `open.apart` | the conversation it made; the panel offers to open it |
| `offer` | Whenever the panel is drawn: nothing slow | the month and folder to begin with |
| `lines` | The project buttons on screen | one line per path |

They run only for the person's own action in Superagent's window, only for ours (`origin: 'ours'`), and one that throws reads as
"It could not be started. Try again.". The two smallest examples are in `main/user-app-examples.ts` (`example-month`, `example-lines`),
which only a quiet test copy registers.

## What it gets, with no code of its own

- The field with its mic, the picker (the person's projects by name, any folder, files), dropping.
- **Working:** the step in plain words, the steps before it ticked off, "4 things", the time, and Stop.
- **Finished:** the agent's first sentence, the count, `actions`, the follow-up box, "Start a new one".
- **Cannot go on:** one plain line and one button. Signed out: Sign in. Allowance used up: Use another
  account. Offline, stopped or failed: Try again, with the same job. Cut off while Superagent reconnects by
  itself: it says that, without a moving bar, and Stop still works.

## How its agent reports

Everything goes through `apps_hand_in`; the prompt tells every app's agent so (`main/user-apps.ts`).

- **Results as they come:** `apps_hand_in { say, put: { things: [{ id, … }] } }`, a few at a time and not
  one pile at the end. The same `id` changes an entry. The page takes it in while it is open. What the person changed is theirs.
- **What it is on now:** `doing: "Opening the checkout"`, with a hand-in or alone. Without it the words come from its
  tools ("Reading shop.example", "Searching for “…”").
- **Pictures** go in the app's own folder, small (JPEG, under 200 KB each), and the page shows them by their
  name. The whole app stays under 5 MB, and pages load nothing from the network.

## Asking before something leaves

- **Send mail:** the agent uses `mail_send`, which shows its own card with the mail each time; `mail_draft` only saves a draft.
  An action such as `{ label: 'Send it…', say: 'Send this to … with mail_send' }` starts the job, the card is the yes.
- **Save a file:** an action with `choose: 'folder'`: the person picks the place first, the job gets the path.
- **Anything else that needs a yes** is that chat's usual question. The panel shows "Asks for your permission" and "Answer it".
- Never put a send, a payment or a post into `say` of `start`, nor into `own.job`.

## Tests

`e2e/app-start.spec.ts` shows it all with the example app and a stand-in agent, `e2e/app-steps.spec.ts` the steps, `e2e/ready-apps-pictures.spec.ts`
(READY_SHOTS) an app from first screen to finished and failed. For your app use `begin()` of `e2e/_app-start.ts`:

```ts
const t = await begin('your-app', [{ when: 'words of your say', steps: [[500, 'mcp__cove-browser__apps_hand_in', { say, put }]], say: 'Its last words.' }])
```

The stand-in reads this plan (`FAKE_PLAN`), works through the steps and really hands in. `end: 'auth' | 'limit' | 'net' | 'die'` stops it.
Test at least: the one action starts it once, its results are in the page, and the page is right when it is empty, half
way, finished and failed. No test shows what a real agent does.

## Files

`shared/app-catalog.ts` (the shapes), `shared/app-job.ts` (what the panel says, from the chat's events), `main/user-app-start.ts` (the
start), `main/user-app-steps.ts` (an app's own steps), `renderer/…/AppStart.tsx` (the panel). IPC: `user-apps:start`, `:stop`, `:choose`, `:open-picked`, `:show-folder`, `:pdf`,
`:tiles`. What a page saves reaches the panel by `onAppSaved` (`user-app-view.ts`), at once: nothing polls.
