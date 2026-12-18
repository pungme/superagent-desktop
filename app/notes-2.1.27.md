# 2.1.27

- **Claude runs on your extra usage credits:** when a plan's 5-hour or weekly allowance is used up but extra usage is on (credits on claude.ai), Superagent keeps the account in use instead of holding every chat with "Every account is out of allowance". The account's Model row shows "Credits" instead of a red 100%, and Settings → Agents says "Extra usage on".
- **Your message is always tried:** a message you type to an account Superagent thinks is out (and no other account can take it) now goes to Claude anyway, so credits bought or a limit reset since are picked up at once. If Claude still refuses, you see the usual pause line; Superagent's own carry-ons still wait for the reset.
- **Anthropic API keys:** Settings → Agents → Claude → Add account… → "Use an API key or token" now takes an API key from console.anthropic.com (`sk-ant-api03-…`) as well as a `claude setup-token` token. Chats on it run on that key, billed to its Console credits.
