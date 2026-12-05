# Make a Prototype Tweakable

When the user asks to adjust a finished design or compare variants, add a small in-page **Tweaks** panel. Expose meaningful settings such as colors, typography, spacing, density, or layout variants. Keep the design usable with the panel closed.

1. Choose a small set of settings with clear labels and good defaults. Use semantic controls suited to their values: buttons or radios for named variants, a range with its current value for size, a color picker for color, and a checkbox for a toggle.
2. Apply changes live through CSS custom properties, data attributes, or component state. Maintain one source of truth and provide a reset to defaults.
3. Keep the panel out of the primary flow. Use a visible toggle, keep state and focus predictable, and make it fit on a narrow viewport without hiding the prototype's important content.
4. If settings should survive reload, use the project's existing persistence. A small web prototype can use browser storage when available, with guarded reads and writes. For settings the user needs to carry between machines, offer a copyable configuration or an explicit JSON export.

Existing components or plain HTML, CSS, and JavaScript are sufficient. Test opening and closing the panel, changing every exposed setting, and resetting it. Check persistence after reload when promised. Deliver the prototype file or point to the workspace entry point.
