# Doc Co-Authoring Workflow

Guide the user through Context Gathering, Refinement and Structure, and Reader Testing. Use the full collaborative workflow when the user wants to coauthor a substantial document. For a direct drafting request with enough information, move into drafting and adapt the depth to the task.

## Context Gathering

Close the gap between what the user knows and what the reader will know. Establish the document type, audience, desired impact, preferred format, and any constraints. Read the user's template or existing draft. Use `read_file_range` for workspace text, and load the format skill if the draft is a Word file. Use `browse_web` for accessible public sources and ask the user for relevant excerpts when a private source is unavailable.

Invite the user to share background on the problem, related decisions, alternatives, technical dependencies, timelines, and stakeholder concerns. Ask focused clarifying questions about the gaps that affect the document. Proceed once you can explain the decision or proposal and the tradeoffs without assuming readers know the background.

## Refinement and Structure

Build the document section by section when the user wants a collaborative process. Start with whichever section has the most unknowns, usually the core decision or proposal. Leave summary sections until the body is stable. If the structure is unclear, propose a short outline suited to the intended audience and purpose.

1. Identify the goal and any missing information for the section.
2. Brainstorm options when there are material tradeoffs or competing directions.
3. Incorporate the user's curation and check for gaps.
4. Draft in the requested format. Use `write_file` for a new Markdown document and `edit_file` or `multi_edit_file` for focused iterations on an existing one.
5. Apply feedback locally to the section. If the user has edited the draft directly, read the current file before making another change.

Near completion, read the whole document and check flow, consistency across sections, redundancy, and contradictions.

## Reader Testing

Predict concrete questions a reader would ask. Answer them using only evidence in the finished draft and the references it gives. Flag answers that depend on private conversation context or unwritten assumptions. Check whether readers can identify the decision, why it was made, what they need to do, and where unresolved issues remain.

Correct ambiguities and recheck the affected sections. Verify facts, links, and technical details when sources are available. If the user asks for a separate fresh-reader test, give them the questions to use in a new conversation with only the draft.
