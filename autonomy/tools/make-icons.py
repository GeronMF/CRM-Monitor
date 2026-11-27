"""Генерація іконок застосунку «Автономность»: акумулятор із блискавкою.
Запуск: python3 tools/make-icons.py  (з каталогу autonomy/)"""
from PIL import Image, ImageDraw, ImageFilter
import os

S = 2048  # робоче полотно, потім зменшення з антиаліасингом
OUT = os.path.join(os.path.dirname(__file__), '..', 'app', 'icons')

def lerp(a, b, t):
    return tuple(int(a[i] + (b[i] - a[i]) * t) for i in range(len(a)))

def gradient(size, c1, c2, diagonal=True):
    g = Image.new('RGBA', (size, size))
    px = g.load()
    for y in range(size):
        for x in range(size):
            t = (x + y) / (2 * size) if diagonal else y / size
            px[x, y] = lerp(c1, c2, t)
    return g

def build():
    # Фон: глибокий графіт із легким зеленкуватим відтінком (повний квадрат — maskable-safe)
    small = gradient(256, (22, 28, 34, 255), (6, 9, 12, 255))
    bg = small.resize((S, S), Image.BICUBIC)
    # М'яке зелене сяйво за акумулятором
    glow = Image.new('RGBA', (S, S), (0, 0, 0, 0))
    gd = ImageDraw.Draw(glow)
    gd.ellipse((S*0.18, S*0.22, S*0.82, S*0.86), fill=(48, 209, 88, 120))
    glow = glow.filter(ImageFilter.GaussianBlur(S*0.12))
    bg = Image.alpha_composite(bg, glow)

    d = ImageDraw.Draw(bg)
    # Корпус акумулятора (вертикальний), вміщений у безпечну зону ~62%
    bw, bh = S*0.40, S*0.58
    x0, y0 = (S-bw)/2, S*0.25
    x1, y1 = x0+bw, y0+bh
    r = S*0.075
    stroke = int(S*0.045)
    # Клема
    tw, th = bw*0.36, S*0.055
    d.rounded_rectangle(((S-tw)/2, y0-th-S*0.012, (S+tw)/2, y0+S*0.02), radius=S*0.02, fill=(235, 240, 245, 255))
    d.rounded_rectangle((x0, y0, x1, y1), radius=r, outline=(235, 240, 245, 255), width=stroke)
    # Заповнення зеленим градієнтом
    pad = stroke + S*0.022
    fx0, fy0, fx1, fy1 = x0+pad, y0+pad, x1-pad, y1-pad
    fill = gradient(256, (120, 240, 150, 255), (22, 170, 80, 255), diagonal=False).resize((int(fx1-fx0), int(fy1-fy0)))
    mask = Image.new('L', fill.size, 0)
    ImageDraw.Draw(mask).rounded_rectangle((0, 0, fill.size[0]-1, fill.size[1]-1), radius=r*0.55, fill=255)
    bg.paste(fill, (int(fx0), int(fy0)), mask)
    # Блискавка
    cx, cy = S/2, (fy0+fy1)/2
    k = S*0.0042
    bolt = [(8, -50), (-22, 6), (-2, 6), (-10, 50), (22, -8), (2, -8), (12, -50)]
    pts = [(cx + px*k, cy + py*k) for px, py in bolt]
    shadow = Image.new('RGBA', (S, S), (0, 0, 0, 0))
    ImageDraw.Draw(shadow).polygon([(x+S*0.008, y+S*0.012) for x, y in pts], fill=(0, 60, 20, 140))
    shadow = shadow.filter(ImageFilter.GaussianBlur(S*0.012))
    bg = Image.alpha_composite(bg, shadow)
    ImageDraw.Draw(bg).polygon(pts, fill=(255, 255, 255, 255))
    return bg.convert('RGB')

img = build()
os.makedirs(OUT, exist_ok=True)
for name, size in [('icon-512.png', 512), ('icon-192.png', 192), ('apple-touch-icon.png', 180)]:
    img.resize((size, size), Image.LANCZOS).save(os.path.join(OUT, name), optimize=True)
print('ok')
