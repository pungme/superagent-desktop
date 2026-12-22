# Strips of the frames saved by e2e/perf/switch-ghost-perf.spec.ts (GHOST_SHOTS): python3 scripts/_ghost-strips.py <folder> <out.png> <title>
# One row per switch, one column per moment after the click. Rebuilt from measured times, not a recording:
# the screencast goes through the main process the spec holds busy, so its frames come seconds late. The
# window is the last picture before the click until the new view's measured paint, then the settled new
# view; over it, the test pages whose native view was in the window at that moment, in their test colour.
import base64, glob, io, json, os, sys
from urllib.parse import unquote
from PIL import Image, ImageDraw, ImageFont
src, out, title = sys.argv[1:4]
AT = [-20, 'paint', 150, 300, 450]
W, H, PAD = 560, 350, 14
font = lambda n: ImageFont.truetype('/System/Library/Fonts/Helvetica.ttc', n)
files = sorted(glob.glob(os.path.join(src, '*.json')), reverse=True)
sheet = Image.new('RGB', (PAD + (W + PAD) * len(AT), 50 + (H + 42) * len(files)), '#777')
d = ImageDraw.Draw(sheet)
d.text((PAD, 12), title, font=font(24), fill='white')
for r, f in enumerate(files):
    j = json.load(open(f))
    for c, at in enumerate(AT):
        t = j['paint'] + 12 if at == 'paint' else j['t0'] + at
        old = [x for x in j['frames'] if x['t'] <= j['t0']] or j['frames'][:1]
        fr = j['frames'][-1] if t >= j['paint'] else old[-1]
        im = Image.open(io.BytesIO(base64.b64decode(fr['data']))).convert('RGB')
        k = im.width / 1440
        up = {}
        for e in j['log']:
            if e['t'] <= t: up[e['url']] = e['op'] == 'add'
        for url, on in up.items():
            b = j['boxes'].get(url)
            name = unquote(url.split('/')[-1])
            if not on or not b or name[:2] not in ('A-', 'B-'): continue
            p = Image.new('RGB', (int(b['width'] * k), int(b['height'] * k)), '#e4572e' if name[0] == 'A' else '#2e86ab')
            ImageDraw.Draw(p).text((24 * k, 24 * k), 'Page of ' + name, font=font(int(34 * k)), fill='white')
            im.paste(p, (int(b['x'] * k), int(b['y'] * k)))
        x, y = PAD + c * (W + PAD), 50 + r * (H + 42)
        im.thumbnail((W, H)); sheet.paste(im, (x, y + 26))
        d.text((x, y + 4), f"{os.path.basename(f)[:-5]}   {'new view painted' if at == 'paint' else 'click %+d ms' % at}", font=font(16), fill='white')
sheet.save(out)
