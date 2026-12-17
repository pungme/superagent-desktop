# 2.1.23

What is new since 2.1.22.

- **Show-sidebar arrow works again**: the project toolbar no longer lies over it. (6ea74b47)
- **Settings**: one aligned column on the Conductor page, merge and move options, plainer words. (dbef7ff9)
- **Friendly offline and sign-in messages**: no more raw errors, also in relayed and transcript notices; an undecryptable token is never handed to the CLI. (e322be62, 021afe9b)
- **Agent to-do lists**: each worker keeps a required to-do list that feeds the card chip, its progress and the phone's tasks. (7384f55a)
- **What's new card**: a calm, once-per-feature card after an update. (5a2da75b)
- **Dark sidebar Conductor cards** have opaque faces instead of see-through white. (d37bfc56)
- **Auto-allow** says why a card still waits (injection check, computer use, the agent's own questions); one yes on an injection-check card covers the rest of the turn; after a web or email read, ordinary edits and plain commands inside the project pass while risky ones still ask. (9ba62621, 0b2604bf, 638e37f0, 16b23521, 9ba9c9e6)
- **Floating simulator**: a live, draggable preview that expands to a modal and says who holds a busy device; a running simulator shows on its agent's card. (3964f017, dd09c934)
- **Conductor**: a timed poll counts as Waiting, not Working, and a Done mark holds while it runs. (5b885c8b)
- **Less memory**: browser pages sleep, old hidden projects are let go, reply pictures are 640 px. (ec63d2c8)
- **⌘K** has a real-data check of 25 opens. (5528ef74)
