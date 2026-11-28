# F16: a plugin edits the composer, not the focused editor

## TypeScript

The TUI plugin API has no composer. npm plugins edit it through OpenTUI's `renderer.currentFocusedEditor`
(`insertText`, `setText`), through the composer's internal `ref` (`set`, `submit`), or through the server with
`client.tui.appendPrompt`, which the composer turns into an insert and a move to the end
(`packages/tui/src/component/prompt/index.tsx`, `tui.prompt.append`). `currentFocusedEditor` is whatever editor has
the focus: the composer, or a dialog's input while a dialog is open, and nothing while no editor has it.

## Rust

The ABI has `Read::composer()` and `Host::edit_composer(ComposerEdit::{Set, Insert, Submit})`. They act on the
composer on screen, on home or in a session, whether or not it has the focus, and never on another editor: with a
dialog open an insert still goes into the composer. Without a composer on screen (a plugin's route, or a session that
hides it for a permission, a form or the drawer, where TS unmounts it) the read is `None` and an edit does nothing. An
insert goes in at the cursor, as `insertText` does; a set is the composer `ref`'s `set`; a submit is refused where
TS's `submit` refuses a disabled prompt.

For asynchronous edits, `Read::composer()` includes the visible composer's optional `id` and
`ComposerEdit::InsertIf { id, text }` inserts only if that same composer is still visible when the host applies the
edit. A stale target shows a warning instead. Existing `Insert`, `Set`, and `Submit` keep their behavior; hosts without
identity support omit `id`.

## Reason

A plugin cannot reach OpenTUI's renderables, so the edit is an effect on a named target. The
composer is the target the npm plugins mean (an audit's `prompt-edit` class):
voice input, snippets and prompt rewriting. When the composer has the focus, which is when those plugins act, the
result is the same; `parity/scenarios/P.1/p0a-composer.app.ts` checks an insert against TS.
