"""The phone's pictures for docs/shots, cut from what the real app drew, as WebP.
python3 scripts/landing-phone-save.py <landing-phone-shots out> <landing-builder-shots out> <landing-apps out> ../docs/shots"""
import sys
from pathlib import Path
from PIL import Image

phone, builder, apps, out = map(Path, sys.argv[1:5])
W = 880  # twice as many pixels as the widest phone shows it
PANEL = (886, 16, 1784, 1166)  # the agent's page in landing-apps/pictures.ts's small window, without the sidebar
jobs = {
    'deck': (phone / 'deck.png', None), 'form': (phone / 'form.png', None), 'build-test': (phone / 'test.png', None),
    'build-parallel': (builder / 'parallel.png', (1215, 130, 2060, 890)),  # the agents' column, with its line to the chat
    **{f'app-{n}': (apps / f'{n}-phone.png', PANEL) for n in ('pricewatch', 'leasecheck', 'crashreader')},
}
for name, (src, box) in jobs.items():
    im = Image.open(src).convert('RGB')
    im = im.crop(box) if box else im
    w = min(W, im.width)
    im = im.resize((w, round(im.height * w / im.width)), Image.LANCZOS)
    to = out / f'{name}-phone-light-{w}.webp'
    im.save(to, quality=86, method=6)
    print(to.name, im.size, to.stat().st_size)
