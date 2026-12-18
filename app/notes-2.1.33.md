# 2.1.33

- **Usage meter in a narrow sidebar:** never a bare logo any more. With an API key (no allowance to show) the foot reads "✳ Claude API"; with a usage number it shows the ring, "42% 5h", and "Claude" once there is room. The tooltip says an API key is billed per use.
- **Cheaper long pauses:** agents keep a one-hour prompt cache on API keys, usage credits and sub-agents, so a pause of more than five minutes no longer re-writes the whole conversation.
- **Conductor:** "Ready to check" is now the Conductor's own queue: it checks finished agents itself, a few at a time, and only brings you what needs a person (a real device, a sign-in, a payment).
- **Branch names:** Conductor agents' branches are named from their brief instead of "person-s-own-words-N".
- **Faster panes:** opening Browser, To-dos and Files beside the Conductor's agent list is up to 3× faster.
- **Antigravity card:** the Claude group names its models (Claude Opus & Sonnet).
- **Apple Private Cloud** works on Macs registered on the development team.
- **PR auto-fix:** refuses shell writes into CI workflow files and keeps its armed fixers across restarts.
