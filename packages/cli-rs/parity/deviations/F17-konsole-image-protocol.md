# F17: Konsole and Yakuake image compatibility

The full-screen Linux CLI prefers Kitty graphics when Konsole advertises it.
Other clients without the adapter retain the Sixel/blocks fallback. Explicit
`OPENTUI_IMAGE_PROTOCOL` still wins and automatic multiplexer graphics use
blocks. The pixel capability reported to TS claims uses the same policy as
native images, including previews and rich media.

Konsole 26.08.2 and 26.12.0 parse Kitty identifiers with `QString::toInt`:
IDs above 2147483647 become zero. An upload can succeed but its placement
returns ENOENT, leaving the reservation black. The previous workaround used
Sixel, but in 26.12.0 `Screen::eraseBlock` clears the column after a placement
and `SixelCharacterAdd` expands the last band to six full pixels. A 260-pixel
chart occupies 264 pixels and clears 14 rather than 13 rows of 20 pixels,
erasing X labels. Yakuake embeds the same terminal widget.

OpenTUI 0.9.15's local Host calls `ot_session_drain_stdout` directly. Only the
Linux `opencode-native` executable wraps that symbol at link time. Once the
full-screen image policy selects Kitty on Konsole the matching session uses
`ot_session_drain_output` with a bounded header adapter instead. This does not
patch OpenTUI, wrap system writes, or change the remote/mini host. Inline
uploads, placements and deletes are quiet (`q=2`); file transport with
acknowledgements is not used on Konsole. Other packets pass through unchanged.

On an OpenTUI upgrade recheck `renderer.zig` and `terminal-image.zig`. Full-screen
image IDs span one salt plus 26 bits, **not** arbitrary u32s. Keeping the last
nine decimal digits plus a leading 1 for ten-digit IDs cannot alias two live
IDs in that range. Shorter IDs move the first digit to the end after replacing
it with 1 (e.g. 234 → 1342), so no lookahead or unwritten acknowledgement is
needed even for a span ending in the middle of a number. This is reversible
for each shorter length. In a live range straddling 10^9, nine-digit IDs are
above 932 million (mapped above 1.32 billion), while ten-digit IDs are below
1.068 billion and stay there. Clipped placement runs start at 2^31 and count
screen runs; mapped IDs stay separate from normal placements.
This is not a general mapping for scrollback, which allocates history IDs
separately. Remove the adapter when upstream supports signed-safe Kitty IDs.

Regression: `bun run cargo test -p opencode-cli --bin opencode-native konsole::`
exercises header splits, backpressure, ID bounds and lifecycle. On Linux run
`bun script/konsole-smoke/run.ts [binary]` with a Kitty-capable Konsole,
Qt6Widgets development files, g++, util-linux script, dbus-run-session and
Python Pillow. The isolated fake session captures Qt pixels at 1920x1080,
1200x1500 and 1920x1080. It checks for black strips, series beyond legends,
Kitty uploads/placements/deletes, and positive signed IDs. Pass `flow` after
the binary to check the native cell path instead.
