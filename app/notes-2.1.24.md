# 2.1.24

What is new since 2.1.23.

- **Agent chip in the message box** is a soft tinted pill instead of a grey outlined box. (35260a9a)
- **Conductor chases agents that stopped**: a sweep carries them on, with back-off, an hourly cap, escalation to Main and a heartbeat line; it never revives a chat that never ran or one you are typing to. (be98d206, 618aa5ee, fddc221b)
- **Every Waiting card says why** in plain words. (b62a82a0)
- **Agent to-dos**: a "3 of 7 done" chip on the card and the list when opened. (e062287d)
- **Settings**: calmer Conductor picker, merged cleanup rows, fewer and shorter rows on every page. (38efbb34, c93993eb)
- **Composer stays clickable** with Files and To-dos/Terminal panes open; the Connect agent picker closes on Esc and outside click. (29ed1964)
- **Message boxes**: ↑/↓ walk through the messages you sent before. (57382304)
- **Browser tabs** read as tabs: raised selected tab, favicons, titles, even widths. (5e23bc05)
- **More agent tools**: archive, Favorites, duplicate, move, workspaces, groups, add/delete project, routine edit, split view, unread marks, more settings. (8898f08a, 7f47d6e5)
