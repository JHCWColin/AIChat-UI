# Web Artifacts Builder

Use this guide when the deliverable is a working browser artifact or a build of an existing frontend. Start with the smallest workspace structure that can support the intended interactions.

## Develop the artifact

1. Check the workspace for an existing project and its package manager, components, and build commands. Follow those conventions when extending it.
2. A small artifact can be a single HTML file with inline styles and scripts. For a larger artifact, use separate HTML, CSS, and JavaScript files with relative asset paths. Reuse existing project components when modifying an established app.
3. Build with realistic content and make the primary flow work. Provide the relevant empty, loading, error, and success states. Use the `frontend-design` guide for typography, layout, and accessibility decisions.

## Build and share

- Open the HTML entry point in a browser. Use a local development server if the artifact needs modules, routing, or local data requests.
- For an existing app, run its build and serve or open the generated output as appropriate. Check relative URLs, page reloads, and all assets from the directory you intend to deliver.
- If the user requests a single offline HTML file, inline its required CSS and browser-compatible JavaScript. Confirm it can open with the network disabled. Split builds, CDN imports, and server-only code require a different delivery layout unless you can replace them.
- Test the main interaction, a narrow viewport, and keyboard navigation using the browser or project tooling available locally. Record which checks actually ran.
- Use `deliver_file` for the standalone HTML entry point. For multi-file output, keep the whole output directory together and tell the user where to open or serve it.
