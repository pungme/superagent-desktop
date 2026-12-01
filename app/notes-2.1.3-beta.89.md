# 2.1.3-beta.89

- **One card for an opened agent.** Its header and chat sit together in one card.
- **Narrow windows.** The Conductor and an opened agent keep their chat readable at narrow widths: nothing squeezed or clipped.
- **Pictures where they belong.** A question shows only the pictures of its own message.
- **What runs in the background.** Agent cards show a small "Running in background" row.
- **Calmer sidebar cards.** No ticket pill; the line reads like "2 need you · Instagram login block".
- **Idle agents sleep.** An agent nobody is looking at stops its process after 10 minutes of quiet (Settings → Agents → Memory) and picks up where it left off on the next message.
- **Tidier disk.** Superagent clears the data copies agents leave behind, and Xcode builds of agent folders that are gone.
- **Xcode build cap.** An Xcode build or e2e run held by its cap waits up to 10 minutes unless the Mac is idle.
- **Finished agents stay until you see them.** The Conductor can't close an agent whose report you haven't seen.
- **No false finishes.** An agent narrating its next step is no longer reported as finished.
