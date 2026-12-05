# Meeting notes

Read the transcript the user provided. If its content is already present in the conversation, use it directly. For a workspace text file, use `read_file_range` and follow any continuation range before summarizing.

Include these sections when there is source material for them.

1. **Attendees** — list participants mentioned in the transcript.
2. **Summary** — give a two- or three-sentence overview of the meeting.
3. **Key Decisions** — record decisions the participants actually made.
4. **Action Items** — use a table with Owner, Task, and Due Date. Leave an owner or due date unassigned if the transcript gives none.
5. **Open Questions** — record unresolved questions and decisions deferred to a later meeting.

Keep tentative proposals distinct from decisions. Preserve timing, time zones, and speaker attribution when they matter. Add timestamps if available and useful. When the user wants a file, write the notes to a new workspace file named after the transcript with `-notes.md` appended, or use the requested path and format. Use `deliver_file` to reveal the finished file if the tool is available.
