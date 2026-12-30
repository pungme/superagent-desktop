# Superagent 2.1.38-beta.9

**The Conductor keeps its memory small and survives a dropped connection, so it answers again.**

- **It cleans itself:** a Conductor now compacts its conversation at about 150,000 to 220,000 tokens instead of 370,000. Those took 5 to 17 minutes. Long conversations had to be sent to the model in full after a pause, which took minutes and sometimes ended in "No response from API".
- **Between turns:** it tidies up while you are quiet, and gives way to your message when there is still room.
- **Lighter messages:** only what changed about your agents is sent with each message, not the whole list every time.
- **A dropped connection:** your queued messages and pictures are kept and sent once, in order. It waits for the old process to end before starting another, and pauses with a note after five tries.
- **Fewer holds:** an agent is held for the Mac only when macOS itself reports critical memory pressure. A high load or macOS's warning level holds nothing. "Out of memory" is only said when macOS says so.

The first message to a Conductor that is already large may wait once while it compacts.
