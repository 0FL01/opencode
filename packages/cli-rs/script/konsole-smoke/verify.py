"""Check actual Konsole pixels, not the native image reservation or decode count."""
from pathlib import Path
import re
import sys
from PIL import Image

root = Path(sys.argv[1])
colors = {
    "blue": (130, 177, 255), "green": (115, 211, 172),
    "red": (255, 139, 147), "purple": (194, 164, 255), "orange": (255, 208, 138),
}
trace = (root / "trace").read_bytes()
assert not re.search(rb"\x1b_Ga=(?:t|p),", trace), "automatic Kitty placement on Konsole"
flow = len(sys.argv) > 2 and sys.argv[2] == "flow"
if flow:
    assert not re.search(rb"\x1bP[0-9;]*q", trace), "flow must use native cells"
    for marker in ["Start backup", "Retry", "▼", "◀", "5 → 3"]:
        assert marker.encode() in trace, ("missing native flow marker", marker)
    colors = {k: colors[k] for k in ["blue", "orange"]}
else:
    assert re.search(rb"\x1bP[0-9;]*q", trace), "no Sixel output"

for i in [1, 2, 3]:
    image = Image.open(root / f"grab-{i}.png").convert("RGB")
    assert image.size == ((1200, 1500) if i == 2 else (1920, 1080)), (i, image.size)
    # Exclude chrome and the right sidebar in this fixed fixture.
    crop = image.crop((20, 60, min(1140, image.width - 150), image.height - 110))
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
