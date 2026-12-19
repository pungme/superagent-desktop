# 2.1.35-beta.1

- **Lean instruction files:** CLAUDE.md or AGENTS.md goes with every agent request, so a big one costs tokens on every turn. When a project's file grows past 40 KB, the Conductor prepares a split into a short index plus topic notes (moved word for word) and hands it to one agent to land. Files your colleagues also edit are asked about first. On by default; switch it off in Settings › Conductor › Tokens.
