# Web application testing

Use this guide for browser behavior that needs to be reproduced or verified, such as a navigation failure, a form submission, or a layout issue at a given viewport.

## Set up a reproducible browser check

- Inspect the project's existing scripts and browser-test configuration. Reuse its test runner and fixtures. If the project has no browser runner, use an available Playwright installation or an existing browser automation tool. Check that the matching browser binary is present.
- Use the supplied local URL or start the workspace's development server with `start_process`. Wait for the expected URL and a page-specific indicator of readiness. A live HTTP response alone does not establish that the UI has loaded.
- Use a fresh test context with fixture data. Select a representative viewport and set any locale, permissions, or session state required to reproduce the issue. Point write operations at a local or designated test service.

## Inspect, act, and verify

- Inspect the rendered page once it is ready. Prefer role and accessible-name locators, then labels or existing test IDs. When several elements match, scope to the relevant dialog, row, or region.
- Wait for the condition the user would observe, such as a button being enabled, results appearing, or navigation reaching the expected URL. Use locator assertions that retry through rendering. For a request-driven interaction, register the response listener before acting, and also check the visible UI outcome.
- Capture console errors and failed requests during the reproduction when diagnosing unexpected behavior. Preserve a screenshot or Playwright trace when visual state or timing matters. Keep test artifacts containing session data in the workspace and attach only what is needed.
- Verify the expected result and the failure case that motivated the check. Report the page, viewport, action, and observed result. Stop only the server process this check started.

Source inspiration: [Anthropic webapp-testing](https://github.com/anthropics/skills/tree/main/skills/webapp-testing).
