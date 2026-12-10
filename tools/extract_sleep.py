"""モクちゃんとももっちゅの寝姿を、一覧絵（docs/concept/sprites_sleep.jpg。2026-12-10 Ronnie）から切り出す。

一覧絵は 上段がモクちゃん5枚、下段がももっちゅ5枚。重複した絵と、おかしい絵
（モクちゃんの後ろ姿に、ももっちゅの尻尾が付いている）は使わない。
抜き方は extract_sprites.py と同じ（外側の紙を背景にし、縁は紙の白さに応じて半透明に）。Pillow だけで動く。
出力：public/assets/sprites/<名前>.png
使い方：python tools/extract_sleep.py
"""
from collections import deque
from pathlib import Path

from PIL import Image, ImageFilter

ROOT = Path(__file__).resolve().parent.parent
SRC = ROOT / 'docs/concept/sprites_sleep.jpg'
OUT = ROOT / 'public/assets/sprites'

# 一覧絵の中の範囲。範囲の端にかかる塊（となりの絵）は捨てる
CUTS = {
    'moku-sleep-front': (108, 255, 476, 870),
    'moku-sleep-quarter': (520, 255, 910, 870),
    'moku-sleep-side': (906, 252, 1366, 860),
    'momo-sleep-front': (124, 990, 478, 1690),
    'momo-sleep-side': (1292, 990, 1832, 1590),
    'momo-sleep-back': (1878, 990, 2228, 1680),
}
# 縮める倍率は仲間ごとに1つ。正面の絵を、起きている正面の絵と同じ高さ（150px）にする
BASE_HEIGHT = 150


def components(mask, w, h):
    """真の画素のつながり（上下左右）ごとに、番号の一覧を返す"""
    seen = bytearray(w * h)
    for start in range(w * h):
        if not mask[start] or seen[start]:
            continue
        seen[start] = 1
        queue, found = deque([start]), []
        while queue:
            i = queue.popleft()
            found.append(i)
            x = i % w
            for j in (i - w, i + w, i - 1 if x > 0 else -1, i + 1 if x < w - 1 else -1):
                if 0 <= j < w * h and mask[j] and not seen[j]:
                    seen[j] = 1
                    queue.append(j)
        yield found


def to_image(mask, w, h):
    return Image.frombytes('L', (w, h), bytes(255 if v else 0 for v in mask))


def cut(img, box, holes):
    sub = img.crop(box)
    w, h = sub.size
    px = list(sub.getdata())
    paper = [min(p) > 226 and max(p) - min(p) < 24 for p in px]
    bg = bytearray(w * h)
    for comp in components(paper, w, h):
        if any(i < w or i >= w * (h - 1) or i % w in (0, w - 1) for i in comp):
            for i in comp:
                bg[i] = 1
    if holes:  # 尻尾などに囲まれた、真っ白な紙の所も抜く（白いおなかのあるモクちゃんには使わない）
        pure = [not bg[i] and min(p) > 238 and max(p) - min(p) < 14 for i, p in enumerate(px)]
        for comp in components(pure, w, h):
            if len(comp) > 120:
                for i in comp:
                    bg[i] = 1
    fg = [not b for b in bg]
    # ひげなど細い線もいっしょになるよう、少し太らせてから塊にする。端にかかる塊と小さなごみは捨てる
    grown = list(to_image(fg, w, h).filter(ImageFilter.MaxFilter(7)).getdata())
    keep = bytearray(w * h)
    for comp in components(grown, w, h):
        edge = any(i < w or i >= w * (h - 1) or i % w in (0, w - 1) for i in comp)
        if not edge and len(comp) > 600:
            for i in comp:
                keep[i] = fg[i]
    mask = to_image(keep, w, h)
    inner = list(mask.filter(ImageFilter.MinFilter(5)).getdata())
    alpha = bytearray(w * h)
    for i, p in enumerate(px):
        if inner[i]:
            alpha[i] = 255
        elif keep[i]:
            alpha[i] = round(255 * max(0.35, min(1.0, (250 - sum(p) / 3) / 40)))
    soft = Image.frombytes('L', (w, h), bytes(alpha)).filter(ImageFilter.GaussianBlur(0.6))
    near = list(mask.filter(ImageFilter.MaxFilter(3)).getdata())
    alpha = [a if n else 0 for a, n in zip(soft.getdata(), near)]
    # 紙の白が混ざった縁の色を、本来の色に戻す
    rgba = []
    for p, a in zip(px, alpha):
        k = max(a / 255, 0.05)
        rgba.append(tuple(max(0, min(255, round((c - (1 - k) * 250) / k))) for c in p) + (a,))
    out = Image.new('RGBA', (w, h))
    out.putdata(rgba)
    bbox = out.getchannel('A').point(lambda a: 255 if a > 8 else 0).getbbox()
    assert bbox, f'何も残らなかった（範囲 {box} の端に絵がかかっていないか確かめる）'
    return out.crop(bbox)


def main():
    img = Image.open(SRC).convert('RGB')
    cuts = {name: cut(img, box, name.startswith('momo')) for name, box in CUTS.items()}
    for name, part in cuts.items():
        k = BASE_HEIGHT / cuts[f'{name[:4]}-sleep-front'].height
        size = (round(part.width * k), round(part.height * k))
        # 透明な所の色がにじまないよう、不透明さを掛けた形（RGBa）で縮める
        part.convert('RGBa').resize(size, Image.LANCZOS).convert('RGBA').save(OUT / f'{name}.png')
        print(f'  {name}.png {size[0]}x{size[1]}')


if __name__ == '__main__':
    main()
