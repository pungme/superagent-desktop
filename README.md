<p align="center">
  <img src="docs/logo.png" width="96" alt="Superagent logo" />
</p>

<h1 align="center">Superagent</h1>

<p align="center"><b>One chat. A whole team of agents.</b></p>

<p align="center">Tell one chat what you want. A team of AI agents does the work side by side, checks it, and only asks you when it matters. Free and open source, for Mac and Windows, with an iPhone app. Runs <b>Claude Code</b>, <b>Codex</b> and <b>Antigravity</b> on the plan you already have.</p>

<p align="center">
  <a href="https://github.com/pungme/superagent-desktop/releases/latest/download/SuperAgent.dmg"><b>⬇ Download for Mac</b></a> ·
  <a href="https://github.com/pungme/superagent-desktop/releases/download/windows-beta/SuperAgent-Setup.exe"><b>⬇ Download for Windows (beta)</b></a> ·
  <a href="https://apps.apple.com/de/app/superagent-companion-app/id6806598776?l=en-GB"><b>Get the iPhone app</b></a> ·
  <a href="https://superagent.computer/">Website</a>
</p>

<p align="center">Or from a terminal: <code>brew install --cask pungme/tap/superagent</code> (Mac) ·
  <code>scoop bucket add pungme https://github.com/pungme/scoop-bucket; scoop install pungme/superagent</code> (Windows)</p>

<p align="center">
  <a href="https://github.com/pungme/superagent-desktop/releases/latest"><img src="https://img.shields.io/github/v/release/pungme/superagent-desktop?label=release&color=1c1d1a" alt="Latest release"></a>
  <a href="https://github.com/pungme/superagent-desktop/releases"><img src="https://img.shields.io/endpoint?url=https%3A%2F%2Fraw.githubusercontent.com%2Fpungme%2Fsuperagent-desktop%2Fbadges%2Fdownloads.json" alt="Downloads"></a>
  <img src="https://img.shields.io/badge/macOS-Apple%20Silicon-1c1d1a" alt="macOS, Apple Silicon">
  <img src="https://img.shields.io/badge/Windows-10%20%26%2011-1c1d1a" alt="Windows 10 and 11">
  <img src="https://img.shields.io/badge/iOS-iPhone%20%26%20iPad-1c1d1a" alt="iPhone and iPad">
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-1c1d1a" alt="MIT licensed"></a>
  <a href="https://nipunaranasinghe.github.io/awesome-ai-agents/#emerging?q=Superagent"><img src="https://img.shields.io/badge/Emerging_in-Awesome_AI_Agents-0969da" alt="Emerging in Awesome AI Agents" /></a>
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/readme/hero-dark.webp">
    <img src="docs/readme/hero-light.webp" width="900" alt="Superagent on a Mac: one chat asked for an expense report, six slides and a parking permit renewal; three agents work on them, sorted into Needs you, Ready to check and Working. Beside it the iPhone app asks: Pay €36.00 for the 12-month permit?">
  </picture>
</p>

## What it does for you

<table>
<tr>
<td width="50%" valign="top">

### A whole team, one conversation
Say what you want in plain words: "Turn these receipts into one PDF." The Conductor splits it into jobs, gives each one its own agent, and keeps you posted.

<img src="docs/shots/report-light-900.webp" alt="An agent made the November expense report: a one-page PDF with totals by category, open beside the chat.">
</td>
<td width="50%" valign="top">

### It does the clicking
Hand it the busywork in your browser. On sites you're signed in to, it reads, fills in forms and clicks through, then shows you what it did.

<img src="docs/shots/form-light-900.webp" alt="Asked to renew the parking permit, the agent fills in the council's form in the browser beside the chat and stops before paying.">
</td>
</tr>
<tr>
<td width="50%" valign="top">

### Slides and PDFs, ready to send
Ask for six slides for Thursday and get a finished deck, not a draft to fix. Every agent says where it really is, so nothing reads "done" until it is.

<img src="docs/shots/deck-light-900.webp" alt="An agent made six board slides for Thursday; the finished deck is open beside the chat.">
</td>
<td width="50%" valign="top">

### Answer from your phone
A question comes up while you're out. Tap an answer on your iPhone and the work carries on.

<p align="center"><img src="docs/shots/phone-answer-light-300.webp" width="220" alt="The iPhone app: an agent asks whether to pay €36.00 for the 12-month parking permit, with Yes, pay and Not yet."></p>
</td>
</tr>
<tr>
<td colspan="2" valign="top">

### Never stuck on a limit
When one account runs out, the chat carries on with your next one, or moves to Codex or Gemini, in the same conversation. No API key needed: it uses the subscriptions you already pay for.
</td>
</tr>
</table>

<p align="center">
  <a href="https://github.com/pungme/superagent-desktop"><b>desktop</b></a> ·
  <a href="https://github.com/pungme/superagent-ios">iOS</a> ·
  <a href="https://github.com/pungme/superagent-relay">relay</a>
</p>

The rest of this page goes into detail: how the Conductor works, every feature, the architecture, privacy and how to build it yourself.

## Conductor: one chat runs the whole project

Start a Conductor on a project and you get one **Main** chat. You just talk to
it. Main starts agents for each piece of work and briefs them, each in its own
copy of the project on its own branch, so they never trip over each other. A
follow-up goes to the agent already on that job; a new topic gets a new agent.

