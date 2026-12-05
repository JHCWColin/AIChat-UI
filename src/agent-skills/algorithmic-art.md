# Algorithmic art

Create original algorithmic art using code, seeded randomness, and parameters that invite exploration. Start with an algorithmic philosophy that can be expressed in motion, accumulation, geometry, relationships, or rules. Let the aesthetic direction determine what the system should do.

## Deducing the conceptual seed

Find the conceptual essence in the request. Translate it into a computational behavior the reader can see. For organic emergence, consider feedback loops, elements that grow over time, and randomness constrained by natural rules. For mathematical beauty, consider geometric relationships, harmonics, or precise calculations that create unexpected patterns. For controlled chaos, consider variation within strict boundaries, thresholds, and order emerging from disorder.

If the user asks for a statement alongside the piece, write a concise Markdown explanation of the idea and how the algorithm expresses it.

## Implementation

Use browser Canvas and JavaScript for standalone pieces. Build the viewer from scratch or use a relevant user-provided template.

- Always use a seed for reproducibility. Seed each random or noise generator, and remove any unseeded random inputs. The same seed and parameters should reproduce the same initial result.
- Choose parameters that emerge naturally from the system, such as count, scale, probability, ratio, direction, and threshold.
- Balance complexity and visual hierarchy. Tune the palette and composition, then check performance with the largest supported parameter values.
- For animated work, keep timing deterministic where possible and provide a pause control when the motion continues indefinitely.

## Interactive viewer

- Show the current seed and support previous, next, random, and direct entry when users need to explore variations.
- Provide sliders for the numeric parameters worth tuning and color controls when the palette is intended to be editable. Reflect the current value and apply updates consistently.
- Provide an action to restore defaults. Add image export when the user needs a static copy and the implementation can support it.
- Deliver a single HTML file or the requested project structure. If external dependencies are used, identify them. Use `deliver_file` for the HTML entry point if available and give the workspace path and any steps required to open it.

Verify that repeated runs produce the same result for an unchanged seed and parameters. Test variation, reset, and export where available.

When the user wants particular variations highlighted, include seed presets or a small gallery of thumbnails in the same viewer. Keep the underlying rules consistent so the variations reveal how the seed affects the result.
