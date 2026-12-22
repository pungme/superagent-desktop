# 2.1.37-beta.18

- **Auto in the Model menu:** pick Auto and Superagent chooses the Claude model by how hard the task is: Haiku for easy work, Sonnet for normal work, Opus for hard or risky work. It chooses once per chat, shows what it picked and why, and only ever moves up, when work stays broken or gets harder. On a Conductor it is for the new agents it starts. It is off until you pick it, and a model you pick yourself always wins. Claude only.
- **The model list stays current:** the menu now follows an update of the Claude CLI without restarting Superagent, and a chat that reconnects after a crash or a lost network keeps the model you last picked.
- **One quiet line under the message box:** Mode, Keep going, Routing, Answers and Browser now sit behind one settings button, which names the mode and anything you changed. The old Auto switch is now called Keep going.
- **Safer phone pairing:** the Mac shows the code large and asks you to compare it with your phone. If two phones use the same code, neither is paired.
- **Phones stay paired:** a phone you have not used for 90 days is no longer signed out. It stays until you remove it on the Mac.
- **The talk shortcut never leaves the microphone on:** it goes off when the Mac sleeps, locks or switches user, and after 2 minutes without a new word. Putting the panel away ends it too, except in a Talk session.

Known gap: Auto forgets its pick when a chat switches to Codex and back, so it chooses again.
