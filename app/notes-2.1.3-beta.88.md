# 2.1.3-beta.88

- **Lighter on the Mac.** Build slots are real limits now: at most two e2e runs at once, a busy Mac holds jobs longer instead of letting them all through after two minutes, heavy jobs start a few seconds apart, and work an agent runs from a script counts too. Agents run at a lower priority, so the window stays smooth when the cores are full. The Conductor keeps to about four working agents, also for follow-ups and nudges.
- **A calmer agents list.** The working dot no longer repaints the whole list every frame: about a third of the CPU while many agents stream.
- **Warm agent folders.** A finished agent keeps its folder until it is closed and is brought up to date with main, research agents start without a copy, and new copies start with warm build caches.
- **Your data stays safe.** Agents get a copy of Superagent's data instead of opening the live file, the app rides out another program holding it, and an agent's test run never puts an error dialog on your screen.
- **Strict Done.** An agent is Done only when its report leaves nothing open, and finished agents you have not seen stay until you look.
- **Dictation like Wispr Flow.** Apple's on-device engine with a cleanup you can undo; ⌥Space starts it.
- **Conductor.** Your own rules for how it works, one permission strip above Main's message box, ticket pills, pictures in their own row, newest activity first, reorder Conductors in the sidebar, and a question can be folded for now.
- **Keyboard shortcuts** for everyday things, with a cheat sheet (⌘/).
- **Statistics** are back in one place in Settings.
