# 2.1.36

- **No chat gets stuck on a model its agent cannot run:** Claude, Codex and Antigravity now each pick a model from their own list, so a chat switched between agents starts on that agent's default instead of failing. When a model is refused anyway, the chat switches to the agent's default and retries by itself (waiting at most 30 seconds between tries), keeps your message, and only stops at a real usage or context limit. You can stop it at any time.
- **Recovery notes are easy to read:** the note that says a model was swapped or a turn failed wraps cleanly and no longer overlaps the time stamp.
