# Superagent 2.1.38-beta.17

**Your Mac is ready for the iPhone's new Live Activity, sites that ask for a password in a window now work, and the editor keeps what you typed.**

## Live Activity on iPhone (the Mac's part)

You see it once the next TestFlight version of the iPhone app is out. This Mac version alone changes nothing on your iPhone.

- **One card on the Lock Screen and in the Dynamic Island** says if Superagent is still working, needs you, or is finished. It starts while the iPhone app is open.
- **Your Mac keeps the card up to date after you leave the app.** That needs this Mac version. With an older one, the card says “Last seen” two minutes after you leave the iPhone app.
- **It shows counts only**, never names, questions or commands. What the card says is sealed on its way from your Mac, so Apple and the relay cannot read it.
- **If your Mac sleeps or Superagent quits, the card says so.** After ten minutes without news from your Mac it says “Last seen”.
- **A card lasts up to eight hours.** Open the iPhone app to start a new one. Swipe it away and it stays away for that work.
- **You can turn it off** in the iPhone app's Settings.
- **Not tried yet:** the card on a real iPhone.

## Browser

- **Sites that ask for a user name and password in a window now work.** The window names the site that asks and warns you when the connection is not encrypted. Before, you only saw the site's error page.
- **Only you can answer it.** While the page is open, agents in that chat cannot use the browser, and no agent can use your Mac's screen. Agents in that chat cannot open that site until Superagent restarts, so they cannot work on a site behind this kind of sign-in.
- **A name and password typed in the address bar are not kept** in the history, and are not sent to a search engine without asking you.

## Files

- **The editor never drops what you typed** when you close a file or switch to another one. Quitting Superagent still loses words that were not saved.
- **A failed save says “Could not save”** and keeps your text, with Try Again and Discard Changes.
- **Only files the editor can write back correctly open for editing.** Files in other text formats are left alone.

## Conductor

- **Your yes goes only to the agent that asked.** Before, picking “Merge” for one agent could reach others too. When it is not clear which one you mean, the Conductor asks.
- **It hands bigger work to an agent** instead of building it itself, also when you say “don't do it yourself”.
- **Review cards keep small points visible** while a test run is still missing, and you can check them off.

## Agents and Inbox

- **The search icon above the agents opens the quick search**, as ⌘K does. It is now always visible, also in a narrow list.
- **Inbox stops at once when you delete it.** Nothing is saved or sent after that, and agents cannot press anything in it.

This is a desktop beta, not a stable release.
