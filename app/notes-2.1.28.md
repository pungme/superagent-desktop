# 2.1.28

- **Picking an account works again:** in 2.1.27, an account on extra-usage credits pulled every chat back to it, so choosing another account in a chat did nothing. An account you pick by hand now stays picked; it gives way only when Claude itself says it is out.
- **More Claude key kinds:** Add account… → "Use an API key or token" now takes any Anthropic key (`sk-ant-api03-…`, `sk-ant-usr-…`), not only the Console's `sk-ant-api03-…`. Superagent checks the key with Anthropic once when you add it (a call that runs no model) and uses it the way Anthropic accepts it; a key Anthropic refuses is not added, with Anthropic's reason.

Includes 2.1.27: Claude runs on extra usage credits, and your own message is always tried.
