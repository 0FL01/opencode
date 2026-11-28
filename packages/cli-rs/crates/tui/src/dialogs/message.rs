//! Jump to, revert, copy, or fork from a user message.

use opencode_api::generated::{SessionMessageAssistantContentItem, SessionMessageID, SessionRevertStageInput};
use opencode_ui::dialog::Dialogs;

use crate::prelude::*;

const REORDERED: &str = "host.message-actions.reordered";
const ORIGINAL: &str = "host.message-actions.original";
const PLUGIN: &str = "local-message-actions-order";

fn ordered(entries: &[opencode_plugin::Entry]) -> bool {
    entries.iter().any(|entry| entry.id == PLUGIN && entry.status == opencode_plugin::Status::Active)
}

/// Do not leave a stale default action on screen after the plugin changes state.
pub(crate) fn plugins_changed(tui: &Tui, entries: &[opencode_plugin::Entry]) {
    let key = tui.dialogs.key();
    if (key.as_deref() == Some(REORDERED) && !ordered(entries))
        || (key.as_deref() == Some(ORIGINAL) && ordered(entries))
    {
        tui.dialogs.clear();
    }
}

pub fn show(tui: &Tui, session: SessionID, message: String) {
    let action = |run: fn(&Tui, &Dialogs, &SessionID, &str)| {
        let (weak, session, message) = (tui.weak(), session.clone(), message.clone());
        bind!(weak, |tui, dialogs: &Dialogs| run(&tui, dialogs, &session, &message))
    };
    let options = vec![
        SelectOption::new("Jump to", "message.jump")
            .description("view message in session")
            .on_select(|dialogs| dialogs.clear()),
        SelectOption::new("Revert", "session.revert")
            .description("undo messages and file changes")
            .on_select(action(revert)),
        SelectOption::new("Copy", "message.copy").description("message text to clipboard").on_select(action(copy)),
        SelectOption::new("Fork", "session.fork").description("create a new session").on_select(action(fork)),
    ];
    // The local TS plugin cannot reach native host widgets. Honor its activation here instead.
    let reorder = ordered(&tui.plugins.entries());
    tui.dialogs.replace(
        move |cx| {
            let options = options.clone();
            let mut props = SelectProps::dynamic(
                "Message Actions",
                Rc::new(move |filter| {
                    let mut options = options.clone();
                    if reorder && filter.is_empty() {
                        options.swap(0, 1);
                    }
                    options
                }),
            );
            props.search_in_title = true;
            props.title_placeholder = Some("Search actions".to_owned());
            if reorder {
                props.focus_target = Some("session.revert");
            }
            select::select(cx, props).0
        },
        None,
        DialogOptions::default().key(if reorder { REORDERED } else { ORIGINAL }),
    );
}

/// Stages a revert to the message; once it is staged, a user message's text goes back into the composer. The
/// dialog closes at once.
fn revert(tui: &Tui, dialogs: &Dialogs, session: &SessionID, message: &str) {
    let restored = tui.data.read(|state| match state.message(session, message) {
        Some(SessionMessageInfo::User(user)) => Some(crate::routes::session::actions::restored(
            &tui.app,
            crate::routes::session::actions::projected(
                &user.text,
                user.files.as_deref(),
                user.agents.as_deref(),
                user.skills.as_deref(),
            ),
        )),
        _ => None,
    });
    let client = tui.data.client().clone();
    let input = SessionRevertStageInput {
        session_id: session.clone(),
        message_id: SessionMessageID(message.to_owned()),
        files: None,
    };
    let (weak, session) = (tui.weak(), session.clone());
    tui.app.spawn(
        async move { client.session_revert_stage(&input).await },
        bind!(weak, |tui, _, result| {
            match (result, restored) {
                (Ok(_), Some(prompt)) => crate::routes::session::actions::append_prompt(&tui, &session, prompt, true),
                (Ok(_), None) => {}
                (Err(error), _) => tui
                    .toasts
                    .show(ToastOptions::new(Variant::Error, error.tui_message()).duration(Duration::from_millis(5000))),
            }
        }),
    );
    dialogs.clear();
}

/// Copies a user message's text, a reply's text parts, or another message's `text`; it closes once copied.
fn copy(tui: &Tui, dialogs: &Dialogs, session: &SessionID, message: &str) {
    let Some(text) = tui.data.read(|state| state.message(session, message).map(text)) else { return };
    if crate::features::selection::put(&tui.app, &text) {
        dialogs.clear();
        return;
    }
    tui.toasts.error("Failed to copy to clipboard");
}

/// Forks before a user message at once (`DialogFork` with a `messageID`); other messages do nothing.
fn fork(tui: &Tui, _: &Dialogs, session: &SessionID, message: &str) {
    let user = tui.data.read(|state| matches!(state.message(session, message), Some(SessionMessageInfo::User(_))));
    if user {
        crate::dialogs::fork::show(tui, session.clone(), Some(message.to_owned()), Rc::new(|_, _| {}));
    }
}

fn text(message: &SessionMessageInfo) -> String {
    match message {
        SessionMessageInfo::User(user) => user.text.clone(),
        SessionMessageInfo::Assistant(assistant) => assistant
            .content
            .iter()
            .filter_map(|content| match content {
                SessionMessageAssistantContentItem::Text(text) => Some(text.text.as_str()),
                _ => None,
            })
            .collect::<Vec<_>>()
            .join("\n"),
        SessionMessageInfo::Synthetic(message) => message.text.clone(),
        SessionMessageInfo::System(message) => message.text.clone(),
        SessionMessageInfo::Skill(message) => message.text.clone(),
        SessionMessageInfo::Unknown(value) => {
            value.get("text").and_then(serde_json::Value::as_str).unwrap_or_default().to_owned()
        }
        _ => String::new(),
    }
}
