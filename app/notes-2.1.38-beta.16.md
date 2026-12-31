# Superagent 2.1.38-beta.16

**Always allow on every key card, agents that start working when you give them a job, and a Conductor that answers sooner.**

## Keys

- **“Always allow” is on every key card.** Before, some commands could only be allowed once. It covers that exact command, for every agent in the project. The one exception is a Mac where the Keychain is not available.
- **The card says how far your yes goes.** Where Superagent can check the code behind a command, your yes ends when that code changes. Where it cannot, your yes stays valid even when the command's code or files change, until you remove it. An agent that can edit those files could then use the key without asking.
- **To take it back**, press Remove in Settings → Logins.

## Agents (before: Apps)

- **The Apps page is now Agents, a store of ready agents.** Press Get, give the agent its job, and it starts at once. You see what it is doing and can stop it. What you already made is still there, under Your agents.
- **New: Monday report** writes your week on one page from the projects you tick, with the source of every number.
- **New: Bug triage**, and new versions of Follow-ups, Bills and Meetings.
- **Research, Weekly report and Release notes are no longer offered.** If you have one, you keep it and everything in it.

## Inbox (new, needs Apple Mail)

- **It reads your new mail and shows the people who need an answer**, most urgent first, each with a draft.
- **You send, not the agent.** Superagent asks you before each mail goes out.

## Meetings (new, first version)

- **Records a meeting in the room or on a call**, or takes a recording you have. It writes a short recap, the decisions and who does what. Every point plays the moment it was said.
- **It records only when you press Record.** The sound stays on this Mac. The words go to your Claude or Codex to write the minutes.
- **On a call, it needs macOS's permission to hear your Mac's sound** (macOS 14.2 or later). macOS then gives the same right to every program Superagent starts, so a program an agent runs could use it too. To avoid that, record “In the room”. You can take the permission back in System Settings → Privacy & Security → Screen & System Audio Recording.
- **Not tried yet:** clicking through it in the app, a real microphone and a real call. Make a short test recording before you rely on it.

## Conductor

- **Fewer silent waits.** If Claude does not respond to a request, Superagent asks again by itself. You get one “Got it” while messages wait, not one under each.
- **“Stop” stops the work**, also when you type it.
- **It tidies up its memory less often**, so you wait less.
- **“Not tested yet” on review cards** when a review found no problem but a test run is still missing. Before, the card said “problems found”. Known problem: in rare cases a card can show “verified” although the review described a problem, so read the review itself before you rely on it.

## Files and chats

- **Code opens in a real editor**, with colours, line numbers, line wrap and find.
- **Deleting a chat keeps its folder when another chat still uses it**, and tells you so.

## Agents and your screen

- **Agents test in the background.** They are told to keep test copies of apps hidden, and the usual commands that would take over your screen are stopped. Ask for it on your screen, and they may show it.
- **Leftover test apps are removed** from the simulators Superagent made, once no agent needs them.
- **One agent can run the simulator tests of several**, so fewer wait in line.

This is a desktop beta, not a stable release.
