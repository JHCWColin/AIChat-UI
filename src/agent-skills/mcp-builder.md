# MCP server development

Use this guide when a user asks to build or modify a Model Context Protocol server.

## Design tools around caller workflows

- Start with one representative workflow against the real API contract or a local fixture. Choose a tool boundary that gives the caller a useful result in one invocation. Provide enough identifiers and state for the next step.
- Describe when to use each tool, each argument's units or accepted values, and any side effects. Validate typed inputs at the boundary. For list tools, return bounded results with an explicit continuation cursor when more results exist.
- Translate upstream failures into actionable errors. State whether a mutation was rejected, accepted, or has an unknown outcome when the upstream response makes that distinction possible. Preserve idempotency keys for retryable mutations where the service supports them.

## Implement and check interoperability

- Reuse the repository's MCP SDK version and transport. For a new local server, stdio is useful for subprocess clients. Keep protocol output on stdout and diagnostics on stderr. Use Streamable HTTP when remote clients are part of the requested deployment, and follow the deployment's authentication and origin requirements.
- Read service credentials from the project's existing secret configuration. Keep tokens, authorization headers, and private fixture values out of tool descriptions, results, and diagnostics.
- Use the SDK's client or MCP Inspector to initialize the server, list its tools, and invoke a representative workflow. Check wrong argument types, upstream failures, and pagination if applicable. Exercise mutation examples with fixtures or a designated test environment.
- Provide the launch command or endpoint and the required environment variable names. Report the tools and transport actually verified.

Source inspiration: [Anthropic mcp-builder](https://github.com/anthropics/skills/tree/main/skills/mcp-builder).
