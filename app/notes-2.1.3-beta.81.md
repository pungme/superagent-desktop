# 2.1.3-beta.81

- **Much lighter on your Mac.** Superagent in the background now uses about a tenth of the CPU it did in beta.80. Heavy jobs your agents start (builds, type checks, test suites, installs) wait their turn in a queue instead of all running at once, and Superagent no longer scans whole agent folders to measure their size (Settings → Advanced only measures when you press Calculate).
- Each agent in the Conductor shows its estimated progress, like "56% done".
- An agent that hasn't finished but is waiting (on the Mac's load, on you, on another agent) now shows as Waiting with the reason, instead of looking Done.
- Every agent gets the right topic icon.
- Approvals say what they are about in a plain line and show the command they would run.
- The Conductor wakes itself to check on its agents, so you no longer have to ask "status?" to keep things moving.
- The Conductor's layout is now browser | chat | agents, with agents as compact cards.
- Finished agents are cleaned up automatically: their folders go after a grace period, and old records after a number of days. You choose both, or turn them off, in Settings → Advanced → Conductor. Uncommitted or unmerged work is never removed.
- When an account hits its usage limit, a stuck agent moves to an account that still has room and its last instruction is sent again.
- The picture viewer has next and previous, so you can step through a conversation's or an agent's pictures.
- A polish pass: the Conductor at narrow widths, steadier Settings, aligned headers and cards, one-line code blocks, a quieter search clear button.
- No more duplicate "Started" receipts.
- The Conductor's header no longer has the ⋯ menu or the panel toggle.
