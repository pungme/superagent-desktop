# 2.1.7

What is new since 2.1.6.

- **Updates work again for everyone**: the update feed ignores the Windows beta release and the Mac feed is mirrored onto it, so older installs are offered the newest version.
- **Smart account order**: with several Claude accounts, the one nearest its limit reset is used first while it still has plenty left. The note in Settings follows the order you choose.
- **The Conductor does more itself**: it checks facts before asking you, closes finished agents whose work is on main, finishes agents' leftovers (commit or discard), and a close you ask for goes through.
- **Keep going until done**: a per-agent switch that sends an agent on until it reports DONE.
- **Clicking a Conductor in the sidebar** always shows its list, never the agent you had open last time.
- **Less CPU with many agents**: Conductor updates are batched, and the phone link sends only the chats that changed.
- **Agents switch their own browser**: when a site needs your sign-ins an agent moves its chat to your Brave, Chrome or Edge and back, and the browser picker menu no longer opens blank.
- **Build junk cleaned automatically**: stale DerivedData, simulator logs, old screenshots and finished worktrees' node_modules.
- **PDFs open in the app**, and the mini browser shows zoomed pages at full size.
- **Settings → Phone** shows your relay plan and when you are near its limit.
