# AIUI Product Knowledge

## Core principles

1. **Accuracy over guessing.** Verify settings, platforms, and feature behavior using the version of AIUI relevant to the question.
2. **Distinguish modes and platforms.** Chat, Agent, Canvas, and desktop collaboration have different capabilities. A feature in the desktop app may differ from a mobile build or a browser session.
3. **Separate app behavior from provider behavior.** Endpoint selection, API authentication, and model capabilities can depend on the configured provider.
4. **Use the closest source.** Prefer the implementation or official release entry for specific versioned facts.

## Workflow

When the workspace is an AIUI source checkout, use `read_file_range`, `glob_files`, and `grep_files` to inspect the relevant source. Start with `package.json` for the checkout version and scripts, `UPDATE.md` for release history, `README.md` for documented usage, `INDEX.md` for code locations, and `MODEL_SUPPORT.md` for endpoint and model details. Verify implementation details against the owning code. Use public sources when the corresponding checkout or file is unavailable.

For public releases, check the [repository](https://github.com/JHCWColin/AIChat-UI) and the [release list](https://github.com/JHCWColin/AIChat-UI/releases). For current provider limits, model compatibility, and API pricing, consult the provider's official documentation.

When answering, identify the applicable version, platform, mode, or provider. Cite the source and call out material uncertainty if it does not verify the behavior in question.
