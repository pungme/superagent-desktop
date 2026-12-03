# 2.1.3-beta.95

- **An expired sign-in asks you to sign in again**: when a login runs out, the chat no longer shows a raw error or goes quiet. It retries the same account if it was renewed elsewhere, otherwise switches to another signed-in account and resends. If none works, a Sign in card appears, signs you in and sends the message again. The agent shows "Needs you · sign in" and Settings marks the account "Sign-in expired".
- **Agents are no longer held back for "no free memory" when there is plenty**: the memory check now counts what macOS can actually hand out (cached files included) and its memory pressure, so agents wait only when memory is really short. The message shows how much is available.
- **Statistics has icons**: each project row shows the project's own icon, its bar takes the icon's colour, and every section and figure has a small icon.
- **Closed agents say when they will be deleted**: the Closed list says how long closed agents are kept, with a link to change it, and each card says "deletes in 5 days", "deletes tomorrow" or "kept: unmerged work".
- **Agent search forgives**: words in any order, small typos and missing dots or dashes still find the agent ("beta94" finds beta.94). Titles rank first and the matched letters are highlighted, in the agents list and in ⌘K.
- **Stopped and Closed dots in the agents list look right**: the hollow dots no longer show the line running through them.
- **Pictures in an agent's report stay**: screenshots an agent reports are kept even after it cleans up its folder, on the Mac and on the phone. If one really is gone, it says "Picture no longer on disk".
