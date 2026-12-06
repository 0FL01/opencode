//! Exercise JavaScript Markdown renderers across the pipe: placeholder, adoption, fallback, quotas, and teardown.

use std::cell::Cell;
use std::path::Path;
use std::sync::Arc;
use std::time::Duration;

use opencode_plugin::claim::mounted;
use opencode_plugin::pipe::{Config, Tamper};
use opencode_tui::plugins::host::{External, external_with};
use opencode_tui::{Deps, Route};
use serde_json::{Value, json};

use crate::plugin_pipe::{EXAMPLES, Pipe, config, copy};
use crate::support;

const SESSION: &str = "ses_f";
const ID: &str = "example.fences";

struct Fences {
    pipe: Pipe,
    seq: Cell<u64>,
}

impl Fences {
    fn open(config: Config, options: Option<Value>) -> Self {
        Self::open_with(config, options, false)
    }

    fn open_with(config: Config, options: Option<Value>, other: bool) -> Self {
        Self::open_source(config, options, other, "fences", ID)
    }

    fn open_source(config: Config, options: Option<Value>, other: bool, source: &str, id: &str) -> Self {
        let root = opencode_util::temp::tempdir().unwrap();
        let config_dir = root.path().join("config");
        let dir = config_dir.join("plugins").join(source);
        copy(&Path::new(EXAMPLES).join(source), &dir);
        if other {
            let second = config_dir.join("plugins").join("other");
            copy(&Path::new(EXAMPLES).join("fences"), &second);
            let source = std::fs::read_to_string(second.join("tui.ts")).unwrap();
            let source = source
                .replace("id: \"example.fences\"", "id: \"example.other\"")
                .replace("registerCodeBlockRenderer(\"probe\"", "registerCodeBlockRenderer(\"other\"");
            std::fs::write(second.join("tui.ts"), source).unwrap();
        }
        let session = support::merge(support::session(SESSION, "Fences"), json!({ "agent": "build" }));
        let messages = json!([
            {
                "id": "msg_2", "type": "assistant", "agent": "build",
                "model": { "providerID": "provider", "id": "model" }, "time": { "created": 1500 }, "content": [],
            },
            { "id": "msg_1", "type": "user", "text": "Show fences", "time": { "created": 1000 } },
        ]);
        let fake = support::Fake::new(move |seen| match seen.path.as_str() {
            "/api/session" => (200, json!({ "data": [], "cursor": {} })),
            "/api/session/ses_f" => (200, json!({ "data": session })),
            "/api/session/ses_f/message" => (200, json!({ "data": messages, "cursor": {} })),
            "/api/session/ses_f/inbox" => (200, json!({ "data": [] })),
            _ => support::not_found(),
        });
        let mut info = json!({ "animations": false });
        if let Some(options) = options {
            info["plugins"] = json!([{ "package": dir.to_string_lossy(), "options": options }]);
        }
        let info = support::decode(&info.to_string());
        let deps = Deps {
            config: support::config(info),
            route: support::session_route(SESSION),
            ..support::deps(Arc::new(fake))
        };
        let harness = support::mount(100, 60, deps);
        let external = External { config_dir, cwd: root.path().to_path_buf() };
        external_with(&harness.tui, external, Some(config));
        let pipe = Pipe { harness, root };
        pipe.active(id);
        if other {
            pipe.active("example.other");
        }
        pipe.harness.wait_for("Show fences");
        pipe.settle();
        Self { pipe, seq: Cell::new(0) }
    }

    fn emit(&self, kind: &str, data: Value) {
        let seq = self.seq.get() + 1;
        self.seq.set(seq);
        let ids = json!({ "sessionID": SESSION, "assistantMessageID": "msg_2" });
        let tui = &self.pipe.harness.tui;
        tui.data.apply(vec![support::event(SESSION, kind, seq, support::merge(ids, data))]);
        assert!(self.pipe.harness.app.wait_until(support::WAIT, || tui.synced()), "the views never took the event");
    }

