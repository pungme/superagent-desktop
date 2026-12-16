# 2.1.23-beta.1 (beta)

What is new since 2.1.22. This beta carries everything on main, including **Skydive**, which is in the beta channel only (not in the 2.1.21 or 2.1.22 stable).

- **Skydive: faster computer use with a live screen stream.** Each look at the screen reads a live stream instead of taking a fresh capture, and the agent waits only until the screen changes. Superagent's own windows are left out of what the agent sees, and the stream helper refuses to run unless Superagent itself started it. (66f39cb8, 557bed15, 76cda0fb, 60a4eba0, 31de5a8d, ae0f08d7)
- **Auto-allow says why a card still waits**: injection check, computer use, or the agent's own questions; one yes on an injection-check card covers the rest of the turn. (9ba62621, 0b2604bf, 638e37f0, 16b23521)
- **Floating simulator**: a live, draggable preview that expands to a modal and says who holds a busy device. (3964f017)
- **Conductor**: a timed poll counts as Waiting, not Working, and a Done mark holds while it runs. (5b885c8b)
- **⌘K** has a real-data check of 25 opens from the composer, terminal, browser pane and Settings. (5528ef74)
