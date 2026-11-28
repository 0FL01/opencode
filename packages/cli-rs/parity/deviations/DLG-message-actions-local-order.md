# Message actions: local ordering plugin

When the `local-message-actions-order` plugin is active, the Rust TUI displays Revert before Jump to and selects it when the unfiltered message-actions dialog opens or its search clears. Filtering keeps the native option order. Without that plugin the Rust TUI keeps the upstream order. An open message-actions dialog closes if the plugin changes state, so it cannot retain a stale default action.

The TypeScript plugin changes the host renderables directly. The Rust JS host cannot expose or mutate the native dialog's widget tree, so the native client honors this local plugin's activation when it builds the options instead. The existing TypeScript client and plugin remain unchanged.
