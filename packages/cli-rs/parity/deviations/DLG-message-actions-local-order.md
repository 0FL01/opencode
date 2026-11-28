# Message actions: local ordering plugin

When the `local-message-actions-order` plugin is active, the Rust TUI displays Revert before Jump to and selects it when the unfiltered message-actions dialog opens. Filtering keeps the native option order. Without that plugin the Rust TUI keeps the upstream order.

The TypeScript plugin changes the host renderables directly. The Rust JS host cannot expose or mutate the native dialog's widget tree, so the native client honors this local plugin's activation when it builds the options instead. The existing TypeScript client and plugin remain unchanged.
