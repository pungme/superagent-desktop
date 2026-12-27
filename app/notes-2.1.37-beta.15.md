# 2.1.37-beta.15

- **Runaway logs no longer fill the disk:** every 10 minutes Superagent empties any log file of 1 GB or more that git ignores in your projects and agents' folders (a test emulator stuck in a loop wrote 61 GB in an hour). It is emptied, not deleted, so whatever writes it keeps working.
- **Finished agents' folders clean up by themselves:** an agent that is Done and idle for a day, with its work pushed, has its folder removed.