    fn answer(&self, text: &str) {
        self.emit("session.text.started", json!({ "ordinal": 0 }));
        self.more(text);
    }

    /// [`Fences::answer`] with nothing going to the JS host until every part mounted: the queue fills, however fast the
    /// JS host reads.
    fn answer_backed_up(&self, text: &str) {
        let scripts = self.pipe.scripts();
        scripts.hold_input(true);
        self.answer(text);
        scripts.hold_input(false);
    }

    fn more(&self, text: &str) {
        self.emit("session.text.delta", json!({ "ordinal": 0, "delta": text }));
    }

    fn now(&self) -> String {
        let app = &self.pipe.harness.app;
        app.advance(Duration::from_millis(1));
        app.render();
        app.text()
    }

    /// The screen once the JS host settled.
    fn settled(&self) -> String {
        self.pipe.settle();
        self.now()
    }

    fn toasts(&self) -> Vec<String> {
        let tui = &self.pipe.harness.tui;
        let mut toasts = Vec::new();
        while let Some(toast) = tui.toasts.current() {
            toasts.push(toast.message.clone());
            tui.toasts.dismiss();
        }
        toasts
    }

    fn status(&self) -> Option<opencode_plugin::Status> {
        self.pipe.status(ID)
    }

    /// Whether the JS host holds a tree in flight once it handled everything sent so far: a ping, waited for 5 s at
    /// most, which [`Pipe::settle`] would wait on for good.
    fn in_flight(&self) -> Option<bool> {
        let scripts = self.pipe.scripts();
        let seq = scripts.ping();
        // A wait for the JS host moves no clock (compat-harness).
        self.pipe.harness.app.wait_until(Duration::from_secs(5), || {
            crate::plugin_pipe::still(&self.pipe.harness.app);
            scripts.ponged(seq).is_some()
        });
        scripts.ponged(seq)
    }
}

fn drawn() -> usize {
    mounted().iter().filter(|shown| shown.shows).count()
}

/// Waits, drawing frames, until the tree a `Tamper::Hold` holds has come: it may come after the frames a row waits for,
/// and a replay before it delivers nothing, which leaves the tree held for good (pipe-flakes).
fn hold_came(fences: &Fences) {
    fences.pipe.harness.wait("the tree is held", || {
        fences.now();
        fences.pipe.scripts().kept()
    });
}

#[test]
fn a_js_fence_claim_draws_its_box_after_the_frame() {
    let Some(config) = config() else { return };
    let fences = Fences::open(config, None);
    // The JS host's tree waits, however fast it answers: the frames before it comes.
    fences.pipe.scripts().tamper(Tamper::Hold);
    fences.answer("```probe\nlet a = 1;\n");
    let app = &fences.pipe.harness.app;
    app.wait_until(Duration::from_millis(300), || {
        fences.now();
        false
    });
    hold_came(&fences);
    let first = fences.now();
    assert!(first.contains("let a = 1;") && !first.contains("| probe"), "the first frame waited:\n{first}");
    assert_eq!(drawn(), 0, "{:?}", mounted());
    fences.pipe.scripts().replay();
    let screen = fences.settled();
    assert!(screen.contains("| probe") && screen.contains("let a = 1;"), "no box:\n{screen}");
    for delta in ["let b = 2;\n", "```\n\nAfter.\n"] {
        fences.more(delta);
        let screen = fences.now();
        assert!(screen.contains("| probe"), "the box went as the fence streamed:\n{screen}");
    }
    let screen = fences.settled();
    assert!(screen.contains("let b = 2;") && screen.contains("After.") && !screen.contains("```"), "{screen}");
    assert_eq!(drawn(), 1, "{:?}", mounted());
    assert_eq!(fences.status(), Some(opencode_plugin::Status::Active));
}

