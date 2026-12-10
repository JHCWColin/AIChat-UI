(function (root, factory) {
    const catalog = factory();
    if (typeof module === "object" && module.exports) module.exports = catalog;
    else root.AIUIAgentSkills = catalog;
})(globalThis, function () {
    "use strict";

    return Object.freeze({
        "algorithmic-art": "Build original, seeded generative art with adjustable parameters.",
        "animated-video": "Plan scenes, motion, timing, and playback for animated videos or HTML animations.",
        "brand-guidelines": "Apply a supplied brand's colors, typography, logos, and imagery to an artifact.",
        "canvas-design": "Compose fixed visual artwork such as posters, covers, and standalone graphics.",
        "coding-standards": "Find and apply the current workspace's coding conventions.",
        "design": "Create or revise visual artboards, high-fidelity mockups, and layout variants.",
        "design-system": "Create or audit reusable design tokens, components, and usage patterns.",
        "doc-coauthoring": "Coauthor specs, proposals, and other structured documents.",
        "docx": "Read, create, edit, or verify Word documents and templates.",
        "event-planning": "Plan an event, research venues, and prepare schedules, budgets, or invitations.",
        "file-reading": "Choose the right reading workflow for a chat attachment or workspace file.",
        "financial-calculator": "Calculate financial estimates and compare scenarios.",
        "frontend-design": "Design or refine distinctive, usable frontend interfaces.",
        "interactive-prototype": "Design a responsive, usable interactive prototype.",
        "internal-comms": "Draft internal status updates, FAQs, newsletters, or incident communications.",
        "learn": "Teach a concept through examples, hints, and guided practice.",
        "make-a-deck": "Plan a slide narrative, visuals, and speaker notes when requested.",
        "make-tweakable": "Add on-page controls for changing and resetting a prototype's design settings.",
        "mcp-builder": "Build and verify a Model Context Protocol server that exposes an API or local workflow.",
        "meeting-notes": "Turn a transcript into decisions, action items, and open questions.",
        "paint": "Create an editable watercolor-style illustration with drawing code.",
        "pdf": "Create, merge, split, edit, or fill PDF files.",
        "pdf-reading": "Inspect a PDF by page and extract its text, tables, or form values.",
        "pptx": "Read, create, edit, or verify PowerPoint presentations and templates.",
        "print-design": "Lay out print pieces and paginated PDF exports.",
        "product-self-knowledge": "Verify AIUI capabilities, settings, and release behavior from source.",
        "review-changes": "Review code changes for concrete defects, regressions, and style issues.",
        "slack-gif-creator": "Design and optimize a looping GIF for Slack emoji or messages.",
        "theme-factory": "Apply coherent typography and color themes to an artifact.",
        "video-making": "Plan, encode, and verify a finished video export.",
        "web-artifacts-builder": "Build and package a browser-ready web artifact from workspace files.",
        "webapp-testing": "Reproduce browser bugs and verify local web interactions with browser automation.",
        "xlsx": "Read, create, edit, recalculate, or validate spreadsheets and tabular data files."
    });
});
