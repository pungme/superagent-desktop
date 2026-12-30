# Superagent 2.1.38-beta.11

**The Conductor has less to read with every message, and a dead connection no longer leaves it hanging.**

- **Lighter messages:** Superagent sends the Conductor about a third less text with each update, because what did not change is no longer repeated. Asking "status?" sends the list of agents, not everything again.
- **Shorter clean-ups:** when the Conductor makes room in its conversation, it is now told to write a short summary. Your own words, open questions, what you allowed and the safety rules must stay. This should shorten the pause; how much shows in daily use.
- **A dead connection ends in a clear pause:** after about 2 minutes when the connection is refused, and about 16 minutes when it is silent (corrected on 2026-12-30; these notes first said 6 to 8 minutes). The chat says so, stops saying "Working", and keeps your messages. Send a message to try again.
- **An old agent process that will not stop** no longer blocks its chat for good. Superagent looks again every two minutes and says what it waits for.
- **Sleep is not silence:** when your Mac wakes up, an agent that lost its connection tries again instead of pausing.

Also in this beta:

- **Tools and your own apps share one icon strip** in a project, in the same order as the Apps page.
- **The message box in a narrow pane** keeps a full-width line for your text, with the buttons below it.
- **The left sidebar stays open:** it never folds by itself, also not when you open Files or another tool. The grey boxes in the icon strip are gone.
- **Small, calm animations** when things open and close.
- **Fewer needless worktrees:** an agent that only reads a repository no longer gets its own copy of it.
- **Test copies of Superagent** never use your iPhone's connection.
- **Agents can use your prompt library:** they can read your saved prompts and add new ones.
- **Statistics opens faster:** old conversations are counted once, not every time.
- **When your own browser does not start** (Brave, for example), Superagent waits for you to try again instead of starting it over and over.