#[test]
fn a_js_fence_claim_is_viewed_again_when_its_width_changes() {
    let Some(config) = config() else { return };
    let fences = Fences::open(config, None);
    fences.answer("```width\nunchanged\n```\n\nAfter.\n");
    let width = |screen: &str| {
        screen
            .split("claim-width=")
            .nth(1)
            .and_then(|tail| tail.split_whitespace().next())
            .and_then(|value| value.parse::<u16>().ok())
            .unwrap_or_else(|| panic!("no claim width:\n{screen}"))
    };
    let wide = width(&fences.settled());
    fences.pipe.harness.app.resize(64, 60);
    let narrow = width(&fences.settled());
    assert!(narrow > 0 && narrow < wide, "{wide} -> {narrow}");
    fences.pipe.harness.app.resize(100, 60);
    assert_eq!(width(&fences.settled()), wide);
    assert_eq!(fences.status(), Some(opencode_plugin::Status::Active));
}

#[test]
fn rich_ui_draws_and_reflows_real_terminal_frames() {
    let Some(config) = config() else { return };
    let fences = Fences::open_source(config, Some(json!({"graphics": "cells"})), false, "rich-ui", "local-rich-ui");
    let chart = json!({
        "type": "dashboard", "title": "Optimization",
        "children": [
            {"type": "line", "title": "Curve A", "domain": [0, 100],
                "labels": ["START", "MID", "END"],
                "series": [{"label": "Productivity", "data": [92, 48, 6], "color": "red"},
                           {"label": "Rigidity", "data": [34, 64, 96], "color": "purple"}]},
            {"type": "line", "title": "Curve B", "domain": [0, 100],
                "series": [{"label": "Adherence", "data": [92, 58, 10], "color": "orange"},
                           {"label": "Progress", "data": [28, 83, 73], "color": "green"}]},
            {"type": "metric", "title": "Throughput", "unit": "tok/s",
                "data": [["Prefill", 490.51, 285.79]], "better": "higher"},
            {"type": "metric", "title": "Time", "unit": "s",
                "data": [["Latency", 66.8, 114.65]], "better": "lower"}
        ]
    });
    fences.answer(&format!("```ocui\n{chart}\n```\n\nAfter.\n"));
    for width in [160, 120, 80, 40, 160] {
        fences.pipe.harness.app.resize(width, 120);
        let screen = fences.settled();
        for marker in
            ["Curve A", "Curve B", "Productivity", "Rigidity", "Adherence", "Progress", "490.51", "66.8", "After."]
        {
            assert!(screen.contains(marker), "width={width}: missing {marker}:\n{screen}");
        }
        assert!(screen.chars().any(|c| ('\u{2801}'..='\u{28ff}').contains(&c)), "width={width}: no plot:\n{screen}");
        assert!(screen.contains("END"), "width={width}: missing last axis label:\n{screen}");
        assert!(!screen.contains("\"series\":"), "width={width}: fell back to JSON:\n{screen}");
        assert_eq!(fences.pipe.status("local-rich-ui"), Some(opencode_plugin::Status::Active));
    }
}

