# 2.1.37-beta.16

- **Offline shows one line, not thirty:** when the network drops, a chat shows a single "offline" line that counts the tries, instead of a new "Can't reach the API server" bubble every 30 seconds. The agent waits until the network answers, then picks up once from where it stopped, and the same line says it is back online.
- **Older chats fold their runs of offline errors** into one line too, including a single leftover error line.
