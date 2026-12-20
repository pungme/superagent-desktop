# 2.1.36

- **No chat gets stuck on a model its agent cannot run:** Claude, Codex and Antigravity now each pick a model from their own list, so a chat switched between agents starts on that agent's default instead of failing. When a model is refused anyway, the chat retries once on a model that works, keeps your message, and stops after a few attempts with a clear note instead of looping.
- **Recovery notes are easy to read:** the note that says a model was swapped or a turn failed wraps cleanly and no longer overlaps the time stamp.