![The Conductor: the Main chat on the left, the project's agents on the right — one asking a question with its options as buttons, two working with what they run in the background](docs/conductor.png)

- **Live agent cards.** Every agent is a card beside Main, grouped by what it
  is doing: **Needs you**, **Working**, **Waiting** (and on what: a build slot,
  CI, a review), **Ready to check**, **Done**. A working card shows its
  progress and what runs in the background; a Done card says where the work
  shipped.
- **Questions become buttons.** When an agent needs a decision, its options
  show on its card and in Main's chat. One click answers it, wherever you see
  it.
- **It checks the work.** Before it proposes landing a change, Main can start
  an independent reviewer in a fresh copy that builds the app, runs the tests
  and looks at the screens, then sends what it finds back to the author.
- **It asks before anything that counts.** Merging, releasing, deploying,
  sending mail or anything destructive waits for your yes. The rest it just
  does: routing follow-ups, nudging a stalled agent, holding new work while
  the Mac is busy.
- **It remembers.** Decisions and what every agent did are saved, so Main
  answers from facts after a restart, not from a model's recollection.
- **From your phone too.** The iPhone app shows the same agents and the same
  questions, so you can answer one from anywhere.

<table>
<tr>
<td width="46%" valign="top">

**Twenty agents, one glance.** The list reads top to bottom: what needs you,
then what is running, then what waits, what is ready for you to check, and
what is done. Click a card to open that agent's own chat right there; Main
stays one click away.

</td>
<td valign="top"><img src="docs/conductor-dark.png" alt="The agents list in dark mode: two working agents with their background tasks, one waiting on App Store review, four ready to check and the finished ones below"></td>
</tr>
</table>

---

Your agent already writes the code. Superagent gives it a place to work — and
gives you a place to watch. Every project is a chat sitting next to the thing
being built: a real browser on the sites you're already logged into, the files
it's editing, an iOS Simulator streamed straight into the window. Every chat
works in its own copy of the project, so nothing collides. And with the
Conductor, one chat runs them all: you talk to Main, and it starts, briefs and
keeps track of the agents for you. When you leave
the desk, the iPhone app follows the conversation and lets you answer the
agent's questions from anywhere.

Everything runs locally on your Mac, on the agent subscription you already have
— Claude Code, Codex or Antigravity, switchable per chat. No middleman server, no API key, no
AI of its own — and the whole app is open source, so you can read exactly how it
touches your browser.

For Antigravity, install the `agy` CLI and run `agy` in Terminal to sign in with
Google, then select Antigravity in the chat’s agent picker. Its model picker
reads the models available to your account.

![Superagent, a desktop app for Claude Code, Codex and Antigravity: four AI coding agents working side by side in split view, from four projects, with stripe.com open in the built-in browser](docs/hero.png)

---



## What it does

<table>
<tr>
<td width="46%" valign="top">

**An agent that can use the browser.** Your agent drives the browser beside the chat: open a
page, click, type, read it back. Not a hidden browser it describes to you
second-hand — the one on your screen, with your logged-in session. You watch it
work and can take over any time. Automation only ever happens in Superagent's
own pane, never in your personal browser.

</td>
<td valign="top"><img src="docs/browser-view.png" alt="The agent driving the browser pane: a real page, a real session, a stop button"></td>
</tr>

<tr>
<td width="46%" valign="top">

**Build it and watch it, side by side.** The chat sits next to a real browser.
Ask for a change and watch the page update in the same window — no alt-tabbing
to find out whether it worked. Point it at a local dev server or any live site;
the agent can start the server itself and iterate while you watch.

</td>
<td valign="top"><img src="docs/chat.png" alt="The chat next to the code it's editing — the file tree, grouped steps and edits, model and mode pickers"></td>
</tr>

<tr>
<td width="46%" valign="top">

**Eight chats, one window.** *New in the 2.1 beta.* Drag a chat from the
sidebar onto the window and it opens beside the one you are in — up to eight,
from any projects, and chats that belong to no project too. Drag a result out of
<kbd>⌘</kbd><kbd>K</kbd> the same way, or press <kbd>⌘</kbd><kbd>↩</kbd> on it
to open it beside. Move a window by its handle and pull its edge to resize it.
Each split is kept as a row under Splits in the sidebar: a small picture of its
windows with each project's logo, its chats, and a dot while one of them works.
Click it to go back; × takes it apart. <kbd>⌘</kbd><kbd>1</kbd>–<kbd>8</kbd>
picks a window, <kbd>⌘</kbd><kbd>⇧</kbd><kbd>[</kbd> and
<kbd>⌘</kbd><kbd>⇧</kbd><kbd>]</kbd> go round them. A narrow window keeps its
browser or simulator as a small view inside it. The iPad app splits the same
way, with up to four windows.

</td>
<td valign="top"><img src="docs/split-view.png" alt="Split view: four chats side by side in one window, three from projects and one loose chat, with the split saved as a row under Splits in the sidebar"></td>
</tr>

<tr>
<td colspan="2" valign="top">

**Your whole Mac, not just a browser.** Ask out loud or in any chat — "archive
the newsletters in Mail", "export this Keynote as PDF" — and the agent works the
apps on your Mac with you watching. It reads each window's buttons and fields
directly instead of guessing from pixels, does several steps in one go and only
looks again when it has to, so it is quick. While it works, an overlay shows
where it is about to click and what it is doing. You stay in charge: it asks
before each new app, asks every time before anything that can't be undone, never
types a password or approves a payment, and stops the moment you press Stop,
hit ⌥Esc or move the mouse.

</td>
</tr>

<tr>
<td width="46%" valign="top">

**An iPhone in the window.** A real iOS Simulator, streamed into the app at
about a frame a second, that the agent can tap, swipe and type into. Ask it to
build and run, and it does — then looks at the screen and fixes what it sees.

</td>
<td valign="top"><img src="docs/build.png" alt="An iOS Simulator streamed into the window beside the conversation building it"></td>
</tr>

<tr>
<td width="46%" valign="top">

**Your Mac's agent, in your pocket.** Pair once from Settings → Phone and the
iPhone app follows your Mac from anywhere: the conversation as it happens, a
prompt from the sofa, a yes or no when the agent asks. End-to-end encrypted,
through a relay that stores nothing and can read nothing. On iPad it takes the
Mac's shape — sidebar left, conversation right, the page beside it.

</td>
<td valign="top"><img src="docs/phone-app.png" alt="The iPhone app: a page mirrored from the Mac above the conversation that opened it"></td>
</tr>

<tr>
<td width="46%" valign="top">

**Ask from anywhere.** Superagent also sits as a small tile in the corner of
your screen, over every app. Click it or press its shortcut, say where (the
Computer, or any project) and what, and the answer comes back beside it without
opening the window. It spins while it works, turns amber when it needs your
yes, and every request is an ordinary chat you can open afterwards.

**Run the app by asking.** From the tile or any chat, typed or spoken: "go to
the wepush chat about e2e testing", "what's running?", "start a chat in the
portal to fix the header", "show me its board", "go back". It finds the
conversation from how you describe it and takes you there.

**It can use your Mac, when you let it.** Turned on in Settings, an agent can
see the screen, read an app's controls by name, and press, fill and click in
any app. It asks first, for the Mac and again for each app, and before
anything named Quit, Delete or Send. Password managers, password prompts and
the lock screen are out of bounds, you can add any app to that list, and ⌥Esc
stops it from wherever you are.

**Everything in its place.** The Computer sits at the top of the sidebar with
its own conversations under it. Then one Projects section: your open browser
tabs first, then your projects, each with its own icon and its conversations
nested underneath — a spinner while the agent works, a dot when it needs you,
and the git branch where you would expect it. The globe on its header opens a
new tab; the folder adds a project. Pinned chats go in whatever order you drag
them into.

</td>
<td valign="top"><img src="docs/sidebar.png" alt="The sidebar: grouped projects with nested chats and branch chips"></td>
</tr>
</table>

### Getting the phone app

[the App Store](https://apps.apple.com/de/app/superagent-companion-app/id6806598776?l=en-GB), or build it from
source — see [its README](https://github.com/pungme/superagent-ios).

- **Ask mode.** A permission mode where the agent checks with you before it
  acts — on the Mac, or on your phone if that is where you are.
- **More than one Mac.** Switch between paired Macs from the title at the top
  of the phone app; it reopens on the one you picked last.
- **Private by construction.** Everything between the phone and the Mac is
  end-to-end encrypted with a per-device key from the pairing QR. Both sides
  dial out to a tiny blind relay
  ([superagent-relay](https://github.com/pungme/superagent-relay)) that forwards
  ciphertext and stores nothing, so it works behind any network with no setup.
  Run your own with one command and change the URL in Settings → Phone.
- **Connects only when it is used.** The Mac opens its relay connection when a
  phone is paired or being paired. An install that never pairs a phone never
  connects anywhere.

## Also in the box

- **Every chat is its own checkout.** A new conversation gets a private copy of
  the project on its own branch, cut on its first message and named after what
  you asked for. *Keep* folds its work back in as one change; *Throw away*
  deletes it. The project row keeps a conversation that works in the folder
  itself, for when that is what you want.
- **Cloud environments: chats on your own server.** Add an SSH host in
  Settings → Cloud and a chat runs there in tmux instead of on your Mac. It
  picks up again after the Mac sleeps or the connection drops. There is no
  hosted Superagent cloud: it is your Mac or your own server.
- **A board the agent keeps.** Backlog, next, doing, done — per project, and
  Claude moves the cards as it works. Watch them move while you talk to it.
- **A plan you can steer.** When the agent writes itself a to-do list, it shows
  up pinned above the conversation — tap a pending step to send it straight
  back as the next thing to work on.
- **Routines.** "Check this site every hour," in plain language, on a timer.
- **`/loop`, self-paced.** Ask it to keep going — reviewing, testing, refining
  — and it decides its own pace between rounds instead of you re-prompting it
  every few minutes.
- **Dashboard.** Turns per day, tasks done, a streak — and which projects
  actually got your time. Computed locally.
- **Every project shows what it is.** A website's favicon, a native app's own
  icon from its Xcode AppIcon, or a glyph for a screenplay, design or music
  folder — pulled straight off the project's own files, even inside a folder
  that holds several repos. It shows in the sidebar and next to projects and
  conversations in <kbd>⌘</kbd><kbd>K</kbd>. Pick your own any time.
- **Several repos, one row.** A project folder that holds several repos folds
  them away under a caret on its own row, and remembers whether you left it
  open. A repo that is still cloning says "cloning…".
- **Files & PDFs.** Click any file to read it — PDFs, images, markdown, source —
  right beside the tree; annotate PDFs in place; drag files into the chat.
- **A screenshot lands in the chat, not just a link to it.** When a tool call
  produces a picture — a simulator screenshot, a page it read — it shows up
  inline, right under the step that made it. Images the agent puts in its reply
  show as small previews; click one for full size.
- **Snip to attach.** ✂ on the browser or the simulator (or ⌘⇧S): drag a box
  right on the page or the phone screen and the crop lands in your message, at
  full resolution.
- **Multiple browser tabs per chat.** Open more than one page without leaving
  the conversation — switch between them the way you would in a real browser.
  The agent keeps its own tab, so one you opened to look something up isn't
  taken over by its next navigation.
- **A real phone size.** The agent can switch the browser pane to a real
  390×844 mobile viewport, to desktop, or to both side by side, so it checks a
  mobile layout at that size instead of faking one.
- **`@` reaches everything.** Type `@` for this project's files, the other
  projects in your sidebar by name, or any folder on the disk (`@/`, `@~/`) —
  and drill into folders one level at a time.
- **Context gauge, and what it's costing.** Every conversation shows how much
  of the context window it has used, and a running token count for the turn
  and the session — updating live while the agent works, not just at the end.

## New in the 2.0 beta

Turn on **Beta updates** in Settings → About to get these. They reach everyone
when they are ready, and may change before then.

- **The dot: the best agent is the one that disappears.** Turn it on in
  Settings → General (or while setting up), close the window, and Superagent
  goes on working; what is left is a small tile in the corner of your screen,
  over every app. Press `⌥ Space` (or `⌃⌥ V` to say it out loud)
  and ask: a question, a job, or the app itself. "Go to the wepush chat about
  e2e testing." "What's running?" "Start a chat in the portal to fix the
  header." It finds a conversation from how you describe it and brings the
  window back on it. Its project list is a switcher too: find a project, `⌘↩`,
  and you are there; "switch to the portal", said to the dot, switches the dot
  itself and leaves the window alone. It tells you when a job is done, window
  or no window. And it gets out of the way: hidden while Superagent's own
  window is in front, and faded to an ember when nothing is going on, until
  the pointer finds it.
  `⌃⌥ S` brings Superagent forward from anywhere.
- **Computer use, off until you turn it on.** An agent can see the screen, read
  an app's controls by name, and press, fill, click and type in other apps,
  for the things that have no command line.
  - It asks first: for the Mac, again for each app, and every time before
    anything named Quit, Delete, Send or Pay, before reading your clipboard,
    and before pasting what you copied. "Ask before each step" puts every
    click and keystroke to you in words.
  - It stays out of password managers, Keychain, password prompts, the lock
    screen, Superagent itself, and any app you list. An app can be "look
    only". "Show it only the apps you allowed" covers everything else in its
    screenshots.
  - `⌥ Esc` stops it from any app. A ring shows where it is about to click,
    and there is a record of what it did.
  - Those questions are answered at the Mac: a paired phone can say no, never
    yes.
  - It is a beta of something powerful. The safeguards are layers, not a
    proof: an agent also has a shell of its own, and the guard on that is a
    list of known ways round. Start with "Ask before each step" on.
- **Replies that arrive.** A reply comes in a word at a time, each word out of
  a blur into focus, at an even pace however unevenly the agent sends it, and
  never half a word. In the chat, in the dot, and on the phone.
- **Quieter loops.** A round of `/loop` shows as a small note marked Loop,
  with what you asked and none of the instructions the agent gets with it.
- **A name you gave a chat stays.** Neither the first message nor the agent's
  own summary renames a conversation you named.
- **A tour of how it works** when you set up, and again any time from
  Settings → About.
- **Setting up asks how it should behave.** Four decisions, once: what happens
  when an account runs out (ask, or switch on its own), whether agents keep
  working with the lid closed, the dot, and computer use. Left untouched,
  nothing changes; all of it is in Settings afterwards.
- **Chat pictures, kept.** Every picture sent in a conversation in one place,
  by day, each one a click from the message it came with and a click from your
  Downloads.

## The small things

- **Everything survives a restart** — panes, open files, active chat — even
  through updates.
- **Never steals your focus.** Agents finish quietly in the background; the
  window comes forward only when you ask.
- **Light on memory.** Sessions start on your first message and wind down when
  idle; preview panes are released when a chat is in the background.
- **Interject mid-turn.** Type while the agent works and it sees your message
  before it finishes — like the terminal.
- **Notifications that say something** — done or has a question, with a
  summary of the agent's actual last reply.
- **Many chats per project.** They name themselves after what the conversation
  turned out to be about. Starting a new one never loses the old.
- **Talk instead of typing.** Hold <kbd>⌥</kbd><kbd>Space</kbd>, speak, let go.
  Your voice is transcribed on your own Mac and never leaves it.
- **Quiet by default.** A burst of activity folds into one line you can open,
  instead of a wall of noise. Consecutive messages sent moments apart cluster
  together, iMessage-style, instead of every bubble standing on its own.
- **See every edit** the moment it happens, with just the change highlighted.
- **Model and mode pickers** that match Claude Code's own. The model list is
  read from the Claude Code you have installed, so a new model shows up without
  an app update, and "Default" says which model it actually is. The agent
  picker shows the real Claude and Codex logos.
- **Stop actually stops.** Interrupting a turn kills the whole job it started
  — a build, a dev server — not just the agent process sitting above it.
- **Quit means quit.** Quitting Superagent stops everything it started: chat
  agents, their background tasks, and routine runs.
- **Light when idle.** The pulsing status dots no longer redraw the window
  every frame, so an idle window uses much less CPU.
- **Logs you can clear.** They are the app's own notes for finding a fault,
  nothing of yours; Settings → Advanced → Storage clears them, and a memory
  snapshot from a crash is removed after a week.
- **See what's using the space.** Settings breaks storage down by project, so
  clearing an old conversation's history is a click, not a guess.
- **Updates itself.** Signed, notarized, delivered in the background — restart
  when it suits you, with a "What's new" for each release. *Restart when
  finished* waits for the chats still working, and sits as a small chip until
  then.
- **Light and dark**, following your system.

## Architecture

Superagent is a window around the coding agent you already use. The agent runs
on your Mac, works on files on your Mac, and talks to its provider with your own
login. Superagent runs no server of its own in that path.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/architecture-dark.svg">
  <img src="docs/architecture-light.svg" width="100%" alt="Architecture: on your Mac, the Superagent app starts the Claude Code CLI, which edits your projects and talks to Anthropic with your own login; chat history and pairing keys stay on the Mac. The iPhone connects through a relay that forwards end-to-end encrypted frames; notifications go through the relay to Apple Push sealed the same way, with only a neutral alert readable.">
</picture>

The phone never runs an agent. It is a remote for the Mac, and it meets
the Mac at the relay. When both are on the same Wi-Fi it connects straight to the Mac
instead, by itself, and goes back to the relay when it leaves.

### Why it's private

- **Your code and chats live on your Mac.** Agents work in your project folders
  and in git worktrees inside them (`project/.worktrees/…`). Chat history is kept
  in `cove.db` and `transcripts.sqlite` in the app's data folder
  ([`store.ts`](app/src/main/store.ts), [`agent-folders.ts`](app/src/main/agent-folders.ts)).
- **The model is reached by your agent, with your account.** Superagent starts the
  real `claude` CLI as a local process and reads its stream-json output
  ([`claude/session.ts`](app/src/main/claude/session.ts)). The CLI connects to Anthropic
  with your login. The app also asks Anthropic for your plan's usage with that same
  login, so it can show your limits ([`accounts.ts`](app/src/main/accounts.ts)). Codex
  and Antigravity talk to OpenAI and Google in the same way.
- **No Superagent account and no telemetry.** There is no sign-up, and the app has no
  analytics or crash-reporting SDK. Its logs stay on the Mac. Apart from the agents and
  the relay, it only contacts GitHub Releases for updates and release notes
  ([`updater.ts`](app/src/main/updater.ts)), Hugging Face once for the dictation model,
  and the agents' own updaters (`claude update`, npm, Homebrew or `agy update`;
  [`cli-updater.ts`](app/src/main/cli-updater.ts)). Skills you install and pages the
  browser opens are fetched only when you ask for them.
- **The phone link is end-to-end encrypted.** Pairing gives each phone its own 32-byte
  secret, carried in the QR code on the Mac's screen, so it never travels through the
  relay. You also accept each phone on the Mac. Frames are AES-256-GCM, with a key for
  each direction derived by HKDF-SHA256. A counter in each nonce stops the relay from
  replaying or reordering them ([`companion/crypto.ts`](app/src/main/companion/crypto.ts),
  [`companion/pairing.ts`](app/src/main/companion/pairing.ts)).
- **On the same Wi-Fi, nothing is announced.** The Mac tells your phone its local address
  over the link they already have; there is no Bonjour and no name on the network. The port
  is open only while a paired phone's app can use it, on private addresses only, and hangs up
  on anyone who does not hold a paired phone's secret. Each connection makes keys of its own
  (X25519 under the pairing secret), so a recording cannot be played back. You can switch it off
  in Settings → Phone; your phone then always uses the relay
  ([`direct-crypto.ts`](app/src/main/companion/direct-crypto.ts)).
- **What the relay can see.** It cannot read messages, files or screenshots, and it has
  no database ([superagent-relay](https://github.com/pungme/superagent-relay)). It does
  see metadata: your Mac's id (a public key), the phones' IP addresses, when they connect
  and how many bytes pass. It keeps one daily byte counter per Mac for its limits.
- **Push notifications are end-to-end encrypted too.** To wake a locked phone the Mac
  goes through the relay to Apple, but what it hands over is sealed: the title, the
  text and which chat to open are AES-256-GCM with a key derived by HKDF-SHA256 from that
  phone's pairing secret, opened on the phone by a notification extension. What the relay
  and Apple see in the clear is "Superagent · An agent needs you", which is also what the
  phone shows if it cannot open it (an older app, or a phone not yet unlocked since it
  restarted). They still see that a push happened, when, to which phone, its size
  (padded), and an opaque id that groups pushes about the same chat
  ([`companion/push-crypto.ts`](app/src/main/companion/push-crypto.ts),
  [`companion/push.ts`](app/src/main/companion/push.ts)). You can turn notifications off
  in Settings, or [run your own relay](https://github.com/pungme/superagent-relay#self-host)
  (Settings → Phone).

## Platforms

| | macOS (Apple Silicon) | Windows 10 / 11 (64-bit) |
|---|---|---|
| Download | `SuperAgent.dmg` | `SuperAgent-Setup.exe` |
| Status | Stable | **Beta**: unsigned, not yet tested on a real PC |
| Signing | Developer ID, notarized by Apple | **Not code-signed** |
| Chats, Conductor, split view, worktrees | ✓ | ✓ |
| Built-in browser | ✓ | ✓ |
| Phone pairing (encrypted relay) | ✓ | ✓ |
| Auto-update | ✓ | ✓ |
| iOS Simulator in the window | ✓ | Mac only |
| Apple Mail connection | ✓ | Mac only |
| Computer use (drive other apps) | ✓ | Mac only |
| Remote control of the Mac | ✓ | Mac only |

Linux is not supported.

### Installing on Windows

1. Download [`SuperAgent-Setup.exe`](https://github.com/pungme/superagent-desktop/releases/download/windows-beta/SuperAgent-Setup.exe) from the latest release.
2. Run it. Because the installer isn't code-signed yet, Windows SmartScreen shows
   "Windows protected your PC": choose **More info**, then **Run anyway**.
3. Open it. On first run it downloads Git automatically (Claude Code needs it; this needs an internet connection). Then sign in to your agent ([Claude Code](https://claude.com/claude-code), Codex or Antigravity), then add a project folder.

## What it needs — and what it talks to

- A Mac with Apple Silicon, or a 64-bit PC with Windows 10 or 11 (see [Platforms](#platforms)).
- One coding agent, installed and signed in: [Claude Code](https://claude.com/claude-code),
  [Codex](https://github.com/openai/codex) or Antigravity (`agy`). Superagent can
  install them for you on first launch. Your subscription is the only thing it
  runs on: nothing extra to buy, no key to paste.
- Xcode (Mac only), only if you want the simulator.
- An iPhone with the companion app, only if you want your phone in the loop.

Network, in full: Claude Code's own connection to Anthropic; a check of this
repo's releases for updates; the Whisper model for push-to-talk dictation,
downloaded from Hugging Face the first time you hold the key and cached after
that (the transcription itself never leaves the Mac); and — only once you pair
a phone — one outbound connection to the companion relay (the project's by
default; swap in your own in Settings → Phone). Nothing else leaves the
machine.

## The three repositories

| | |
|---|---|
| [superagent-desktop](https://github.com/pungme/superagent-desktop) | this app — Electron, TypeScript, React |
| [superagent-ios](https://github.com/pungme/superagent-ios) | the iPhone companion — SwiftUI |
| [superagent-relay](https://github.com/pungme/superagent-relay) | the blind relay between them — a Cloudflare Worker, also runs as plain Node |

All of them in one place: [github.com/pungme?q=superagent](https://github.com/pungme?tab=repositories&q=superagent).

## Run it from source

```bash
cd app
npm install
npm run dev
```

On Windows, use PowerShell or Git Bash with Node 20+ and Git installed; the
same `npm install` and `npm run dev` work, and `npm run build:win` builds the
installer into `app/dist`. (The Mac-only native helpers are skipped there.)

`npm test` runs the unit tests, `npm run test:e2e` builds the app and drives it
with Playwright. Contributions welcome — see [CONTRIBUTING.md](CONTRIBUTING.md).

## Roadmap

- **More agents.** Claude Code, Codex and Antigravity are in; next is an agent
  layer that other CLIs and local models can plug into.
- **A desktop.** A workspace that behaves like a real computer: several things
  open at once — browser, files, a terminal, a simulator — arranged the way you
  left them, with the agent working across all of them.
- **Memory that writes itself.** Your agent relearns the same things in every
  new session — your conventions, a project's traps, which command actually
  deploys. Superagent should notice those and carry them across projects, in a
  list you can read, edit and delete.
- **Watchers.** Routines already run on a schedule and the browser already
  reads pages. Point one at a page and get told what changed, with a before
  and after.

## Pricing

Free forever. Really. No plan, no trial, no account. Superagent runs on the
Claude, ChatGPT or Google AI plan you already have.

## FAQ

**Is Superagent a GUI for Claude Code?**
Yes. It runs the real Claude Code CLI on your Mac and gives it a window: chats
per project, a built-in browser, an iOS Simulator, files, and an iPhone app. It
does the same for OpenAI Codex and Google Antigravity, and you can switch agent
per chat.

**Do I need an API key?**
No. It uses the agent you are already signed in to, on your Claude Pro or Max,
ChatGPT Plus or Pro, or Google AI plan.

**Can I run several Claude Code or Codex sessions in parallel?**
Yes. Every chat can work in its own git worktree on its own branch, so parallel
agents don't step on each other, and split view shows up to eight chats in one
window.

**Can the agent use a browser and test my web app?**
Yes. It drives a real browser next to the chat: it opens pages, clicks, types,
takes screenshots and checks the page at phone width, on the sites you are
already logged into.

**Can it build and test iPhone apps?**
Yes. The iOS Simulator is streamed into the window and the agent can install,
launch, tap and swipe through your app.

**Can I control it from my phone?**
Yes. The free iPhone and iPad app follows your chats, end-to-end encrypted, and
lets you answer the agent's questions and approve actions from anywhere.

**Is my code sent anywhere?**
No. Everything runs locally. The only traffic is your agent's own connection to
its provider, update checks, and, if you pair a phone, an encrypted relay.

**Does it work on Windows or Linux?**
Windows 10 and 11, yes: see [Platforms](#platforms) for what is Mac-only for now (the iOS Simulator, Apple Mail, computer use). Linux, not yet.

## License

[MIT](LICENSE)

<!-- Maintainer notes below: not user-facing, kept so they aren't rediscovered the hard way. -->

<!--
  Maintainer note — how the embedded iOS Simulator works, and every route that
  turned out to be a dead end. Not user-facing; kept here so the research isn't
  redone from scratch.

  WHERE WE ARE. Phase 1 shipped in 1.1: `sim_list_devices`, `sim_boot`,
  `sim_screenshot`, `sim_open_url`, `sim_install_and_launch` in src/main/mcp.ts
  — all `xcrun simctl`, public APIs only. Phase 2 shipped in 1.2: the device
  streamed into the pane from its own framebuffer, via native/simfb. Two modes
  in src/renderer/src/components/SimulatorPane.tsx — "In the app" (the stream)
  and "Real device" (park Apple's window on the pane). The pane has no toolbar
  button: it reveals itself when the agent boots or launches something, the
  way the browser pane does.

  WHY IT ISN'T JUST "EMBED THE WINDOW". macOS gives no supported way to
  reparent another application's window into ours. Anything that looks like
  embedding is really capture + input forwarding.

  OPTION A — baguette (the candidate). Open source, Apache-2.0, brew
  installable; runs a local server that streams the booted simulator over a
  WebSocket and accepts HID events (tap, swipe, key) back. That is exactly the
  two halves we need, already solved, and it keeps us on public APIs.
    Cost, originally: an external binary the user had to `brew install`,
    surfaced the way the Claude Code dependency is (detect, explain, offer the
    command). NOW BUNDLED (2026-08-28, after 1.6.0): upstream publishes a prebuilt arm64
    binary per release, so app/scripts/fetch-baguette.mjs pins a version +
    sha256, drops the bare executable into app/native/, and electron-builder
    ships it in Resources next to simfb (with its Apache-2.0 LICENSE).
    Only the executable — the 38 MB resource bundle beside it is baguette's
    web UI / virtual camera, and `baguette input` acks gestures without it
    (verified 2026-08-28 on 0.1.96: tap, swipe, key, press all {"ok":true}
    from a bare binary). findBaguette() in src/main/simulator.ts tries the
    bundled copy first, then the brew paths as a fallback. To upgrade, bump
    VERSION/SHA256 in the fetch script and re-check the input payload shapes
    against `baguette input` — 0.1.88 → 0.1.96 changed nothing we send.
    VERIFIED 2026-08-08 against baguette 0.1.88 (brew). Half of it works:
      * INPUT INJECTION WORKS. `baguette tap|press|swipe|pinch|pan` drive a
        booted device and answer {"ok":true,...}. `baguette input` reads
        newline-delimited JSON gestures from stdin — exactly the shape we need.
      * FRAMEBUFFER STREAMING DID NOT PRODUCE A SINGLE FRAME. `baguette stream
        --format mjpeg` writes the multipart HTTP header to stdout
        ("HTTP/1.1 200 OK / Content-Type: multipart/x-mixed-replace") and then
        nothing — 76 bytes total, zero JPEG SOI markers. Tried: iOS 18.6 and
        iOS 26.5 runtimes; headless and with Simulator.app visible; static
        screen and with motion (openurl + home button); stdin held open; a
        {"cmd":"snapshot"} control (acknowledged on stderr as
        "control: snapshot", still no bytes); fps 5/10/15, scale 1/2.
      So the embedded live view is blocked on the frame source, not on us.
      Next moves, cheapest first: (1) read baguette's own repo/issues for a
      required flag or a known 0.1.88 regression, and try `--format h264`;
      (2) fall back to a screenshot loop — `simctl io screenshot` at 2-4 fps
      is not a live view but is honest and works today; (3) OPTION C (idb),
      which has its own video stream.

    dlopen /Library/Developer/PrivateFrameworks/CoreSimulator.framework
    dlopen <Xcode>/Contents/Developer/Library/PrivateFrameworks/SimulatorKit.framework
    SimServiceContext sharedServiceContextForDeveloperDir:error:
      -> defaultDeviceSetWithError: -> devices -> the one with state == 3
    device.io.ioPorts -> the descriptor conforming to SimDisplayIOSurfaceRenderable
      -framebufferSurface                              -> IOSurface, BGRA, native res
      -registerCallbackWithUUID:ioSurfacesChangeCallback:
      -registerCallbackWithUUID:damageRectanglesCallback:   (from SimDisplayRenderable)

    Gotchas, all hit for real:
      * Only the FIRST display port returns a surface; the other two are nil.
      * The descriptors are ROCKRemoteProxy objects. KVC throws
        (NSUnknownKeyException) — use performSelector / NSInvocation.
      * SimulatorKit.SimDisplayView is an NSView with -setDevice: and it accepts
        a SimDevice happily, but on its own it renders nothing: intrinsicContentSize
        stays 0x0 and its layer has no contents. The display port still has to be
        attached. Grabbing the IOSurface directly is the simpler path.

  WHY THE EXISTING TOOLS FAIL, and why that misled us. idb_companion 1.1.8 from
  brew reports a build date of AUG 2022 and baguette is 0.1.88; both mount a
  surface and emit zero frames on Xcode 26.5. The earlier conclusion here — that
  Apple had broken framebuffer streaming — was wrong. Simulator.app renders fine,
  so the API works; those clients simply predate the current ROCK remoting layer.
  Two old tools failing the same way is evidence they are both old, not that the
  platform is shut.

  WHAT SHIPS. native/simfb — a small compiled helper, not a Node addon, so
  there is no node-gyp and nothing to rebuild against Electron's Node ABI. It
  takes the IOSurface, encodes JPEG on the damage callback and writes frames on
  stdout (4-byte big-endian length, then the bytes). Measured in the pane: 22fps
  while scrolling, ~1fps on a still screen because a quiet screen sends no
  damage. `simctl io screenshot` survives only as the fallback.

  FALLING BACK, which matters because this is private API. main treats the
  helper as best-effort: missing binary, won't start, or started-but-never-sent-
  a-frame all drop to the screenshot mirror. That last case is what a future
  macOS moving these symbols would look like, so it is the one worth keeping.

  THINGS THAT BIT, all found by breaking it rather than reading it:
    * A shut-down device keeps its last surface, so nothing fails — the helper
      has to check the device is still booted on its heartbeat and exit.
    * When it exits, the pane needs telling (sim:gone), or it sits on a frozen
      picture for ever.
    * And "Boot it again" then has to actually restart the stream: the helper is
      gone and nothing else in the effect's inputs changes on the way back.
    * Flipping modes quickly leaked a helper per flip — start must stop whatever
      is already running for that device, of either kind.
    * build:mac did not run build:native, so a release from a clean checkout
      would have bundled a binary nothing had built.

  INPUT. baguette's gesture side works, on every runtime — CORRECTED 2026-08-08.
  This note used to claim iOS 26+ only, and the pane shipped a version gate that
  disabled tapping on anything older. Both were wrong: the original measurement
  aimed at empty space, so of course nothing changed. Re-measured against real
  controls — a Continue button on 26.5, a banner dismiss and Safari's tab button
  on 18.6 — and every tap registered, including one dispatched through the pane.
    Watch for this shape of mistake: a tap that changes nothing is not evidence
    of a broken injector. Aim at something that must react.
    idb's `hid` rpc remains an alternative (13ms warm vs baguette's 56ms) but
    there is no longer a correctness reason to take on idb_companion and a gRPC
    client for it.

  WINDOW MENU, still useful for the attach mode. Simulator's Window menu
  exposes checkbox state through AXMenuItemMarkChar (a ✓ when on, `missing
  value` when off), so "Show Device Bezels" and "Stay On Top" are readable and
  not just settable.

  AGENT SURFACE. Still to do: `sim_tap`, `sim_type`, `sim_swipe` alongside the
  phase-1 tools, so the agent drives the device the same way the user does.
-->

<!--
  Maintainer note — cutting a Mac release. Not user-facing; kept here so it isn't
  rediscovered the hard way.

      cd app && npm run release

  Or let CI do it, which is now the usual way — see CLAUDE.md for the short
  version. Pushing to main releases NOTHING on its own: the trigger is
  app/package.json's version changing, with a matching notes-<version>.md
  beside it. .github/workflows/release.yml then runs the parts of this same script
  in jobs side by side; the release is a draft until every check passed.

  The channel is the version, not a branch — 1.9.1-beta.19 publishes as a
  GitHub prerelease (the beta channel), 1.9.2 publishes as latest — so betas
  and stable releases both come off main. The secrets are MAC_CERT_P12_BASE64
  (base64 of the Developer ID .p12) and MAC_CERT_PASSWORD for signing, and
  APPLE_ID, APPLE_APP_SPECIFIC_PASSWORD, APPLE_TEAM_ID for notarizing — the
  same three app/.env holds locally. Never release the same version both ways:
  they race for the tag (CI skips one that already exists).

  That is the whole procedure, and it is the only supported one. Everything
  below is why the script exists rather than instructions to follow by hand —
  these notes were already here, in this file, and were not enough: the steps
  below fail by SUCCEEDING, so anyone assembling the release by hand gets a
  green build and a broken release. scripts/release.mjs loads app/.env itself,
  refuses to continue on a dirty tree or a missing notes file, verifies the
  notarization actually happened rather than trusting the exit code, re-hashes
  latest-mac.yml after stapling, and confirms GitHub really flagged the release
  latest.

  Signing uses the Developer ID cert in the login keychain; notarization
  credentials live in app/.env (gitignored, template in app/.env.example) and a
  non-interactive shell does NOT inherit them — which is the first trap:

      cd app && set -a && source .env && set +a && npm run build:mac

  Three steps fail quietly:

  1. Missing credentials do not fail the build. electron-builder logs "skipped
     macOS notarization" and exits 0 with a signed-but-un-notarized DMG, which
     passes spctl on the build machine and is blocked by Gatekeeper everywhere
     else. Verify before publishing — wants a stapled ticket and
     "Notarized Developer ID", not plain "Developer ID":
         xcrun stapler validate dist/mac-arm64/SuperAgent.app
         spctl -a -vvv -t exec dist/mac-arm64/SuperAgent.app

  2. `notarize: true` covers the app, not the DMG around it. Submit and staple
     the DMG separately, then regenerate latest-mac.yml — stapling changes the
     file, and a stale sha512/size fails the auto-updater's integrity check:
         xcrun notarytool submit dist/Superagent-<v>.dmg --apple-id "$APPLE_ID" \
           --password "$APPLE_APP_SPECIFIC_PASSWORD" --team-id "$APPLE_TEAM_ID" --wait
         xcrun stapler staple dist/Superagent-<v>.dmg

  3. A release without GitHub's "latest" flag reaches nobody. electron-updater
     asks for the latest release; if GitHub still points at an older tag, every
     user is told they are current. v1.7.23 and v1.7.24 were both published this
     way and neither was ever offered to anyone — the fleet sat on 1.7.22. Upload
     with `gh release create ... --latest`, then read it back:
         gh release view v<version> --json isLatest -q .isLatest

  Publishing is not just a file upload: the app auto-updates, so a release rolls
  out to everyone already running it.
-->
