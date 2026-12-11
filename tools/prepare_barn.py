"""牛小屋（兼 物置小屋）の中の絵（docs/concept/barn_interior.jpg。2026-12-11 Ronnie）をゲーム用にする。

- 1000x750 に縮める（木の家の中と同じく、絵の1px＝ゲームの1px）
- 部屋のまわりの白い紙は、暗い木の色にする（部屋の外が白く見えないように）
出力：public/assets/maps/barn.jpg
使い方：python tools/prepare_barn.py（Pillow だけで動く）
"""
from pathlib import Path

from PIL import Image, ImageChops, ImageDraw, ImageFilter

ROOT = Path(__file__).resolve().parent.parent
SRC = ROOT / 'docs/concept/barn_interior.jpg'
OUT = ROOT / 'public/assets/maps/barn.jpg'
SIZE = (1000, 750)
DARK = (27, 23, 18)


def main():
    im = Image.open(SRC).convert('RGB').resize(SIZE, Image.LANCZOS)
    r, g, b = im.split()
    mn = ImageChops.darker(ImageChops.darker(r, g), b)
    mx = ImageChops.lighter(ImageChops.lighter(r, g), b)
    sat = ImageChops.subtract(mx, mn)
    # 紙：明るくて色の薄い所
    paper = ImageChops.multiply(mn.point(lambda v: 255 if v > 222 else 0), sat.point(lambda v: 255 if v < 26 else 0))
    # 外の縁から続く紙だけを「外」にする（部屋の中の白い所は残す）
    mask = paper.copy()
    w, h = SIZE
    for x in range(0, w, 4):
        for y in (0, h - 1):
            if mask.getpixel((x, y)) == 255:
                ImageDraw.floodfill(mask, (x, y), 128)
    for y in range(0, h, 4):
        for x in (0, w - 1):
            if mask.getpixel((x, y)) == 255:
                ImageDraw.floodfill(mask, (x, y), 128)
    outside = mask.point(lambda v: 255 if v == 128 else 0).filter(ImageFilter.MaxFilter(3))
    soft = ImageChops.lighter(outside, outside.filter(ImageFilter.GaussianBlur(3)))
    out = Image.composite(Image.new('RGB', SIZE, DARK), im, soft)
    out.save(OUT, quality=92)
    print('saved', OUT)


if __name__ == '__main__':
    main()
