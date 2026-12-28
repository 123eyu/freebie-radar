#!/usr/bin/env python3
"""从 App 启动图标原稿 `docs/icon-app-source.webp` 重出各密度启动图标 PNG。

依赖：Python 3 + Pillow（`python -m pip install pillow`）。
用法：在仓库根目录执行 `python scripts/render-app-launcher-icons.py`。

说明：
- 不做任何矢量/AI 重绘，只做原图像素处理：取原稿纵向渐变补齐四角黑底、
  按白度 min(r,g,b) 提取白色 FR 笔画与信号点、对不同小尺寸做光学线宽补偿（MaxFilter），
  再按各档真实像素尺寸用 LANCZOS 缩放并用 8× 超采样遮罩裁圆角/正圆。
- 输出：
  - `mipmap-{density}/ic_launcher.png` 与 `ic_launcher_round.png`（48/72/96/144/192）
  - `drawable-{density}/ic_launcher_background.png`（108/162/216/324/432）
  - `drawable-{density}/ic_launcher_foreground.png`（透明底白 FR，落在 66dp 安全圆内）
  - `drawable-{density}/ic_launcher_monochrome.png`（Android 13 主题图标纯白剪影）
- 通知小图标 `ic_stat_radar*` 不在本脚本范围内，仍以 `docs/logo.svg` 为准。
"""
from pathlib import Path

from PIL import Image, ImageDraw, ImageFilter

ROOT = Path(__file__).resolve().parents[1]
SRC = ROOT / "docs" / "icon-app-source.webp"
RES = ROOT / "app" / "android" / "app" / "src" / "main" / "res"

LEGACY_SIZES = {"mdpi": 48, "hdpi": 72, "xhdpi": 96, "xxhdpi": 144, "xxxhdpi": 192}
LAYER_SIZES = {"mdpi": 108, "hdpi": 162, "xhdpi": 216, "xxhdpi": 324, "xxxhdpi": 432}


def supersample_mask(size: int, mode: str) -> Image.Image:
    s = size * 8
    m = Image.new("L", (s, s), 0)
    d = ImageDraw.Draw(m)
    if mode == "circle":
        d.ellipse((0, 0, s - 1, s - 1), fill=255)
    else:
        d.rounded_rectangle((0, 0, s - 1, s - 1), radius=int(s * 0.225), fill=255)
    return m.resize((size, size), Image.Resampling.LANCZOS)


def main() -> None:
    im = Image.open(SRC).convert("RGBA")
    w, h = im.size
    px = im.load()

    # 1. 用原稿左右干净蓝底列（避开 FR 主体 x∈[455,1180]）取平滑纵向渐变，替换四角黑像素
    cols = list(range(340, 430, 3)) + list(range(1265, 1355, 3))
    rows = []
    for y in range(h):
        triples = sorted(px[xx, y][:3] for xx in cols)
        rows.append(triples[len(triples) // 2])

    half = 31
    smooth_bg = []
    for y in range(h):
        seg = rows[max(0, y - half) : min(h, y + half)]
        n = len(seg)
        smooth_bg.append(
            (
                sum(p[0] for p in seg) // n,
                sum(p[1] for p in seg) // n,
                sum(p[2] for p in seg) // n,
            )
        )

    bg_full = Image.new("RGBA", (w, h), (0, 0, 0, 255))
    bg_px = bg_full.load()
    for y in range(h):
        r, g, b = smooth_bg[y]
        for x in range(w):
            bg_px[x, y] = (r, g, b, 255)

    # 2. 只在 FR + 扫描线 + 信号点包围窗内按白度 min(r,g,b) 提取，隔离蓝色背景与装饰雷达环
    alpha_l = Image.new("L", (w, h), 0)
    al_px = alpha_l.load()
    for y in range(505, 1120):
        for x in range(430, 1210):
            a = (min(px[x, y][:3]) - 105.0) / 145.0
            if a > 0:
                al_px[x, y] = int(round(min(1.0, a) * 255))

    alpha_base = alpha_l.filter(ImageFilter.MaxFilter(7)).filter(ImageFilter.GaussianBlur(0.9))
    alpha_med = alpha_l.filter(ImageFilter.MaxFilter(11)).filter(ImageFilter.GaussianBlur(1.0))
    alpha_small = alpha_l.filter(ImageFilter.MaxFilter(15)).filter(ImageFilter.GaussianBlur(1.1))
    mono_alpha = alpha_base.point(lambda v: min(255, max(0, int((v - 25) * 1.85)))).filter(
        ImageFilter.GaussianBlur(0.5)
    )

    fg_adaptive = Image.new("RGBA", (w, h), (255, 255, 255, 0))
    fg_adaptive.putalpha(alpha_base)
    mono_adaptive = Image.new("RGBA", (w, h), (255, 255, 255, 0))
    mono_adaptive.putalpha(mono_alpha)

    # 3. 传统图标底板：保留原图同心淡环，四角黑像素替换为平滑渐变，叠加光学补偿后的白笔画
    keep = Image.new("L", (w, h), 255)
    kp = keep.load()
    for y in range(h):
        for x in range(w):
            r, _, b, _ = px[x, y]
            if b < 16 and r < 12:
                kp[x, y] = 0
    keep = keep.filter(ImageFilter.GaussianBlur(2.5))
    base_square = bg_full.copy()
    base_square.paste(im, (0, 0), keep)

    masters = {}
    for key, alpha in (("large", alpha_base), ("med", alpha_med), ("small", alpha_small)):
        layer = Image.new("RGBA", (w, h), (255, 255, 255, 0))
        layer.putalpha(alpha)
        m = base_square.copy()
        m.alpha_composite(layer)
        masters[key] = m

    for dens, size in LEGACY_SIZES.items():
        src = masters["small"] if size == 48 else (masters["med"] if size in (72, 96) else masters["large"])
        mdir = RES / f"mipmap-{dens}"
        mdir.mkdir(parents=True, exist_ok=True)
        sq = src.resize((size, size), Image.Resampling.LANCZOS)
        sq.putalpha(supersample_mask(size, "round"))
        sq.save(mdir / "ic_launcher.png")
        ci = src.resize((size, size), Image.Resampling.LANCZOS)
        ci.putalpha(supersample_mask(size, "circle"))
        ci.save(mdir / "ic_launcher_round.png")

    for xml_name in ("ic_launcher_background.xml", "ic_launcher_foreground.xml", "ic_launcher_monochrome.xml"):
        xp = RES / "drawable" / xml_name
        if xp.exists():
            xp.unlink()

    for dens, size in LAYER_SIZES.items():
        ddir = RES / f"drawable-{dens}"
        ddir.mkdir(parents=True, exist_ok=True)
        bg_full.resize((size, size), Image.Resampling.LANCZOS).save(ddir / "ic_launcher_background.png")
        fg_adaptive.resize((size, size), Image.Resampling.LANCZOS).save(ddir / "ic_launcher_foreground.png")
        mono_adaptive.resize((size, size), Image.Resampling.LANCZOS).save(ddir / "ic_launcher_monochrome.png")

    for dens in ("mdpi", "xxxhdpi"):
        p = RES / f"mipmap-{dens}" / "ic_launcher.png"
        im_s = Image.open(p).convert("RGBA")
        hist = im_s.split()[3].histogram()
        total = im_s.size[0] * im_s.size[1]
        zero = hist[0]
        print(f"{p.relative_to(ROOT).as_posix()} {im_s.size} alpha==0: {zero}/{total}={zero/total*100:.1f}%")


if __name__ == "__main__":
    main()
