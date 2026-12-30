# Ready apps start by themselves: the shared piece (2026-12-30)

What a ready app declares, what it gets for it, and how its agent reports back. Read this before you
build one (Ship check, Inbox, Get my invoices, Meetings, Monday report).

**The rule.** Giving an app the thing starts it: words and Return, a project, a folder, a file, or a
button. Never "Say in the chat: …". The chat beside it is for talking about the result.

**Who may start it.** Only the person's own action in Superagent's panel above the app. The app's page has
no way to start, ask or send anything, and the lock (`user-app-view.ts`, `-guard.ts`, `-lock.ts`) is as it
was. A job is a message in the app's chat, with that chat's agent and that chat's permissions.

## Add an app: four files

| File | What |
|---|---|
| `src/shared/app-catalog.ts` | One entry in `CATALOG` |
| `src/main/catalog/<id>.html` | The result page. `/* shared.css */` and `/* shared.js */` are put in for you |
| `src/renderer/src/assets/app-icons/<id>.svg` | Its icon |
| `src/renderer/src/assets/app-pictures/<id>-light.jpg`, `-dark.jpg` | The store's big picture: show a finished result |

They are found by their name; nothing else has to list them. The smallest one is `example` (the entry in
`app-catalog.ts` and `catalog/example.html`), which only the tests can add.

The store also shows three facts beside Get, made from the entry: **Needs** (`uses`), **Never** (`never`), **Kept** (on this Mac).

Flags: `featured: true` puts it first on the store page; `self: true`: Superagent runs it itself and its chat never gets a job (Inbox, `inbox.md`: its reader may have no tools); `left: true` takes it off the page (who has it keeps it, it
still starts and gets fixes); `retired: true` is the old kind that never changes again.

## What it declares (`agent` in the entry)

```ts
agent: {
  does: ['…', '…', '…'],          // the store's "What it does"
  uses: ['web', 'files', 'projects', 'mail', 'microphone'],  // the store's "What it may use"; only what is true
  never: 'I write drafts. You send.',  // one short sentence, in the store and on the first screen
  reads: 'One sentence.',         // what it reads outside the app, and that it changes nothing there
  start: {
    title: 'What happened this week?',      // large on its first screen; without it, the app's `line`
    many: true,                             // optional: several projects make one job, ticked, the button starts it
    hint: 'What should it look at?',        // in the empty field
    button: 'Count it',
    say: 'Count what is here:',             // told to the agent; the words and paths follow
    choose: ['project', 'folder', 'files', 'pages'], // the picker (pages: web pages kept as projects); dropping works for the same things
    found: { list: 'things', one: 'thing', many: 'things' },   // counted while it works: "4 things"
    open: { list, text, done, only, button, say, typed }       // optional, below
  },
  actions: [                                // buttons under a result
    { label: 'Count again', say: 'Count it again' },
    { label: 'Save as a table…', say: 'Save the result as a CSV in this folder:', choose: 'folder' },
    { label: 'Save as PDF…', pdf: true },                       // Superagent prints the page itself, no agent
    { label: 'Open the folder', show: { list: 'things', where: 'file' } }   // no agent, below
  ],
  follow: 'Ask about these, or say what to change',            // in the follow-up box
  opens: { list: 'things', text: 'name', where: 'where' },     // optional, below
  own: { offer: 'Fetch them every month', job: '…', when: 'month-1 08:00', days: 'month' }  // optional, below
}
```

- **`open`: one entry, one button.** Entries of `list` whose `done` field is still empty get `button` above the
  app ("Fix this" on a problem, "Get it" on a missing invoice). `say` is told with the entry's text and id. The entry
  picked in the page comes first: the page only does `superagent.data.set('picked', id)`. With `typed: true`
  what the person types becomes such an entry at once.
- **`opens`: proof one click away.** The picked entry's `where` (a web address or a file's path) is offered as "Open
  the page" or "Show the file". Nothing else is opened, and the page itself cannot.
- **A row that is missing something** has its button this way: `only: { field: 'state', is: 'missing' }` in `open` leaves just those.
  Up to three show before a result, one under it (the picked one, then "Show 4 more").
- **`show`: the folder of what was saved.** The newest entry of the list whose file is still there is shown in its folder. Nothing is
  opened or run, the agent is not asked, and with no file left it says so. The entry must keep the whole path.
- **`own`: by itself, once the person switches it on.** `days` is what they can choose: `'week'` (a weekday, `mon 08:00`), `'day'` (`weekdays`
  or `daily`), `'month'` (`month-1` to `month-28`, days every month has). The offer stands above an app that has something in it, not on its first
  screen. `job` reads only "the places named here". Never a send, a payment or a delete.
- **The first action is the main next step** and stands out; keep them to three.
- **`fill`** (beside `agent`) tells the agent the lists and their fields, and what it must never do.

## What it gets, with no code of its own

- **Four screens.** Empty: its first screen, large, with the person's projects as buttons, instead of an empty page. It counts as empty while
  no list in it has an entry (`blank`); "Fill it in by hand" leads to the page. Working, before the first result: the whole screen; then a strip
  above the page. Finished: the page, with the result line and the next step. Stopped: why, what is kept, one button.
- The field with its mic, the picker (the person's projects by name, any folder, files), dropping.
- **Working:** the step in plain words, the steps before it ticked off, "4 things", the time, and Stop.
- **Finished:** the agent's first sentence, the count, `actions`, the follow-up box, "Start a new one".
- **Cannot go on:** one plain line and one button. Signed out: Sign in. Allowance used up: Use another
  account. Offline, stopped or failed: Try again, with the same job. Cut off while Superagent reconnects by
  itself: it says that, without a moving bar, and Stop still works.
- Pressed twice is one job. What was typed stays in the field when it could not start.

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

## Not in it, on purpose or not yet

- **The last day of the month, every second week, a date and a weekday together**: not there. Use `month-28`.
- **A button inside the page that starts something**: never. The page sets `picked`, the button is Superagent's, above it.
- **Opening or running a file from an app**: never, only showing it in its folder.
- **A tighter mode for runs by themselves** (only reading, only named folders): not built. A run by itself has the chat's own permissions.
- **Starting an app's job from the phone**: not there.

## Tests

`e2e/app-start.spec.ts` shows it all with the example app and a stand-in agent. For your app use `begin()` from `e2e/_app-start.ts` (also `panel`, `field`, `told`, `HAND`):

```ts
const t = await begin('your-app', [{ when: 'words of your say', steps: [[500, HAND, { say, put }]], say: 'Its last words.' }])
```

The stand-in reads this plan (`FAKE_PLAN`), works through the steps and really hands in. `end: 'auth' | 'limit' | 'net' | 'die'` stops it.
Test at least: the one action starts it once, its results are in the page, and the page is right when it is empty, half
way, finished and failed. No test shows what a real agent does.

## Files

`shared/app-catalog.ts` (the shapes), `shared/app-job.ts` (what the panel says, from the chat's events), `main/user-app-start.ts` (the
start), `renderer/…/AppStart.tsx` (the panel). IPC: `user-apps:start`, `:stop`, `:choose`, `:open-picked`, `:show-folder`, `:pdf`, `:pulse` (what changed this week, from git).
