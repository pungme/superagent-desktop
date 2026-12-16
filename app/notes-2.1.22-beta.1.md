# 2.1.22-beta.1 (beta)

What is new since 2.1.20. This beta carries everything on main, including **Skydive**, which is in beta only (not in the 2.1.21 stable).

- **Skydive: faster computer use with a live screen stream.** Superagent keeps a live stream of the display, so each look at the screen reads it at once instead of taking a fresh ~280 ms capture, and the agent waits only until the screen actually changes. Superagent's own windows are left out of what the agent sees, and the stream helper refuses to run unless Superagent itself started it. (66f39cb8, 557bed15, 76cda0fb, 60a4eba0, 31de5a8d, ae0f08d7)
- **Conductor "+"**: a + in the Conductor header starts another Conductor. (9abf9d97)
- **Conductor messages look different**: when the Conductor sends something to an agent, it shows as its own quiet bubble, not as if you wrote it. (27a4d686)
- **Conductor cards** say the real wait, a question no longer counts as "finished", and a reviewer's verdict keeps a card Done. (c8dd9bef, ded628df, 0c731b6d)
- **Favorites**: a favorite with no project opens in its own workspace. (fe0c9864)
- **Claude Code installs fully in the app**: it is found in ~/.local/bin without PATH changes, with no Terminal commands, and a fresh install reads "Sign-in required" rather than an error. The "Add it to Terminal" offer now shows, as a button. (e1e7b1e3, fc09a181, 5630718b)
- **Split screen for every chat**. (e129ee4d)
- **Lighter on the Mac with many agents**: less CPU while streaming and with many chats open; heavy work waits when the Mac is really busy. (12d90f53, f291cdba, c6220ffb, ebfd45ef, 6fae39df)
- **Disk sweep** also clears agents' build output and old rescue copies, and shows their size in Settings. (8d68bfb9, 03d143a4)
- **Phone companion**: workspaces and Favorites, sending pictures from the agent card, Auto-allow and project icons, the agent card's ⋯ actions. (c1bb738d, a7706a3d, f461bc29, 3bfce3d5)
- Agents search stays reachable when the list is narrow. (5066575e)

Archive chats is not in this beta yet: it lands in the next release.
