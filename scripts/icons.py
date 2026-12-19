# Draws every app icon from one shape: the home screen's switch on turquoise.
# usage: python scripts/icons.py   (needs Pillow)
import os
from PIL import Image, ImageDraw

ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..')
FIRUZE, INK, WHITE, GREY = (69, 208, 198, 255), (18, 48, 47, 255), (255, 255, 255, 255), (120, 138, 137, 255)
S = 1024


def switch(d, track, thumb, on=True, width=0.66, cx=S / 2, cy=S / 2):
    w = S * width
    h = w * 0.5
    x0, y0 = cx - w / 2, cy - h / 2
    d.rounded_rectangle([x0, y0, x0 + w, y0 + h], h / 2, fill=track)
    pad = h * 0.1
    r = h - 2 * pad
    tx = x0 + pad if on else x0 + w - pad - r
    d.ellipse([tx, y0 + pad, tx + r, y0 + pad + r], fill=thumb)


def canvas(bg=None, radius=0.23):
    im = Image.new('RGBA', (S, S), (0, 0, 0, 0))
    d = ImageDraw.Draw(im)
    if bg:
        d.rounded_rectangle([0, 0, S - 1, S - 1], S * radius, fill=bg)
    return im, d


def save(im, path, size):
    path = os.path.join(ROOT, path)
    os.makedirs(os.path.dirname(path), exist_ok=True)
    im.resize((size, size), Image.LANCZOS).save(path)


app, d = canvas(FIRUZE)
switch(d, INK, WHITE)
save(app, 'resources/icons/app.png', 512)
app.resize((256, 256), Image.LANCZOS).save(os.path.join(ROOT, 'resources/icons/app.ico'), sizes=[(n, n) for n in (16, 24, 32, 48, 64, 128, 256)])

for name, track, on in (('on', (21, 170, 160, 255), True), ('off', GREY, False)):
    im, d = canvas()
    switch(d, track, WHITE, on, width=0.98)
    save(im, f'resources/icons/tray-{name}.png', 32)

RES = 'android/app/src/main/res'
fg, d = canvas()
switch(d, INK, WHITE, width=0.44)
for dpi, k in (('mdpi', 1), ('hdpi', 1.5), ('xhdpi', 2), ('xxhdpi', 3), ('xxxhdpi', 4)):
    save(fg, f'{RES}/mipmap-{dpi}/ic_foreground.png', int(108 * k))
    im, d = canvas()
    # Status-bar icons are a white mask, so the thumb is a hole.
    switch(d, WHITE, (0, 0, 0, 0), width=0.92)
    save(im, f'{RES}/drawable-{dpi}/ic_stat.png', int(24 * k))
