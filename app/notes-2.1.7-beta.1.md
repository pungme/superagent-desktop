# 2.1.7-beta.1

What is new since 2.1.6.

- **Updates ignore the Windows beta release**: the update feed no longer trips over releases that are not versions.
- **Conductor**: a check tool (is it on main, released, live), roles when it spawns agents, and agents stuck on tooling are flagged.
- **A close you ask for goes through**: asking the Conductor to close or clean up an agent now stands, and the refusal no longer says to wait 24 h.
- **Conductor is more concise and acts on your goal**: it does an ordered push to main itself and no longer leaves messages stuck behind a step.