#[test]
fn rich_ui_pixels_decode_and_release_across_resize_and_unmount() {
    let Some(config) = config() else { return };
    let id = "local-rich-ui";
    let fences = Fences::open_source(config, Some(json!({"graphics": "pixels"})), false, "rich-ui", id);
    let chart = json!({
        "type": "dashboard", "title": "Pixel dashboard",
        "children": [
            {"type": "bar", "title": "Throughput", "unit": "tok/s",
                "data": [["Base", 285.79], ["Wave 11", 490.51]], "highlight": "Wave 11"},
            {"type": "line", "title": "Comparison", "domain": [0, 100],
                "labels": ["START", "MID", "END"],
                "series": [{"label": "Productivity", "data": [92, 48, 6], "color": "red"},
                           {"label": "Rigidity", "data": [34, 64, 96], "color": "purple"}]}
        ]
    });
    let app = &fences.pipe.harness.app;
    let decoded = || {
        assert!(app.wait_until(Duration::from_secs(10), || opencode_plugin::image::jobs(id) == 0));
        fences.settled()
    };
    fences.answer(&format!("```ocui\n{chart}\n```\n\nAfter.\n"));
    let mut previous = None;
    for width in [160, 120, 80, 40, 160] {
        app.resize(width, 120);
        fences.settled();
        let screen = decoded();
        for marker in ["Pixel dashboard", "Wave 11", "490.51", "Productivity", "Rigidity", "END", "After."] {
            assert!(screen.contains(marker), "width={width}: missing {marker}:\n{screen}");
        }
        let held = opencode_plugin::limits::held(id);
        let count = opencode_plugin::surface::pictures(id);
        assert!(count >= 1 && count <= 2, "width={width}: {count} pictures");
        assert!(held.content > 0 && held.content < 512 * 1024, "{held:?}");
        assert!(held.images > 0 && held.images < 8 * 1024 * 1024, "{held:?}");
        if width == 160 {
            if let Some(first) = previous {
                assert_eq!(held, first, "returning to the same width must not leak content");
            } else {
                previous = Some(held);
            }
        }
        assert_eq!(fences.pipe.status(id), Some(opencode_plugin::Status::Active));
    }
    // A custom palette change must regenerate the pixel chart, not merely recolor text nodes.
    let before = opencode_plugin::reconcile::work();
    fences.pipe.harness.tui.theme.borrow_mut().set("tokyonight");
    fences.pipe.harness.tui.theme_changed();
    fences.settled();
    decoded();
    let after = opencode_plugin::reconcile::work();
    assert!(after.parses > before.parses, "palette did not rerasterize");
    fences.pipe.harness.tui.navigate(Route::Home);
    fences.settled();
    decoded();
    assert_eq!(opencode_plugin::surface::pictures(id), 0);
    assert_eq!(opencode_plugin::limits::held(id), opencode_plugin::limits::Held::default());
}

#[test]
fn rich_ui_gallery_renders_all_types_in_pixels_and_cells() {
    let Some(config) = config() else { return };
    let id = "local-rich-ui";
    let gallery: Vec<Value> =
        serde_json::from_str(&std::fs::read_to_string(Path::new(EXAMPLES).join("rich-ui/gallery.json")).unwrap())
            .unwrap();
    for graphics in ["pixels", "cells"] {
        for children in gallery.chunks(4) {
            let fences = Fences::open_source(config.clone(), Some(json!({"graphics": graphics})), false, "rich-ui", id);
            let app = &fences.pipe.harness.app;
            app.resize(160, 120);
            let chart = json!({"type": "dashboard", "title": "Chart gallery", "children": children});
            fences.answer(&format!("```ocui\n{chart}\n```\n\nAfter.\n"));
            let count =
                children.iter().filter(|p| !matches!(p["type"].as_str(), Some("heatmap" | "flame" | "flow"))).count();
            for width in [160, 40, 160] {
                app.resize(width, 120);
                fences.settled();
                assert!(app.wait_until(Duration::from_secs(10), || opencode_plugin::image::jobs(id) == 0));
                let screen = fences.settled();
                for child in children {
                    let title = child["title"].as_str().unwrap();
                    assert!(screen.contains(title), "{graphics} width={width}: missing {title}:\n{screen}");
                }
                assert!(screen.contains("After.") && !screen.contains("\"series\":"), "{screen}");
                assert_eq!(fences.pipe.status(id), Some(opencode_plugin::Status::Active));
                let expected = if graphics == "pixels" { count } else { 0 };
                assert_eq!(opencode_plugin::surface::pictures(id), expected, "{graphics} width={width}");
                if graphics == "cells" && count > 0 {
                    assert!(screen.contains('▀'), "cell fallback missing:\n{screen}");
                }
                if children.iter().any(|p| p["type"] == "flow") {
                    for marker in ["Start backup", "Retry", "▼", "◀", "5 → 3"] {
                        assert!(screen.contains(marker), "flow missing {marker}, {graphics} width={width}:\n{screen}");
                    }
                    assert!(!screen.contains("\"nodes\":"), "flow fell back to JSON:\n{screen}");
                }
            }
            fences.pipe.harness.tui.navigate(Route::Home);
            fences.settled();
            assert!(app.wait_until(Duration::from_secs(10), || opencode_plugin::image::jobs(id) == 0));
            assert_eq!(opencode_plugin::limits::held(id), opencode_plugin::limits::Held::default());
        }
    }
}

