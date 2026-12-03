# 2.1.3

A big update built around the **Conductor**, plus a fix for the iPhone remote-control link.

## Fixed
- **iPhone remote control after the Mac sleeps**: after a wake or unlock the Mac's replies, including the pairing "code shown" message, no longer get lost on the way to the phone, so Start no longer ends in "Mac did not answer". The Mac also redials the link as soon as it notices it slept. For the full fix, install iPhone build 235 or newer (238 is current on TestFlight).
- **Sign-in expired**: the chat asks you to sign in again instead of showing a raw error. It retries or switches to another signed-in account first.
- **Memory check**: agents are no longer held back for "no free memory" when macOS has plenty available.
- **Split view** works again.
- **Pictures in an agent's report** stay after the agent cleans up its folder.

## New: the Conductor
- A Conductor per project that watches your agents, reports what finished and what needs you, resumes stalled ones and switches account on a usage limit by itself.
- A **Needs you / Working / Ready to check / Done / Stopped** agents list with cards, custom groups, search that forgives typos, a one-line composer to write to an agent, and delete with Undo.
- Questions from agents show once and settle everywhere (card, chat, phone); permission requests are one strip with Allow / Deny and keys.
- Reorder, remove and rule your Conductors; ⌘K knows them; keyboard shortcuts for the everyday things (⌘/ for the cheat sheet).
- Superagent's own browser is the default, so clicked links open in the pane.

## New: dictation
- Dictate like Wispr Flow: Apple's on-device engine, a Haiku cleanup with Undo, start/stop cues, ⌥Space. The phone can dictate too.

## Faster and lighter
- Agents start freely while the Mac has room (a load and memory gate plus a "Most agents working at once" setting, default 12).
- Idle agents sleep and resume on your next message; agents resume after Superagent restarts or crashes.
- Superagent cleans up its own temp files, old worktrees and Xcode build folders of agents that are gone.
- Lower CPU under load.

## Statistics
- Settings → Statistics shows tokens, agent time, finished by project, when you were needed, with project icons.

## Also
- First run is one start surface; the website and README lead with the Conductor.
