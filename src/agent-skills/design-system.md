# Design System

Use this guide to create, document, audit, or revise reusable design tokens, components, and usage patterns for a product.

## Establish sources

Read the current tokens, component source, examples, and brand materials. Capture the existing names, values, themes, and component families. When consolidating values, record the source and migration implications. Use exact values from the source where available.

## Define the system

- Separate base values from the semantic roles that products consume. Name roles such as text, surface, border, focus, and status independently of a specific hue. Group color, typography, space, radius, elevation, and motion where each is used.
- Follow the project's token format. For a new web project, CSS custom properties plus a small usage guide can be enough. For cross-platform consumers, keep structured tokens as the source and generate platform outputs when the project has a build path.
- Document typical component anatomy, states, composition, and accessibility. Name the tokens each example uses and what the adopter provides. Include small, representative previews. A static local HTML page can show colors, type, and component states when the project has no preview system.
- Keep approved brand assets and font data within their authorized usage. Record fallbacks and check readability with the resulting fonts.

## Validate and revise

Check token references, required states, and contrast in each affected theme. Test existing components and consumer examples using the project's build or test commands when available. Preserve existing public token and component names during scoped revisions, or document the requested changes and how affected consumers should migrate.
