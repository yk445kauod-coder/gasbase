"""Draw the gasBase mark and lockup as PNG at every size we ship."""
from PIL import Image, ImageDraw, ImageFont
import math, os

OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'brand')
os.makedirs(OUT, exist_ok=True)

BLUE, BLUE_DEEP, INK, WHITE = (26, 115, 232), (21, 87, 176), (32, 33, 36), (255, 255, 255)
FONT = '/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf'

def bez(p0, p1, p2, p3, n=40):
    return [((1-t)**3*p0[0] + 3*(1-t)**2*t*p1[0] + 3*(1-t)*t*t*p2[0] + t**3*p3[0],
             (1-t)**3*p0[1] + 3*(1-t)**2*t*p1[1] + 3*(1-t)*t*t*p2[1] + t**3*p3[1])
            for t in [i/n for i in range(n + 1)]]

def flame(scale=1.0, offset=(0, 0)):
    pts = bez((60, 14), (72, 33), (84, 45), (84, 60))
    pts += [(60 + 24*math.cos(math.radians(a)), 60 + 24*math.sin(math.radians(a))) for a in range(0, 181, 6)]
    pts += bez((36, 60), (36, 45), (48, 33), (60, 14))[::-1][1:]
    return [((x)*scale + offset[0], (y)*scale + offset[1]) for x, y in pts]

def mark(size, radius=0.25):
    ss = 4
    W = size * ss
    img = Image.new('RGBA', (W, W), (0, 0, 0, 0))
    grad = Image.new('RGBA', (W, W))
    gd = ImageDraw.Draw(grad)
    for i in range(W):
        t = i / max(1, W - 1)
        gd.line([(i, 0), (i, W)], fill=tuple(int(BLUE[c]*(1-t) + BLUE_DEEP[c]*t) for c in range(3)) + (255,))
    mask = Image.new('L', (W, W), 0)
    ImageDraw.Draw(mask).rounded_rectangle([0, 0, W - 1, W - 1], radius=int(W*radius), fill=255)
    img.paste(grad, (0, 0), mask)
    d = ImageDraw.Draw(img)
    s = W / 120.0
    d.polygon(flame(s), fill=WHITE)
    d.polygon([(x*s, y*s) for x, y in [(31, 94), (89, 94), (89, 105), (31, 105)]], fill=WHITE + (235,))
    return img.resize((size, size), Image.LANCZOS)

def lockup(w=520, h=140):
    ss = 3
    img = Image.new('RGBA', (w*ss, h*ss), (0, 0, 0, 0))
    m = mark(120*ss)
    img.paste(m, (10*ss, 10*ss), m)
    d = ImageDraw.Draw(img)
    f = ImageFont.truetype(FONT, int(62*ss))
    d.text((158*ss, 40*ss), 'gas', font=f, fill=INK)
    gw = d.textlength('gas', font=f)
    d.text((158*ss + gw, 40*ss), 'Base', font=f, fill=BLUE)
    return img.resize((w, h), Image.LANCZOS)

for s in (16, 32, 64, 128, 256, 512, 1024):
    mark(s).save(os.path.join(OUT, 'mark-%d.png' % s))
mark(180).save(os.path.join(OUT, 'apple-touch-icon.png'))
lockup().save(os.path.join(OUT, 'logo.png'))

og = Image.new('RGB', (1200, 630), (248, 249, 250))
m = mark(300)
og.paste(m, (450, 90), m)
d = ImageDraw.Draw(og)
f1 = ImageFont.truetype(FONT, 74)
f2 = ImageFont.truetype(FONT, 32)
title = 'gasBase'
tw = d.textlength(title, font=f1)
d.text(((1200 - tw)/2, 420), title, font=f1, fill=INK)
sub = 'Backend on your own Google Drive'
sw = d.textlength(sub, font=f2)
d.text(((1200 - sw)/2, 515), sub, font=f2, fill=(95, 99, 104))
og.save(os.path.join(OUT, 'og.png'))
print('brand pngs written')
