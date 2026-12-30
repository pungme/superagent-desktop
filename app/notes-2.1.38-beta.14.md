# Superagent 2.1.38-beta.14

**Get past a security check when you sign in, and make apps that can use your Mac, within limits you set.**

- **Sign in on sites with a security check in the sign-in form.** That check can fail while an agent is connected to the browser, even when you click it yourself. Superagent now notices this on sign-in pages and asks you. “Open Brave” reopens the page without the agent, and the agent carries on once you say you are done.
- **“Sign in yourself” works on any site.** It is in the browser pane and the Browser setting, and opens the page you were on. Before, it always opened Google's sign-in. If the browser could not start because a Mac dialog was in the way, it stays paused until you choose the browser again.
- **The sign-in window stays open while you use it.** Notices and messages from the Conductor no longer close it. Your own message still does.

## Apps that use your Mac (first version)

Ask for an app that needs something on your computer, and your agent can build it. An app can ask for two things:

- **Read one folder you choose.** You allow it once. The app can read everything in that folder, also passwords and keys kept there. It cannot change anything, go online or read outside it.
- **Run a command.** You see the exact command and say yes every time. A command you allow has full access to your Mac, so read it first.

You stay in control:

- **See what an app did, and disconnect it**, with the button above the app or in Settings → Connections → Your apps.
- **If what an app asks for changes, Superagent asks you again.**
- **Only apps your own agent made can ask.** Apps you add from a file cannot.
- **Sharing an app leaves out the work its agent did for you.**
- **Apps can no longer be named like Superagent, Apple or Claude**, so a question is not mistaken for one of theirs.

What to know about this first version: files outside the app that a command opens can still change after your yes, and a program that detaches itself can keep running after you disconnect. This part works on the Mac only.

This is a desktop beta, not a stable release.