#[test]
fn a_renderer_that_throws_falls_back_its_part_alone() {
    let Some(config) = config() else { return };
    let fences = Fences::open(config, None);
    fences.answer("```nope\ndeclined here\n```\n\n```asks\nasked here\n```\n\n```probe\nboxed here\n```\n\n");
    fences.more("```boom\nthrown here\n");
    let screen = fences.settled();
    for code in ["thrown here", "declined here", "asked here", "boxed here", "| probe"] {
        assert!(screen.contains(code), "{code:?} does not show:\n{screen}");
    }
    assert_eq!(fences.toasts(), ["example.fences crashed in code block boom: boom"]);
    fences.more("more thrown\n```\n\nAfter.\n");
    let screen = fences.settled();
    assert!(screen.contains("more thrown") && screen.contains("After."), "{screen}");
    assert_eq!(fences.toasts(), Vec::<String>::new());
    assert_eq!(fences.status(), Some(opencode_plugin::Status::Active));
    assert_eq!(drawn(), 2, "{:?}", mounted());
}

#[test]
fn what_a_renderer_asks_for_as_it_draws_is_dropped() {
    let Some(config) = config() else { return };
    let fences = Fences::open(config, None);
    fences.answer("```asks\nasked here\n```\n\nAfter.\n");
    let screen = fences.settled();
    assert!(screen.contains("asked here"), "{screen}");
    assert_eq!(fences.toasts(), Vec::<String>::new());
    assert_eq!(drawn(), 1, "{:?}", mounted());
}

#[test]
fn three_hundred_fences_mounted_at_once_all_fill_in() {
    let Some(mut config) = config() else { return };
    // A queue to the JS host that takes a few parts at a time: the answer's 300 parts back it up.
    config.limits.queued = 4 << 10;
    let fences = Fences::open(config, None);
    let before = opencode_plugin::pipe::crossed();
    let text: String = (0..300).map(|index| format!("```probe\nfence {index}\n```\n\n")).collect();
    fences.answer_backed_up(&text);
    fences.settled();
    let shown = mounted();
    assert_eq!((shown.len(), drawn()), (300, 300), "{shown:?}");
    let after = opencode_plugin::pipe::crossed();
    assert!(after.deferred_parts > before.deferred_parts, "no part waited for the queue");
    assert_eq!(after.refused_sends, before.refused_sends, "the queue refused a part");
}

#[test]
fn a_part_another_plugin_held_back_is_offered_once_the_queue_drained() {
    let Some(mut config) = config() else { return };
    config.limits.queued = 4 << 10;
    let fences = Fences::open_with(config, None, true);
    let before = opencode_plugin::pipe::crossed();
    let text: String = (0..300).map(|index| format!("```probe\nfence {index}\n```\n\n")).collect();
    fences.answer_backed_up(&format!("{text}```other\nlast\n```\n\nAfter.\n"));
    fences.settled();
    let other: Vec<_> = mounted().into_iter().filter(|shown| shown.id.surface == "other").collect();
    assert!(other.len() == 1 && other[0].shows, "the other plugin's part never drew: {other:?}");
    assert!(opencode_plugin::pipe::crossed().deferred_parts > before.deferred_parts, "no part waited");
}

