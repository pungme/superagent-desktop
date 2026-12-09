# 2.1.4-beta.4

- **Nothing closes an agent that still holds unsaved or unmerged work**: the agent stays open as "Not finished", and keeping or discarding its work needs your own go.
- **No "kept" state in Closed**: every closed agent is deleted when its countdown ends, with its work saved to a rescue branch first.
- **Simulators hand over at once**: a finished or idle agent gives up the iPhone simulator immediately; when a working agent holds it, the next one waits in a visible queue.
- **Usage popover shows which Claude login is which**: each login row names its account email.
- **Switch browsers from the pane bar**: the browser switch in a pane's bar is a small icon that opens the menu (Superagent / your browser) in place.
- **Switching between Conductors is much faster**: the other Conductors are warmed while you are idle, hidden ones take no live updates, and the click paints at once.
- **A Conductor with only stopped agents shows them**, and ⌘] after leaving an agent reopens that agent.
- **Idle helpers stop by themselves**: idle Android emulators and idle worktree dev servers are stopped after 30 quiet minutes (10 under memory pressure), without asking.
