# Superagent 2.1.38-beta.12

**The Mac part of the newest iPhone and iPad build, and apps that are agents with a job.**

With Superagent 1.0.16 (416) from TestFlight on your iPhone or iPad:

- **Read a chat back to its first message.** Older messages come from your Mac as you scroll up.
- **Pin a message** to the top of its chat, on the phone or on the Mac. Both show the same pins.
- **Edit & Resend** your last message from the phone.
- **Type @ to name a file** in a message.
- **See what an agent did:** its report, its steps, and its commits that are not on main yet. Move an agent, or all that hit a limit, to another account.
- **More of the Conductor:** why something is queued, a filter for each state, pull main, and the Auto-allow rules. Allowing more asks for Face ID, Touch ID or your passcode.

An older iPhone or iPad build works as before and does not show these.

There's an agent for that. The Apps page now offers six ready-made apps, each with an agent that does its work:

- **Meetings** turns your notes into decisions, to-dos and open questions.
- **Follow-ups** keeps track of who you owe a message, and drafts it. You send it.
- **Weekly report** writes your report from what you jotted down.
- **Research** looks into a question and answers with its sources.
- **Bills** reads your invoices and keeps track of what is due.
- **Release notes** reads what changed in your project and writes the notes.

You can undo what an agent hands in, and what you are typing is never overwritten. Some can also work by themselves at set times. That is off until you switch it on in the app.

**A scheduled job is in your hands:** its text is fixed, and it is the text you see before you switch it on. Only you can switch it on, change its time or start it. An agent can still pause it. It works with your current permission setting: with Full access it does not ask first.

They take the place of Freezer, Reading list, Workout log, Birthdays and Habits. If you already have one of those, it stays with everything in it.

**Always allow for a kept key.** When an agent asks to use one of your keys, the card on your Mac can now offer **Always allow** next to Allow once.

- It counts for that one exact command, for every agent in the project. If the command, or the script it runs, changes, you are asked again.
- It is offered for scripts run with Python, Node, Ruby or Perl, and for kubectl, curl and aws in their plain forms. For everything else the card says why there is only Allow once.
- Only the card on your Mac offers it. The iPhone and iPad keep Allow once.
- To take it back: Settings → Logins, then Ask again beside the command.

**When Claude does not answer**, the chat says so after 2 minutes. When Claude reports that its try failed after 5 minutes of silence, Superagent tries again with a new process by itself. In a test with the times of a real 17-minute wait, the answer came after 6.5 minutes. If nothing answers at all, it pauses after about 30 minutes and keeps your messages.

- **Still open:** if Claude goes silent during a clean-up, or while a step or background task is open, it is not replaced. That can still take about 16 minutes, and the 2-minute line does not appear then.
- **Correction:** the notes of beta.11 said a silent connection pauses after 6 to 8 minutes. In real use it took about 16.

Also in this beta:

- **Apple's Simulator window hides again** after you opened it once. Opening it counts only for that device, until it is turned off.
- **The Computer use switch in Settings** follows at once when it is turned on or off somewhere else.
- **Cleaning up:** code nothing used any more is gone.
