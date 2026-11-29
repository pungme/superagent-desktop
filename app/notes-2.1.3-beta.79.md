# 2.1.3-beta.79

- Fixed: the Conductor screens could show unstyled (plain grey buttons, no layout) because of a broken piece of CSS. It is fixed, and a new check now stops a broken stylesheet from ever shipping.
- The Conductor verifies work. It can start an independent reviewer agent to check what another agent did, routes the verdict (fix it, or move on), and shows a review chip on the agent's row.
- The Conductor offers to land finished work once, as a clickable choice, and never merges without your yes.
- Messages between you, the Conductor and the agents now travel along the spine line, with a small pulse, a bloom when an agent reports back, and a gentle breath on agents that need you.
- Pictures an agent sends show as thumbnails in its row (up to three plus a count). Click one to open it large, or hover for a preview.
- When the Conductor sends something to an agent, the receipt names that agent (icon, title, number). Click it to open the agent.
- The agents list shows which account each agent runs on when you use two or more accounts. The keeper no longer nudges an agent that stopped because it hit the usage limit.
- iPhone: this build adds what the iPhone Conductor needs from the Mac (`conductor.overview`, `conductor.image`, a receipt's target agent, and `machine.conductor` level 2). Update the Mac to this beta for the iPhone Conductor to work fully.
