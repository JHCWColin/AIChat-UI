# Review changes

Review code changes for style and quality issues. Scope the review to the diff, revision, or paths the user specified. If the user requests a review of uncommitted work without specifying a diff, use `run_shell` to inspect `git status --short`, `git diff`, and `git diff --cached`. Read relevant untracked source files when they belong to the change. For a revision range, inspect that range instead.

For each relevant change:

1. Read the diff and the surrounding code. Follow affected callers and tests as needed.
2. Check project-specific conventions. Load `coding-standards` if the review calls for a style pass.
3. Identify potential bugs or anti-patterns. Prioritize regressions, correctness, data integrity, and concrete maintenance problems.
4. Flag security concerns with their affected boundary and likely impact. Keep checks within the authorized workspace.
5. Validate a finding against the code path or an appropriate existing test where possible.

Present findings in order of severity. For each finding, give the file and line, severity, the specific condition that produces the issue, and a suggested fix. Distinguish confirmed issues from gaps in verification. If there are no actionable findings, state that and report relevant test gaps. Leave edits for a separate request unless the user asked for fixes.
