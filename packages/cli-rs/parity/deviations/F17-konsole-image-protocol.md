# F17: Konsole image protocol compatibility

OpenTUI 0.9.13 chooses Kitty graphics by default on Konsole. Its native
renderer salts Kitty image IDs over the unsigned 32-bit range. Konsole 26.08.2
accepts the Kitty capability query but interprets IDs above 2147483647 as zero.
The upload is acknowledged, then placement returns ENOENT (No such image).
In normal frames OpenTUI uses q=2, suppressing the reply; the result is a
black image reservation. The random salt makes this intermittent between
process starts.

The native client selects Sixel on detected Konsole when Sixel was advertised;
otherwise it uses terminal blocks. Explicit OPENTUI_IMAGE_PROTOCOL overrides
still win. Other terminals keep native Auto, and automatic multiplexer graphics
use blocks. The pixel capability reported to TS claims uses the same policy
as the native ImageView. This is a compatibility workaround, not a change to
the vendored OpenTUI ID allocator. Revisit after either upstream fix.

Reproduction: in an isolated Konsole, transmit the same RGB image with Kitty
IDs 12345, 2147483647, 2147483648, and 3178097875 and q=0. Upload and placement
are OK for the first two; for the latter two the replies name i=0 and placement
returns ENOENT. A wide OCUI dashboard reproduces all-black chart areas when
the renderer chooses a salt above the signed limit. The same dashboard
renders its series with Sixel.

Optional real-terminal regression on Linux:
  bun script/konsole-smoke/run.ts
The isolated offscreen Konsole uses a fake backend and captures its actual
Qt widget at 1920x1080, 1200x1500 and 1920x1080. It asserts no automatic
Kitty upload/placement, real Sixel output, and a substantial number and
horizontal extent of pixels of every plotted series (not just legend colors).
It requires Konsole, Qt6Widgets development files, g++, util-linux script,
dbus-run-session and Python Pillow, and removes its temporary files.
