# 2.1.35

- **Fewer, smarter phone notifications:** your phone buzzes when an agent has a question for you, needs something only you can do (a sign-in, a device, a go), or decides something is worth telling you. Ordinary replies and progress no longer push. News from one project is gathered into one push, and each "done" push quotes that agent's own reply.
- **Agents check their work before they stop:** an agent that says it is done is sent back if its checks fail or it changed the tests it is judged by.
- **The Conductor can switch agents' models:** "put them on Sonnet", "use Fable for this one". It can also set the default model for new chats.
- **The Conductor passes your message to the right project:** ask one project's Conductor about another and it hands your words straight to that project's Conductor.
- **Lean instruction files:** a CLAUDE.md or AGENTS.md past 40 KB gets split into a short index plus topic notes, saving tokens on every turn. Switch it off in Settings › Conductor › Tokens.
- **No more hanging on an unanswered card:** an agent's own card nobody answers gives up after 4 minutes and says so.
- **Browser:** the big browser shows the page full size again, the browser picker no longer flashes, and the "browsing" pill sits in the address bar.
- **⌘K finds the Conductor you name.**
- **Install with Homebrew or Scoop:** one-line `brew` and `scoop` commands on the website and README.
- **Codex agents answer your messages again:** a Codex chat never runs on a model Codex does not have: after switching a chat from Claude, it falls back to your Codex default instead of failing with "model not supported", and the model menu only lists that agent's own models. A failed turn shows its reason once (on the phone too), keeps your message for a retry, and the Conductor stops repeating reminders and approvals that already failed.
