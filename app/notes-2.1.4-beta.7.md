# 2.1.4-beta.7

- **The browser can no longer cover the app**: a parked browser pane sits one pixel inside the window's corner instead of at 0,0, its bounds are clamped to the window, and a watchdog detaches a visible pane whose page stopped reporting.
- **An ask card closes when you type any reply** in the agent's chat, a question back included.
- **Long-running work is supervised by the clock**: a stalled-work notice goes to Main, network outages are retried and not counted, heartbeats repeat, and work catches up after sleep.
- **PDF cards in chat**: a link to a local PDF shows its first page, page count and size, and opens in the pane.
- **Polish**: a stopped agent's hover actions fit a narrow column, and the opened agent's corner menu no longer sits over its text.
- **Phone uploads**: videos of hundreds of slices (up to ~900 MB) are spooled to disk and you get frames back; a final slice sent again after the link fell gets the finished answer.
- **Conductor and agents**: drafts in Mail are proved by reading them back, agents do a step themselves before handing it to you, never go to Brave first unless you ask, and say so when computer use is blocked or an action changed nothing.
