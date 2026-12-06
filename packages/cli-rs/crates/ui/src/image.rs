//! Terminal image compatibility. Keep protocol selection shared by transcript
//! previews, plugin claims and dialogs, rather than letting each pick Auto.

use opentui::native::{Capabilities, CapabilityFlags, ImageProtocol, Multiplexer};
use opentui::prelude::App;
use opentui::widget::ImageView;

/// Konsole 26.08.2 parses Kitty image IDs as signed 32-bit integers. OpenTUI
/// 0.9.13 salts its image IDs across the unsigned 32-bit range, so a valid
/// Kitty transmission can succeed but its placement fails with ENOENT.
/// Prefer Sixel on affected terminals until the upstream ID compatibility
/// issue is resolved. Preserve explicit OPENTUI_IMAGE_PROTOCOL overrides.
fn protocol_for(caps: &Capabilities, konsole_hint: bool) -> ImageProtocol {
    if caps.image_protocol != ImageProtocol::Auto {
        return caps.image_protocol;
    }
    if caps.multiplexer != Multiplexer::None {
        return ImageProtocol::Blocks;
    }
    let konsole = caps.terminal_name.eq_ignore_ascii_case("konsole")
        || (!caps.from_xtversion && konsole_hint && !caps.flags.contains(CapabilityFlags::REMOTE));
    if konsole {
        if caps.flags.contains(CapabilityFlags::SIXEL) {
            ImageProtocol::Sixel
        } else {
            // A Kitty capability query may succeed even though high IDs do not.
            ImageProtocol::Blocks
        }
    } else {
        ImageProtocol::Auto
    }
}

fn pixel_for(caps: &Capabilities, konsole_hint: bool) -> bool {
    match protocol_for(caps, konsole_hint) {
        ImageProtocol::Kitty | ImageProtocol::Sixel => true,
        ImageProtocol::Blocks => false,
        ImageProtocol::Auto => {
            caps.flags.contains(CapabilityFlags::KITTY_GRAPHICS) || caps.flags.contains(CapabilityFlags::SIXEL)
        }
    }
}

fn konsole_hint() -> bool {
    std::env::var_os("KONSOLE_VERSION").is_some()
}

/// The effective image protocol. The environment is only a local fallback
/// before XTVERSION, never a reason to override a remote terminal's identity.
pub fn protocol(app: &App) -> ImageProtocol {
    app.session().capabilities().map_or(ImageProtocol::Blocks, |caps| protocol_for(&caps, konsole_hint()))
}

/// Whether the selected protocol supports actual pixels, not just half blocks.
pub fn supports_pixels(app: &App) -> bool {
    app.session().capabilities().is_ok_and(|caps| pixel_for(&caps, konsole_hint()))
}

/// An ImageView that follows the same terminal compatibility policy as claims.
pub fn view(app: &App) -> ImageView {
    ImageView::new(app).protocol(protocol(app))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn konsole(flags: CapabilityFlags) -> Capabilities {
        Capabilities { terminal_name: "Konsole".into(), from_xtversion: true, flags, ..Default::default() }
    }

    #[test]
    fn konsole_never_uses_automatic_kitty() {
        let caps = konsole(CapabilityFlags::SIXEL);
        assert_eq!(protocol_for(&caps, false), ImageProtocol::Sixel);
        assert!(pixel_for(&caps, false));
        let caps = konsole(CapabilityFlags::KITTY_GRAPHICS);
        assert_eq!(protocol_for(&caps, false), ImageProtocol::Blocks);
        assert!(!pixel_for(&caps, false));
    }

    #[test]
    fn explicit_protocol_wins_even_on_konsole() {
        let mut caps = konsole(CapabilityFlags::SIXEL);
        for protocol in [ImageProtocol::Kitty, ImageProtocol::Sixel, ImageProtocol::Blocks] {
            caps.image_protocol = protocol;
            assert_eq!(protocol_for(&caps, true), protocol);
            assert_eq!(pixel_for(&caps, true), protocol != ImageProtocol::Blocks);
        }
    }

    #[test]
    fn other_terminals_keep_native_auto_and_mux_uses_blocks() {
        let mut caps = Capabilities {
            terminal_name: "kitty".into(),
            from_xtversion: true,
            flags: CapabilityFlags::KITTY_GRAPHICS,
            ..Default::default()
        };
        assert_eq!(protocol_for(&caps, true), ImageProtocol::Auto);
        assert!(pixel_for(&caps, true));
        caps.multiplexer = Multiplexer::Tmux;
        assert_eq!(protocol_for(&caps, false), ImageProtocol::Blocks);
        assert!(!pixel_for(&caps, false));
    }

    #[test]
    fn hint_is_used_only_before_a_local_terminal_identity_is_known() {
        let mut caps = Capabilities { flags: CapabilityFlags::SIXEL, ..Default::default() };
        assert_eq!(protocol_for(&caps, true), ImageProtocol::Sixel);
        assert_eq!(protocol_for(&caps, false), ImageProtocol::Auto);
        caps.flags = CapabilityFlags::REMOTE;
        assert_eq!(protocol_for(&caps, true), ImageProtocol::Auto);
    }
}
