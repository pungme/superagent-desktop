# 2.1.30

- **Add an API key from the chat:** the Account menu of a Claude chat ends with **Add API key…**. Paste a key from console.anthropic.com (any Anthropic key kind), Superagent checks it with Anthropic, saves it, and the chat switches to it right there. No trip to Settings.
- **See what an API key costs:** a key account now shows its spend, **Today** and **This month** (cost, tokens and turns), in Settings → Agents and in the chat's Account menu. The numbers are counted from Superagent's own runs on the key (Anthropic's usage API needs an Admin key), so they cover use from this version on; console.anthropic.com shows everything done with the key.

Includes 2.1.29: API keys you add in Settings now show up in the Account menu of chats that are already open.
