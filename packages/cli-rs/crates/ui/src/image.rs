//! Terminal image compatibility. Keep protocol selection shared by transcript
//! previews, plugin claims and dialogs, rather than letting each pick Auto.

use opentui::native::{Capabilities, CapabilityFlags, ImageProtocol, Multiplexer};
use opentui::prelude::App;
use opentui::widget::ImageView;

// The Linux CLI installs the signed-ID output adapter for its full-screen host. Other
// embedders (including split scrollback) must not enable Kitty without that adapter.
thread_local! {
    static ADAPTER: std::cell::Cell<Option<fn(opentui::sys::ot_handle)>> = const { std::cell::Cell::new(None) };
}

/// Bind the CLI's adapter to a session when it first selects Kitty on Konsole.
pub fn install_konsole_adapter(bind: fn(opentui::sys::ot_handle)) {
    ADAPTER.set(Some(bind));
}

fn konsole(caps: &Capabilities, hint: bool) -> bool {
    caps.terminal_name.eq_ignore_ascii_case("konsole")
        || (!caps.from_xtversion && hint && !caps.flags.contains(CapabilityFlags::REMOTE))
}

fn protocol_for(caps: &Capabilities, hint: bool, adapter: bool) -> ImageProtocol {
    if caps.image_protocol != ImageProtocol::Auto {
        return caps.image_protocol;
    }
    if caps.multiplexer != Multiplexer::None {
        return ImageProtocol::Blocks;
    }
    if !konsole(caps, hint) {
        return ImageProtocol::Auto;
    }
    if adapter && caps.flags.contains(CapabilityFlags::KITTY_GRAPHICS) {
        ImageProtocol::Kitty
    } else if caps.flags.contains(CapabilityFlags::SIXEL) {
        ImageProtocol::Sixel
    } else {
        ImageProtocol::Blocks
    }
}

fn konsole_hint() -> bool {
    std::env::var_os("KONSOLE_VERSION").is_some()
}

// Konsole rejects file references. Inline transfers use q=2, with no replies whose
// IDs would have to be translated back to release an OpenTUI file lease.
pub fn needs_inline_images(app: &App) -> bool {
    ADAPTER.get().is_some() && app.session().capabilities().is_ok_and(|caps| konsole(&caps, konsole_hint()))
}

fn select(app: &App, caps: &Capabilities) -> ImageProtocol {
    let hint = konsole_hint();
    let adapter = ADAPTER.get();
    let protocol = protocol_for(caps, hint, adapter.is_some());
    if protocol == ImageProtocol::Kitty
        && caps.multiplexer == Multiplexer::None
        && konsole(caps, hint)
        && let Some(bind) = adapter
    {
        bind(app.session().handle());
    }
    protocol
}

/// The effective image protocol. The environment is only a local fallback
/// before XTVERSION, never a reason to override a remote terminal's identity.
pub fn protocol(app: &App) -> ImageProtocol {
    app.session().capabilities().map_or(ImageProtocol::Blocks, |caps| select(app, &caps))
}

/// Whether the selected protocol supports actual pixels, not just half blocks.
pub fn supports_pixels(app: &App) -> bool {
    app.session().capabilities().is_ok_and(|caps| match select(app, &caps) {
        ImageProtocol::Kitty | ImageProtocol::Sixel => true,
        ImageProtocol::Blocks => false,
        ImageProtocol::Auto => {
            caps.flags.contains(CapabilityFlags::KITTY_GRAPHICS) || caps.flags.contains(CapabilityFlags::SIXEL)
        }
    })
}

/// An ImageView that follows the same terminal compatibility policy as claims.
pub fn view(app: &App) -> ImageView {
    ImageView::new(app).protocol(protocol(app))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn terminal(flags: CapabilityFlags) -> Capabilities {
        Capabilities { terminal_name: "Konsole".into(), from_xtversion: true, flags, ..Default::default() }
    }

    #[test]
    fn konsole_prefers_kitty_only_with_signed_ids() {
        let caps = terminal(CapabilityFlags::SIXEL);
        assert_eq!(protocol_for(&caps, false, true), ImageProtocol::Sixel);
        let caps = terminal(CapabilityFlags::KITTY_GRAPHICS);
        assert_eq!(protocol_for(&caps, false, false), ImageProtocol::Blocks);
        assert_eq!(protocol_for(&caps, false, true), ImageProtocol::Kitty);
    }

    #[test]
    fn explicit_protocol_wins_even_on_konsole() {
        let mut caps = terminal(CapabilityFlags::SIXEL);
        for protocol in [ImageProtocol::Kitty, ImageProtocol::Sixel, ImageProtocol::Blocks] {
            caps.image_protocol = protocol;
            assert_eq!(protocol_for(&caps, true, true), protocol);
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
        assert_eq!(protocol_for(&caps, true, true), ImageProtocol::Auto);

        caps.multiplexer = Multiplexer::Tmux;
        assert_eq!(protocol_for(&caps, false, true), ImageProtocol::Blocks);
    }

    #[test]
    fn hint_is_used_only_before_a_local_terminal_identity_is_known() {
        let mut caps = Capabilities { flags: CapabilityFlags::SIXEL, ..Default::default() };
        assert_eq!(protocol_for(&caps, true, true), ImageProtocol::Sixel);
        assert_eq!(protocol_for(&caps, false, true), ImageProtocol::Auto);
        caps.flags = CapabilityFlags::REMOTE;
        assert_eq!(protocol_for(&caps, true, true), ImageProtocol::Auto);
    }
}
