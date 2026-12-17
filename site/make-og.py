#!/usr/bin/env python3
"""Generate og.png (1200x630) with Inter — no DejaVu anywhere."""
from PIL import Image, ImageDraw, ImageFont, ImageFilter

W, H = 1200, 630
INK = (8, 9, 11)
TEXT = (243, 245, 248)
TEXT2 = (174, 182, 194)
TEXT3 = (110, 118, 131)
BRAND = (255, 92, 77)
BRAND2 = (255, 139, 122)
MINT = (61, 220, 151)

F_TIGHT = '/tmp/it.ttf'
F_INTER = '/tmp/in.ttf'


def font(path, size, weight):
    f = ImageFont.truetype(path, size)
    try:
        f.set_variation_by_axes([weight])
    except Exception:
        pass
    return f


def glow(size, center, radius, color, alpha):
    layer = Image.new('RGBA', size, (0, 0, 0, 0))
    d = ImageDraw.Draw(layer)
    x, y = center
    d.ellipse([x - radius, y - radius, x + radius, y + radius], fill=color + (alpha,))
    return layer.filter(ImageFilter.GaussianBlur(radius / 2.2))


img = Image.new('RGB', (W, H), INK)
img = Image.alpha_composite(img.convert('RGBA'), glow((W, H), (980, -60), 520, BRAND, 46))
img = Image.alpha_composite(img, glow((W, H), (120, 60), 420, MINT, 22))
img = Image.alpha_composite(img, glow((W, H), (760, 700), 480, (110, 197, 255), 20))
img = img.convert('RGB')
d = ImageDraw.Draw(img)

# ---- logo mark (wedge) ----
cx, cy, R = 96 + 56, 128 + 56, 56
d.pieslice([cx - R, cy - R, cx + R, cy + R], 0, 90, fill=(242, 84, 74))
d.arc([cx - R, cy - R, cx + R, cy + R], 0, 90, fill=(62, 156, 99), width=9)
for dx, dy in ((-18, -30), (4, -16), (-34, -6)):
    d.ellipse([cx + dx - 4, cy + dy - 5, cx + dx + 4, cy + dy + 5], fill=(20, 17, 15))

# ---- wordmark ----
f_word = font(F_TIGHT, 76, 800)
x = cx + R + 26
y = cy - 44
d.text((x, y), 'melon', font=f_word, fill=TEXT)
w1 = d.textlength('melon', font=f_word)
d.text((x + w1, y), 'Base', font=f_word, fill=BRAND)

# ---- tagline ----
f_tag = font(F_INTER, 30, 500)
d.text((96, 286), 'The agent-first backend on Google Drive.', font=f_tag, fill=TEXT2)

f_sub = font(F_INTER, 22, 400)
d.text((96, 336), 'Tables, auth, storage, REST and MCP tools for your AI agent.', font=f_sub, fill=TEXT3)

# ---- divider ----
d.line([(96, 424), (W - 96, 424)], fill=(31, 36, 44), width=1)

# ---- chips row ----
f_chip = font(F_INTER, 17, 600)
chips = ['MCP', 'REST API', 'AUTH', 'STORAGE', 'HOSTING', 'NO SERVER']
x = 96
for c in chips:
    tw = d.textlength(c, font=f_chip)
    d.rounded_rectangle([x, 456, x + tw + 26, 496], radius=9, outline=(42, 48, 58), width=1)
    d.text((x + 13, 465), c, font=f_chip, fill=TEXT2)
    x += tw + 38

# ---- url ----
f_url = font(F_INTER, 19, 500)
url = 'melonbase.pages.dev'
uw = d.textlength(url, font=f_url)
d.text((W - 96 - uw, 470), url, font=f_url, fill=TEXT3)

img.save('og.png', optimize=True)
print('og.png', img.size)
