# 2.1.38-beta.3

- **"needs fixes" goes away when the work is really done:** cards stayed red although every finding was checked, because of build output and local settings that git ignores in the agent's folder. Those no longer count. The label clears by itself within about a minute of starting this version. Edits nobody committed, and commits nobody looked at, still keep it red.
- **It says what holds a label red:** the Conductor now gets the file or the commit by name.
- **Checking for updates recovers by itself:** when macOS cuts the app's network service, the update check and the download start again, and so do pictures from the web. The update button in About keeps its place.
- **Agent cards line up:** the running row, the review label and the simulator start on the same left edge.