#[test]
fn a_fence_past_the_frame_cap_keeps_the_host_view() {
    let Some(config) = config() else { return };
    let fences = Fences::open(config, None);
    let code: String = (0..30_000).map(|line| format!("line {line:05}\n")).collect();
    assert!(code.len() > 256 << 10);
    let refused = opencode_plugin::pipe::crossed().refused_sends;
    fences.answer(&format!("```probe\n{code}```\n\nAfter.\n"));
    let screen = fences.settled();
    assert_eq!(opencode_plugin::pipe::crossed().refused_sends, refused, "the part went to the queue");
    assert!(screen.contains("line 29999") && !screen.contains("| probe"), "{screen}");
    assert_eq!(drawn(), 0, "{:?}", mounted());
    assert_eq!(fences.status(), Some(opencode_plugin::Status::Active));
}

#[test]
fn a_plugin_holds_256_claims() {
    let Some(config) = config() else { return };
    let fences = Fences::open(config, Some(json!({ "many": 300 })));
    fences.answer("```x200\ntaken\n```\n\n```x290\nleft\n```\n\nAfter.\n");
    fences.settled();
    let claimed: Vec<String> = mounted().into_iter().map(|shown| shown.id.surface).collect();
    assert_eq!(claimed, ["x200"]);
}

#[test]
fn a_tree_for_a_gone_part_is_dropped() {
    let Some(config) = config() else { return };
    let fences = Fences::open(config, None);
    fences.pipe.scripts().tamper(Tamper::Hold);
    fences.answer("```probe\nlet a = 1;\n```\n\nAfter.\n");
    let app = &fences.pipe.harness.app;
    app.wait_until(Duration::from_millis(300), || {
        fences.now();
        false
    });
    hold_came(&fences);
    assert_eq!((mounted().len(), drawn()), (1, 0));
    fences.pipe.harness.tui.navigate(Route::Home);
    for _ in 0..5 {
        fences.now();
    }
    let dropped = opencode_plugin::pipe::crossed().dropped;
    fences.pipe.scripts().replay();
    fences.settled();
    assert_eq!(opencode_plugin::pipe::crossed().dropped, dropped + 1, "the tree was not dropped");
    assert_eq!(mounted(), Vec::new());
    assert_eq!(fences.status(), Some(opencode_plugin::Status::Active));
}

#[test]
fn a_parts_mount_ends_on_the_js_host_after_a_reload() {
    let Some(config) = config() else { return };
    let fences = Fences::open(config, None);
    let (app, tui) = (&fences.pipe.harness.app, &fences.pipe.harness.tui);
    fences.pipe.scripts().tamper(Tamper::Hold);
    fences.answer("```probe\nlet a = 1;\n```\n\nAfter.\n");
    app.wait_until(Duration::from_millis(300), || {
        fences.now();
        false
    });
    assert_eq!((mounted().len(), drawn()), (1, 0));
    tui.keymap.dispatch("fences.late", None);
    for _ in 0..20 {
        fences.now();
    }
    fences.pipe.scripts().replay();
    for _ in 0..20 {
        fences.now();
    }
    tui.navigate(Route::Home);
    for _ in 0..20 {
        fences.now();
    }
    assert_eq!(mounted(), Vec::new());
    assert_eq!(fences.in_flight(), Some(false), "the JS host holds a part in flight");
    assert_eq!(fences.status(), Some(opencode_plugin::Status::Active));
}

