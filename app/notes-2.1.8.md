# 2.1.8

What is new since 2.1.7.

- **Much less CPU when idle with many agents**: the app no longer redraws everything when nothing changed. With about 100 agents open, idle CPU dropped from 21-35% to about 12% for the app and from 36-43% to about 13% for the window.
- **No more crash-report storms**: the app's tests refuse an old Node before they crash, and the macOS crash reporter's CPU now counts as a busy Mac, so agents hold off heavy work while it runs.
