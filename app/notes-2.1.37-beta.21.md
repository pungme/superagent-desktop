# 2.1.37-beta.21

- **Your message no longer vanishes in a long chat:** a message sent while a long chat was still loading could disappear from the screen and was not saved. It now stays, once, with its picture. A message lost this way before goes back where you sent it when Superagent can be sure of its place.
- **A question no longer stops a running build or test:** when you write to a Conductor in the middle of a long step, the step moves to the background and keeps running while you get your answer. If a step cannot move, it is stopped, and the Conductor is told to start it again after answering you. Work that already runs in the background is never ended by a question.
- **Clearer words instead of "Interrupted":** the chat now says what happened in a quiet line, such as "Answering you. The step keeps running meanwhile." or "Paused what it was doing to answer you."
- **Several messages stay in order:** when you correct an agent while it works, everything it has not answered yet reaches it together, with your newest message last. Stop also works while an agent is being interrupted.
- **Finished reviews say what they found:** a review now reads "Reviewed · passed" or, in red, "Reviewed · problems found", and shows who it was sent back to.
- **Quick review when you ask for one:** ask a Conductor for a quick review, for example of a pull request, and it reads the changes itself, which is much faster, without running tests. You can also switch a running review to a quick one. The full review stays the default, and the check before work lands always runs in full.
- **The Default workspace wears your app icon:** it follows the icon you chose in Settings: a colour, your own colour or your picture.
- **No more dot on the logo in the message box** when a setting is changed.