#[test]
fn a_part_whose_tree_fails_in_flight_falls_back_and_settles() {
    let Some(config) = config() else { return };
    let big: String = (0..30_000).map(|line| format!("line {line:05}\n")).collect();
    for (case, first, then, shown) in [
        ("a throw", "```boom\nfirst\n", "second\n".to_owned(), "second"),
        ("the cap", "```probe\nsmall\n", big, "line 29999"),
        ("a refusal", "```twice\nfirst\n", "second\n".to_owned(), "second"),
    ] {
        let fences = Fences::open(config.clone(), None);
        let app = &fences.pipe.harness.app;
        fences.pipe.scripts().tamper(Tamper::Hold);
        fences.answer(first);
        app.wait_until(Duration::from_millis(300), || {
            fences.now();
            false
        });
        fences.more(&then);
        for _ in 0..20 {
            fences.now();
        }
        fences.pipe.scripts().replay();
        for _ in 0..40 {
            fences.now();
        }
        assert_eq!(fences.in_flight(), Some(false), "{case}: the JS host holds a part in flight");
        let screen = fences.now();
        assert!(screen.contains(shown) && drawn() == 0, "{case}: the part did not fall back:\n{screen}");
        let crashed = fences.toasts().into_iter().filter(|toast| toast.contains("crashed")).count();
        assert_eq!(crashed, usize::from(case == "a throw"), "{case}: the renderer ran again");
        assert_eq!(fences.status(), Some(opencode_plugin::Status::Active), "{case}");
    }
}

#[test]
fn a_js_host_that_never_answers_leaves_every_fence_as_code() {
    let Some(mut config) = config() else { return };
    config.limits.ack = Duration::from_millis(500);
    let fences = Fences::open(config, None);
    fences.answer("```probe\nfirst\n```\n\n");
    let screen = fences.settled();
    assert!(screen.contains("| probe"), "{screen}");
    fences.more("```hang\nstuck\n```\n\nAfter.\n");
    let app = &fences.pipe.harness.app;
    let failed = app.wait_until(Duration::from_secs(20), || {
        app.advance(Duration::from_millis(5));
        app.render();
        matches!(fences.status(), Some(opencode_plugin::Status::Failed(_)))
    });
    let screen = fences.now();
    assert!(failed, "the plugin never failed: {:?}\n{screen}", fences.status());
    assert!(screen.contains("first") && screen.contains("stuck") && !screen.contains("| probe"), "{screen}");
    assert_eq!(drawn(), 0, "{:?}", mounted());
}

#[test]
fn a_tree_of_an_ended_mount_is_dropped_after_a_rebuild_or_a_disable() {
    let Some(config) = config() else { return };
    let fences = Fences::open(config, None);
    let tui = &fences.pipe.harness.tui;
    let held = || {
        let app = &fences.pipe.harness.app;
        app.wait_until(Duration::from_millis(300), || {
            fences.now();
            false
        });
    };
    fences.pipe.scripts().tamper(Tamper::Hold);
    fences.answer("```probe\nlet a = 1;\n```\n\nAfter.\n");
    held();
    hold_came(&fences);
    let first: Vec<_> = mounted().into_iter().map(|shown| shown.id).collect();
    tui.theme.borrow_mut().set("tokyonight");
    tui.theme_changed();
    held();
    let dropped = opencode_plugin::pipe::crossed().dropped;
    fences.pipe.scripts().replay();
    let screen = fences.settled();
    let now: Vec<_> = mounted().into_iter().map(|shown| shown.id).collect();
    assert!(now.len() == 1 && first.len() == 1 && now != first, "{first:?} {now:?}");
    assert_eq!(opencode_plugin::pipe::crossed().dropped, dropped + 1, "the old mount's tree was not dropped");
    // Each render numbers its label: the first, the old mount's, never shows.
    assert!(screen.contains("| probe") && !screen.contains("(1)") && drawn() == 1, "{screen}");
    // The plugin is disabled while its next tree is in flight.
    fences.pipe.scripts().tamper(Tamper::Hold);
    fences.answer("```probe\nlet b = 2;\n```\n\nAfter.\n");
    held();
    hold_came(&fences);
    let host = opencode_tui::plugins::host::host(tui);
    assert_eq!(tui.plugins.toggle(&host, ID, false), Some(Ok(())));
    // As the manager does: the route mounts again without the plugin's renderers.
    tui.navigate(Route::clone(&tui.route()));
    held();
    fences.pipe.scripts().replay();
    let screen = fences.settled();
    assert!(screen.contains("let b = 2;") && !screen.contains("| probe"), "{screen}");
    assert_eq!(drawn(), 0, "{:?}", mounted());
}
