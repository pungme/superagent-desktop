# 2.1.4

What is new since 2.1.3.

**Browser**
- The browser can no longer cover the app: a parked browser pane stays out of the way, and a watchdog detaches one that stopped responding.
- The agent's browser always has a real, visible page, and a screenshot that can't be taken fails after 15 seconds instead of hanging.
- A small live picture of the page an agent is browsing floats in its chat, with a "browsing" pill showing what it is doing now. Click it for the full browser.
- When a site shows a Cloudflare check, the agent hands it to you to pass instead of getting stuck.
- Switch browsers from a small icon in the pane bar.
- Saved logins (Settings → Logins): save a site's sign-in once and agents can use it without ever seeing the password. The first use in each project asks you.

**The Conductor**
- It follows your words: they lead every brief, with a check that the work matches what you asked.
- It looks at the work and screenshots an agent sends back before it tells you it is done.
- It can answer an agent's open question like a click, with your words or your saved decisions.
- A tapped answer counts as your go, and a question closes when you answer it in your own words or type any reply.
- /compact works in the Conductor.
- Follow-ups go to the agent that already has the work. A quick burst of messages becomes one turn.
- Switching between Conductors is much faster.
- It never shows tool names to you, and it tells you what is on main but in no build yet.

**Agents and work**
- Nothing closes an agent that still holds unsaved or unmerged work; it stays open as "Not finished" until you decide.
- Closed agents are deleted when their countdown ends, with their work saved to a rescue branch first. The delete dialog sorts the rest out for you.
- Agents give themselves a real title once they know the work.
- Long-running work is supervised: you get a notice when something stalls, network outages are retried, and work catches up after sleep.
- Simulators hand over at once from a finished or idle agent, with a visible queue.
- Idle Android emulators and dev servers stop by themselves.
- Mail drafts are checked by reading them back, with no leftover windows.

**Phone**
- Notifications are private: only your paired phone can read what an agent says.
- Videos up to about 900 MB can be sent from the phone, and you get frames back.

**Polish**
- PDF links in chat show a card with the first page.
- Wider Statistics, even padding around the message box, tooltips on composer buttons, the Claude login email in the usage popover, a narrow agents column that reads better.
