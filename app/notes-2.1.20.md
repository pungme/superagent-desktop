# 2.1.20

What is new since 2.1.19.

- **Delete opens at once**: the confirm sheet appears at the click and fills in after (3-7 ms instead of 1.2-3.3 s). (67b87a8e)
- **Dictation (mic buttons)** in the floating chat (the box and the whole chat), on the start screen and in the agent card composer. (4f691cee, df8b3d3f)
- **Conductor**: no more false "Waiting" / "Stopped" marks, and fewer hedging answers. (efbe98f3)

Every commit since v2.1.19:

- efbe98f3 Conductor: stop false Waiting/Stopped marks and hedging answers
- df8b3d3f Real-data check for the mic in the agent card composer; start-screen dark via the saved theme
- 67b87a8e Delete: the confirm sheet opens at the click and fills in after (3-7 ms instead of 1.2-3.3 s)
- 4f691cee Dictation in the floating chat (box and whole chat), the start screen and the agent card composer

Not in this release: split-screen drag (#455) and search (#466) have not landed on main.
