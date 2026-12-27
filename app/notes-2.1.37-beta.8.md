# 2.1.37-beta.8

- **Much less CPU when Superagent sits open:** after a few hours the window could use most of a core even with the Mac idle. The fades at the bottom of the agents list and along the line no longer make every frame do extra work. Switching between Conductors 60 times now takes 6-18 % of a core instead of 49 %.
- **A model pick shows at once:** after you pick another model (or the Conductor switches an agent's model), the Model row names the new model straight away instead of the old one until the next turn.
- **The bigger simulator floats:** opening an agent's simulator from its card, or enlarging a chat's preview, gives a floating panel instead of covering the window. The chat, its message box and the agents list stay usable. Drag it by its header, resize it from its lower-left corner; it remembers where you put it.
