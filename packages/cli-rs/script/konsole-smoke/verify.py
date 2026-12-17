"""Check actual Konsole pixels, not the native image reservation or decode count."""
from pathlib import Path
import re
import sys
from PIL import Image, ImageChops

root = Path(sys.argv[1])
colors = {
    "blue": (130, 177, 255), "green": (115, 211, 172),
    "red": (255, 139, 147), "purple": (194, 164, 255), "orange": (255, 208, 138),
}
trace = (root / "trace").read_bytes()
flow = len(sys.argv) > 2 and sys.argv[2] == "flow"
if flow:
    assert not re.search(rb"\x1bP[0-9;]*q|\x1b_Ga=[tp],", trace), "flow must use native cells"
    for marker in ["Start backup", "Retry", "▼", "◀", "5 → 3"]:
        assert marker.encode() in trace, ("missing native flow marker", marker)
    colors = {k: colors[k] for k in ["blue", "orange"]}

for i in [1, 2, 3]:
    image = Image.open(root / f"grab-{i}.png").convert("RGB")
    assert image.size == ((1200, 1500) if i == 2 else (1920, 1080)), (i, image.size)
    # Exclude chrome and the right sidebar in this fixed fixture.
    crop = image.crop((20, 60, min(1140, image.width - 150), image.height - 110))
    if not flow:
        # Inside the cards, excluding the terminal margins, chrome and composer. The theme
        # uses dark grey; actual black here means a missing image or an erased adjacent cell.
        charts = image.crop((60, 65, min(1124, image.width - 150), image.height - 218))
        red, green, blue = charts.split()
        black = ImageChops.lighter(ImageChops.lighter(red, green), blue).histogram()[0]
        assert not black, (i, "black image or strip in chart area", black)
        if i != 2:
            # Find horizontal grid lines on the left plot. The row below its baseline
            # contains a centred X tick (5), which Sixel used to erase completely.
            grid = []
            for y in range(350, image.height - 230):
                n, rgb = max(image.crop((135, y, 550, y + 1)).getcolors(415))
                if n > 320 and 30 <= rgb[0] <= 48 and rgb[0] == rgb[1] == rgb[2]:
                    grid.append(y)
            assert len(grid) >= 3, (i, "grid lost to scaling", grid)
            step = round((grid[-1] - grid[0]) / 3)
            tick = grid[-1] + step
            assert image.crop((320, tick + 10, 365, tick + 30)).getextrema()[0][1] > 80, (i, "X tick missing")
    counts = dict.fromkeys(colors, 0)
    bounds = {k: [crop.width, 0] for k in colors}
    pixels = crop.get_flattened_data() if hasattr(crop, "get_flattened_data") else crop.getdata()
    for n, pixel in enumerate(pixels):
        if max(pixel) - min(pixel) < 30:
            continue
        x = n % crop.width
        for name, color in colors.items():
            if sum((a - b) ** 2 for a, b in zip(pixel, color)) < 32 ** 2:
                counts[name] += 1
                bounds[name][0] = min(bounds[name][0], x)
                bounds[name][1] = max(bounds[name][1], x)
    print(f"frame {i} {image.size}: {counts}")
    # A surviving legend alone has far fewer pixels and does not span a plot.
    for name in colors:
        threshold = 100 if flow else (1000 if name in ["blue", "green"] else 120)
        assert counts[name] > threshold, (i, name, counts)
        assert bounds[name][1] - bounds[name][0] > 100, (i, name, "legend only")

if not flow:
    assert not re.search(rb"\x1bP[0-9;]*q", trace), "unexpected Sixel on Kitty-capable Konsole"
    headers = re.findall(rb"\x1b_G(a=[tpd],[^;\x1b]+)", trace)
    for action in (b"a=t,", b"a=p,", b"a=d,"):
        assert any(header.startswith(action) for header in headers), ("missing Kitty operation", action)
    for header in headers:
        for value in re.findall(rb",[ip]=(\d+)", header):
            assert 0 < int(value) <= 2147483647, ("Konsole ID overflow", header)
